// SQLite schema for homework-check (plain SQL, no ORM — mirrors the
// lazy-food approach of a plain SQLite file for the single-server setup).
// Statements are idempotent; the app runs them once on startup.

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  picture TEXT,
  role TEXT NOT NULL DEFAULT 'kid',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS homework_items (
  id TEXT PRIMARY KEY,
  source_id TEXT UNIQUE NOT NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  due_date TEXT NOT NULL,
  details TEXT,
  assigned_date TEXT,
  done_at TEXT,
  done_by TEXT,
  done_source TEXT,
  completion_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  homework_id TEXT NOT NULL REFERENCES homework_items(id) ON DELETE CASCADE,
  image_path TEXT NOT NULL,
  image_paths TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  ai_done INTEGER,
  ai_correct INTEGER,
  ai_can_verify_correctness INTEGER,
  ai_needs_clearer_photo INTEGER,
  ai_summary TEXT,
  ai_good_parts TEXT,
  ai_needs_work TEXT,
  ai_debug TEXT,
  manual_task_text TEXT,
  ai_used_manual_task INTEGER,
  ai_error TEXT,
  ai_evaluated_at TEXT,
  learning_reason TEXT,
  learning_question TEXT,
  learning_guidance TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(user_id, homework_id)
);

CREATE TABLE IF NOT EXISTS exercise_retries (
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  exercise_key TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deadline INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  answer TEXT NOT NULL,
  photo TEXT,
  hint TEXT NOT NULL DEFAULT '',
  evidence TEXT,
  PRIMARY KEY (submission_id, revision, exercise_key, attempt)
);

CREATE TABLE IF NOT EXISTS homework_checklists (
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  assignment TEXT NOT NULL,
  checklist TEXT NOT NULL,
  PRIMARY KEY (submission_id, revision)
);

CREATE TABLE IF NOT EXISTS homework_text_checks (
  submission_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  checklist_version INTEGER NOT NULL,
  completion_version INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  request TEXT NOT NULL,
  outcome TEXT,
  PRIMARY KEY (submission_id, revision, request_id),
  FOREIGN KEY (submission_id, revision) REFERENCES homework_checklists(submission_id, revision) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS homework_events (
  id TEXT PRIMARY KEY,
  homework_id TEXT NOT NULL REFERENCES homework_items(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  reason TEXT,
  action TEXT,
  submission_revision INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_homework_events_date ON homework_events(created_at);

CREATE TABLE IF NOT EXISTS homework_help_requests (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  homework_id TEXT NOT NULL REFERENCES homework_items(id) ON DELETE CASCADE,
  part TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, homework_id)
);

CREATE TABLE IF NOT EXISTS tutor_usage (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  window_started INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tutor_exchanges (
  id INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  question TEXT NOT NULL,
  guidance TEXT NOT NULL,
  history_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tutor_exchanges_conversation ON tutor_exchanges(user_id, conversation_id, id);

CREATE TABLE IF NOT EXISTS assessment_items (
  id TEXT PRIMARY KEY,
  source_id TEXT UNIQUE NOT NULL,
  assessment_date TEXT NOT NULL,
  assessment_type TEXT NOT NULL,
  group_name TEXT NOT NULL,
  topic TEXT NOT NULL,
  entered_date TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS message_items (
  id TEXT PRIMARY KEY,
  source_id TEXT UNIQUE NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES message_items(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  source_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(message_id, source_path)
);

CREATE TABLE IF NOT EXISTS message_reads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES message_items(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE IF NOT EXISTS remark_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('praise', 'concern', 'info', 'unknown')),
  occurred_at TEXT NOT NULL,
  subject TEXT NOT NULL,
  teacher TEXT NOT NULL,
  body TEXT NOT NULL,
  announcement_day TEXT
);

CREATE TABLE IF NOT EXISTS remark_import (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1)
);

CREATE TABLE IF NOT EXISTS remark_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remark_id TEXT NOT NULL REFERENCES remark_items(id) ON DELETE CASCADE,
  read_at TEXT,
  announced_at TEXT,
  PRIMARY KEY (user_id, remark_id)
);

CREATE TABLE IF NOT EXISTS scrape_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  items_added INTEGER NOT NULL DEFAULT 0,
  items_changed INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_homework_due_date ON homework_items(due_date);
CREATE INDEX IF NOT EXISTS idx_submissions_homework ON submissions(homework_id);
CREATE INDEX IF NOT EXISTS idx_assessment_date ON assessment_items(assessment_date);
CREATE INDEX IF NOT EXISTS idx_message_received_at ON message_items(received_at DESC);
CREATE INDEX IF NOT EXISTS idx_message_attachments_message ON message_attachments(message_id);
CREATE INDEX IF NOT EXISTS idx_message_reads_message ON message_reads(message_id);
CREATE INDEX IF NOT EXISTS idx_remarks_announcement ON remark_items(announcement_day, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_remark_receipts_remark ON remark_receipts(remark_id);
`;
