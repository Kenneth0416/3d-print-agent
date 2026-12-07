import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === '1' || v === 'true');

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().default(8788),
  /** Public base URL of the web app, used in emails and OAuth redirects. */
  PUBLIC_URL: z.string().default('http://localhost:5173'),
  /**
   * Which proxies to trust for X-Forwarded-For (client IP drives rate limiting). Default trusts only
   * loopback/private-network hops (the gateway); "true" would let clients spoof their IP. Accepts
   * "true"/"false", a hop count, or a comma-separated list of addresses/CIDRs/presets.
   */
  TRUST_PROXY: z.string().default('loopback,linklocal,uniquelocal'),
  /** Comma-separated origins allowed for CORS (credentials). Empty = same-origin only. */
  CORS_ORIGINS: z.string().default(''),
  DATABASE_URL: z.string().default('postgres://forma:forma@localhost:5432/forma_platform'),

  /** ES256 private key as JWK JSON. If unset in development, an ephemeral key is generated. */
  JWT_PRIVATE_JWK: z.string().optional(),
  JWT_ISSUER: z.string().default('forma-platform'),
  JWT_AUDIENCE: z.string().default('forma'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().default(15 * 60),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  COOKIE_SECURE: bool,

  /** local | s3 */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./data/objects'),
  S3_ENDPOINT: z.string().optional(),
  /** Endpoint browsers use for presigned downloads, if different from S3_ENDPOINT (e.g. docker). */
  S3_PUBLIC_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('forma-platform'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,
  MAX_UPLOAD_MB: z.coerce.number().default(50),

  /** console | smtp */
  MAIL_DRIVER: z.enum(['console', 'smtp', 'memory']).default('console'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('forma <no-reply@localhost>'),

  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  /** Comma-separated emails that get role=admin on registration. */
  ADMIN_EMAILS: z.string().default(''),
  /** Set to 0/false to disable rate limiting (tests). */
  RATE_LIMIT: z
    .string()
    .optional()
    .transform((v) => v !== '0' && v !== 'false'),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return Env.parse(env);
}
