CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  name TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'id',
  nickname TEXT,
  ai_nickname TEXT,
  memory_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE sessions (
  access_hash TEXT PRIMARY KEY,
  refresh_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_until INTEGER NOT NULL,
  refresh_until INTEGER NOT NULL
);
CREATE INDEX sessions_expire ON sessions(refresh_until);
CREATE TABLE verification (
  email TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  password_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  PRIMARY KEY (email,purpose)
);
CREATE INDEX verification_expire ON verification(created);
