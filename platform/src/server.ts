import { existsSync } from 'node:fs';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { migrate } from './migrate.js';

// load platform/.env (cwd) if present; real environment variables take precedence
if (existsSync('.env')) process.loadEnvFile('.env');
const cfg = loadConfig();
const { db, pool } = createDb(cfg.DATABASE_URL);
if (process.env.MIGRATE_ON_START !== '0') await migrate(pool, (m) => console.log(`[migrate] ${m}`));
const { app } = await buildApp(cfg, { db });
await app.listen({ host: cfg.HOST, port: cfg.PORT });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.destroy();
    process.exit(0);
  });
}
