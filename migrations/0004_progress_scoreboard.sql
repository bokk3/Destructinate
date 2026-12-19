-- D1 Migration 0004: Persistent Career Stats, 10 Missions, 20 Achievements & PvP Scoreboard

CREATE TABLE IF NOT EXISTS player_progress (
  player_id TEXT PRIMARY KEY,
  stats_json TEXT NOT NULL DEFAULT '{}',
  completed_missions_json TEXT NOT NULL DEFAULT '[]',
  unlocked_achievements_json TEXT NOT NULL DEFAULT '[]',
  missions_completed INTEGER NOT NULL DEFAULT 0,
  achievements_unlocked INTEGER NOT NULL DEFAULT 0,
  pvp_kos INTEGER NOT NULL DEFAULT 0,
  pvp_wins INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_progress_pvp ON player_progress(pvp_wins DESC, pvp_kos DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_players_career ON players(total_xp DESC, best_score DESC);
