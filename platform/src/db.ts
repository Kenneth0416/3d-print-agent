import { Kysely, PostgresDialect, type Generated, type ColumnType } from 'kysely';
import pg from 'pg';

type Ts = ColumnType<Date, Date | string | undefined, Date | string>;
type TsNull = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Json = ColumnType<unknown, string, string>;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  email_verified_at: TsNull;
  password_hash: string | null;
  handle: string;
  display_name: Generated<string>;
  bio: Generated<string>;
  avatar_file_id: string | null;
  role: Generated<'user' | 'moderator' | 'admin'>;
  status: Generated<'active' | 'suspended' | 'deleted'>;
  created_at: Ts;
  updated_at: Ts;
}
export interface OauthAccountsTable {
  provider: string;
  provider_user_id: string;
  user_id: string;
  created_at: Ts;
}
export interface SessionsTable {
  id: Generated<string>;
  user_id: string;
  refresh_hash: string;
  previous_hash: string | null;
  rotated_at: TsNull;
  user_agent: Generated<string>;
  ip: Generated<string>;
  created_at: Ts;
  last_used_at: Ts;
  expires_at: Ts;
  revoked_at: TsNull;
}
export interface EmailTokensTable {
  id: Generated<string>;
  user_id: string;
  kind: 'verify_email' | 'reset_password';
  token_hash: string;
  expires_at: Ts;
  used_at: TsNull;
  created_at: Ts;
}
export type Visibility = 'private' | 'unlisted' | 'public';
export interface WorksTable {
  id: Generated<string>;
  owner_id: string;
  title: string;
  description: Generated<string>;
  tags: Generated<string[]>;
  visibility: Generated<Visibility>;
  license: Generated<string>;
  allow_remix: Generated<boolean>;
  current_version_id: string | null;
  published_version_id: string | null;
  published_at: TsNull;
  remixed_from_work_id: string | null;
  remixed_from_version_id: string | null;
  like_count: Generated<number>;
  favorite_count: Generated<number>;
  comment_count: Generated<number>;
  remix_count: Generated<number>;
  view_count: Generated<number>;
  hidden_at: TsNull;
  hidden_reason: string | null;
  deleted_at: TsNull;
  created_at: Ts;
  updated_at: Ts;
}
export interface WorkVersionsTable {
  id: Generated<string>;
  work_id: string;
  number: number;
  parent_version_id: string | null;
  script: string;
  params: Json;
  spec: Json;
  message: Generated<string>;
  agent_session_id: string | null;
  created_by: string | null;
  created_at: Ts;
}
export type FileKind = 'thumbnail' | 'stl' | '3mf' | 'step' | 'glb' | 'obj' | 'gcode' | 'avatar' | 'other';
export interface FilesTable {
  id: Generated<string>;
  owner_id: string;
  work_id: string | null;
  version_id: string | null;
  kind: FileKind;
  filename: string;
  content_type: string;
  size: ColumnType<string, number, number>;
  sha256: string;
  storage_key: string;
  created_at: Ts;
}
export interface ReactionTable {
  user_id: string;
  work_id: string;
  created_at: Ts;
}
export interface CommentsTable {
  id: Generated<string>;
  work_id: string;
  user_id: string;
  parent_id: string | null;
  body: string;
  created_at: Ts;
  edited_at: TsNull;
  deleted_at: TsNull;
  hidden_at: TsNull;
}
export type ReportTarget = 'work' | 'comment' | 'user';
export interface ReportsTable {
  id: Generated<string>;
  reporter_id: string;
  target_type: ReportTarget;
  target_id: string;
  reason: string;
  details: Generated<string>;
  status: Generated<'open' | 'actioned' | 'dismissed'>;
  resolved_by: string | null;
  resolved_at: TsNull;
  resolution_note: Generated<string>;
  created_at: Ts;
}
export interface ModerationLogTable {
  id: Generated<string>;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  note: Generated<string>;
  created_at: Ts;
}

export interface DB {
  users: UsersTable;
  oauth_accounts: OauthAccountsTable;
  sessions: SessionsTable;
  email_tokens: EmailTokensTable;
  works: WorksTable;
  work_versions: WorkVersionsTable;
  files: FilesTable;
  likes: ReactionTable;
  favorites: ReactionTable;
  comments: CommentsTable;
  reports: ReportsTable;
  moderation_log: ModerationLogTable;
}

export type Db = Kysely<DB>;

export function createDb(databaseUrl: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // an idle client dying (DB restart, failover) must not crash the process with an unhandled 'error' event
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), pool };
}
