-- NextMillion Realty core schema (Website Bible section 8)

-- ───────────────────────── Config (versioned) ─────────────────────────
CREATE TABLE config (
  key         text        NOT NULL,
  version     integer     NOT NULL,
  value       jsonb       NOT NULL,
  is_active   boolean     NOT NULL DEFAULT false,
  note        text,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, version)
);
CREATE UNIQUE INDEX config_one_active_per_key ON config (key) WHERE is_active;

-- ───────────────────────── Users ─────────────────────────
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text        NOT NULL,
  phone             text        NOT NULL UNIQUE,            -- E.164
  phone_verified_at timestamptz,
  email             text,
  user_type         text        CHECK (user_type IN ('buyer','investor','nri','developer')),
  consent_contact   boolean     NOT NULL DEFAULT false,
  consent_whatsapp  boolean     NOT NULL DEFAULT false,
  consent_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ───────────────────────── Reference data ─────────────────────────
CREATE TABLE micro_markets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  slug       text NOT NULL UNIQUE,
  summary    text,
  geography  jsonb
);

CREATE TABLE developers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  slug          text NOT NULL UNIQUE,
  rera_ids      text[] NOT NULL DEFAULT '{}',
  headquarters  text,
  description   text,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','hidden'))
);

CREATE TABLE projects (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id              uuid NOT NULL REFERENCES developers(id),
  micro_market_id           uuid NOT NULL REFERENCES micro_markets(id),
  name                      text NOT NULL,
  slug                      text NOT NULL UNIQUE,
  rera_number               text,
  rera_url                  text,
  rera_status               text NOT NULL DEFAULT 'pending'
                            CHECK (rera_status IN ('registered','pending','lapsed','revoked')),
  rera_verified_at          date,
  status                    text NOT NULL CHECK (status IN ('under_construction','ready')),
  launch_date               date,
  promised_possession_date  date,
  unit_types                text[] NOT NULL DEFAULT '{}',
  budget_min_inr            bigint,
  budget_max_inr            bigint,
  published                 boolean NOT NULL DEFAULT false,
  created_at                timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_developer_idx    ON projects (developer_id);
CREATE INDEX projects_micro_market_idx ON projects (micro_market_id);

CREATE TABLE data_sources (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL,
  type              text NOT NULL,
  url               text,
  terms_note        text,
  refresh_schedule  text,
  freshness_days    integer NOT NULL DEFAULT 30 CHECK (freshness_days > 0),
  last_success      timestamptz
);

CREATE TABLE price_points (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  micro_market_id  uuid REFERENCES micro_markets(id),
  project_id       uuid REFERENCES projects(id),
  price_per_sqft   numeric(12,2) NOT NULL CHECK (price_per_sqft > 0),
  source_id        uuid NOT NULL REFERENCES data_sources(id),     -- source is mandatory
  as_of            date NOT NULL,                                  -- as-of date is mandatory
  freshness_days   integer CHECK (freshness_days > 0),            -- overrides the source default
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((micro_market_id IS NOT NULL) <> (project_id IS NOT NULL))
);
CREATE INDEX price_points_market_idx  ON price_points (micro_market_id, as_of DESC) WHERE micro_market_id IS NOT NULL;
CREATE INDEX price_points_project_idx ON price_points (project_id, as_of DESC)      WHERE project_id IS NOT NULL;

-- ───────────────────────── Scoring ─────────────────────────
CREATE TABLE layer_scores (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type      text    NOT NULL CHECK (subject_type IN ('project','developer')),
  subject_id        uuid    NOT NULL,
  layer             text    NOT NULL CHECK (layer IN ('builder','price','rera','market','investment','digital')),
  score             numeric(5,2) NOT NULL CHECK (score >= 0 AND score <= 100),
  evidence_summary  text,
  version           integer NOT NULL,
  as_of             date    NOT NULL,
  published_at      timestamptz,                -- null = draft, never shown publicly
  UNIQUE (subject_type, subject_id, layer, version)
);

-- Latest published version of each layer per subject.
CREATE VIEW current_layer_scores AS
SELECT DISTINCT ON (subject_type, subject_id, layer) *
FROM layer_scores
WHERE published_at IS NOT NULL
ORDER BY subject_type, subject_id, layer, version DESC;

CREATE TABLE nextmillion_scores (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type       text NOT NULL CHECK (subject_type IN ('project','developer')),
  subject_id         uuid NOT NULL,
  total              numeric(5,1) NOT NULL,
  grade              text NOT NULL,
  weighting_version  integer NOT NULL,
  bands_version      integer NOT NULL,
  inputs             jsonb NOT NULL,            -- snapshot of layer scores used (reproducibility)
  previous_total     numeric(5,1),
  is_current         boolean NOT NULL DEFAULT true,
  computed_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX nm_scores_one_current ON nextmillion_scores (subject_type, subject_id) WHERE is_current;

CREATE TABLE projections (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id),
  conservative  numeric(5,2) NOT NULL,
  base          numeric(5,2) NOT NULL,
  optimistic    numeric(5,2) NOT NULL,
  assumptions   text NOT NULL,                  -- required: every projection shows its assumptions
  horizon_years integer NOT NULL CHECK (horizon_years > 0),
  model_version text NOT NULL,
  as_of         date NOT NULL,
  is_current    boolean NOT NULL DEFAULT true,
  CHECK (conservative <= base AND base <= optimistic)
);
CREATE UNIQUE INDEX projections_one_current ON projections (project_id) WHERE is_current;

CREATE TABLE evidence_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type  text NOT NULL CHECK (subject_type IN ('project','developer')),
  subject_id    uuid NOT NULL,
  layer         text NOT NULL,
  fact          text NOT NULL,
  source_id     uuid NOT NULL REFERENCES data_sources(id),
  source_url    text,
  date          date NOT NULL,
  verified_by   text
);

