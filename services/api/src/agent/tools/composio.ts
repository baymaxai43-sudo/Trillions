import { cap, int, obj, str, ToolContext, ToolDef, ToolResult } from './types';

/**
 * Everyday + developer apps (Gmail, Calendar, Drive, Slack, Notion, Linear, Jira, Figma, Sentry,
 * Stripe and 1,000+ more) through Composio's tool-router sessions. One Composio user per TRILLION
 * user (their id), so accounts never mix. Composio holds and refreshes every login; we never see tokens.
 *
 * Flow the model follows: apps_find_tools -> (apps_connect -> apps_wait_for_connection) -> apps_run.
 * Writes (send, create, delete, post...) ask the user first.
 */
const BASE = 'https://backend.composio.dev/api/v3.1';
/** Apps TRILLION already has its own, faster tools for. */
const OWN = ['github', 'vercel', 'render', 'supabase', 'netlify'];
const CALLBACK = process.env.COMPOSIO_CALLBACK_URL ?? 'trillion://connect-callback';

const sessions = new Map<string, { id: string; at: number }>();
const SESSION_TTL = 6 * 60 * 60 * 1000;

async function cx(ctx: ToolContext, path: string, init: RequestInit = {}) {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new Error('Apps are not set up on this server yet (COMPOSIO_API_KEY missing).');
  const res = await fetch(`${path.startsWith('http') ? '' : BASE}${path}`, {
    ...init,
    signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]),
    headers: { 'x-api-key': key, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body: body as any };
}

const fail = (r: { status: number; body: any }): ToolResult => ({
  ok: false,
  summary: `Apps ${r.status}: ${r.body?.error?.message ?? r.body?.message ?? r.body?.error ?? 'error'}`.slice(0, 300),
});

async function sessionFor(ctx: ToolContext, fresh = false): Promise<string> {
  const hit = sessions.get(ctx.userId);
  if (hit && !fresh && Date.now() - hit.at < SESSION_TTL) return hit.id;
  const body = {
    user_id: ctx.userId,
    toolkits: { disable: OWN },
    manage_connections: { enable: true, callback_url: CALLBACK },
    workbench: { enable: false },
  };
  let r = await cx(ctx, '/tool_router/session', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok && r.status === 400) {
    // Older/newer API shapes: fall back to the minimal session.
    r = await cx(ctx, '/tool_router/session', { method: 'POST', body: JSON.stringify({ user_id: ctx.userId }) });
  }
  if (!r.ok || !r.body?.session_id) throw new Error(fail(r).summary);
  sessions.set(ctx.userId, { id: r.body.session_id, at: Date.now() });
  return r.body.session_id;
}

async function meta(ctx: ToolContext, slug: string, args: Record<string, unknown>) {
  let id = await sessionFor(ctx);
  let r = await cx(ctx, `/tool_router/session/${id}/execute_meta`, { method: 'POST', body: JSON.stringify({ slug, arguments: args }) });
  if (r.status === 404) {
    id = await sessionFor(ctx, true);
    r = await cx(ctx, `/tool_router/session/${id}/execute_meta`, { method: 'POST', body: JSON.stringify({ slug, arguments: args }) });
  }
  return r;
}

/** Tool slugs that only read. Anything else (send, create, post, delete, update...) asks first. */
const READ = /(^|_)(GET|LIST|FETCH|SEARCH|FIND|READ|RETRIEVE|LOOKUP|QUERY|DESCRIBE|COUNT|CHECK|VIEW|DOWNLOAD|EXPORT|PREVIEW)(_|$)/;
const WRITE = /(^|_)(SEND|CREATE|DELETE|REMOVE|UPDATE|EDIT|MODIFY|POST|REPLY|FORWARD|INVITE|SHARE|PUBLISH|MOVE|ARCHIVE|TRASH|PATCH|ADD|UPLOAD|SCHEDULE|INSERT|SET|CANCEL|APPROVE|PAY|CHARGE|REFUND|TRANSFER|MERGE|CLOSE|ASSIGN|COMMENT|LIKE|FOLLOW|UNFOLLOW|TWEET|MESSAGE|BOOK|ACCEPT|DECLINE|RENAME|COPY|EMPTY|BAN|KICK|MUTE)(_|$)/;
export const isAppWrite = (slug: string) => {
  const s = String(slug ?? '').toUpperCase();
  if (/DRAFT/.test(s) && !/SEND/.test(s)) return false; // drafts are safe: nothing leaves the account
  return WRITE.test(s) || !READ.test(s);
};

