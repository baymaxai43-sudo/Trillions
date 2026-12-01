import { z } from 'zod';

export const Role = z.enum(['user', 'assistant', 'system', 'tool']);
export type Role = z.infer<typeof Role>;

export const ChatMessage = z.object({
  role: Role,
  content: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatRequest = z.object({
  conversationId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  messages: z.array(ChatMessage).min(1),
  model: z.string().default('auto'),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

export const TaskStatus = z.enum([
  'queued',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export type StreamEvent =
  | { type: 'meta'; conversationId: string; model: string; provider: string }
  | { type: 'delta'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'error'; message: string; details?: string }
  | { type: 'done' };

// ---- Agent harness ------------------------------------------------------------

export const AgentRequest = z.object({
  conversationId: z.string().uuid().optional(),
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(40_000) }))
    .min(1)
    .max(60),
  model: z.string().default('auto'),
  maxSteps: z.number().int().min(1).max(25).optional(),
  /** Photos attached to the last user message: base64 (no data: prefix), about 5 MB each at most. */
  images: z
    .array(z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic']), data: z.string().min(16).max(7_000_000) }))
    .max(4)
    .optional(),
});
export type AgentRequest = z.infer<typeof AgentRequest>;

/** A message typed (and/or photos attached) while a run is still working. */
export const AgentSteer = z
  .object({
    text: z.string().max(8000).optional(),
    images: z
      .array(z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic']), data: z.string().min(16).max(7_000_000) }))
      .max(4)
      .optional(),
  })
  .refine((b) => !!b.text?.trim() || !!b.images?.length, { message: 'Send text or a photo' });
export type AgentSteer = z.infer<typeof AgentSteer>;

export const AgentConfirm = z.object({
  runId: z.string().uuid(),
  confirmationId: z.string().min(1),
  approve: z.boolean(),
});
export type AgentConfirm = z.infer<typeof AgentConfirm>;

export const AgentAnswer = z.object({
  questionId: z.string().min(1),
  answer: z.string().trim().min(1).max(2000),
});
export type AgentAnswer = z.infer<typeof AgentAnswer>;

export type PlanStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export interface PlanStep {
  title: string;
  status: PlanStepStatus;
}

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';

/** Providers a user can connect by pasting an access token. */
export const ConnectorIdSchema = z.enum(['github', 'vercel', 'render', 'supabase', 'netlify']);
export type ConnectorId = z.infer<typeof ConnectorIdSchema>;

/** Settings areas the agent can change; the app reloads the matching screen. */
export type SyncScope = 'schedules' | 'memories' | 'connections';

/** Events streamed over SSE by POST /v1/agent/stream and GET /v1/agent/runs/:id/stream. */
export type AgentEvent = { seq?: number; depth?: number } & (
  | { type: 'meta'; runId: string; conversationId: string; model: string; provider: string }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'step_status'; index: number; status: PlanStepStatus }
  | { type: 'delta'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string }
  | { type: 'pending_confirmation'; id: string; tool: string; args: Record<string, unknown>; summary: string }
  | { type: 'confirmation_resolved'; id: string; approved: boolean }
  /** The agent paused to ask the user something: choices A-D (optional) plus a free answer. */
  | { type: 'question'; id: string; question: string; context?: string; options: { key: string; label: string; detail?: string }[]; allowOther: boolean; answer?: string }
  | { type: 'question_answered'; id: string; answer: string }
  | { type: 'artifact'; name: string; url: string; mime: string; size: number; path: string; liveUrl?: string; deployStatus?: 'live' | 'deploying'; prompt?: string; seed?: number; width?: number; height?: number }
  /** Ask the user to paste a token into a secure card (never into the chat). Carries no secrets. */
  | {
      type: 'connect_request';
      id: string;
      provider: ConnectorId;
      label: string;
      reason: string;
      howTo: string[];
      tokenUrl: string;
      connected?: boolean;
      accountLabel?: string | null;
    }
  /** Something the Settings screens show changed (schedules, memories, connections). */
  | { type: 'state_changed'; scope: SyncScope }
  /**
   * Run state changes carry `status`; live progress lines ("Reading src/app.ts") carry `text`.
   * Progress lines are ephemeral (buffered for reattach, never written to agent_steps).
   */
  | { type: 'status'; status?: RunStatus; text?: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  /** The agent reacted to the user's latest message with a tapback emoji (also persisted as a marker in the reply). */
  | { type: 'reaction'; emoji: string }
  | { type: 'error'; message: string; details?: string }
  | { type: 'done'; status: RunStatus }
);

/** Tapback emojis the agent may react with. */
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '🔥', '🎉', '👀', '🙏', '✅'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

/** Hidden marker saved in the assistant reply so the reaction survives reloads: <!--trillion-react:👍--> */
export const reactionMarker = (emoji: string) => `<!--trillion-react:${emoji}-->`;
const REACTION_RE = /<!--trillion-react:([^>]{1,16}?)-->[ \t]*(\r?\n)?/g;

/** Removes reaction markers (for model history). */
export const stripReactionMarkers = (text: string) => text.replace(REACTION_RE, '');

/** First reaction emoji in a reply, if any. */
export function readReaction(text: string): string | null {
  REACTION_RE.lastIndex = 0;
  const m = REACTION_RE.exec(text);
  REACTION_RE.lastIndex = 0;
  return m ? m[1] : null;
}
