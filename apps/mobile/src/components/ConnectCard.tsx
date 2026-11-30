import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ChatItem } from '../lib/agent';
import { connectWithOAuth, listProviders, PROVIDER_MONO, ProviderId, saveToken } from '../lib/connectors';
import { colors, radius, space, type } from '../theme';
import { Glass } from './Glass';

/** Brand logos where the icon font has them; monograms for the rest. */
const PROVIDER_LOGO: Partial<Record<ProviderId, 'logo-github' | 'logo-vercel'>> = { github: 'logo-github', vercel: 'logo-vercel' };

/** Provider logo tile. */
export function ProviderMark({ id, on }: { id: ProviderId; on?: boolean }) {
  const logo = PROVIDER_LOGO[id];
  return (
    <View style={[s.mark, on && s.markOn]}>
      {logo ? (
        <Ionicons name={logo} size={id === 'vercel' ? 18 : 22} color={on ? '#fff' : colors.text} />
      ) : (
        <Text style={[s.markText, on && s.markTextOn]}>{PROVIDER_MONO[id] ?? id.slice(0, 2).toUpperCase()}</Text>
      )}
    </View>
  );
}

/** Numbered how-to steps plus a button to the provider's token page. */
export function HowTo({ steps, tokenUrl, label }: { steps: string[]; tokenUrl: string; label: string }) {
  return (
    <View style={s.howTo}>
      {steps.map((t, i) => (
        <View key={i} style={s.stepRow}>
          <Text style={s.stepNum}>{i + 1}</Text>
          <Text style={s.stepText}>{t}</Text>
        </View>
      ))}
      <Pressable onPress={() => Linking.openURL(tokenUrl).catch(() => {})} style={({ pressed }) => [s.linkBtn, pressed && s.pressed]} accessibilityRole="link">
        <Ionicons name="open-outline" size={15} color={colors.text} />
        <Text style={s.linkText}>Create a {label} token</Text>
      </Pressable>
    </View>
  );
}

/**
 * Secure paste field. The token goes straight to POST /v1/connect/:provider/key and is cleared from
 * state right after; it never becomes a chat message.
 */
export function TokenForm({ provider, label, placeholder, onSaved, onCancel, compact }: { provider: ProviderId; label: string; placeholder?: string; onSaved: (account: string | null) => void; onCancel?: () => void; compact?: boolean }) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = token.trim().length >= 10;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const label = await saveToken(provider, token);
      setToken('');
      onSaved(label);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.form}>
      <TextInput
        style={s.input}
        value={token}
        onChangeText={(t) => {
          setToken(t);
          if (error) setError(null);
        }}
        placeholder={placeholder ?? 'Paste access token'}
        placeholderTextColor={colors.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        textContentType="none"
        secureTextEntry
        onSubmitEditing={save}
        returnKeyType="done"
        editable={!busy}
      />
      {!!error && <Text style={s.error}>{error}</Text>}
      <View style={s.actions}>
        {onCancel && (
          <Pressable onPress={onCancel} style={({ pressed }) => [s.btn, s.btnGhost, pressed && s.pressed]}>
            <Text style={s.btnGhostText}>Cancel</Text>
          </Pressable>
        )}
        <Pressable onPress={save} disabled={!valid || busy} style={({ pressed }) => [s.btn, s.btnFlex, (!valid || busy) && s.disabled, pressed && s.pressed]}>
          {busy ? <ActivityIndicator color="#fff" size="small" /> : <Text style={s.btnText}>Save securely</Text>}
        </Pressable>
      </View>
      {!compact && <Text style={s.fine}>Checked with {label}, encrypted on the server, never shown to the AI.</Text>}
    </View>
  );
}

/** One-tap OAuth connect. The token never touches the app: the server trades the code and stores it. */
export function OAuthButton({ provider, label, onConnected }: { provider: ProviderId; label: string; onConnected: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (await connectWithOAuth(provider)) onConnected();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={s.form}>
      <Pressable onPress={go} disabled={busy} style={({ pressed }) => [s.btn, busy && s.disabled, pressed && s.pressed]} accessibilityRole="button">
        {busy ? (
          <ActivityIndicator color="#fff" size="small" />
        ) : (
          <View style={s.oauthRow}>
            <Ionicons name={provider === 'github' ? 'logo-github' : 'logo-vercel'} size={provider === 'github' ? 18 : 15} color="#fff" />
            <Text style={s.btnText}>Continue with {label}</Text>
          </View>
        )}
      </Pressable>
      {!!error && <Text style={s.error}>{error}</Text>}
    </View>
  );
}

