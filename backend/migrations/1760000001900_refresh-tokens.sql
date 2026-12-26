-- Up Migration
-- Session-expiry fix: a short-lived JWT access token (15 min) plus a long-lived, rotating refresh
-- token stored only as a hash and handed to the browser as an httpOnly cookie, so the frontend can
-- renew a session silently instead of logging a student out mid-exam or mid-live-session.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  replaced_by_hash CHAR(64)
);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);

-- Down Migration
DROP TABLE IF EXISTS refresh_tokens;
