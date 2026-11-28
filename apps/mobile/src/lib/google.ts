import { signInWithOAuthBrowser } from './oauth';

/**
 * Continue with Google: Supabase browser OAuth (Google web client configured in Supabase).
 * Replaces the native @react-native-google-signin flow, which needed the APK's SHA-1 registered
 * in Google Cloud and broke whenever the EAS signing key changed.
 * `select_account` makes Google show the account chooser every time.
 */
export function signInWithGoogle(): Promise<boolean> {
  return signInWithOAuthBrowser('google', { prompt: 'select_account' });
}

/** Kept for the settings sign-out call; the browser flow leaves no native session to clear. */
export async function signOutGoogle(): Promise<void> {}
