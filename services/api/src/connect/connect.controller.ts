import { BadRequestException, Body, Controller, Delete, Get, Logger, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { ConnectorId } from '@trillion/shared';
import { AuthedRequest, SupabaseAuthGuard } from '../auth/auth.guard';
import { ConnectionsService } from './connections.service';
import { signPayload, verifyPayload } from './crypto';
import { authUrl, connectorInfo, exchangeCode, isConnector, isOAuthProvider, oauthConfigured, validateToken } from './providers';

function asConnector(p: string): ConnectorId {
  if (!isConnector(p)) throw new BadRequestException('Unknown provider');
  return p;
}

const KeyBody = z.object({ apiKey: z.string().min(10).max(500) });

/** Only the app itself may receive the result: its own scheme (and Expo dev URLs while developing). */
const APP_RETURN = /^(trillion|exp|exps):\/\/[\w\-./:@%]*$/;
const DEFAULT_RETURN = 'trillion://connect-callback';

/** Token-only connectors. Tokens come in once over TLS, are encrypted, and are never returned. */
@Controller('connect')
@UseGuards(SupabaseAuthGuard)
export class ConnectController {
  constructor(private readonly connections: ConnectionsService) {}

  /** Providers with how-to steps and this user's connection status. Never includes tokens. */
  @Get('providers')
  async providers(@Req() req: AuthedRequest) {
    const rows = await this.connections.list(req.user.id);
    return connectorInfo().map((c) => {
      const row = rows.find((r) => r.provider === c.id);
      return { ...c, kind: 'token' as const, connected: !!row, accountLabel: row?.account_label ?? null, connectedAt: row?.created_at ?? null };
    });
  }

  /** Validate a pasted token with the provider, then store it encrypted. */
  @Post(':provider/key')
  async key(@Param('provider') p: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const provider = asConnector(p);
    const parsed = KeyBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Paste the access token first.');
    let t;
    try {
      t = await validateToken(provider, parsed.data.apiKey);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    await this.connections.save(req.user.id, provider, t);
    return { ok: true, provider, accountLabel: t.label ?? null };
  }

  /** Starts OAuth: returns the provider's authorize URL. The app opens it in a browser session. */
  @Get(':provider/start')
  start(@Param('provider') p: string, @Query('return') ret: string | undefined, @Req() req: AuthedRequest) {
    const provider = asConnector(p);
    if (!isOAuthProvider(provider) || !oauthConfigured(provider)) throw new BadRequestException('Connect this one with a token for now.');
    const back = ret && APP_RETURN.test(ret) ? ret : DEFAULT_RETURN;
    const state = signPayload({ uid: req.user.id, provider, ret: back }, 15 * 60_000);
    return { url: authUrl(provider, state) };
  }

  @Delete(':provider')
  async disconnect(@Param('provider') p: string, @Req() req: AuthedRequest) {
    await this.connections.remove(req.user.id, asConnector(p));
    return { ok: true };
  }
}

/** OAuth redirect target. No auth header here: the signed, expiring state names the user. */
@Controller('connect')
export class ConnectCallbackController {
  private readonly logger = new Logger(ConnectCallbackController.name);
  private used = new Map<string, number>();
  constructor(private readonly connections: ConnectionsService) {}

  @Get(':provider/callback')
  async callback(@Param('provider') p: string, @Query() q: Record<string, string>, @Res() res: Response) {
    const st = verifyPayload<{ uid: string; provider: string; ret: string; n: string; exp: number }>(String(q.state ?? ''));
    const ret = st?.ret && APP_RETURN.test(st.ret) ? st.ret : DEFAULT_RETURN;
    const back = (status: 'ok' | 'error', message?: string) =>
      res.redirect(`${ret}${ret.includes('?') ? '&' : '?'}${new URLSearchParams({ provider: p, status, ...(message ? { message } : {}) })}`);
    try {
      if (!isConnector(p) || !isOAuthProvider(p)) return back('error', 'Unknown provider.');
      if (!st || st.provider !== p) return back('error', 'That link expired. Try connecting again.');
      // One use per state, so a leaked callback URL cannot be replayed.
      const now = Date.now();
      for (const [k, exp] of this.used) if (exp < now) this.used.delete(k);
      if (this.used.has(st.n)) return back('error', 'That link was already used. Try connecting again.');
      this.used.set(st.n, st.exp);
      if (q.error || !q.code) return back('error', q.error_description || (q.error === 'access_denied' ? 'Cancelled.' : q.error) || 'Cancelled.');
      const tokens = await exchangeCode(p, String(q.code));
      await this.connections.save(st.uid, p, tokens);
      return back('ok');
    } catch (err) {
      this.logger.warn(`oauth callback ${p} failed: ${(err as Error).message.slice(0, 200)}`);
      return back('error', 'Could not finish connecting. Try again.');
    }
  }
}
