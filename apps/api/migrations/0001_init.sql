-- Initial schema. Times are Unix seconds (INTEGER). Ids are random and opaque.

CREATE TABLE owners (
  id           TEXT PRIMARY KEY,
  cookie_hash  TEXT NOT NULL UNIQUE,
  tier         TEXT NOT NULL DEFAULT 'anonymous',
  invite_id    TEXT,
  disabled_at  INTEGER,
  created_at   INTEGER NOT NULL,
  last_job_at  INTEGER
);

CREATE TABLE invites (
  id          TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL UNIQUE,
  tier        TEXT NOT NULL,
  max_uses    INTEGER NOT NULL,
  used        INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER,
  note        TEXT
);

CREATE TABLE workers (
  id                TEXT PRIMARY KEY,
  token_hash        TEXT NOT NULL UNIQUE,
  pipeline_version  TEXT,
  arch              TEXT,
  last_seen_at      INTEGER,
  speed_ewma        REAL,
  bad_streak        INTEGER NOT NULL DEFAULT 0,
  quarantined_at    INTEGER,
  disabled          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE jobs (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL REFERENCES owners(id),
  tier                 TEXT NOT NULL,
  status               TEXT NOT NULL,   -- awaiting_upload | queued | processing | succeeded | failed | cancelled | expired
  priority             INTEGER NOT NULL DEFAULT 0,
  sched_key            INTEGER NOT NULL, -- order within a priority (creation time, ms)

  -- lease protocol
  lease_epoch          INTEGER NOT NULL DEFAULT 0, -- rises on every claim; fencing only
  failures             INTEGER NOT NULL DEFAULT 0, -- attempts that died
  max_failures         INTEGER NOT NULL,
  infra_retries        INTEGER NOT NULL DEFAULT 0,
  lease_owner          TEXT,             -- worker process instance id
  lease_worker         TEXT,             -- workers.id
  lease_expires_at     INTEGER,
  attempt_deadline_at  INTEGER,
  run_after            INTEGER NOT NULL DEFAULT 0,

  -- upload (ciphertext only)
  source_bytes         INTEGER NOT NULL, -- plaintext size declared by the browser
  part_count           INTEGER NOT NULL,
  part_bytes           INTEGER NOT NULL, -- plaintext bytes per part
  upload_id            TEXT,             -- multipart upload handle; NULL for single-part
  upload_parts         TEXT NOT NULL DEFAULT '{}', -- JSON: part number -> {etag, bytes}
  key_envelope         TEXT NOT NULL,    -- content key wrapped to the audio pool key (age, base64)
  transcript_recipient TEXT NOT NULL,    -- age public key the transcript is sealed to

  duration_declared_s  INTEGER,
  duration_actual_s    INTEGER,
  progress             REAL,
  pipeline_version     TEXT,
  error_class          TEXT,
  error_code           TEXT,

  token_hash           TEXT NOT NULL,    -- hash of the private link's access token
  idempotency_key      TEXT,

  created_at           INTEGER NOT NULL,
  queued_at            INTEGER,
  started_at           INTEGER,
  finished_at          INTEGER,
  upload_expires_at    INTEGER NOT NULL,
  max_wait_until       INTEGER,
  purge_audio_after    INTEGER,
  purge_after          INTEGER
);

-- The claim query's two branches both match a term of this predicate, which is
-- what lets SQLite use a partial index (https://www.sqlite.org/partialindex.html).
CREATE INDEX jobs_live ON jobs(status, priority DESC, sched_key)
  WHERE status = 'queued' OR status = 'processing';
CREATE INDEX jobs_owner ON jobs(owner_id, created_at);
CREATE INDEX jobs_created ON jobs(created_at);
CREATE UNIQUE INDEX jobs_idempotency ON jobs(owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE transcripts (
  job_id      TEXT PRIMARY KEY REFERENCES jobs(id),
  format      TEXT NOT NULL,   -- 'age-v1'
  ciphertext  BLOB NOT NULL,
  bytes       INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Object-store requests issued by the control plane, per UTC day and month.
-- These cannot be derived from job rows, and Oracle caps them monthly.
CREATE TABLE usage (
  period  TEXT NOT NULL,  -- '2026-12-19' or '2026-12'
  key     TEXT NOT NULL,  -- 'storage_requests'
  value   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (period, key)
);
