import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  FlatList,
  Image,
  KeyboardAvoidingView,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { GlassBackdrop } from '../src/components/Glass';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Composer } from '../src/components/Composer';
import type { Photo } from '../src/lib/images';
import { MessageView } from '../src/components/MessageView';
import { TopBar } from '../src/components/TopBar';
import { ArtifactCard, ConfirmCard, ErrorCard } from '../src/components/AgentCards';
import { QuestionCard } from '../src/components/QuestionCard';
import { ConfirmSheet } from '../src/components/ConfirmSheet';
import { ConnectCard } from '../src/components/ConnectCard';
import { StatusPill } from '../src/components/StatusPill';
import { ThreadSkeleton } from '../src/components/Skeleton';
import { streamChat } from '../src/lib/chat';
import {
  cancelRun,
  ChatItem,
  mk,
  confirmAction,
  getRun,
  IDLE_STATUS,
  LiveStatus,
  nextStatus,
  PendingConfirmation,
  reattachRun,
  RunRecord,
  streamAgent,
  TERMINAL,
  toHistory,
  sendToRun,
  answerQuestion,
} from '../src/lib/agent';
import { ensureTitle, getConversation, greeting, loadMessages } from '../src/lib/conversations';
import { onOpenConversation } from '../src/lib/nav';
import { onComposerDraft } from '../src/lib/composer';
import { extractReaction, REACTION_EMOJIS } from '../src/lib/reaction';
import { getAgentMode, getDefaultModel, setAgentModePref } from '../src/lib/prefs';
import { userInfo, useSession } from '../src/lib/session';
import { publish } from '../src/lib/sync';
import type { SseClose } from '../src/lib/sse';
import { colors, radius, space, type } from '../src/theme';

type RunState = { id?: string; lastSeq: number; done: boolean; attached: boolean };
type Phase = 'idle' | 'connecting' | 'waking' | 'streaming' | 'polling';

const SUGGESTIONS = [
  'Plan my week around three priorities',
  'Summarize the latest AI news',
  'Draft a polite follow-up email',
  'Explain a concept like I\u2019m new to it',
];

const WAKE_AFTER_MS = 3500; // no first byte by then: the server is probably cold-starting
const STALL_MS = 25_000; // no events for this long: start polling the run as a backup
const POLL_MS = 2000;
const POLL_MAX_MS = 20 * 60_000;