export const composioTools: ToolDef[] = [
  {
    name: 'apps_find_tools',
    progress: (a) => `Finding the right app tools${a.use_case ? ` for "${String(a.use_case).slice(0, 40)}"` : ''}`,
    enabled: () => !!process.env.COMPOSIO_API_KEY,
    private: true,
    description:
      'Find tools in the user\'s everyday and work apps (Gmail, Google Calendar/Drive/Docs/Sheets, Outlook, Slack, Discord, Notion, Linear, Jira, Trello, Asana, ClickUp, Figma, Sentry, Stripe, HubSpot, X/Twitter, LinkedIn, YouTube, Spotify, Dropbox, Zoom and 1,000+ more). ' +
      'Describe what you want to do; returns matching tool slugs, their input schemas, and whether each app is connected. Always call this before apps_run. Not for GitHub/Vercel/Render/Supabase/Netlify (use their own tools).',
    parameters: obj({ use_case: str('What you want to do, e.g. "find unread emails from Vercel" or "create a Linear issue"'), app: str('Optional app slug to search within, e.g. gmail, slack, notion') }, ['use_case']),
    async run(a, ctx) {
      const r = await meta(ctx, 'COMPOSIO_SEARCH_TOOLS', { queries: [{ use_case: String(a.use_case), ...(a.app ? { known_fields: `toolkit: ${a.app}` } : {}) }] });
      if (!r.ok) return fail(r);
      const data = r.body?.data ?? r.body;
      return { ok: true, summary: 'Found app tools', content: cap(JSON.stringify(data), 14_000) };
    },
  },
  {
    name: 'apps_connect',
    progress: (a) => `Getting a ${a.app} sign-in link`,
    enabled: () => !!process.env.COMPOSIO_API_KEY,
    description:
      'Start connecting one of the user\'s apps (e.g. gmail, slack, notion). Shows the user a secure Connect button. Right after this, call apps_wait_for_connection so the task continues by itself once they finish.',
    parameters: obj({ app: str('Toolkit slug, exactly as apps_find_tools reported it, e.g. gmail, googlecalendar, slack, notion, linear') }, ['app']),
    async run(a, ctx) {
      const app = String(a.app).toLowerCase().trim();
      const r = await meta(ctx, 'COMPOSIO_MANAGE_CONNECTIONS', { toolkits: [app] });
      if (!r.ok) return fail(r);
      const res = r.body?.data?.results ?? {};
      const entry = res[app] ?? Object.values(res)[0] ?? {};
      const url: string | undefined = (entry as any).redirect_url ?? (entry as any).redirectUrl ?? JSON.stringify(r.body).match(/https:\/\/[^"\s]+/)?.[0];
      const status = String((entry as any).status ?? '').toLowerCase();
      if (status === 'active' || (!url && /active/.test(JSON.stringify(entry).toLowerCase()))) return { ok: true, summary: `${app} is already connected` };
      if (!url) return { ok: false, summary: `Could not get a sign-in link for ${app}`, content: cap(JSON.stringify(r.body), 2000) };
      const name = app.charAt(0).toUpperCase() + app.slice(1);
      return {
        ok: true,
        summary: `Sign-in link ready for ${app}`,
        content: `Link shown to the user. Now call apps_wait_for_connection with app "${app}".`,
        reply: `\n\n[Connect ${name}](${url})\n\n`,
      };
    },
  },
  {
    name: 'apps_wait_for_connection',
    progress: (a) => `Waiting for you to connect ${a.app}`,
    enabled: () => !!process.env.COMPOSIO_API_KEY,
    description: 'Wait (up to ~3 minutes) until the user finishes connecting an app after apps_connect, then continue the task. Returns connected or still_waiting.',
    parameters: obj({ app: str('Toolkit slug'), seconds: int('Max wait, 10-180, default 150') }, ['app']),
    async run(a, ctx) {
      const app = String(a.app).toLowerCase().trim();
      const until = Date.now() + Math.min(Math.max(Number(a.seconds) || 150, 10), 180) * 1000;
      const q = new URLSearchParams({ user_ids: ctx.userId, toolkit_slugs: app, statuses: 'ACTIVE' });
      while (Date.now() < until && !ctx.signal.aborted) {
        const r = await cx(ctx, `https://backend.composio.dev/api/v3/connected_accounts?${q}`);
        if (r.ok && (r.body?.items ?? []).length) return { ok: true, summary: `${app} connected` };
        await new Promise((res) => setTimeout(res, 4000));
      }
      return { ok: false, summary: `${app} not connected yet`, content: 'Tell the user to tap Connect and finish signing in, then say continue.' };
    },
  },
  {
    name: 'apps_run',
    progress: (a) => `Using ${String(a.tool_slug ?? '').split('_')[0].toLowerCase() || 'an app'}`,
    enabled: () => !!process.env.COMPOSIO_API_KEY,
    private: true,
    description:
      'Run one app tool found with apps_find_tools, with arguments matching its schema exactly. The app must be connected (apps_connect first if not). Sending, posting, creating, updating or deleting asks the user first.',
    parameters: obj({ tool_slug: str('Exact tool slug, e.g. GMAIL_FETCH_EMAILS'), arguments: { type: 'object', description: 'Arguments for the tool, per its schema', additionalProperties: true } }, ['tool_slug']),
    needsConfirm: (a) => (isAppWrite(String(a.tool_slug)) ? `${String(a.tool_slug)} changes something in your account` : false),
    describe: (a) => `${String(a.tool_slug).replace(/_/g, ' ').toLowerCase()}\n${cap(JSON.stringify(a.arguments ?? {}), 800)}`,
    async run(a, ctx) {
      let id = await sessionFor(ctx);
      const body = JSON.stringify({ tool_slug: String(a.tool_slug), arguments: a.arguments ?? {} });
      let r = await cx(ctx, `/tool_router/session/${id}/execute`, { method: 'POST', body });
      if (r.status === 404) {
        id = await sessionFor(ctx, true);
        r = await cx(ctx, `/tool_router/session/${id}/execute`, { method: 'POST', body });
      }
      if (!r.ok) return fail(r);
      const b = r.body ?? {};
      if (b.successful === false || b.error) {
        const err = String(b.error ?? 'failed');
        const needsAuth = /connect|auth|no active|connected account/i.test(err);
        return { ok: false, summary: needsAuth ? `Not connected: ${err.slice(0, 200)}. Call apps_connect.` : `Failed: ${err.slice(0, 250)}` };
      }
      return { ok: true, summary: `${a.tool_slug} done`, content: cap(JSON.stringify(b.data ?? b), 14_000) };
    },
  },
  {
    name: 'apps_list_connected',
    progress: () => 'Checking your connected apps',
    enabled: () => !!process.env.COMPOSIO_API_KEY,
    description: 'List which everyday/work apps the user has connected (Gmail, Slack, Notion and so on).',
    parameters: obj({}),
    async run(_a, ctx) {
      const q = new URLSearchParams({ user_ids: ctx.userId, statuses: 'ACTIVE', limit: '100' });
      const r = await cx(ctx, `https://backend.composio.dev/api/v3/connected_accounts?${q}`);
      if (!r.ok) return fail(r);
      const apps = [...new Set((r.body?.items ?? []).map((x: any) => x.toolkit?.slug ?? x.toolkit_slug ?? x.appName).filter(Boolean))];
      return { ok: true, summary: `${apps.length} app(s) connected`, content: apps.join(', ') || 'None yet' };
    },
  },
];
