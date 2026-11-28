import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { supabase } from './supabase';

/**
 * Browser OAuth through Supabase (PKCE): opens the provider's consent page in an auth session,
 * comes back on trillion://auth-callback with a code, and exchanges it for a session.
 * Doesn't depend on the APK's signing key, so changing the Expo/EAS account never breaks it.
 * Returns false if the user closed the browser.
 */
export async function signInWithOAuthBrowser(
  provider: 'google' | 'github',
  queryParams?: Record<string, string>,
): Promise<boolean> {
  const label = provider === 'google' ? 'Google' : 'GitHub';
  const redirectTo = Linking.createURL('auth-callback');
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: true, ...(queryParams ? { queryParams } : {}) },
  });
  if (error || !data?.url) throw error ?? new Error(`Could not start ${label} sign-in`);
  const res = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (res.type !== 'success') return false;
  const { queryParams: qp } = Linking.parse(res.url);
  const code = typeof qp?.code === 'string' ? qp.code : null;
  if (!code) {
    const reason = qp?.error_description ?? qp?.error;
    if (!reason) return false;
    throw new Error(`${label} sign-in failed: ${String(reason)}`);
  }
  const { error: exErr } = await supabase.auth.exchangeCodeForSession(code);
  if (exErr) throw exErr;
  return true;
}
