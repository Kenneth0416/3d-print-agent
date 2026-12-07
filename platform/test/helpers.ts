import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import type { Ctx } from '../src/context.js';

const ADMIN_URL = process.env.TEST_DATABASE_URL;
if (!ADMIN_URL) throw new Error('TEST_DATABASE_URL not set — run: eval "$(scripts/test-pg.sh)"');

export interface TestEnv {
  app: FastifyInstance;
  ctx: Ctx;
  close(): Promise<void>;
}

/** Fresh database + app per test file. */
export async function setup(env: Record<string, string> = {}, fetchImpl?: typeof fetch): Promise<TestEnv> {
  const name = `forma_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.toString());
  await migrate(pool);
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: url.toString(),
    MAIL_DRIVER: 'memory',
    RATE_LIMIT: '0',
    STORAGE_LOCAL_DIR: await mkdtemp(path.join(tmpdir(), 'forma-objects-')),
    PUBLIC_URL: 'http://app.test',
    ADMIN_EMAILS: 'admin@example.com',
    ...env,
  });
  const { app, ctx } = await buildApp(cfg, { db, logger: false, fetch: fetchImpl });
  await app.ready();
  return {
    app,
    ctx,
    async close() {
      await app.close();
      await db.destroy();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

export interface Session {
  token: string;
  refreshToken: string;
  user: { id: string; handle: string; email: string; role: string };
  h: { authorization: string };
}

export async function register(app: FastifyInstance, handle: string, email = `${handle}@example.com`, password = 'correct horse battery'): Promise<Session> {
  const r = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password, handle } });
  if (r.statusCode !== 201) throw new Error(`register failed: ${r.statusCode} ${r.body}`);
  const b = r.json();
  return { token: b.accessToken, refreshToken: b.refreshToken, user: b.user, h: { authorization: `Bearer ${b.accessToken}` } };
}

export function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Buffer }) {
  const boundary = `----forma${randomBytes(8).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
  parts.push(file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
