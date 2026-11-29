import type { ConnectorId as TokenConnectorId } from '@trillion/shared';

/**
 * Every connector is a pasted access token. OAuth was removed: no client secrets on the server,
 * no redirect flow, no state to replay. Google stays in the type only so its (disabled) tools compile:
 * Gmail has no long-lived pasteable token (OAuth access tokens expire hourly).
 */
export type ConnectorId = TokenConnectorId | 'google';
export const CONNECTORS: TokenConnectorId[] = ['github', 'vercel', 'render', 'supabase', 'netlify'];
export const isConnector = (p: string): p is TokenConnectorId => (CONNECTORS as string[]).includes(p);

export interface TokenSet {
  accessToken: string;
  scopes?: string;
  label?: string;
  meta?: Record<string, unknown>;
}

export interface ConnectorInfo {
  id: TokenConnectorId;
  label: string;
  description: string;
  /** Where the user creates the token. */
  tokenUrl: string;
  /** Short steps, including the scopes/permissions TRILLION needs. */
  howTo: string[];
  placeholder: string;
  /** True when the server has this provider's OAuth app, so the app can show "Connect with …". */
  oauth?: boolean;
}

const INFO: Record<TokenConnectorId, ConnectorInfo> = {
  github: {
    id: 'github',
    label: 'GitHub',
    description: 'Repos, code, branches, pull requests, issues and Actions',
    tokenUrl: 'https://github.com/settings/personal-access-tokens/new',
    howTo: [
      'Open GitHub → Settings → Developer settings → Personal access tokens.',
      'Fine-grained (recommended): pick the repositories, then grant Contents, Pull requests, Issues: Read and write; Actions: Read and write; Metadata: Read. Add Administration: Read and write so TRILLION can create or change repos, and Workflows: Read and write if it should edit .github/workflows.',
      'Classic also works: scopes repo, workflow, gist and delete_repo (only if you want it to delete repos).',
      'Set an expiry, generate, and paste the token here.',
    ],
    placeholder: 'github_pat_… or ghp_…',
  },
  vercel: {
    id: 'vercel',
    label: 'Vercel',
    description: 'Projects, deployments, build logs and env var names',
    tokenUrl: 'https://vercel.com/account/settings/tokens',
    howTo: [
      'Open Vercel → Account Settings → Tokens.',
      'Create a token scoped to your personal account or the team that owns the projects.',
      'Set an expiry, create, and paste the token here.',
    ],
    placeholder: 'Vercel access token',
  },
  render: {
    id: 'render',
    label: 'Render',
    description: 'Services, deploys, logs and restarts',
    tokenUrl: 'https://dashboard.render.com/u/settings#api-keys',
    howTo: ['Open Render → Account Settings → API Keys.', 'Create an API key (it has access to every workspace you belong to).', 'Paste it here.'],
    placeholder: 'rnd_…',
  },
  supabase: {
    id: 'supabase',
    label: 'Supabase',
    description: 'Projects, SQL (read-only by default) and edge functions',
    tokenUrl: 'https://supabase.com/dashboard/account/tokens',
    howTo: [
      'Open Supabase → Account → Access Tokens.',
      'Generate a new personal access token (Management API; it can reach every project in your organizations).',
      'Paste it here. Write SQL always asks you first.',
    ],
    placeholder: 'sbp_…',
  },
  netlify: {
    id: 'netlify',
    label: 'Netlify',
    description: 'Sites, deploys and builds',
    tokenUrl: 'https://app.netlify.com/user/applications#personal-access-tokens',
    howTo: ['Open Netlify → User settings → Applications → Personal access tokens.', 'Create a new token with an expiry.', 'Paste it here.'],
    placeholder: 'nfp_…',
  },
};

export function connectorInfo(): ConnectorInfo[] {
  return CONNECTORS.map((id) => ({ ...INFO[id], oauth: oauthConfigured(id) }));
}

// ---- OAuth (GitHub OAuth App, Vercel Integration). Pasted tokens stay as the fallback. ----

export type OAuthProvider = 'github' | 'vercel';
export const isOAuthProvider = (p: string): p is OAuthProvider => p === 'github' || p === 'vercel';

const env = (k: string) => process.env[k]?.trim() || '';
const apiBase = () => (env('API_PUBLIC_URL') || 'https://trillion-api.onrender.com').replace(/\/$/, '');
export const redirectUri = (p: OAuthProvider) => `${apiBase()}/v1/connect/${p}/callback`;

export function oauthConfigured(p: TokenConnectorId): boolean {
  if (p === 'github') return !!(env('GITHUB_CLIENT_ID') && env('GITHUB_CLIENT_SECRET'));
  if (p === 'vercel') return !!(env('VERCEL_CLIENT_ID') && env('VERCEL_CLIENT_SECRET') && env('VERCEL_INTEGRATION_SLUG'));
  return false;
}

