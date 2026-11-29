import { gemini } from './gemini';
import { KeyPool } from './key-pool';
import { groq, openrouter } from './openai-compatible';
import { candidates } from './router';
import { AgentMessage, Effort, hasImages, ProviderAdapter, ProviderError, ProviderId, textOf, ToolCall, ToolSpec } from './types';

const ADAPTERS: Record<ProviderId, ProviderAdapter> = { gemini, groq, openrouter };

export interface ToolTurnRequest {
  model: string; // model id or 'auto'
  messages: AgentMessage[];
  tools?: ToolSpec[];
  toolChoice?: 'auto' | 'none' | 'required';
  json?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  effort?: Effort;
  /** Give up on a model that has sent nothing for this long and try the next one (default 20s). */
  firstChunkTimeoutMs?: number;
}

export type ToolTurnEvent =
  | { type: 'meta'; model: string; provider: ProviderId }
  | { type: 'delta'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'end'; text: string; toolCalls: ToolCall[]; finish: string; timing?: { ttftMs: number; totalMs: number; model: string } }
  | { type: 'error'; message: string; details?: string };

/**
 * One model turn with tools. Picks a tool-capable model, falls back to the next candidate only
 * if nothing has been streamed yet (never switches models mid-answer).
 */
export async function* routeToolTurn(req: ToolTurnRequest, pool: KeyPool): AsyncGenerator<ToolTurnEvent> {
  const flat = req.messages.map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: textOf(m.content as any) })) as any;
  // A message with a photo can only go to a model that sees images (Gemini).
  const vision = hasImages(req.messages);
  const list = candidates({ model: req.model, messages: flat, required: vision ? ['tools', 'vision'] : ['tools'] }, pool).filter(
    (m) => !!ADAPTERS[m.provider].streamTools,
  );
  if (!list.length) {
    yield {
      type: 'error',
      message: vision ? 'Reading images needs a Gemini key (GEMINI_API_KEYS), and none is available right now.' : 'No tool-capable model is available right now.',
    };
    return;
  }
  // What each provider tried, for the final error event (see routeStream).
  const attempts: { provider: ProviderId; model: string; status?: number; message: string }[] = [];
  for (const model of list) {
    const key = pool.acquire(model.provider);
    if (!key) continue;
    let started = false;
    let text = '';
    let toolCalls: ToolCall[] = [];
    let finish = 'stop';
    // A model that stays silent too long gets abandoned for the next candidate (nothing was shown yet).
    const stall = new AbortController();
    const t0 = Date.now();
    let ttft = 0;
    const timer = setTimeout(() => stall.abort(new Error('first-chunk timeout')), req.firstChunkTimeoutMs ?? 20_000);
    const signal = req.signal ? AbortSignal.any([req.signal, stall.signal]) : stall.signal;
    try {
      for await (const chunk of ADAPTERS[model.provider].streamTools!(
        {
          model: model.id,
          messages: req.messages,
          tools: req.tools,
          toolChoice: req.toolChoice,
          json: req.json,
          maxTokens: req.maxTokens,
          signal,
          effort: req.effort,
        },
        key,
      )) {
        if (!started) {
          started = true;
          ttft = Date.now() - t0;
          clearTimeout(timer);
          yield { type: 'meta', model: model.id, provider: model.provider };
        }
        if (chunk.type === 'delta') {
          text += chunk.text;
          yield chunk;
        } else if (chunk.type === 'usage') yield chunk;
        else if (chunk.type === 'tool_calls') toolCalls = chunk.calls;
        else if (chunk.type === 'finish') finish = chunk.reason;
      }
      clearTimeout(timer);
      pool.reportSuccess(model.provider, key);
      const totalMs = Date.now() - t0;
      console.log(`[trillion] turn model=${model.id} effort=${req.effort ?? 'default'} tools=${req.tools?.length ?? 0} ttft=${ttft || totalMs}ms total=${totalMs}ms`);
      yield { type: 'end', text, toolCalls, finish, timing: { ttftMs: ttft || totalMs, totalMs, model: model.id } };
      return;
    } catch (err) {
      clearTimeout(timer);
      if (stall.signal.aborted && !req.signal?.aborted && !started) {
        // Slow, not broken: don't punish the key, just move on.
        console.error(`[trillion] provider stalled provider=${model.provider} model=${model.id} after ${Date.now() - t0}ms; trying next`);
        attempts.push({ provider: model.provider, model: model.id, message: 'no response in time' });
        continue;
      }
      const pe = err instanceof ProviderError ? err : undefined;
      pool.reportFailure(model.provider, key, pe?.retryable ?? true, pe?.status);
      // Server-side log only: provider, model, HTTP status and a truncated message.
      // Never the API key or the request/response body.
      console.error(
        `[trillion] provider failed provider=${model.provider} model=${model.id} status=${pe?.status ?? 'unknown'} retryable=${pe?.retryable ?? true} error=${(pe?.message ?? String(err)).slice(0, 200)}`,
      );
      attempts.push({ provider: model.provider, model: model.id, status: pe?.status, message: (pe?.message ?? String(err)).slice(0, 200) });
      if (req.signal?.aborted) {
        yield { type: 'error', message: 'Cancelled.' };
        return;
      }
      if (text) {
        yield { type: 'error', message: 'The response was interrupted.' };
        return;
      }
      // 400s on a model (e.g. malformed tool schema) fall through to the next candidate too.
    }
  }
  const details = attempts.length
    ? attempts.map((a) => `${a.provider} (${a.model})${a.status ? ` ${a.status}` : ''}: ${a.message}`).join('\n')
    : undefined;
  yield { type: 'error', message: 'All providers are busy. Please try again shortly.', details };
}
