-- Up Migration
-- Google Classroom integration: optional (hidden entirely when GOOGLE_CLIENT_ID is unset).

-- One Google account connection per instructor. Tokens are encrypted (AES-256-GCM,
-- TOKEN_ENCRYPTION_KEY) and never logged or returned by the API.
CREATE TABLE IF NOT EXISTS google_connections (
  id                     SERIAL PRIMARY KEY,
  user_id                INTEGER      NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  google_email           VARCHAR(255) NOT NULL,
  encrypted_refresh_token TEXT        NOT NULL,
  encrypted_access_token  TEXT,
  access_token_expires_at TIMESTAMPTZ,
  granted_scopes         TEXT[]       NOT NULL DEFAULT '{}',
  status                 VARCHAR(20)  NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect')),
  last_error             TEXT,
  connected_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- A Gradix group linked to one Google Classroom course (imported "class").
CREATE TABLE IF NOT EXISTS google_course_links (
  id               SERIAL PRIMARY KEY,
  group_id         INTEGER      NOT NULL UNIQUE REFERENCES groups (id) ON DELETE CASCADE,
  google_course_id VARCHAR(100) NOT NULL UNIQUE,
  course_name      VARCHAR(255) NOT NULL,
  section          VARCHAR(255),
  connected_by     INTEGER      REFERENCES users (id) ON DELETE SET NULL,
  last_synced_at   TIMESTAMPTZ,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- A Gradix assessment posted as CourseWork to one linked course.
CREATE TABLE IF NOT EXISTS classroom_coursework_links (
  id                   SERIAL PRIMARY KEY,
  assessment_id        INTEGER      NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  course_link_id       INTEGER      NOT NULL REFERENCES google_course_links (id) ON DELETE CASCADE,
  google_coursework_id VARCHAR(100) NOT NULL,
  max_points           DOUBLE PRECISION NOT NULL,
  due_at               TIMESTAMPTZ,
  -- "automatic": sync after each submission. "manual": only when the instructor clicks Sync grades.
  sync_mode            VARCHAR(20)  NOT NULL DEFAULT 'manual' CHECK (sync_mode IN ('automatic', 'manual')),
  -- "adjusted": difficulty-adjusted percentage scaled to max_points (default). "raw": raw percentage.
  grade_basis          VARCHAR(20)  NOT NULL DEFAULT 'adjusted' CHECK (grade_basis IN ('adjusted', 'raw')),
  -- "draft": draftGrade only. "assigned": assignedGrade and return the submission.
  grade_mode           VARCHAR(20)  NOT NULL DEFAULT 'draft' CHECK (grade_mode IN ('draft', 'assigned')),
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_coursework_links_assessment_course
  ON classroom_coursework_links (assessment_id, course_link_id);

-- Per-student grade sync outcome, kept for the "sync log" / "Retry failed" UI.
CREATE TABLE IF NOT EXISTS classroom_grade_sync_log (
  id                 SERIAL PRIMARY KEY,
  coursework_link_id INTEGER     NOT NULL REFERENCES classroom_coursework_links (id) ON DELETE CASCADE,
  student_id         INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  attempt_id         INTEGER     REFERENCES assessment_attempts (id) ON DELETE SET NULL,
  status             VARCHAR(20) NOT NULL CHECK (status IN ('synced', 'pending', 'failed', 'not_in_course')),
  reason             TEXT,
  synced_at          TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_grade_sync_log_coursework_student
  ON classroom_grade_sync_log (coursework_link_id, student_id);

-- Down Migration
DROP TABLE IF EXISTS classroom_grade_sync_log;
DROP TABLE IF EXISTS classroom_coursework_links;
DROP TABLE IF EXISTS google_course_links;
DROP TABLE IF EXISTS google_connections;
