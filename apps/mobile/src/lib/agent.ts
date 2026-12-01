import { apiFetch } from './api';
import type { Msg } from './chat';
import type { ProviderId } from './connectors';
import { openSse, SseHandlers } from './sse';

export type PlanStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export type PlanStep = { title: string; status: PlanStatus };

/** Everything the chat list can show. `key` is a stable id for list rendering. */
export type ChatItem = { key?: string } & (
  | { kind: 'user'; content: string; reaction?: string; reactionLive?: boolean; photos?: string[] }
  | { kind: 'assistant'; content: string }
  | { kind: 'plan'; steps: PlanStep[] }
  | { kind: 'tool'; id: string; name: string; args: Record<string, unknown>; status: 'running' | 'ok' | 'error'; summary?: string; depth: number }
  | { kind: 'artifact'; name: string; url: string; mime: string; size: number; liveUrl?: string; deployStatus?: 'live' | 'deploying'; prompt?: string; seed?: number; width?: number; height?: number }
  | { kind: 'confirm'; id: string; tool: string; summary: string; args: Record<string, unknown>; state: 'pending' | 'approved' | 'declined' }
  | {
      kind: 'connect';
      id: string;
      provider: ProviderId;
      label: string;
      reason: string;
      howTo: string[];
      tokenUrl: string;
      connected: boolean;
      accountLabel: string | null;
    }
  | {
      kind: 'question';
      id: string;
      question: string;
      context?: string;
      options: { key: string; label: string; detail?: string }[];
      allowOther: boolean;
      state: 'pending' | 'answered' | 'expired';
      answer?: string;
      /** card = picked on the card (no chat bubble); chat = typed in the composer (has its own bubble). */
      via?: 'card' | 'chat';
    }
  | { kind: 'error'; message: string }
);

let counter = 0;
export const uid = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
/** Gives an item a stable key (used for FlatList keys). */
export const mk = <T extends ChatItem>(item: T): T => (item.key ? item : { ...item, key: uid() });

export type PendingConfirmation = { runId: string; id: string; tool: string; summary: string; args: Record<string, unknown> };

const photoNote = (n: number) => `📷 ${n} photo${n === 1 ? '' : 's'} attached`;

/** A question card as the plain text the model sees in later turns. */
const questionText = (q: Extract<ChatItem, { kind: 'question' }>) =>
  [q.question, ...q.options.map((o) => `${o.key}. ${o.label}`)].join('\n');

export const toHistory = (all: ChatItem[]): Msg[] => {
  // Answered question cards become "assistant asked / user answered" so the context carries over.
  const items: ChatItem[] = all.flatMap((i): ChatItem[] => {
    if (i.kind !== 'question') return [i];
    const asked: ChatItem = { kind: 'assistant', content: questionText(i) };
    return i.state === 'answered' && i.via !== 'chat' && i.answer ? [asked, { kind: 'user', content: i.answer }] : [asked];
  });
  const kept = items.filter(
    (i): i is Extract<ChatItem, { kind: 'user' | 'assistant' }> =>
      (i.kind === 'user' || i.kind === 'assistant') && (!!i.content || (i.kind === 'user' && !!i.photos?.length)),
  );
  return kept.map((i, idx) => {
    let content = i.content;
    // Earlier photos are gone by now: note them. The newest message's photos travel separately.
    const n = i.kind === 'user' ? (i.photos?.length ?? 0) : 0;
    if (n && idx < kept.length - 1 && !content.includes('📷')) content = content ? `${content}\n\n${photoNote(n)}` : photoNote(n);
    if (!content) content = n ? 'What is in this photo?' : content;
    // The API caps each message at 40k chars; a reply with a big summary card could exceed it.
    return { role: i.kind, content: content.length > 40_000 ? `${content.slice(0, 39_900)}\n…(truncated)` : content };
  });
};

/** What the status pill shows while a run is busy. */
export type LiveStatus = { text: string | null; streamingText: boolean };
export const IDLE_STATUS: LiveStatus = { text: null, streamingText: false };

/**
 * Folds one agent event into the live status: the latest progress line ("Reading src/app.ts"),
 * and whether reply text is streaming right now (the pill hides then, and comes back on the next step).
 */
export function nextStatus(prev: LiveStatus, ev: { type?: string; text?: unknown; depth?: number }): LiveStatus {
  switch (ev.type) {
    case 'status':
      return typeof ev.text === 'string' && ev.text ? { text: ev.text, streamingText: false } : prev;
    case 'delta':
      return !ev.depth && typeof ev.text === 'string' && ev.text.trim() ? (prev.streamingText ? prev : { ...prev, streamingText: true }) : prev;
    case 'tool_call':
    case 'plan':
    case 'pending_confirmation':
    case 'question':
      return prev.streamingText ? { ...prev, streamingText: false } : prev;
    default:
      return prev;
  }
}

/** Starts an agent run and streams its events. The run keeps going server-side if this detaches. */
export function streamAgent(
  messages: Msg[],
  opts: { conversationId?: string; model?: string; photos?: { mime: string; data: string }[] },
  handlers: SseHandlers,
) {
  return openSse(
    'POST',
    '/v1/agent/stream',
    {
      messages: messages.slice(-40),
      conversationId: opts.conversationId,
      model: opts.model ?? 'auto',
      ...(opts.photos?.length ? { images: opts.photos.map((p) => ({ mime: p.mime, data: p.data })) } : {}),
    },
    handlers,
  );
}

