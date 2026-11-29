import { Injectable } from '@nestjs/common';
import { stripReactionMarkers } from '@trillion/shared';
import type { ChatRequest, StreamEvent } from '@trillion/shared';
import { KeyPool, routeStream } from '@trillion/ai-providers';
import { IDENTITY_RULES } from '../identity';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class ChatService {
  private pool = KeyPool.fromEnv();

  constructor(private readonly supabase: SupabaseService) {}

  async *stream(
    user: { id: string; token: string },
    req: ChatRequest,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent> {
    const db = this.supabase.forUser(user.token);

    let conversationId = req.conversationId;
    if (!conversationId) {
      // A project id, when given, must belong to the caller too.
      if (req.projectId) {
        const { data: ownedProject } = await db
          .from('projects')
          .select('id')
          .eq('id', req.projectId)
          .eq('owner_id', user.id)
          .maybeSingle();
        if (!ownedProject) {
          yield { type: 'error', message: 'Project not found.' };
          return;
        }
      }
      const title = req.messages[req.messages.length - 1].content.slice(0, 60);
      const { data, error } = await db
        .from('conversations')
        .insert({ owner_id: user.id, project_id: req.projectId ?? null, title })
        .select('id')
        .single();
      if (error) {
        yield { type: 'error', message: 'Could not start the conversation.' };
        return;
      }
      conversationId = data.id as string;
    } else {
      // Never write into someone else's conversation (same check as the agent path).
      const { data: owned } = await db
        .from('conversations')
        .select('id')
        .eq('id', conversationId)
        .eq('owner_id', user.id)
        .maybeSingle();
      if (!owned) {
        yield { type: 'error', message: 'Conversation not found.' };
        return;
      }
    }

    const last = req.messages[req.messages.length - 1];
    await db.from('messages').insert({ conversation_id: conversationId, owner_id: user.id, role: last.role, content: last.content });

    let text = '';
    let model = '';
    let provider = '';
    let usage = { inputTokens: 0, outputTokens: 0 };

    for await (const ev of routeStream({ model: req.model, messages: [{ role: 'system', content: `You are TRILLION, a friendly, professional AI assistant.\n\n${IDENTITY_RULES}` }, ...req.messages.map((m) => (m.role === 'assistant' ? { ...m, content: stripReactionMarkers(m.content) } : m))], signal }, this.pool)) {
      if (ev.type === 'meta') {
        model = ev.model;
        provider = ev.provider;
        yield { ...ev, conversationId };
        continue;
      }
      if (ev.type === 'delta') text += ev.text;
      if (ev.type === 'usage') usage = ev;
      yield ev;
    }

    if (text) {
      await db.from('messages').insert({
        conversation_id: conversationId,
        owner_id: user.id,
        role: 'assistant',
        content: text,
        model,
        provider,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
      });
    }
  }
}