/** OAuth button first when the server supports it; the paste form stays one tap away. */
export function ConnectOptions({
  provider,
  label,
  oauth,
  howTo,
  tokenUrl,
  placeholder,
  onConnected,
  onCancel,
  compact,
}: {
  provider: ProviderId;
  label: string;
  oauth?: boolean;
  /** Chat card: just the input (no how-to steps). Settings keeps the full guide. */
  compact?: boolean;
  howTo: string[];
  tokenUrl: string;
  placeholder?: string;
  onConnected: (account: string | null) => void;
  onCancel?: () => void;
}) {
  const [paste, setPaste] = useState(!oauth);
  useEffect(() => setPaste(!oauth), [oauth]);
  return (
    <View style={s.form}>
      {oauth && <OAuthButton provider={provider} label={label} onConnected={() => onConnected(null)} />}
      {oauth && !paste && (
        <Pressable onPress={() => setPaste(true)} hitSlop={8} style={s.altLink}>
          <Text style={s.replace}>Use an access token instead</Text>
        </Pressable>
      )}
      {paste && (
        <>
          {!compact && <HowTo steps={howTo} tokenUrl={tokenUrl} label={label} />}
          <TokenForm provider={provider} label={label} placeholder={placeholder} onSaved={onConnected} onCancel={onCancel} compact={compact} />
        </>
      )}
    </View>
  );
}

/** In-chat card shown when the agent calls request_connection. */
/** onConnected fires once when the user connects from this card, so the chat can carry on by itself. */
export function ConnectCard({ item, onConnected }: { item: Extract<ChatItem, { kind: 'connect' }>; onConnected?: (label: string) => void }) {
  const [connected, setConnected] = useState(item.connected);
  const [account, setAccount] = useState(item.accountLabel);
  const [replacing, setReplacing] = useState(false);
  const [oauth, setOauth] = useState(false);

  const refresh = (alive: () => boolean) =>
    listProviders()
      .then((list) => {
        const p = list.find((x) => x.id === item.provider);
        if (!alive() || !p) return;
        setOauth(!!p.oauth);
        if (p.connected) {
          setConnected(true);
          setAccount(p.accountLabel);
        }
      })
      .catch(() => {});

  // The event may be older than the connection (replayed run): check the live state once.
  useEffect(() => {
    let alive = true;
    listProviders()
      .then((list) => {
        const p = list.find((x) => x.id === item.provider);
        if (!alive || !p) return;
        setOauth(!!p.oauth);
        if (p.connected) {
          setConnected(true);
          setAccount(p.accountLabel);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item.provider, item.connected]);

  const showForm = !connected || replacing;

  return (
    <Glass style={s.card} strong padded={false}>
      <View style={s.inner}>
        <View style={s.head}>
          <ProviderMark id={item.provider} on={connected} />
          <View style={s.flex}>
            <Text style={s.title}>{connected ? `${item.label} connected` : `Connect ${item.label}`}</Text>
            {connected && <Text style={s.sub} numberOfLines={1}>{account ? `Connected as ${account}` : 'Ready to use'}</Text>}
          </View>
          {connected && !replacing && <Ionicons name="checkmark-circle" size={22} color={colors.success} />}
        </View>
        {showForm && (
          <>
            <ConnectOptions
              provider={item.provider}
              label={item.label}
              oauth={oauth}
              howTo={item.howTo}
              tokenUrl={item.tokenUrl}
              compact
              placeholder="Paste access token"
              onConnected={(label) => {
                const first = !connected;
                setConnected(true);
                if (first) onConnected?.(item.label);
                setAccount(label);
                setReplacing(false);
                if (!label) void refresh(() => true);
              }}
              onCancel={replacing ? () => setReplacing(false) : undefined}
            />
          </>
        )}
        {connected && !replacing && (
          <View style={s.doneRow}>
            <View style={s.flex} />
            <Pressable onPress={() => setReplacing(true)} hitSlop={8}>
              <Text style={s.replace}>Reconnect</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Glass>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  card: { marginVertical: 6, marginRight: '4%' },
  inner: { padding: space(2), gap: space(1.5) },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(1.5) },
  title: { ...type.title, color: colors.text },
  sub: { ...type.caption, color: colors.textMuted, marginTop: 2 },
  mark: { width: 40, height: 40, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.7)', borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  markOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  markText: { fontWeight: '700', color: colors.textMuted, fontSize: 13 },
  markTextOn: { color: '#fff' },
  howTo: { gap: space(1) },
  stepRow: { flexDirection: 'row', gap: space(1), alignItems: 'flex-start' },
  stepNum: { width: 20, height: 20, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.ink, color: '#fff', fontSize: 11, fontWeight: '700', textAlign: 'center', lineHeight: 20 },
  stepText: { flex: 1, ...type.caption, color: colors.text },
  linkBtn: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: space(1.5), borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.8)', borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.borderStrong },
  linkText: { ...type.caption, color: colors.text, fontWeight: '600' },
  form: { gap: space(1) },
  input: { height: 48, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.borderStrong, backgroundColor: 'rgba(255,255,255,0.9)', paddingHorizontal: space(1.5), color: colors.text, ...type.secondary },
  error: { ...type.caption, color: colors.danger },
  actions: { flexDirection: 'row', gap: space(1) },
  btn: { height: 44, paddingHorizontal: space(2), borderRadius: 999, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  btnFlex: { flex: 1 },
  btnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  btnGhost: { backgroundColor: 'rgba(255,255,255,0.7)', borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.borderStrong },
  btnGhostText: { color: colors.text, fontSize: 15, fontWeight: '500' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  fine: { ...type.caption, fontSize: 12, color: colors.textFaint },
  doneRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space(1) },
  replace: { ...type.caption, color: colors.link, fontWeight: '600' },
  oauthRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  altLink: { alignSelf: 'center', paddingVertical: 2 },
});