/** Where the app sends the user. `state` is a signed, expiring token naming the user. */
export function authUrl(p: OAuthProvider, state: string): string {
  if (p === 'github') {
    const q = new URLSearchParams({ client_id: env('GITHUB_CLIENT_ID'), redirect_uri: redirectUri(p), scope: 'repo workflow delete_repo gist read:org read:user', state, allow_signup: 'false' });
    return `https://github.com/login/oauth/authorize?${q}`;
  }
  return `https://vercel.com/integrations/${encodeURIComponent(env('VERCEL_INTEGRATION_SLUG'))}/new?${new URLSearchParams({ state })}`;
}

/** Trades the one-time code for a token, then checks it like a pasted one. Never logs tokens. */
export async function exchangeCode(p: OAuthProvider, code: string): Promise<TokenSet> {
  if (p === 'github') {
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'trillion-agent' },
      body: JSON.stringify({ client_id: env('GITHUB_CLIENT_ID'), client_secret: env('GITHUB_CLIENT_SECRET'), code, redirect_uri: redirectUri(p) }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const b = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || !b.access_token) throw new Error(`GitHub token exchange failed (${res.status}): ${b.error ?? ''}`);
    const t = await validateToken('github', b.access_token);
    return { ...t, scopes: b.scope ?? t.scopes, meta: { ...(t.meta ?? {}), kind: 'oauth' } };
  }
  const res = await fetch('https://api.vercel.com/v2/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('VERCEL_CLIENT_ID'), client_secret: env('VERCEL_CLIENT_SECRET'), code, redirect_uri: redirectUri(p) }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const b = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !b.access_token) throw new Error(`Vercel token exchange failed (${res.status}): ${b.error?.message ?? b.error ?? ''}`);
  const teamId: string | null = b.team_id ?? null;
  // A team install's token only works with ?teamId=…; label it with the team's name when we can read it.
  let label = 'Vercel';
  const who = teamId
    ? await getJson(`https://api.vercel.com/v2/teams/${encodeURIComponent(teamId)}`, b.access_token).catch(() => null)
    : await getJson('https://api.vercel.com/v2/user', b.access_token).catch(() => null);
  if (who?.ok) label = teamId ? (who.body?.name ?? who.body?.slug ?? 'Vercel team') : (who.body?.user?.username ?? who.body?.user?.email ?? 'Vercel');
  return { accessToken: b.access_token, label, meta: { kind: 'oauth', teamId, installationId: b.installation_id ?? null } };
}
export const infoFor = (p: TokenConnectorId): ConnectorInfo => INFO[p];

const TIMEOUT = 15_000;

async function getJson(url: string, token: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'trillion-agent', ...headers },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const body = (await res.json().catch(() => null)) as any;
  return { ok: res.ok, status: res.status, body, headers: res.headers };
}

const rejected = (label: string, status: number) =>
  new Error(status === 401 || status === 403 ? `${label} rejected that token. Check it was copied fully and has not expired.` : `${label} could not verify the token (HTTP ${status}). Try again shortly.`);

/** Validates a pasted token against the provider and returns what to store. Never logs the token. */
export async function validateToken(p: TokenConnectorId, raw: string): Promise<TokenSet> {
  const token = raw.trim();
  if (!/^[\x21-\x7e]{10,500}$/.test(token)) throw new Error('That does not look like an access token.');
  switch (p) {
    case 'github': {
      const r = await getJson('https://api.github.com/user', token, { 'X-GitHub-Api-Version': '2022-11-28' });
      if (!r.ok) throw rejected('GitHub', r.status);
      const scopes = r.headers.get('x-oauth-scopes') ?? undefined; // classic tokens only
      return { accessToken: token, label: r.body?.login, scopes, meta: { kind: token.startsWith('github_pat_') ? 'fine_grained' : 'classic' } };
    }
    case 'vercel': {
      const r = await getJson('https://api.vercel.com/v2/user', token);
      if (!r.ok) throw rejected('Vercel', r.status);
      const teams = await getJson('https://api.vercel.com/v2/teams?limit=20', token).catch(() => null);
      const list = ((teams?.ok && teams.body?.teams) || []).map((t: any) => ({ id: t.id, slug: t.slug, name: t.name }));
      return { accessToken: token, label: r.body?.user?.username ?? r.body?.user?.email ?? 'Vercel', meta: { teamId: null, teams: list } };
    }
    case 'render': {
      const r = await getJson('https://api.render.com/v1/owners?limit=1', token);
      if (!r.ok) throw rejected('Render', r.status);
      const o = Array.isArray(r.body) ? r.body[0]?.owner : null;
      return { accessToken: token, label: o?.name ?? o?.email ?? 'Render' };
    }
    case 'supabase': {
      const r = await getJson('https://api.supabase.com/v1/organizations', token);
      if (!r.ok) throw rejected('Supabase', r.status);
      const orgs = Array.isArray(r.body) ? r.body : [];
      const label = orgs.length === 1 ? orgs[0].name : orgs.length ? `${orgs[0].name} +${orgs.length - 1}` : 'Supabase';
      return { accessToken: token, label };
    }
    case 'netlify': {
      const r = await getJson('https://api.netlify.com/api/v1/user', token);
      if (!r.ok) throw rejected('Netlify', r.status);
      return { accessToken: token, label: r.body?.slug ?? r.body?.email ?? r.body?.full_name ?? 'Netlify' };
    }
  }
}
