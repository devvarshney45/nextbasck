-- Migration 004: Admin Portal Backend (PRD Section 12, Section 4, Section 15)
-- Staff roles: founder (all), analyst (research/reports), editor (magazine/Q&A), support (requests/enquiries)

CREATE TABLE IF NOT EXISTS admin_users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  salt          text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'founder', 'analyst', 'editor', 'support')),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check CHECK (role IN ('admin', 'founder', 'analyst', 'editor', 'support'));
CREATE INDEX IF NOT EXISTS admin_users_role_idx ON admin_users (role) WHERE is_active;

CREATE TABLE IF NOT EXISTS admin_2fa_challenges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  code_hash     text NOT NULL,
  channel       text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms', 'whatsapp')),
  expires_at    timestamptz NOT NULL,
  attempts      integer NOT NULL DEFAULT 0,
  consumed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_2fa_user_idx ON admin_2fa_challenges (admin_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);
CREATE INDEX IF NOT EXISTS admin_sessions_token_idx ON admin_sessions (token_hash) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_sessions_user_idx ON admin_sessions (admin_user_id, expires_at DESC);

-- Research workspace Maker-Checker & attribution columns
ALTER TABLE layer_scores ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE layer_scores ADD COLUMN IF NOT EXISTS reviewed_by text;

ALTER TABLE projections ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE projections ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE projections ADD COLUMN IF NOT EXISTS published_at timestamptz;

-- Enquiries workflow management
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS assigned_to text;
