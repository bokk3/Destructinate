-- Destructinate D1 Schema (Free-Tier Optimized)
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  total_xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  best_score INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  seed INTEGER NOT NULL,
  score INTEGER NOT NULL,
  max_combo INTEGER NOT NULL,
  buildings_collapsed INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (player_id) REFERENCES players(id)
);

CREATE INDEX IF NOT EXISTS idx_runs_leaderboard ON runs(score DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_runs_player ON runs(player_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_players_best ON players(best_score DESC);
