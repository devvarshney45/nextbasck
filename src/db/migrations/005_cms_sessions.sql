CREATE TABLE cms_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE INDEX cms_sessions_expires_at_idx ON cms_sessions (expires_at);
