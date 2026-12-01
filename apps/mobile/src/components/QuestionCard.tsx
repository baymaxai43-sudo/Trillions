import { useState } from 'react';
import { ActivityIndicator, LayoutAnimation, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { ChatItem } from '../lib/agent';
import { cardShadow, colors, radius, space, type } from '../theme';

type Q = Extract<ChatItem, { kind: 'question' }>;

/**
 * TRILLION paused to ask something. Tapping A-D answers straight away and the task carries on by
 * itself; "Type your own answer" opens a field for anything else. Text always wraps: nothing is cut off.
 */
export function QuestionCard({ item, onAnswer }: { item: Q; onAnswer: (answer: string) => Promise<boolean> }) {
  const [sending, setSending] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(false);
  const pending = item.state === 'pending';
  const locked = !pending || !!sending;

  const submit = async (answer: string, key: string) => {
    const text = answer.trim();
    if (!text || locked) return;
    setFailed(false);
    setSending(key);
    const ok = await onAnswer(text);
    setSending(null);
    if (!ok) setFailed(true);
  };

  const openWriting = () => {
    if (locked) return;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setWriting(true);
  };

  const chosenKey = item.state === 'answered' ? item.options.find((o) => o.label === item.answer)?.key ?? (item.answer ? 'other' : null) : null;

  return (
    <View style={[s.card, pending && s.cardPending]}>
      <View style={s.head}>
        <View style={s.badge}>
          <Ionicons name="help" size={14} color="#fff" />
        </View>
        <Text style={s.kicker}>{pending ? 'TRILLION NEEDS YOUR INPUT' : item.state === 'answered' ? 'ANSWERED' : 'NO ANSWER YET'}</Text>
      </View>

      <Text style={s.question}>{item.question}</Text>
      {!!item.context && <Text style={s.context}>{item.context}</Text>}

      {item.options.length > 0 && (
        <View style={s.options}>
          {item.options.map((o) => {
            const chosen = chosenKey === o.key || sending === o.key;
            const dim = !pending && !chosen;
            return (
              <Pressable
                key={o.key}
                disabled={locked}
                onPress={() => submit(o.label, o.key)}
                accessibilityRole="button"
                accessibilityLabel={`Option ${o.key}: ${o.label}`}
                style={({ pressed }) => [s.option, chosen && s.optionChosen, dim && s.dim, pressed && s.pressed]}
              >
                <View style={[s.letter, chosen && s.letterChosen]}>
                  {sending === o.key ? (
                    <ActivityIndicator size="small" color="#fff" style={s.spin} />
                  ) : chosen && !pending ? (
                    <Ionicons name="checkmark" size={15} color="#fff" />
                  ) : (
                    <Text style={[s.letterText, chosen && s.letterTextChosen]}>{o.key}</Text>
                  )}
                </View>
                <View style={s.flex}>
                  <Text style={s.optionLabel}>{o.label}</Text>
                  {!!o.detail && <Text style={s.optionDetail}>{o.detail}</Text>}
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      {item.allowOther && pending && (
        writing || item.options.length === 0 ? (
          <View style={s.writeBox}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Type your answer"
              placeholderTextColor={colors.textFaint}
              multiline
              maxLength={2000}
              editable={!locked}
              autoFocus={writing}
              style={s.input}
            />
            <Pressable
              disabled={locked || !draft.trim()}
              onPress={() => submit(draft, 'other')}
              accessibilityLabel="Send answer"
              style={({ pressed }) => [s.send, (!draft.trim() || locked) && s.sendOff, pressed && s.pressed]}
            >
              {sending === 'other' ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="arrow-up" size={18} color="#fff" />}
            </Pressable>
          </View>
        ) : (
          <Pressable onPress={openWriting} disabled={locked} style={({ pressed }) => [s.option, s.otherRow, pressed && s.pressed]}>
            <View style={s.letter}>
              <Ionicons name="create-outline" size={15} color={colors.text} />
            </View>
            <Text style={[s.optionLabel, s.flex]}>Type your own answer</Text>
          </Pressable>
        )
      )}

      {chosenKey === 'other' && !!item.answer && (
        <View style={[s.option, s.optionChosen]}>
          <View style={[s.letter, s.letterChosen]}>
            <Ionicons name="checkmark" size={15} color="#fff" />
          </View>
          <Text style={[s.optionLabel, s.flex]}>{item.answer}</Text>
        </View>
      )}

      {failed && <Text style={s.error}>Couldn't send that. Tap an option to try again.</Text>}
      <Text style={s.foot}>
        {pending
          ? item.options.length
            ? 'Pick one and TRILLION continues by itself.'
            : 'Answer and TRILLION continues by itself.'
          : item.state === 'answered'
            ? 'Got it, TRILLION carried on with this.'
            : 'This question expired. Reply in the chat to continue.'}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.glassLine,
    borderRadius: radius.card,
    backgroundColor: colors.cardStrong,
    padding: space(2),
    marginVertical: 6,
    marginRight: '4%',
    gap: space(1.25),
    ...cardShadow,
  },
  cardPending: { borderColor: colors.ink },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(1) },
  badge: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  kicker: { ...type.micro, color: colors.textMuted, fontWeight: '700' },
  question: { fontSize: 16, lineHeight: 22, fontWeight: '600', color: colors.text, letterSpacing: -0.2 },
  context: { ...type.caption, color: colors.textMuted, marginTop: -4 },
  options: { gap: space(1) },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    minHeight: 52,
    paddingVertical: space(1.25),
    paddingHorizontal: space(1.5),
    borderRadius: radius.md + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: 'rgba(255,255,255,0.75)',
  },
  optionChosen: { borderColor: colors.ink, backgroundColor: '#fff' },
  otherRow: { borderStyle: 'dashed' },
  dim: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
  letter: { width: 28, height: 28, borderRadius: 14, borderWidth: 1.5, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  letterChosen: { backgroundColor: colors.ink, borderColor: colors.ink },
  letterText: { fontSize: 13, fontWeight: '700', color: colors.text },
  letterTextChosen: { color: '#fff' },
  spin: { transform: [{ scale: 0.7 }] },
  optionLabel: { ...type.secondary, color: colors.text, fontWeight: '500', flexShrink: 1 },
  optionDetail: { ...type.caption, color: colors.textMuted, marginTop: 2 },
  writeBox: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space(1),
    borderRadius: radius.md + 2,
    borderWidth: 1,
    borderColor: colors.ink,
    backgroundColor: '#fff',
    paddingLeft: space(1.5),
    paddingRight: 6,
    paddingVertical: 6,
  },
  input: { flex: 1, ...type.secondary, color: colors.text, minHeight: 40, maxHeight: 140, paddingTop: 10, paddingBottom: 10 },
  send: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  sendOff: { opacity: 0.35 },
  error: { ...type.caption, color: colors.danger },
  foot: { ...type.caption, color: colors.textFaint },
});
