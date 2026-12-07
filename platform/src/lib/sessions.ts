import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../context.js';
import { randomToken, sha256 } from './crypto.js';
import { unauthorized } from './errors.js';
import { serializeMe } from './serialize.js';

export const REFRESH_COOKIE = 'forma_rt';

/** Creates a session row, sets the refresh cookie, returns the login response body. */
export async function startSession(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, userId: string) {
  const secret = randomToken();
  const expires = new Date(Date.now() + ctx.cfg.REFRESH_TOKEN_TTL_DAYS * 86400_000);
  const s = await ctx.db
    .insertInto('sessions')
    .values({
      user_id: userId,
      refresh_hash: sha256(secret),
      user_agent: String(req.headers['user-agent'] ?? '').slice(0, 300),
      ip: req.ip,
      expires_at: expires,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const refreshToken = `${s.id}.${secret}`;
  setRefreshCookie(ctx, reply, refreshToken, expires);
  return issueAccess(ctx, s.id, userId, refreshToken);
}

export function setRefreshCookie(ctx: Ctx, reply: FastifyReply, token: string, expires: Date) {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: ctx.cfg.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/api/auth',
    expires,
  });
}

export async function issueAccess(ctx: Ctx, sid: string, userId: string, refreshToken?: string) {
  const user = await ctx.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
  if (user.status !== 'active') throw unauthorized('Account is not active');
  const accessToken = await ctx.tokens.sign({ sub: user.id, handle: user.handle, role: user.role, sid });
  return {
    accessToken,
    tokenType: 'Bearer' as const,
    expiresIn: ctx.tokens.ttlSec,
    // Exposed for non-browser clients (CLI, tests). Browsers should rely on the httpOnly cookie.
    refreshToken,
    user: serializeMe(ctx, user),
  };
}

/** Concurrent refreshes (e.g. two tabs) presenting the just-rotated token within this window are not treated as reuse. */
const ROTATION_GRACE_MS = 30_000;

/**
 * Rotates a refresh token atomically (conditional UPDATE on the current hash).
 * Reuse of an already-rotated token outside the grace window revokes the whole session.
 */
export async function rotateSession(ctx: Ctx, reply: FastifyReply, token: string) {
  const [sid, secret] = token.split('.');
  if (!sid || !secret || !/^[0-9a-f-]{36}$/.test(sid)) throw unauthorized('Invalid refresh token');
  const presented = sha256(secret);
  const next = randomToken();
  const expires = new Date(Date.now() + ctx.cfg.REFRESH_TOKEN_TTL_DAYS * 86400_000);
  const now = new Date();
  const rotated = await ctx.db
    .updateTable('sessions')
    .set({ refresh_hash: sha256(next), previous_hash: presented, rotated_at: now, last_used_at: now, expires_at: expires })
    .where('id', '=', sid)
    .where('refresh_hash', '=', presented)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', now)
    .returning('user_id')
    .executeTakeFirst();
  if (rotated) {
    const refreshToken = `${sid}.${next}`;
    setRefreshCookie(ctx, reply, refreshToken, expires);
    return issueAccess(ctx, sid, rotated.user_id, refreshToken);
  }

  const s = await ctx.db.selectFrom('sessions').selectAll().where('id', '=', sid).executeTakeFirst();
  if (!s || s.revoked_at || s.expires_at < now) throw unauthorized('Session expired');
  if (s.previous_hash === presented && s.rotated_at && now.getTime() - s.rotated_at.getTime() < ROTATION_GRACE_MS) {
    // lost a race with a parallel refresh: hand out an access token, leave the cookie set by the winner
    return issueAccess(ctx, sid, s.user_id);
  }
  if (s.previous_hash === presented) {
    // a genuinely rotated-out token was replayed: assume theft and kill the session
    await ctx.db.updateTable('sessions').set({ revoked_at: now }).where('id', '=', sid).execute();
    throw unauthorized('Refresh token reuse detected; session revoked');
  }
  // unknown secret: knowing a session id (it is in every access token) must not be enough to revoke it
  throw unauthorized('Invalid refresh token');
}

/** Revokes the session a refresh token belongs to, only if the secret matches (current or just-rotated). */
export async function revokeByRefreshToken(ctx: Ctx, token: string) {
  const [sid, secret] = token.split('.');
  if (!sid || !secret || !/^[0-9a-f-]{36}$/.test(sid)) return;
  const h = sha256(secret);
  await ctx.db
    .updateTable('sessions')
    .set({ revoked_at: new Date() })
    .where('id', '=', sid)
    .where((eb) => eb.or([eb('refresh_hash', '=', h), eb('previous_hash', '=', h)]))
    .execute();
}
