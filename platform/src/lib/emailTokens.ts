import type { Ctx } from '../context.js';
import { randomToken, sha256 } from './crypto.js';
import { badRequest } from './errors.js';

const TTL = { verify_email: 48 * 3600_000, reset_password: 3600_000 } as const;
type Kind = keyof typeof TTL;

export async function createEmailToken(ctx: Ctx, userId: string, kind: Kind) {
  const token = randomToken();
  await ctx.db
    .insertInto('email_tokens')
    .values({ user_id: userId, kind, token_hash: sha256(token), expires_at: new Date(Date.now() + TTL[kind]) })
    .execute();
  return token;
}

export async function consumeEmailToken(ctx: Ctx, token: string, kind: Kind) {
  const row = await ctx.db
    .updateTable('email_tokens')
    .set({ used_at: new Date() })
    .where('token_hash', '=', sha256(token))
    .where('kind', '=', kind)
    .where('used_at', 'is', null)
    .where('expires_at', '>', new Date())
    .returning('user_id')
    .executeTakeFirst();
  if (!row) throw badRequest('invalid_token', 'Token is invalid or expired');
  return row.user_id;
}

/** Marks the email verified and applies ADMIN_EMAILS promotion (only ever on a verified address). */
export async function markEmailVerified(ctx: Ctx, userId: string) {
  const u = await ctx.db
    .updateTable('users')
    .set({ email_verified_at: new Date() })
    .where('id', '=', userId)
    .returning(['email', 'role'])
    .executeTakeFirstOrThrow();
  const admins = ctx.cfg.ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (u.role === 'user' && admins.includes(u.email.toLowerCase())) {
    await ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', userId).execute();
  }
}

export async function sendVerifyEmail(ctx: Ctx, userId: string, email: string) {
  const token = await createEmailToken(ctx, userId, 'verify_email');
  await ctx.mailer.send({
    to: email,
    subject: '验证你的 forma 邮箱 / Verify your forma email',
    text: `打开以下链接完成验证 / Open this link to verify:\n${ctx.cfg.PUBLIC_URL}/verify-email?token=${token}\n`,
  });
}
