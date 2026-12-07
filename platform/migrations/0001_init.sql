-- forma platform: initial schema
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ───────────── accounts ─────────────
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             citext NOT NULL UNIQUE,
  email_verified_at timestamptz,
  password_hash     text,                         -- null for OAuth-only accounts
  handle            citext NOT NULL UNIQUE,       -- public @handle
  display_name      text NOT NULL DEFAULT '',
  bio               text NOT NULL DEFAULT '',
  avatar_file_id    uuid,                         -- files.id (kind=avatar)
  role              text NOT NULL DEFAULT 'user' CHECK (role IN ('user','moderator','admin')),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_accounts (
  provider          text NOT NULL,
  provider_user_id  text NOT NULL,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX oauth_accounts_user_idx ON oauth_accounts(user_id);

-- one row per login (device); refresh token = "<id>.<secret>", only sha256(secret) stored
CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_hash  text NOT NULL,
  previous_hash text,                           -- hash before the last rotation (concurrent-refresh grace)
  rotated_at    timestamptz,
  user_agent    text NOT NULL DEFAULT '',
  ip            text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE email_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('verify_email','reset_password')),
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ───────────── works ─────────────
CREATE TABLE works (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id                uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                   text NOT NULL,
  description             text NOT NULL DEFAULT '',
  tags                    text[] NOT NULL DEFAULT '{}',
  visibility              text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','unlisted','public')),
  license                 text NOT NULL DEFAULT 'CC-BY-4.0',
  allow_remix             boolean NOT NULL DEFAULT true,
  current_version_id      uuid,
  published_version_id    uuid,                   -- version shown in the gallery
  published_at            timestamptz,
  remixed_from_work_id    uuid REFERENCES works(id) ON DELETE SET NULL,
  remixed_from_version_id uuid,
  like_count              integer NOT NULL DEFAULT 0,
  favorite_count          integer NOT NULL DEFAULT 0,
  comment_count           integer NOT NULL DEFAULT 0,
  remix_count             integer NOT NULL DEFAULT 0,
  view_count              integer NOT NULL DEFAULT 0,
  hidden_at               timestamptz,            -- hidden by moderation
  hidden_reason           text,
  deleted_at              timestamptz,            -- soft delete (trash)
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX works_owner_idx ON works(owner_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX works_gallery_idx ON works(published_at DESC, id DESC)
  WHERE visibility = 'public' AND deleted_at IS NULL AND hidden_at IS NULL;
CREATE INDEX works_tags_idx ON works USING gin(tags);

CREATE TABLE work_versions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id           uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  number            integer NOT NULL,
  parent_version_id uuid REFERENCES work_versions(id) ON DELETE SET NULL,
  script            text NOT NULL,
  params            jsonb NOT NULL DEFAULT '{}',  -- parameter overrides {name: value}
  spec              jsonb NOT NULL DEFAULT '{}',  -- requirement card / spec.json
  message           text NOT NULL DEFAULT '',
  agent_session_id  text,                         -- backend agent session that produced it
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_id, number)
);

ALTER TABLE works ADD CONSTRAINT works_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES work_versions(id) ON DELETE SET NULL;
ALTER TABLE works ADD CONSTRAINT works_published_version_fk
  FOREIGN KEY (published_version_id) REFERENCES work_versions(id) ON DELETE SET NULL;

CREATE TABLE files (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id       uuid REFERENCES works(id) ON DELETE CASCADE,
  version_id    uuid REFERENCES work_versions(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('thumbnail','stl','3mf','step','glb','obj','gcode','avatar','other')),
  filename      text NOT NULL,
  content_type  text NOT NULL,
  size          bigint NOT NULL,
  sha256        text NOT NULL,
  storage_key   text NOT NULL,                 -- may be shared by remixes/duplicates (refcounted on delete)
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_version_idx ON files(version_id);
CREATE INDEX files_storage_key_idx ON files(storage_key);

-- ───────────── community ─────────────
CREATE TABLE likes (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id    uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, work_id)
);
CREATE INDEX likes_work_idx ON likes(work_id);

CREATE TABLE favorites (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_id    uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, work_id)
);
CREATE INDEX favorites_user_idx ON favorites(user_id, created_at DESC);

CREATE TABLE comments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id    uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id  uuid REFERENCES comments(id) ON DELETE CASCADE,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at  timestamptz,
  deleted_at timestamptz,
  hidden_at  timestamptz
);
CREATE INDEX comments_work_idx ON comments(work_id, created_at);

CREATE TABLE reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type  text NOT NULL CHECK (target_type IN ('work','comment','user')),
  target_id    uuid NOT NULL,
  reason       text NOT NULL CHECK (reason IN ('spam','inappropriate','copyright','dangerous','harassment','other')),
  details      text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','actioned','dismissed')),
  resolved_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at  timestamptz,
  resolution_note text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (reporter_id, target_type, target_id)
);
CREATE INDEX reports_open_idx ON reports(status, created_at);

CREATE TABLE moderation_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  action      text NOT NULL,   -- hide_work, unhide_work, hide_comment, suspend_user, ...
  target_type text NOT NULL,
  target_id   uuid NOT NULL,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users ADD CONSTRAINT users_avatar_fk
  FOREIGN KEY (avatar_file_id) REFERENCES files(id) ON DELETE SET NULL;