/** Re-attaches to a run and replays events after `afterSeq`. */
export function reattachRun(runId: string, afterSeq: number, handlers: SseHandlers) {
  return openSse('GET', `/v1/agent/runs/${runId}/stream?after=${afterSeq}`, undefined, handlers, { retries: 1, firstByteTimeoutMs: 75_000 });
}

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';
export type RunRecord = { id: string; status: RunStatus; result: string | null; error: string | null; conversation_id: string | null };
export const TERMINAL: RunStatus[] = ['completed', 'failed', 'cancelled'];

export const getRun = (runId: string) => apiFetch<RunRecord>(`/v1/agent/runs/${runId}`);

export const confirmAction = (runId: string, confirmationId: string, approve: boolean) =>
  apiFetch('/v1/agent/confirm', { method: 'POST', body: { runId, confirmationId, approve } });

/** Answer a question card; the paused run continues with it. */
export const answerQuestion = (runId: string, questionId: string, answer: string) =>
  apiFetch<{ ok: boolean }>(`/v1/agent/runs/${runId}/answer`, { method: 'POST', body: { questionId, answer }, timeoutMs: 15_000 })
    .then((r) => !!r?.ok)
    .catch(() => false);

export const cancelRun = (runId: string) => apiFetch(`/v1/agent/runs/${runId}/cancel`, { method: 'POST' });
/** Hand a message to a run that is still working. False when the run already ended. */
export const sendToRun = (runId: string, text: string, photos?: { mime: string; data: string }[]) =>
  apiFetch<{ ok: boolean }>(`/v1/agent/runs/${runId}/message`, {
    method: 'POST',
    body: photos?.length ? { text, images: photos.map((p) => ({ mime: p.mime, data: p.data })) } : { text },
    timeoutMs: photos?.length ? 60_000 : 15_000,
  })
    .then((r) => !!r?.ok)
    .catch(() => false);

export const TOOL_LABELS: Record<string, string> = {
  get_time: 'Checking the time',
  remember: 'Saving to memory',
  recall: 'Searching memory',
  forget: 'Deleting a memory',
  fetch_url: 'Reading a page',
  web_search: 'Searching the web',
  create_file: 'Creating a file',
  spawn_subtask: 'Running a subtask',
  schedule_task: 'Scheduling a task',
  list_scheduled_tasks: 'Listing scheduled tasks',
  cancel_scheduled_task: 'Cancelling a scheduled task',
  run_code: 'Running code',
  request_connection: 'Requesting a connection',
  github_list_repos: 'Listing GitHub repos',
  github_get_repo: 'Reading repo details',
  github_list_tree: 'Mapping the repo',
  github_get_file: 'Reading from GitHub',
  github_search_code: 'Searching code',
  github_list_branches: 'Listing branches',
  github_create_branch: 'Creating a branch',
  github_create_or_update_file: 'Committing to GitHub',
  github_commit_files: 'Committing files',
  github_create_issue: 'Opening a GitHub issue',
  github_list_issues: 'Listing issues',
  github_list_pull_requests: 'Listing pull requests',
  github_get_pull_request: 'Reviewing a pull request',
  github_create_pull_request: 'Opening a pull request',
  github_comment: 'Commenting on GitHub',
  github_merge_pull_request: 'Merging a pull request',
  github_list_workflow_runs: 'Checking CI runs',
  github_get_run_logs: 'Reading CI logs',
  vercel_list_projects: 'Listing Vercel projects',
  vercel_list_deployments: 'Listing Vercel deployments',
  vercel_get_deployment_logs: 'Reading Vercel build logs',
  vercel_list_env_names: 'Listing Vercel env names',
  vercel_trigger_deploy: 'Deploying on Vercel',
  render_list_services: 'Listing Render services',
  render_list_deploys: 'Listing Render deploys',
  render_trigger_deploy: 'Deploying on Render',
  render_restart_service: 'Restarting a Render service',
  render_get_logs: 'Reading Render logs',
  supabase_list_projects: 'Listing Supabase projects',
  supabase_query: 'Querying Supabase (read-only)',
  supabase_execute_sql: 'Running SQL on Supabase',
  supabase_list_functions: 'Listing edge functions',
  netlify_list_sites: 'Listing Netlify sites',
  netlify_list_deploys: 'Listing Netlify deploys',
  netlify_trigger_build: 'Building on Netlify',
};

export const toolLabel = (name: string) => TOOL_LABELS[name] ?? name.replace(/_/g, ' ');

/** A short, human hint of the args (e.g. the URL or query). */
export function argHint(args: Record<string, unknown>): string {
  const repo = args.owner && args.repo ? `${args.owner}/${args.repo}` : args.repo;
  const v =
    args.url ?? args.query ?? args.path ?? args.filename ?? args.goal ?? args.to ?? (args.number ? `${repo} #${args.number}` : repo) ??
    args.serviceId ?? args.projectId ?? args.deploymentId ?? args.project_ref ?? args.site_id ?? args.provider ?? args.fact;
  return v ? String(v).slice(0, 80) : '';
}
