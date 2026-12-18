export const SIM_TICK_RATE = 60;
export const FIXED_DT = 1 / SIM_TICK_RATE;
export const MAX_ACCUMULATOR = 0.1; // Max 6 catch-up ticks per frame

export const MAX_DPR = 1.75;
export const MAX_FRAMEBUFFER_PIXELS = 2_200_000; // Prevents high-DPI tablet WebGL tile OOM
export const TARGET_MAX_FRAME_MS = 20;
export const MAX_ACTIVE_DEBRIS = 900;
export const MAX_DRAW_CALLS_BUDGET = 40;

export const DEFAULT_WORLD_SEED = 0x534d4153; // "SMAS"
export const GRAVITY = -38;
export const BLITZ_DURATION_SECONDS = 120;

export const CITY_GRID_RADIUS = 2; // 5x5 city blocks (-2..2)
export const BLOCK_PITCH = 36; // 26m sidewalk island + 10m avenue
export const SIDEWALK_SIZE = 26;
export const SIDEWALK_HEIGHT = 0.28;
export const CELL_SIZE = 3.0;
export const ARENA_HALF_EXTENT = 96;
