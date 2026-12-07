import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Mailer } from './lib/mail.js';
import type { TokenService, AccessClaims } from './lib/tokens.js';
import type { Storage } from './storage/index.js';
import { forbidden, unauthorized } from './lib/errors.js';

export interface Ctx {
  cfg: Config;
  db: Db;
  tokens: TokenService;
  storage: Storage;
  mailer: Mailer;
  fetch: typeof fetch;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AccessClaims | null;
  }
}

export function requireUser(req: FastifyRequest): AccessClaims {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

export function requireRole(req: FastifyRequest, ...roles: AccessClaims['role'][]): AccessClaims {
  const u = requireUser(req);
  if (!roles.includes(u.role)) throw forbidden('Insufficient role');
  return u;
}

export type Reply = FastifyReply;
