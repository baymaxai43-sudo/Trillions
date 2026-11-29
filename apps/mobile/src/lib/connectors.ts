import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { apiFetch } from './api';
import { publish } from './sync';

export type ProviderId = 'github' | 'vercel' | 'render' | 'supabase' | 'netlify';

/** GET /v1/connect/providers. Never contains tokens. */
export type Provider = {
  id: ProviderId;
  label: string;
  description: string;
  tokenUrl: string;
  howTo: string[];
  placeholder: string;
  connected: boolean;
  accountLabel: string | null;
  connectedAt: string | null;
  /** The server has this provider's OAuth app: show "Continue with …" (paste stays as a fallback). */
  oauth?: boolean;
};

export const PROVIDER_MONO: Record<ProviderId, string> = { github: 'GH', vercel: '▲', render: 'R', supabase: 'SB', netlify: 'N' };

export const listProviders = () => apiFetch<Provider[]>('/v1/connect/providers');

/** Sends the token straight to the API over TLS. It never enters the chat, the model or local storage. */
export async function saveToken(provider: ProviderId, token: string): Promise<string | null> {
  const r = await apiFetch<{ ok: boolean; accountLabel: string | null }>(`/v1/connect/${provider}/key`, { method: 'POST', body: { apiKey: token.trim() } });
  publish('connections');
  return r.accountLabel;
}

export async function disconnectProvider(provider: ProviderId) {
  await apiFetch(`/v1/connect/${provider}`, { method: 'DELETE' });
  publish('connections');
}

/**
 * OAuth connect (GitHub, Vercel): opens the provider's consent page in a browser session. The API
 * exchanges the code server-side and stores the token encrypted; the app only learns ok/error.
 * Returns false if the user closed the browser.
 */
export async function connectWithOAuth(provider: ProviderId): Promise<boolean> {
  const back = Linking.createURL('connect-callback');
  const { url } = await apiFetch<{ url: string }>(`/v1/connect/${provider}/start?${new URLSearchParams({ return: back })}`);
  const res = await WebBrowser.openAuthSessionAsync(url, back);
  if (res.type !== 'success') return false;
  const { queryParams: q } = Linking.parse(res.url);
  if (q?.status !== 'ok') throw new Error(typeof q?.message === 'string' ? q.message : 'Could not connect. Try again.');
  publish('connections');
  return true;
}
