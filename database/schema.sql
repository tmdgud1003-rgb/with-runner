CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  profile_image_url TEXT,
  role TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
  tier TEXT NOT NULL DEFAULT 'IRON'
    CHECK (tier IN ('IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND', 'CHALLENGER')),
  cp_score INTEGER NOT NULL DEFAULT 0 CHECK (cp_score >= 0),
  streak_days INTEGER NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  last_attended_date DATE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS run_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_mode TEXT NOT NULL CHECK (run_mode IN ('FREE', 'TIER_TEST')),
  target_pace NUMERIC(8, 2),
  is_passed BOOLEAN NOT NULL DEFAULT FALSE,
  distance_km NUMERIC(10, 3) NOT NULL CHECK (distance_km > 0),
  duration_sec INTEGER NOT NULL CHECK (duration_sec > 0),
  avg_pace NUMERIC(8, 2) NOT NULL CHECK (avg_pace > 0),
  avg_spm NUMERIC(6, 2),
  route_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS raids (
  id BIGSERIAL PRIMARY KEY,
  boss_name TEXT NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id),
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  difficulty_tier TEXT NOT NULL
    CHECK (difficulty_tier IN ('IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND', 'CHALLENGER')),
  target_km_per_user NUMERIC(10, 3) NOT NULL CHECK (target_km_per_user > 0),
  total_hp_km NUMERIC(12, 3) NOT NULL DEFAULT 0 CHECK (total_hp_km >= 0),
  remaining_hp_km NUMERIC(12, 3) NOT NULL DEFAULT 0 CHECK (remaining_hp_km >= 0),
  status TEXT NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED', 'WAITING', 'RUNNING', 'CLEARED', 'FAILED')),
  CHECK (end_time > start_time),
  CHECK (remaining_hp_km <= total_hp_km)
);

CREATE TABLE IF NOT EXISTS raid_participants (
  id BIGSERIAL PRIMARY KEY,
  raid_id BIGINT NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contributed_km NUMERIC(10, 3) NOT NULL DEFAULT 0 CHECK (contributed_km >= 0),
  cheat_warnings INTEGER NOT NULL DEFAULT 0 CHECK (cheat_warnings >= 0),
  is_disqualified BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (raid_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_run_logs_user_created
  ON run_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_raid_participants_user
  ON raid_participants (user_id);
CREATE INDEX IF NOT EXISTS idx_raids_status_start
  ON raids (status, start_time);
