import { useEffect } from 'react';
import { router } from 'expo-router';
import { BootScreen } from '../src/components/BootScreen';

/**
 * Deep-link landing for GitHub/Vercel connect (trillion://connect-callback). The browser session that
 * started it reads the result; this screen only steps back to where the user was.
 */
export default function ConnectCallback() {
  useEffect(() => {
    const t = setTimeout(() => (router.canGoBack() ? router.back() : router.replace('/connections')), 300);
    return () => clearTimeout(t);
  }, []);
  return <BootScreen />;
}
