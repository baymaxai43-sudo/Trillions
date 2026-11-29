import type { ChatMessage } from '@trillion/shared';

export type Capability = 'chat' | 'stream' | 'tools' | 'json' | 'vision' | 'long_context';
export type ProviderId = 'gemini' | 'groq' | 'openrouter';

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  label: string;
  capabilities: Capability[];
  contextTokens: number;
  tier: 'fast' | 'balanced' | 'smart';
  enabled: boolean;
}

export interface GenerateInput {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type StreamChunk =
  | { type: 'delta'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number };

export interface ProviderAdapter {
  id: ProviderId;
  stream(input: GenerateInput, apiKey: string): AsyncGenerator<StreamChunk>;
  /** OpenAI-style tool calling with streaming. Optional: adapters without it are skipped for agent runs. */
  streamTools?(input: ToolGenerateInput, apiKey: string): AsyncGenerator<ToolStreamChunk>;
}

// ---- Tool calling (OpenAI chat-completions dialect) -------------------------

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON string as produced by the model; parse defensively. */
  arguments: string;
  /** Provider-specific opaque data to send back unchanged (e.g. Gemini 3 thought signatures). */
  extra?: Record<string, unknown>;
}

/** OpenAI-style content parts; images are data: URLs (base64), read only by vision models. */
export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/** Plain text of a message's content (image parts dropped). */
export const textOf = (c: string | ContentPart[] | null | undefined): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (p.type === 'text' ? p.text : '')).join('\n') : '';

export const hasImages = (messages: { content?: unknown }[]): boolean =>
  messages.some((m) => Array.isArray(m.content) && m.content.some((p: any) => p?.type === 'image_url'));

export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: Record<string, unknown> }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolGenerateInput {
  model: string;
  messages: AgentMessage[];
  tools?: ToolSpec[];
  toolChoice?: 'auto' | 'none' | 'required';
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  signal?: AbortSignal;
  /** How hard a reasoning model should think. Lower is faster to the first word. */
  effort?: Effort;
}

export type Effort = 'minimal' | 'low' | 'medium' | 'high';

export type ToolStreamChunk =
  | StreamChunk
  | { type: 'tool_calls'; calls: ToolCall[] }
  | { type: 'finish'; reason: string };

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryable: boolean,
  ) {
    super(message);
  }
}
