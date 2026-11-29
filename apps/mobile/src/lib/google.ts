import { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } from '@react-native-google-signin/google-signin';
import { signInWithOAuthBrowser } from './oauth';
import { supabase } from './supabase';

/**
 * Web OAuth client (the one in Supabase's Google provider). Native sign-in asks Google for an ID
 * token addressed to it; Google matches this APK by package name + SHA-1 via the Android client.
 * A client ID is not a secret.
 */
export const GOOGLE_WEB_CLIENT_ID = '955533860275-15jodg3qr0bfl501qq6dom451ijbs4qg.apps.googleusercontent.com';

let configured = false;
function configure() {
  if (configured) return;
  GoogleSignin.configure({ webClientId: GOOGLE_WEB_CLIENT_ID, scopes: ['email', 'profile'] });
  configured = true;
}

/** Errors that mean "native can't work on this build/device" rather than "the user said no". */
const isSetupError = (e: unknown) =>
  isErrorWithCode(e) &&
  (e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE || String(e.code) === '10' || /DEVELOPER_ERROR/i.test(e.message ?? ''));

/**
 * Continue with Google: Android's own account sheet (no browser, no Supabase URL on screen),
 * then the ID token is traded for a TRILLION session. If native sign-in is not set up for this
 * build (missing Android client / SHA-1) or Play services are missing, it falls back to the
 * browser flow, so sign-in never breaks. Returns false if the user cancelled.
 */
export async function signInWithGoogle(): Promise<boolean> {
  try {
    configure();
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const res = await GoogleSignin.signIn();
    if (!isSuccessResponse(res)) return false;
    const idToken = res.data.idToken ?? (await GoogleSignin.getTokens()).idToken;
    if (!idToken) throw new Error('Google did not return an ID token.');
    const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: idToken });
    if (error) throw error;
    return true;
  } catch (e) {
    if (isErrorWithCode(e) && (e.code === statusCodes.SIGN_IN_CANCELLED || e.code === statusCodes.IN_PROGRESS)) return false;
    if (isSetupError(e)) return signInWithOAuthBrowser('google', { prompt: 'select_account' });
    throw new Error(`Google sign-in failed: ${(e as Error).message || 'unknown error'}`);
  }
}

/** Clears the native Google session so the account sheet shows next time. Never throws. */
export async function signOutGoogle(): Promise<void> {
  try {
    configure();
    await GoogleSignin.signOut();
  } catch {}
}
