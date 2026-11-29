import type { ChatMessage, StreamEvent } from '@trillion/shared';
import { gemini } from './gemini';
import { KeyPool } from './key-pool';
import { groq, openrouter } from './openai-compatible';
import { findModel, MODEL_REGISTRY } from './registry';
import { Capability, ModelInfo, ProviderAdapter, ProviderError, ProviderId } from './types';

const ADAPTERS: Record<ProviderId, ProviderAdapter> = { gemini, groq, openrouter };

export interface RouteRequest {
  model: string; // a model id or 'auto'
  messages: ChatMessage[];
  required?: Capability[];
  signal?: AbortSignal;
}

/** Picks candidates in order: explicit model first, else fast-for-short / smart-for-long. */
export function candidates(req: RouteRequest, pool: KeyPool): ModelInfo[] {
  const need = new Set<Capability>(['chat', 'stream', ...(req.required ?? [])]);
  const usable = MODEL_REGISTRY.filter(
    (m) => m.enabled && pool.has(m.provider) && [...need].every((c) => m.capabilities.includes(c)),
  );
  if (req.model !== 'auto') {
    const chosen = findModel(req.model);
    // Fallback only to models with the same required capabilities.
    return chosen ? [chosen, ...usable.filter((m) => m.id !== chosen.id)] : usable;
  }
  const chars = req.messages.reduce((n, m) => n + m.content.length, 0);
  const order: ModelInfo['tier'][] = chars > 6000 ? ['smart', 'balanced', 'fast'] : ['fast', 'balanced', 'smart'];
  const byTier = [...usable].sort((a, b) => order.indexOf(a.tier) - order.indexOf(b.tier));
  // Preferred models go first when usable (keys present, enabled); the rest stay as fallbacks.
  // The fast model leads by default: Pro thinks much longer before its first word.
  const preferred = (process.env.AI_PREFERRED_MODELS ?? 'gemini-3.1-flash-lite')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const first = preferred.map((id) => byTier.find((m) => m.id === id)).filter((m): m is ModelInfo => !!m);
  return [...first, ...byTier.filter((m) => !first.includes(m))];
}

export async function* routeStream(req: RouteRequest, pool: KeyPool): AsyncGenerator<StreamEvent> {
  const list = candidates(req, pool);
  if (!list.length) {
    yield { type: 'error', message: 'No enabled model is available right now.' };
    return;
  }
  // What each provider tried, for the final error event: the client shows the last
  // error per provider so a dead key is visible instead of a generic "all busy".
  const attempts: { provider: ProviderId; model: string; status?: number; message: string }[] = [];
  for (const model of list) {
    const key = pool.acquire(model.provider);
    if (!key) continue;
    let started = false;
    try {
      for await (const chunk of ADAPTERS[model.provider].stream(
        { model: model.id, messages: req.messages, signal: req.signal },
        key,
      )) {
        if (!started) {
          started = true;
          yield { type: 'meta', conversationId: '', model: model.id, provider: model.provider };
        }
        yield chunk;
      }
      pool.reportSuccess(model.provider, key);
      yield { type: 'done' };
      return;
    } catch (err) {
      const pe = err instanceof ProviderError ? err : undefined;
      pool.reportFailure(model.provider, key, pe?.retryable ?? true, pe?.status);
      // Server-side log only: provider, model, HTTP status and a truncated message.
      // Never the API key or the request/response body.
      console.error(
        `[trillion] provider failed provider=${model.provider} model=${model.id} status=${pe?.status ?? 'unknown'} retryable=${pe?.retryable ?? true} error=${(pe?.message ?? String(err)).slice(0, 200)}`,
      );
      attempts.push({ provider: model.provider, model: model.id, status: pe?.status, message: (pe?.message ?? String(err)).slice(0, 200) });
      // Never switch models mid-answer; only fall back if nothing was streamed yet.
      if (started || req.signal?.aborted) {
        yield { type: 'error', message: 'The response was interrupted.' };
        return;
      }
    }
  }
  const details = attempts.length
    ? attempts.map((a) => `${a.provider} (${a.model})${a.status ? ` ${a.status}` : ''}: ${a.message}`).join('\n')
    : undefined;
  yield { type: 'error', message: 'All providers are busy. Please try again shortly.', details };
}
