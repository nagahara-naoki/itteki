/**
 * Physical, geometric, and simulation constants for ATO ITTEKI.
 * Units: millimeters (mm), milliliters (ml = 1,000 mm^3), seconds (s), degrees (deg).
 * Three.js world unit scale: 1 world unit = 10 mm (1 cm).
 */

export const FIXED_DT = 1 / 120;
export const MAX_SUBSTEPS = 8;
export const MM_TO_WORLD = 0.1;
export const WORLD_TO_MM = 10.0;

export const GRAVITY_MM_S2 = 9800.0;

// Section 3: Glass dimensions & volume parameters
export const GLASS_INNER_RADIUS = 35.0; // mm (diameter 70.0 mm)
export const GLASS_INNER_HEIGHT = 80.0; // mm (y = 0 bottom -> y = 80.0 rim)
export const GLASS_WALL_THICKNESS = 3.2; // mm
export const GLASS_RIM_AREA = 3848.45; // mm^2 (pi * 35^2)
export const BRIM_VOLUME = 307.88; // ml (corresponds to T = 70.0%)
export const SUB_BRIM_SPAN_ML = 10.26; // ml span mapping [V_brim - 10.26, V_brim] -> [0%, 70%]

export const BASE_MAX_DOME_HEIGHT = 3.40; // mm (h_max0)
export const BASE_MAX_CAP_VOLUME = 7.65; // ml (V_cap_max0, T = 70% -> 100%)
export const INITIAL_WATER_VOLUME = 302.75; // ml (Round 1 start -> T = 35.0%)

export const ROUND_INITIAL_TENSIONS = [35.0, 55.0, 68.0] as const;
export const DUEL_INITIAL_TENSION = 58.0;

export const DROP_HEIGHT_MIN = 84.5; // mm
export const DROP_HEIGHT_MAX = 145.0; // mm
export const DEFAULT_DROP_CLEARANCE_MM = 6.0; // mm above surface

// Section 4.1 & 4.2: Effective surface tension & static meniscus profile
export const SIGMA_MIN = 0.35;
export const SIGMA_MAX = 1.15;
export const SIGMA_DETERGENT_PENALTY = 0.25;
export const SIGMA_SUGAR_RECOVERY = 0.03;

export const DOME_PROFILE_P = 3.2;
export const DOME_HEIGHT_VOLUME_FACTOR = (DOME_PROFILE_P + 2.0) / DOME_PROFILE_P; // 1.625
export const SUB_BRIM_CONCAVE_RIM_MM = 0.25;

// Section 4.3: 64x64 2D Shallow-water RippleField
export const RIPPLE_GRID_SIZE = 64;
export const RIPPLE_WAVE_SPEED = 185.0; // mm/s
export const RIPPLE_BASE_DAMPING = 2.8; // /s
export const RIPPLE_SUGAR_DAMPING_BONUS = 0.45; // /s per dissolved sugar cube
export const RIPPLE_WALL_REFLECTION = 0.82;
export const RIPPLE_INTERNAL_SUBSTEPS = 3; // Ensures CFL = c*(dt/3)/dx = 0.47 < 0.707

// Section 4.4: Impact shock wave energy
export const IMPACT_REF_VELOCITY = 750.0; // mm/s
export const IMPACT_VELOCITY_EXPONENT = 1.15;
export const COIN_ANGLE_MIN_FACTOR = 0.18;
export const COIN_ANGLE_COS2_WEIGHT = 0.82;

// Section 4.5: 360-deg Rim Breach & Brinkmanship Slow-Mo
export const RIM_SECTORS = 72; // 5 deg per sector
export const WAVE_LOAD_MULTIPLIER = 1.35; // alpha_wave
export const FLOATING_RIM_CONTACT_DIST_MM = 2.0; // mm from inner wall
export const FLOATING_RIM_PENALTY_MM = 0.38; // mm
export const OVERFLOW_CONSECUTIVE_STEPS = 10; // 0.0833 s @ 120Hz
export const OVERFLOW_INSTANT_MULTIPLIER = 1.12; // 1.12 * h_max
export const BRINK_ZONE_MIN_RATIO = 0.92; // 0.92 * h_max
export const BRINK_SLOWMO_DURATION_S = 0.6; // s
export const BRINK_SLOWMO_TIME_SCALE = 0.25;

// Section 6: Scoring & Cash-out
export const SHOT_SETTLE_TIME_S = 1.2; // s
export const CASH_OUT_MIN_TENSION = 75.0; // %
export const RED_ZONE_TENSION = 85.0; // %
export const GODLIKE_SIP_TENSION = 95.0; // %
export const GODLIKE_SIP_BONUS_MULT = 1.25;

/**
 * Deterministic 1e-6 rounding used for cross-platform breach boundary comparisons.
 */
export function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Converts target initial tension T (in [0, 70]) to initial water volume (ml).
 */
export function tensionToInitialVolumeMl(targetTension: number): number {
  if (targetTension <= 70.0) {
    const ratio = clamp(targetTension / 70.0, 0.0, 1.0);
    return round6(BRIM_VOLUME - SUB_BRIM_SPAN_ML + SUB_BRIM_SPAN_ML * ratio);
  }
  const excessRatio = (targetTension - 70.0) / 30.0;
  return round6(BRIM_VOLUME + excessRatio * BASE_MAX_CAP_VOLUME);
}
