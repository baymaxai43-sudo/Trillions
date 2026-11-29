import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, LayoutAnimation, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { GlassBackdrop, Glass } from '../src/components/Glass';
import { BackHeader } from '../src/components/TopBar';
import { ConnectOptions, ProviderMark } from '../src/components/ConnectCard';
import { disconnectProvider, listProviders, Provider, ProviderId } from '../src/lib/connectors';
import { userInfo, useSession } from '../src/lib/session';
import { useSync } from '../src/lib/sync';
import { colors, space, type } from '../src/theme';

type Filter = 'all' | 'connections' | 'logins' | 'keys';

/**
 * Connected Accounts — Hark pattern: the signed-in account on top, connected
 * providers as rows with trash icons, filter pills (All / Connections / Logins /
 * API Keys), the available-to-connect list with grey Connect pills, and a
 * "Search accounts" field at the bottom. Brand marks are two-letter monograms —
 * Trillions has no brand-logo assets, so no logos are faked.
 *
 * Token-only connections: paste an access token per provider; nothing is stored
 * on the phone. Our tokens are API keys, so they appear under both Connections
 * and API Keys; "Logins" shows the signed-in account only.
 */
export default function Connections() {
  const { session } = useSession();
  const me = userInfo(session?.user);
  const [list, setList] = useState<Provider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<ProviderId | null>(null);
  const [working, setWorking] = useState<ProviderId | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    try {
      setList(await listProviders());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
      setList((l) => l ?? []);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );
  useSync(['connections'], load);

  const toggle = (id: ProviderId) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpen((o) => (o === id ? null : id));
  };

  const disconnect = (p: Provider) =>
    Alert.alert(`Disconnect ${p.label}?`, 'TRILLION loses access until you paste a token again. Also revoke the token at the provider if you no longer use it.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: async () => {
          setWorking(p.id);
          try {
            await disconnectProvider(p.id);
            await load();
          } catch (e) {
            Alert.alert('Could not disconnect', (e as Error).message);
          } finally {
            setWorking(null);
          }
        },
      },
    ]);

  const term = q.trim().toLowerCase();
  const matches = (label: string, sub?: string) =>
    !term || label.toLowerCase().includes(term) || (sub ?? '').toLowerCase().includes(term);
  const connected = useMemo(() => (list ?? []).filter((p) => p.connected && matches(p.label, p.accountLabel ?? undefined)), [list, term]);
  const available = useMemo(() => (list ?? []).filter((p) => !p.connected && matches(p.label, p.description)), [list, term]);
  const showLogin = (filter === 'all' || filter === 'logins') && matches(me.provider, me.email);
  const showConnected = filter === 'all' || filter === 'connections' || filter === 'keys';
  const showAvailable = filter === 'all' || filter === 'connections' || filter === 'keys';

  return (
    <GlassBackdrop>
      <SafeAreaView style={s.safe} edges={['top', 'bottom']}>
        <BackHeader title="Connected Accounts" />
        <ScrollView
          contentContainerStyle={s.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.ink} />}
        >
          <Text style={s.lead}>
            Connect with an access token you create at each provider. Tokens are verified, encrypted on the server and never shown to the AI. Anything that commits, deploys or changes data asks you first.
          </Text>
          {list === null && <ActivityIndicator color={colors.ink} style={{ marginTop: space(4) }} />}
          {!!error && <Text style={s.error}>{error}</Text>}

          {showLogin && (
            <Glass style={s.card} padded={false}>
              <View style={s.row}>
                <Ionicons name="key-outline" size={20} color={colors.text} style={s.keyIcon} />
                <View style={s.flex}>
                  <Text style={s.name}>{me.provider === 'google' ? 'Google' : 'Email'} <Text style={s.mutedName}>{me.email}</Text></Text>
                  <Text style={s.desc} numberOfLines={1}>Managed login — signed in</Text>
                </View>
              </View>
            </Glass>
          )}

          {showConnected && connected.length > 0 && (
            <Glass style={s.card} padded={false}>
              {connected.map((p, i) => (
                <View key={p.id} style={[s.row, i > 0 && s.divider]}>
                  <ProviderMark id={p.id} on />
                  <View style={s.flex}>
                    <Text style={s.name}>{p.label}</Text>
                    <Text style={s.desc} numberOfLines={1}>{p.accountLabel ? `Connected as ${p.accountLabel}` : 'Connected'}</Text>
                  </View>
                  {working === p.id ? (
                    <ActivityIndicator color={colors.ink} />
                  ) : (
                    <Pressable onPress={() => disconnect(p)} hitSlop={10} accessibilityLabel={`Disconnect ${p.label}`} style={({ pressed }) => pressed && s.pressed}>
                      <Ionicons name="trash-outline" size={20} color={colors.textMuted} />
                    </Pressable>
                  )}
                </View>
              ))}
            </Glass>
          )}

          <View style={s.pills}>
            {(['all', 'connections', 'logins', 'keys'] as const).map((f) => (
              <Pressable key={f} onPress={() => setFilter(f)} style={({ pressed }) => [s.pill, filter === f && s.pillOn, pressed && s.pressed]}>
                <Text style={[s.pillText, filter === f && s.pillTextOn]}>{f === 'all' ? 'All' : f === 'connections' ? 'Connections' : f === 'logins' ? 'Logins' : 'API Keys'}</Text>
              </Pressable>
            ))}
          </View>

          {showAvailable && (
            <Glass style={s.card} padded={false}>
              {available.length === 0 ? (
                <Text style={s.emptyNote}>{list === null ? '' : 'Nothing to connect here.'}</Text>
              ) : (
                available.map((p, i) => {
                  const expanded = open === p.id;
                  return (
                    <View key={p.id} style={i > 0 ? s.divider : undefined}>
                      <Pressable onPress={() => toggle(p.id)} style={({ pressed }) => [s.row, pressed && s.pressed]}>
                        <ProviderMark id={p.id} />
                        <View style={s.flex}>
                          <Text style={s.name}>{p.label}</Text>
                          <Text style={s.desc} numberOfLines={2}>{p.description}</Text>
                        </View>
                        <View style={s.connectPill}><Text style={s.connectText}>Connect</Text></View>
                      </Pressable>
                      {expanded && (
                        <View style={s.expand}>
                          <ConnectOptions
                            provider={p.id}
                            label={p.label}
                            oauth={p.oauth}
                            howTo={p.howTo}
                            tokenUrl={p.tokenUrl}
                            placeholder={p.placeholder}
                            onConnected={async () => {
                              setOpen(null);
                              await load();
                            }}
                          />
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </Glass>
          )}
          <Text style={s.note}>Gmail isn’t available: Google only issues short-lived tokens, so it can’t be connected by pasting one.</Text>
        </ScrollView>
        <View style={s.searchBar}>
          <Ionicons name="search" size={18} color={colors.textMuted} />
          <TextInput
            style={s.searchInput}
            placeholder="Search accounts"
            placeholderTextColor={colors.textFaint}
            value={q}
            onChangeText={setQ}
            autoCorrect={false}
          />
          {!!q && (
            <Pressable onPress={() => setQ('')} hitSlop={8}>
              <Ionicons name="close-circle" size={16} color={colors.textFaint} />
            </Pressable>
          )}
        </View>
      </SafeAreaView>
    </GlassBackdrop>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: 'transparent' },
  body: { paddingHorizontal: space(2), paddingBottom: space(5), gap: space(1.5) },
  lead: { ...type.secondary, color: colors.textMuted, marginBottom: space(0.5), marginHorizontal: space(0.5) },
  error: { ...type.caption, color: colors.danger, marginHorizontal: space(0.5) },
  card: {},
  row: { flexDirection: 'row', alignItems: 'center', gap: space(1.5), padding: space(2) },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(17,18,20,0.09)' },
  flex: { flex: 1 },
  keyIcon: { width: 22 },
  name: { ...type.body, fontWeight: '600', color: colors.text },
  mutedName: { fontWeight: '400', color: colors.textMuted },
  desc: { ...type.caption, color: colors.textMuted },
  pressed: { opacity: 0.6 },
  pills: { flexDirection: 'row', gap: space(0.75), marginTop: space(0.5) },
  pill: { flex: 1, height: 44, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.5)', alignItems: 'center', justifyContent: 'center' },
  pillOn: { backgroundColor: colors.ink },
  pillText: { ...type.secondary, fontWeight: '600', color: colors.text },
  pillTextOn: { color: '#fff' },
  connectPill: { height: 34, paddingHorizontal: space(1.75), borderRadius: 999, backgroundColor: 'rgba(17,18,20,0.08)', alignItems: 'center', justifyContent: 'center' },
  connectText: { fontSize: 13.5, fontWeight: '600', color: colors.text },
  expand: { paddingHorizontal: space(2), paddingBottom: space(2), gap: space(1.5) },
  emptyNote: { ...type.secondary, color: colors.textMuted, textAlign: 'center', padding: space(2) },
  note: { ...type.caption, color: colors.textFaint, textAlign: 'center', marginTop: space(1), marginHorizontal: space(2) },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1),
    marginHorizontal: space(2),
    marginBottom: space(1),
    height: 50,
    paddingHorizontal: space(2),
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.glassLine,
  },
  searchInput: { flex: 1, ...type.secondary, color: colors.text, paddingVertical: 0 },
});
