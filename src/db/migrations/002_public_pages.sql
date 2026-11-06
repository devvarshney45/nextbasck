-- Public-facing PRD additions (sections 6.10-6.17). No admin-console schema/workflows.
CREATE TABLE IF NOT EXISTS magazine_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  summary text,
  cover_image_url text,
  contents jsonb NOT NULL DEFAULT '[]'::jsonb,
  access_level text NOT NULL DEFAULT 'free' CHECK (access_level IN ('free','premium')),
  published_at timestamptz,
  is_published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS magazine_issues_public_idx ON magazine_issues (published_at DESC) WHERE is_published;

CREATE TABLE IF NOT EXISTS articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid REFERENCES magazine_issues(id) ON DELETE SET NULL,
  slug text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('magazine','founder_answer','market_note','page')),
  topic text,
  title text NOT NULL,
  excerpt text,
  body text NOT NULL,
  access_level text NOT NULL DEFAULT 'free' CHECK (access_level IN ('free','premium')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS articles_public_idx ON articles (type, published_at DESC) WHERE status='published';
CREATE INDEX IF NOT EXISTS articles_topic_idx ON articles (topic) WHERE status='published';

CREATE TABLE IF NOT EXISTS magazine_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,
  phone text,
  consent_email boolean NOT NULL DEFAULT false,
  consent_whatsapp boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS magazine_subscriptions_email_idx ON magazine_subscriptions (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS founder_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  email text,
  phone text,
  topic text NOT NULL,
  question text NOT NULL,
  consent_publish boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','answered','rejected')),
  answer_article_id uuid REFERENCES articles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL OR name IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS founder_questions_public_idx ON founder_questions (created_at DESC) WHERE status='answered' AND consent_publish;

CREATE TABLE IF NOT EXISTS account_auth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_auth_phone_idx ON account_auth_challenges (phone, created_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id, expires_at DESC);

ALTER TABLE users ADD COLUMN IF NOT EXISTS communication_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES report_requests(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'razorpay',
  provider_order_id text UNIQUE,
  provider_payment_id text UNIQUE,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  status text NOT NULL CHECK (status IN ('created','authorized','captured','failed','refunded')),
  receipt_number text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_request_idx ON payments (request_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES report_requests(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  report_type text NOT NULL CHECK (report_type IN ('lite','full')),
  storage_key text,
  summary text,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, version)
);
CREATE INDEX IF NOT EXISTS reports_request_idx ON reports (request_id, published_at DESC);

CREATE TABLE IF NOT EXISTS saved_comparisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_slugs text[] NOT NULL,
  label text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saved_comparisons_user_idx ON saved_comparisons (user_id, created_at DESC);

ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS user_type text;
ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS consent_contact boolean NOT NULL DEFAULT false;
ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS consent_whatsapp boolean NOT NULL DEFAULT false;

ALTER TABLE micro_markets ADD COLUMN IF NOT EXISTS supply_notes text;
ALTER TABLE micro_markets ADD COLUMN IF NOT EXISTS infrastructure_notes text;
