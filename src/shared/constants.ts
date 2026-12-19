export const SIM_TICK_RATE = 60;
export const FIXED_DT = 1 / SIM_TICK_RATE;
export const MAX_ACCUMULATOR = 0.1; // Max 6 catch-up ticks per frame

export const MAX_DPR = 2.0;
export const MAX_FRAMEBUFFER_PIXELS = 6_200_000;
export const TARGET_MAX_FRAME_MS = 22;
export const MAX_ACTIVE_DEBRIS = 2200;
export const MAX_DRAW_CALLS_BUDGET = 40;

export const DEFAULT_WORLD_SEED = 0x534d4153; // "SMAS"
export const GRAVITY = -38;
export const BLITZ_DURATION_SECONDS = 120;

export const CITY_GRID_RADIUS = 2; // 5x5 city blocks (-2..2)
export const BLOCK_PITCH = 36; // 26m sidewalk island + 10m avenue
export const SIDEWALK_SIZE = 26;
export const SIDEWALK_HEIGHT = 0.28;
export const MACRO_CELL_SIZE = 3.0;
export const CELL_SIZE = 1.5;
export const ARENA_HALF_EXTENT = 96;

// Shooter: ammo, hitscan gun, and destruction-driven ammo drops
export const MAX_AMMO = 40;
export const STARTING_AMMO = 6;
export const FIRE_COOLDOWN_SECONDS = 0.16;
export const FIRE_RANGE = 70;
export const AUTO_AIM_CONE_COS = Math.cos((18 * Math.PI) / 180);
export const SHOT_DAMAGE = 12;
export const SHOT_BUILDING_RADIUS = 1.4;
export const SHOT_BUILDING_RANGE_FRACTION = 0.5;
export const AMMO_DROPS_PER_BUILDING = 3;
export const AMMO_PER_DROP = 3;
export const MAX_AMMO_DROPS = 24;
export const AMMO_DROP_TTL_SECONDS = 25;
export const AMMO_PICKUP_RADIUS = 3.2;

// 2120 floating city: finite platform over infinite mist
export const PLATFORM_HALF_EXTENT = 100;
export const VOID_Y = -60;
export const EDGE_WALK_MARGIN = 34;

// Climbing: grip stamina
export const MAX_GRIP = 1;
export const GRIP_REGEN_PER_SEC = 1.4;
export const GRIP_BASE_CLIMB_DRAIN = 0.3;
export const GRIP_HANG_DRAIN = 0.05;
export const GRIP_TRAVERSE_DRAIN = 0.09;
export const GRIP_WALLKICK_REFUND = 0.22;
export const GRIP_EXHAUST_LOCK_SECONDS = 0.9;