CREATE TABLE developer_delivery_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id  uuid NOT NULL REFERENCES developers(id),
  delivered     integer NOT NULL CHECK (delivered >= 0),
  delayed       integer NOT NULL CHECK (delayed >= 0),
  ongoing       integer NOT NULL CHECK (ongoing >= 0),
  source_id     uuid NOT NULL REFERENCES data_sources(id),
  as_of         date NOT NULL
);
CREATE INDEX delivery_dev_idx ON developer_delivery_records (developer_id, as_of DESC);

-- ───────────────────────── Report requests ─────────────────────────
CREATE TABLE report_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE,
  user_id           uuid NOT NULL REFERENCES users(id),
  project_id        uuid REFERENCES projects(id),
  project_name_text text,
  type              text NOT NULL CHECK (type IN ('lite','full')),
  status            text NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('requested','verified','awaiting_payment','in_research',
                                      'in_review','ready','delivered','closed')),
  free_flag         boolean NOT NULL DEFAULT false,
  payment_id        uuid,
  assigned_analyst  text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (project_id IS NOT NULL OR project_name_text IS NOT NULL)
);
CREATE INDEX report_requests_user_idx ON report_requests (user_id, created_at DESC);

CREATE TABLE report_status_log (
  id          bigserial PRIMARY KEY,
  request_id  uuid NOT NULL REFERENCES report_requests(id),
  from_status text,
  to_status   text NOT NULL,
  actor       text NOT NULL,
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leads (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES report_requests(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  user_type   text NOT NULL,
  source      text NOT NULL DEFAULT 'request_form',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- One row per phone number that has used its free report. The unique key is the
-- guarantee that a free Report Lite is granted exactly once per verified number.
CREATE TABLE free_report_claims (
  phone             text PRIMARY KEY,
  request_id        uuid NOT NULL REFERENCES report_requests(id),
  granted_at        timestamptz NOT NULL DEFAULT now(),
  exception_reason  text,
  granted_by        text
);

CREATE TABLE otp_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone        text NOT NULL,
  request_id   uuid REFERENCES report_requests(id),
  channel      text NOT NULL CHECK (channel IN ('whatsapp','sms')),
  code_hash    text NOT NULL,
  expires_at   timestamptz NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  consumed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_phone_idx ON otp_challenges (phone, created_at DESC);

-- ───────────────────────── Misc ─────────────────────────
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid REFERENCES users(id),
  channel    text NOT NULL,
  template   text NOT NULL,
  status     text NOT NULL CHECK (status IN ('sent','failed')),
  error      text,
  sent_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE enquiries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('developer_audit','magazine_copy','general','builder_correction')),
  contact    jsonb NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  status     text NOT NULL DEFAULT 'new',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shared_comparisons (
  code        text PRIMARY KEY,
  project_ids uuid[] NOT NULL UNIQUE,
  hits        integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE analytics_events (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL,
  props      jsonb NOT NULL DEFAULT '{}',
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  actor      text NOT NULL,
  action     text NOT NULL,
  entity     text NOT NULL,
  before     jsonb,
  after      jsonb,
  at         timestamptz NOT NULL DEFAULT now()
);