export default function Chat() {
  const params = useLocalSearchParams<{ id?: string; new?: string }>();
  const { session } = useSession();
  const me = userInfo(session?.user);

  const [items, setItems] = useState<ChatItem[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [agentMode, setAgentMode] = useState(true);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [draft, setDraft] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const [live, setLive] = useState<LiveStatus>(IDLE_STATUS);
  const busy = phase !== 'idle';
  // A connection finished while TRILLION was still talking: carry on as soon as it is free.
  const pendingContinue = useRef<string | null>(null);
  /** Like pendingContinue, but its bubble is already on screen (a mid-run message the run missed). */
  const pendingShown = useRef(false);
  /** Photos sent mid-run that the run missed: they go with the next turn. */
  const pendingPhotos = useRef<Photo[] | undefined>();

  const conv = useRef<string | undefined>();
  const model = useRef('auto');
  const stopRef = useRef<(() => void) | undefined>();
  const run = useRef<RunState>({ lastSeq: 0, done: true, attached: false });
  const replayText = useRef('');
  const lastEventAt = useRef(0);
  const wakeTimer = useRef<ReturnType<typeof setTimeout>>();
  const pollTimer = useRef<ReturnType<typeof setTimeout>>();
  const pollStarted = useRef(0);
  const pendingRef = useRef<PendingConfirmation | null>(null);
  /** Id of the question card the run is paused on, if any. */
  const questionRef = useRef<string | null>(null);
  const reattaching = useRef(false);
  const phaseRef = useRef<Phase>('idle');
  const listRef = useRef<FlatList<ChatItem>>(null);
  const firstUserText = useRef<string | null>(null);
  const inputRef = useRef<TextInput>(null);

  // Reply on a summary (or anything else) prefills the composer and focuses it.
  useEffect(
    () =>
      onComposerDraft(({ draft: text, mode }) => {
        setDraft((cur) => (mode === 'replace' || !cur.trim() ? text : cur.startsWith(text) ? cur : `${text}${cur}`));
        setTimeout(() => inputRef.current?.focus(), 60);
      }),
    [],
  );

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    getDefaultModel().then((m) => (model.current = m));
    getAgentMode().then(setAgentMode);
  }, []);

  // ---------- lifecycle helpers ----------

  const stopPolling = () => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = undefined;
  };

  const finish = useCallback(() => {
    run.current.done = true;
    if (wakeTimer.current) clearTimeout(wakeTimer.current);
    stopPolling();
    setPhaseBoth('idle');
    setLive(IDLE_STATUS);
    // Pick up the server-generated title for a new conversation.
    const id = conv.current;
    if (id && firstUserText.current) {
      const first = firstUserText.current;
      firstUserText.current = null;
      ensureTitle(id, first);
    }
    if (id) setTimeout(() => getConversation(id).then((c) => c?.title && conv.current === id && setTitle(c.title)).catch(() => {}), 1500);
  }, []);

  const pushError = (message: string) => setItems((m) => [...m.filter((i) => i.kind !== 'error'), mk({ kind: 'error', message })]);

  const appendText = (text: string) =>
    setItems((m) => {
      const last = m[m.length - 1];
      if (last?.kind === 'assistant') return [...m.slice(0, -1), { ...last, content: last.content + text }];
      return [...m, mk({ kind: 'assistant', content: text })];
    });

  /** Make sure the final run text is shown, even if deltas were missed. */
  const applyFinalText = (text: string) =>
    setItems((m) => {
      const lastUser = m.map((i) => i.kind).lastIndexOf('user');
      let idx = -1;
      for (let k = m.length - 1; k > lastUser; k--) if (m[k].kind === 'assistant') { idx = k; break; }
      if (idx >= 0) {
        const cur = m[idx] as Extract<ChatItem, { kind: 'assistant' }>;
        if (text.length > cur.content.length) return m.map((i, k) => (k === idx ? { ...cur, content: text } : i));
        return m;
      }
      return [...m, mk({ kind: 'assistant', content: text })];
    });

  const applyRunRecord = useCallback(
    (rec: RunRecord) => {
      stopRef.current?.();
      if (rec.result) applyFinalText(rec.result);
      if (rec.status === 'failed') pushError(rec.error || 'The task failed.');
      // Same cleanup as 'done': no persistent plan/tool cards.
      setItems((m) => m.filter((i) => i.kind !== 'plan' && i.kind !== 'tool'));
      setPending(null);
      finish();
    },
    [finish],
  );

  // ---------- agent events ----------

  const handleAgentEvent = useCallback(
    (ev: any) => {
      const r = run.current;
      lastEventAt.current = Date.now();
      if (phaseRef.current === 'connecting' || phaseRef.current === 'waking') setPhaseBoth('streaming');
      if (typeof ev.seq === 'number') r.lastSeq = Math.max(r.lastSeq, ev.seq);
      else if (r.attached && ev.type !== 'meta') {
        // Replay of a finished run from the DB: only take its final text and status.
        if (ev.type === 'delta') replayText.current += ev.text ?? '';
        if (ev.type !== 'done' && ev.type !== 'error' && ev.type !== 'connect_request') return;
      }
      setLive((p) => nextStatus(p, ev));
      switch (ev.type) {
        case 'meta':
          if (ev.conversationId) conv.current = ev.conversationId;
          if (ev.runId) r.id = ev.runId;
          break;
        case 'plan':
          // Deliberately NOT added to the thread: steps are a live status only.
          // The StatusPill (via nextStatus above) shows the current step as a single
          // brief bar; the full step list stays on the server in agent_steps.
          break;
        case 'step_status':
          // Same: step progress only drives the StatusPill, never a thread card.
          break;
        case 'delta':
          if (!ev.depth && ev.text) appendText(ev.text);
          break;
        case 'reaction':
          if (typeof ev.emoji === 'string' && REACTION_EMOJIS.includes(ev.emoji))
            setItems((m) => {
              const at = m.map((i) => i.kind).lastIndexOf('user');
              return at < 0 ? m : m.map((i, k) => (k === at ? { ...(i as Extract<ChatItem, { kind: 'user' }>), reaction: ev.emoji, reactionLive: true } : i));
            });
          break;
        case 'tool_call':
          // Deliberately NOT added to the thread: tool activity only drives the
          // StatusPill as a single brief bar (see 'plan' above).
          break;
        case 'tool_result':
          // No persistent tool card anymore; nothing to update.
          break;
        case 'artifact':
          setItems((m) => [...m, mk({ kind: 'artifact', name: ev.name, url: ev.url, mime: ev.mime, size: ev.size ?? 0, liveUrl: ev.liveUrl, deployStatus: ev.deployStatus, prompt: ev.prompt, seed: ev.seed, width: ev.width, height: ev.height })]);
          break;
        case 'pending_confirmation':
          setItems((m) =>
            m.some((i) => i.kind === 'confirm' && i.id === ev.id)
              ? m
              : [...m, mk({ kind: 'confirm', id: ev.id, tool: ev.tool, summary: ev.summary, args: ev.args ?? {}, state: 'pending' })],
          );
          if (r.id) setPending({ runId: r.id, id: ev.id, tool: ev.tool, summary: ev.summary, args: ev.args ?? {} });
          break;
        case 'confirmation_resolved':
          setItems((m) => m.map((i) => (i.kind === 'confirm' && i.id === ev.id ? { ...i, state: ev.approved ? 'approved' : 'declined' } : i)));
          setPending((p) => (p?.id === ev.id ? null : p));
          break;
        case 'question':
          setItems((m) =>
            m.some((i) => i.kind === 'question' && i.id === ev.id)
              ? m
              : [
                  ...m,
                  mk({
                    kind: 'question',
                    id: String(ev.id),
                    question: String(ev.question ?? ''),
                    context: ev.context || undefined,
                    options: Array.isArray(ev.options) ? ev.options : [],
                    allowOther: ev.allowOther !== false,
                    state: 'pending',
                  }),
                ],
          );
          questionRef.current = String(ev.id);
          break;
        case 'question_answered':
          setItems((m) =>
            m.map((i) =>
              i.kind === 'question' && i.id === ev.id
                ? { ...i, state: ev.answer ? 'answered' : 'expired', answer: ev.answer || undefined, via: i.via ?? 'chat' }
                : i,
            ),
          );
          if (questionRef.current === ev.id) questionRef.current = null;
          break;
        case 'connect_request':
          setItems((m) => {
            const item = {
              kind: 'connect' as const,
              id: String(ev.id),
              provider: ev.provider,
              label: ev.label ?? ev.provider,
              reason: ev.reason ?? '',
              howTo: Array.isArray(ev.howTo) ? ev.howTo : [],
              tokenUrl: ev.tokenUrl ?? '',
              connected: !!ev.connected,
              accountLabel: ev.accountLabel ?? null,
            };
            const at = m.findIndex((i) => i.kind === 'connect' && i.id === item.id);
            return at >= 0 ? m.map((i, k) => (k === at ? { ...i, ...item } : i)) : [...m, mk(item)];
          });
          break;
        case 'state_changed':
          if (ev.scope) publish(ev.scope);
          break;
        case 'error':
          pushError((ev.message || 'Something went wrong.') + (ev.details ? `\n${ev.details}` : ''));
          break;
        case 'done':
          if (replayText.current) {
            applyFinalText(replayText.current);
            replayText.current = '';
          }
          // Drop any leftover plan/tool cards (e.g. from a re-attached run): steps
          // live in the StatusPill while running and on the server afterwards.
          setItems((m) =>
            m
              .filter((i) => i.kind !== 'plan' && i.kind !== 'tool')
              .map((i) => (i.kind === 'question' && i.state === 'pending' ? { ...i, state: 'expired' as const } : i)),
          );
          questionRef.current = null;
          setPending(null);
          finish();
          break;
      }
    },
    [finish],
  );

  // ---------- polling fallback ----------

  const startPolling = useCallback(() => {
    const r = run.current;
    if (pollTimer.current || r.done || !r.id) return;
    pollStarted.current = Date.now();
    const tick = async () => {
      const cur = run.current;
      if (cur.done || !cur.id) return stopPolling();
      try {
        const rec = await getRun(cur.id);
        if (run.current.done) return stopPolling();
        if (TERMINAL.includes(rec.status)) return applyRunRecord(rec);
        if (rec.status === 'waiting_approval' && !pendingRef.current && !questionRef.current && !reattaching.current) {
          // Need the confirmation details: re-attach to the live stream.
          reattaching.current = true;
          stopRef.current?.();
          cur.attached = true;
          stopRef.current = reattachRun(cur.id, cur.lastSeq, {
            onEvent: handleAgentEvent,
            onClose: () => {
              reattaching.current = false;
            },
          });
        }
      } catch {
        // Network hiccup: keep polling.
      }
      if (Date.now() - pollStarted.current > POLL_MAX_MS) {
        stopRef.current?.();
        pushError('This is taking longer than expected. It may still finish in the background.');
        return finish();
      }
      pollTimer.current = setTimeout(tick, POLL_MS);
    };
    pollTimer.current = setTimeout(tick, 0);
  }, [applyRunRecord, finish, handleAgentEvent]);

  const onAgentClose = useCallback(
    (info: SseClose) => {
      const r = run.current;
      if (r.done) return;
      if (r.id) {
        // Stream ended without 'done': the run may still be going (or finished). Poll for its result.
        setPhaseBoth('polling');
        startPolling();
        return;
      }
      pushError(info.message || 'Could not reach TRILLION.');
      finish();
    },
    [finish, startPolling],
  );

  // Watchdog: never stay stuck if the stream silently stalls.
  useEffect(() => {
    if (!busy || !agentMode) return;
    const t = setInterval(() => {
      const r = run.current;
      if (!r.done && r.id && Date.now() - lastEventAt.current > STALL_MS) startPolling();
    }, 5000);
    return () => clearInterval(t);
  }, [busy, agentMode, startPolling]);

  /** Coming back to the app mid-run: replay what we missed and keep streaming. */
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const r = run.current;
      if (state !== 'active' || r.done || !r.id) return;
      stopRef.current?.();
      r.attached = true;
      lastEventAt.current = Date.now();
      stopRef.current = reattachRun(r.id, r.lastSeq, { onEvent: handleAgentEvent, onClose: onAgentClose });
    });
    return () => sub.remove();
  }, [handleAgentEvent, onAgentClose]);

  // ---------- sending ----------

  const start = (history: ReturnType<typeof toHistory>, photos?: Photo[]) => {
    setPhaseBoth('connecting');
    setLive(IDLE_STATUS);
    lastEventAt.current = Date.now();
    if (wakeTimer.current) clearTimeout(wakeTimer.current);
    wakeTimer.current = setTimeout(() => {
      if (phaseRef.current === 'connecting') setPhaseBoth('waking');
    }, WAKE_AFTER_MS);
    const onOpen = () => {
      if (wakeTimer.current) clearTimeout(wakeTimer.current);
      if (phaseRef.current === 'connecting' || phaseRef.current === 'waking') setPhaseBoth('streaming');
    };

    // Photos need the agent route (vision models), even with agent mode off.
    if (agentMode || photos?.length) {
      run.current = { lastSeq: 0, done: false, attached: false };
      replayText.current = '';
      stopRef.current = streamAgent(history, { conversationId: conv.current, model: model.current, photos }, {
        onEvent: handleAgentEvent,
        onOpen,
        onClose: onAgentClose,
      });
      return;
    }

    run.current = { lastSeq: 0, done: false, attached: false };
    let gotDone = false;
    stopRef.current = streamChat(history, { conversationId: conv.current, model: model.current }, {
      onOpen,
      onEvent: (ev) => {
        lastEventAt.current = Date.now();
        if (phaseRef.current !== 'streaming') setPhaseBoth('streaming');
        setLive((p) => nextStatus(p, ev));
        if (ev.type === 'meta' && ev.conversationId) conv.current = ev.conversationId;
        if (ev.type === 'delta' && ev.text) appendText(ev.text);
        if (ev.type === 'error') {
          gotDone = true;
          pushError((ev.message || 'Something went wrong.') + (ev.details ? `\n${ev.details}` : ''));
          finish();
        }
        if (ev.type === 'done') {
          gotDone = true;
          finish();
        }
      },
      onClose: (info) => {
        if (gotDone || run.current.done) return;
        pushError(info.reason === 'error' ? info.message || 'Connection lost.' : 'The reply was cut off.');
        finish();
      },
    });
  };

  useEffect(() => {
    if (busy || !pendingContinue.current) return;
    const t = pendingContinue.current;
    pendingContinue.current = null;
    const ps = pendingPhotos.current;
    pendingPhotos.current = undefined;
    if (pendingShown.current) {
      pendingShown.current = false;
      start(toHistory(items), ps);
    } else send(t, ps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const send = (text: string, photos?: Photo[]) => {
    if (busy) {
      // Typed (or a photo sent) while TRILLION is working: it joins the running task instead of waiting.
      const t = text.trim();
      const ps = photos?.length ? photos : undefined;
      if (!t && !ps) return;
      setItems((prev) => [...prev, mk({ kind: 'user', content: t, ...(ps ? { photos: ps.map((p) => p.uri) } : {}) })]);
      // A plain "stop" stops right away (there is no stop button any more).
      if (!ps && /^(stop|cancel|abort|stop it|wait stop|hold on)[.!]*$/i.test(t)) {
        stop();
        return;
      }
      const missed = () => {
        pendingContinue.current = t || '📷';
        pendingPhotos.current = ps;
        pendingShown.current = true;
      };
      const id = run.current.id;
      if (!id) {
        missed();
        return;
      }
      // The run finished just before it arrived: start a new turn with it as soon as we're idle.
      void sendToRun(id, t, ps).then((ok) => {
        if (!ok) missed();
      });
      return;
    }
    const user = mk({ kind: 'user', content: text, ...(photos?.length ? { photos: photos.map((p) => p.uri) } : {}) });
    const next: ChatItem[] = [...items.filter((i) => i.kind !== 'error'), user];
    setItems(next);
    if (!items.some((i) => i.kind === 'user')) firstUserText.current = text || 'Photo';
    start(toHistory(next), photos);
  };

  const retry = () => {
    if (busy) return;
    const lastUser = items.map((i) => i.kind).lastIndexOf('user');
    if (lastUser < 0) return;
    const next = items.slice(0, lastUser + 1);
    setItems(next);
    start(toHistory(next));
  };

  const stop = () => {
    const r = run.current;
    if (agentMode && r.id && !r.done) cancelRun(r.id).catch(() => undefined);
    stopRef.current?.();
    setPending(null);
    finish();
  };

  const decide = async (approve: boolean) => {
    if (!pending) return;
    try {
      await confirmAction(pending.runId, pending.id, approve);
    } catch (err) {
      Alert.alert('Not sent', (err as Error).message);
    }
    setPending(null);
  };

  const toggleAgent = () =>
    setAgentMode((v) => {
      setAgentModePref(!v).catch(() => {});
      return !v;
    });

  // ---------- conversation switching ----------

  const reset = useCallback(() => {
    stopRef.current?.();
    stopPolling();
    if (wakeTimer.current) clearTimeout(wakeTimer.current);
    run.current = { lastSeq: 0, done: true, attached: false };
    conv.current = undefined;
    setItems([]);
    setTitle(null);
    setPending(null);
    setLoadingThread(false);
    setLive(IDLE_STATUS);
    setPhaseBoth('idle');
  }, []);

  const openThread = useCallback(
    (id: string | null) => {
      if (!id) return reset();
      if (id === conv.current) return;
      reset();
      conv.current = id;
      setLoadingThread(true);
      Promise.all([loadMessages(id), getConversation(id)])
        .then(([msgs, c]) => {
          if (conv.current !== id) return;
          setItems(msgs);
          setTitle(c?.title ?? null);
        })
        .catch((e) => conv.current === id && pushError(`Could not load this conversation. ${(e as Error).message}`))
        .finally(() => conv.current === id && setLoadingThread(false));
    },
    [reset],
  );

  // Opened via route params (deep link / replace) ...
  useEffect(() => {
    if (params.new) reset();
    else if (params.id && params.id !== conv.current) openThread(params.id);
  }, [params.id, params.new, reset, openThread]);

  // ... or from Home while this screen stays mounted.
  useEffect(() => onOpenConversation(openThread), [openThread]);

  useEffect(() => () => {
    stopRef.current?.();
    stopPolling();
    if (wakeTimer.current) clearTimeout(wakeTimer.current);
  }, []);

  // ---------- rendering ----------

  const lastUserIdx = useMemo(() => items.map((i) => i.kind).lastIndexOf('user'), [items]);
  // The pill shows what the agent is doing; it steps aside while reply text is actively streaming.
  const showStatus = busy && (!live.streamingText || phase === 'polling');
  const statusText = phase === 'waking' ? 'Waking up TRILLION' : phase === 'polling' ? 'Still working' : pending ? 'Waiting for your approval' : items.some((i) => i.kind === 'question' && i.state === 'pending') ? 'Waiting for your answer' : live.text;

  /** Logo mark only on the first assistant text after each user message. */
  const markKeys = useMemo(() => {
    const set = new Set<string>();
    let seen = false;
    items.forEach((i) => {
      if (i.kind === 'user') seen = false;
      else if (i.kind === 'assistant' && i.content && !seen) {
        seen = true;
        if (i.key) set.add(i.key);
      }
    });
    return set;
  }, [items]);

  /** Tapbacks: the first reaction marker in the replies after each user message belongs to that message. */
  const reactions = useMemo(() => {
    const map = new Map<string, string>();
    let user: string | undefined;
    items.forEach((i) => {
      if (i.kind === 'user') user = i.key;
      else if (i.kind === 'assistant' && user && !map.has(user)) {
        const e = extractReaction(i.content).emoji;
        if (e) map.set(user, e);
      }
    });
    return map;
  }, [items]);

  const reversed = useMemo(() => [...items].reverse(), [items]);

  const render = ({ item }: { item: ChatItem }) => {
    switch (item.kind) {
      case 'user':
        return (
          <MessageView
            m={{ role: 'user', content: item.content }}
            photos={item.photos}
            reaction={item.reaction ?? (item.key ? reactions.get(item.key) : undefined)}
            reactionLive={item.reactionLive}
          />
        );
      case 'assistant':
        if (!extractReaction(item.content).text.trim()) return null;
        return <MessageView m={{ role: 'assistant', content: item.content }} showMark={!!item.key && markKeys.has(item.key)} />;
      case 'plan':
      case 'tool':
        // Plan/tool cards are no longer added to the thread (StatusPill only);
        // any stale ones are filtered out on 'done'. Render nothing for them.
        return null;
      case 'artifact':
        return <ArtifactCard item={item} />;
      case 'confirm':
        return (
          <ConfirmCard
            item={item}
            onReview={() => run.current.id && setPending({ runId: run.current.id, id: item.id, tool: item.tool, summary: item.summary, args: item.args })}
          />
        );
      case 'connect':
        // Connecting from the card continues the task by itself: no need to type "done".
        return (
          <ConnectCard
            item={item}
            onConnected={(label) => {
              const t = `Connected ${label}. Continue.`;
              if (busy) pendingContinue.current = t;
              else send(t);
            }}
          />
        );
      case 'question':
        return (
          <QuestionCard
            item={item}
            onAnswer={async (answer) => {
              const runId = run.current.id;
              if (!runId) return false;
              const ok = await answerQuestion(runId, item.id, answer);
              if (ok) {
                setItems((m) => m.map((i) => (i.kind === 'question' && i.id === item.id ? { ...i, state: 'answered', answer, via: 'card' } : i)));
                if (questionRef.current === item.id) questionRef.current = null;
              }
              return ok;
            }}
          />
        );
      case 'error':
        return <ErrorCard message={item.message} onRetry={!busy && lastUserIdx >= 0 ? retry : undefined} />;
    }
  };

  // Inverted list: offset 0 is the newest message, so "scrolled" means away from the bottom.
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const atTop = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 4;
    const next = !atTop && contentSize.height > layoutMeasurement.height;
    if (next !== scrolled) setScrolled(next);
  };

  return (
    <GlassBackdrop>

    <SafeAreaView style={s.safe} edges={['top', 'bottom']}>
      <TopBar active="chat" scrolled={scrolled} />
      {!!title && items.length > 0 && (
        <View style={s.threadHead}>
          <Text style={s.threadTitle} numberOfLines={1}>{title}</Text>
          <Pressable onPress={() => openThread(null)} hitSlop={8} style={({ pressed }) => [s.newBtn, pressed && { opacity: 0.6 }]} accessibilityLabel="New chat">
            <Ionicons name="create-outline" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      )}
      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {loadingThread ? (
          <View style={s.flex}><ThreadSkeleton /></View>
        ) : items.length === 0 ? (
          <ScrollView contentContainerStyle={s.empty} keyboardShouldPersistTaps="handled">
            <Image source={require('../assets/logo-mark.png')} style={s.mark} />
            <Text style={s.hello}>
              {greeting()}
              {me.firstName ? `, ${me.firstName}` : ''}
            </Text>
            <Text style={s.sub}>{agentMode ? 'Give me a task. I plan it, use tools, and ask before anything risky.' : 'What would you like to work on?'}</Text>
            <View style={s.chips}>
              {SUGGESTIONS.map((t) => (
                <Pressable key={t} onPress={() => send(t)} style={({ pressed }) => [s.chip, pressed && s.chipPressed]}>
                  <Text style={s.chipText} numberOfLines={1}>{t}</Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>
        ) : (
          <FlatList
            ref={listRef}
            inverted
            style={s.flex}
            contentContainerStyle={s.list}
            data={reversed}
            keyExtractor={(item, i) => item.key ?? `i${items.length - 1 - i}`}
            renderItem={render}
            onScroll={onScroll}
            scrollEventThrottle={64}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            removeClippedSubviews={false}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
            ListHeaderComponent={showStatus ? <StatusPill text={statusText} /> : null}
          />
        )}
        <Composer
          busy={busy}
          onSend={send}
          onStop={stop}
          agentMode={agentMode}
          onToggleAgent={toggleAgent}
          value={draft}
          onChangeValue={setDraft}
          inputRef={inputRef}
        />
      </KeyboardAvoidingView>
      <ConfirmSheet pending={pending} onDecide={decide} />
    </SafeAreaView>
    </GlassBackdrop>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: 'transparent' },
  flex: { flex: 1 },
  list: { paddingHorizontal: space(2), paddingTop: space(1.5), paddingBottom: space(2) },
  empty: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: space(3), paddingBottom: space(4) },
  mark: { width: 48, height: 48, borderRadius: 14, marginBottom: space(2.5) },
  hello: { ...type.greeting, color: colors.text },
  sub: { ...type.body, color: colors.textMuted, marginTop: space(1), fontWeight: '500' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space(1), marginTop: space(3) },
  chip: { borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.glassLine, borderRadius: 999, paddingHorizontal: space(1.75), paddingVertical: space(1.1), backgroundColor: 'rgba(255,255,255,0.55)', maxWidth: '100%' },
  chipPressed: { backgroundColor: 'rgba(255,255,255,0.85)' },
  chipText: { ...type.caption, fontSize: 14, color: colors.text, fontWeight: '500' },
  threadHead: { flexDirection: 'row', alignItems: 'center', paddingLeft: space(2.5), paddingRight: space(1.5), paddingVertical: 4 },
  threadTitle: { flex: 1, ...type.caption, color: colors.textMuted, fontWeight: '500' },
  newBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
});
