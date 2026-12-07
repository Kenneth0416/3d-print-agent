import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.js';
import type { Ctx } from './context.js';
import { createDb, type Db } from './db.js';
import { ApiError } from './lib/errors.js';
import { createMailer, type Mailer } from './lib/mail.js';
import { createTokenService } from './lib/tokens.js';
import { createStorage, type Storage } from './storage/index.js';
import { authRoutes } from './routes/auth.js';
import { meRoutes } from './routes/me.js';
import { userRoutes } from './routes/users.js';
import { workRoutes } from './routes/works.js';
import { fileRoutes } from './routes/files.js';
import { communityRoutes } from './routes/community.js';
import { adminRoutes } from './routes/admin.js';

export interface BuildOptions {
  db?: Db;
  storage?: Storage;
  mailer?: Mailer;
  fetch?: typeof fetch;
  logger?: boolean;
}

function parseTrustProxy(v: string): boolean | string[] | ((addr: string, hop: number) => boolean) {
  if (v === 'true') return true;
  if (v === 'false' || v === '') return false;
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return (_addr, hop) => hop < hops;
  }
  return v.split(',').map((x) => x.trim()).filter(Boolean);
}

export async function buildApp(cfg: Config, opts: BuildOptions = {}): Promise<{ app: FastifyInstance; ctx: Ctx }> {
  const app = Fastify({
    logger: opts.logger ?? cfg.NODE_ENV !== 'test',
    trustProxy: parseTrustProxy(cfg.TRUST_PROXY),
    bodyLimit: 5 * 1024 * 1024, // scripts + spec JSON
  });
  const db = opts.db ?? createDb(cfg.DATABASE_URL).db;
  const ctx: Ctx = {
    cfg,
    db,
    tokens: await createTokenService(cfg),
    storage: opts.storage ?? createStorage(cfg),
    mailer: opts.mailer ?? createMailer(cfg, (m) => app.log.info(m)),
    fetch: opts.fetch ?? fetch,
  };

  await app.register(cookie);
  const origins = cfg.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) await app.register(cors, { origin: origins, credentials: true });
  await app.register(multipart, { limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024, files: 1 } });
  await app.register(rateLimit, { global: false });

  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (req) => {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) return;
    try {
      const claims = await ctx.tokens.verify(h.slice(7));
      const u = await db
        .selectFrom('users as u')
        .innerJoin('sessions as s', 's.user_id', 'u.id')
        .select(['u.status', 'u.role', 'u.handle'])
        .where('u.id', '=', claims.sub)
        .where('s.id', '=', claims.sid)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', new Date())
        .executeTakeFirst();
      // revoked sessions and suspended/deleted users act as anonymous
      if (!u || u.status !== 'active') {
        (req as unknown as { authError: boolean }).authError = true;
        return;
      }
      req.auth = { ...claims, role: u.role, handle: u.handle };
    } catch {
      // invalid/expired token: requests that need auth will 401
      (req as unknown as { authError: boolean }).authError = true;
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.statusCode === 429) {
      return reply.status(429).send({ error: { code: 'rate_limited', message: 'Too many requests, slow down' } });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: { code: (e.code ?? 'bad_request').toLowerCase(), message: e.message } });
    }
    req.log.error(err);
    return reply.status(500).send({ error: { code: 'internal', message: 'Internal server error' } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Route not found' } }));

  app.get('/healthz', async () => {
    await db.selectNoFrom((eb) => eb.val(1).as('ok')).execute();
    return { ok: true };
  });
  app.get('/.well-known/jwks.json', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return ctx.tokens.jwks();
  });

  await app.register(authRoutes(ctx), { prefix: '/api/auth' });
  await app.register(meRoutes(ctx), { prefix: '/api/me' });
  await app.register(userRoutes(ctx), { prefix: '/api/users' });
  await app.register(workRoutes(ctx), { prefix: '/api/works' });
  await app.register(fileRoutes(ctx), { prefix: '/api/files' });
  await app.register(communityRoutes(ctx), { prefix: '/api/community' });
  await app.register(adminRoutes(ctx), { prefix: '/api/admin' });

  return { app, ctx };
}
