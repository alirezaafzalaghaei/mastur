-- Mastur SQLite schema

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  username TEXT NOT NULL CHECK(length(username) <= 16),
  avatar_id TEXT NOT NULL,
  reply_to_id INTEGER DEFAULT NULL,
  message TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  device_id TEXT DEFAULT NULL,
  client_id TEXT DEFAULT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_room_client ON chat_messages (room_id, client_id);
CREATE INDEX IF NOT EXISTS room_id_created_at_idx ON chat_messages (room_id, created_at);
CREATE INDEX IF NOT EXISTS device_id_idx ON chat_messages (device_id);
CREATE INDEX IF NOT EXISTS created_at_idx ON chat_messages (created_at);

CREATE TABLE IF NOT EXISTS chat_rooms (
  room_hash TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  ttl_minutes INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS room_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_hash TEXT NOT NULL,
  username TEXT NOT NULL CHECK(length(username) <= 16),
  avatar_id TEXT NOT NULL DEFAULT '',
  joined_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS pow_used (
  challenge TEXT PRIMARY KEY,
  used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS pow_used_at_idx ON pow_used (used_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket TEXT NOT NULL,
  hit_at DATETIME NOT NULL,
  weight INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS rate_limits_bucket_hit_idx ON rate_limits (bucket, hit_at);
CREATE INDEX IF NOT EXISTS rate_limits_hit_at_idx ON rate_limits (hit_at);

CREATE TABLE IF NOT EXISTS room_uploads (
  filename TEXT PRIMARY KEY,
  room_hash TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS room_uploads_expires_at_idx ON room_uploads (expires_at);
CREATE INDEX IF NOT EXISTS room_uploads_room_hash_idx ON room_uploads (room_hash);
