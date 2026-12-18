-- Global 2-4 Player PvP Room Directory
CREATE TABLE IF NOT EXISTS pvp_rooms (
  room_id TEXT PRIMARY KEY,
  room_name TEXT NOT NULL,
  host_peer_id TEXT NOT NULL,
  host_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  target_kos INTEGER NOT NULL DEFAULT 5,
  player_count INTEGER NOT NULL DEFAULT 1,
  max_players INTEGER NOT NULL DEFAULT 4,
  is_quick_match INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pvp_rooms_seen ON pvp_rooms(last_seen DESC);
