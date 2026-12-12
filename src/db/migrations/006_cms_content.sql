CREATE TABLE IF NOT EXISTS cms_sections (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  page TEXT,
  component BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'draft',
  revision INT NOT NULL DEFAULT 1,
  draft_content JSONB NOT NULL DEFAULT '{}'::jsonb,
  published_content JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cms_section_history (
  id SERIAL PRIMARY KEY,
  section_key TEXT NOT NULL REFERENCES cms_sections(key) ON DELETE CASCADE,
  revision INT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  content JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_records (
  id TEXT NOT NULL,
  collection TEXT NOT NULL,
  slug TEXT,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  revision INT NOT NULL DEFAULT 1,
  draft_content JSONB NOT NULL DEFAULT '{}'::jsonb,
  published_content JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  PRIMARY KEY (collection, id)
);

CREATE INDEX IF NOT EXISTS cms_records_collection_status_idx ON cms_records (collection, status);

CREATE TABLE IF NOT EXISTS cms_record_history (
  id SERIAL PRIMARY KEY,
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  revision INT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  content JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_media (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INT NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  alt TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  data BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
