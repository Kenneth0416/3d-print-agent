import { existsSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { createDb } from '../db.js';
import { migrate } from '../migrate.js';

// load platform/.env (cwd) if present; real environment variables take precedence
if (existsSync('.env')) process.loadEnvFile('.env');
const cfg = loadConfig();
const { pool } = createDb(cfg.DATABASE_URL);
const applied = await migrate(pool, console.log);
console.log(applied.length ? `${applied.length} migration(s) applied` : 'up to date');
await pool.end();
