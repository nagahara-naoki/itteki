import {
  BASE_MAX_CAP_VOLUME,
  BASE_MAX_DOME_HEIGHT,
  BRIM_VOLUME,
  BRINK_SLOWMO_DURATION_S,
  BRINK_SLOWMO_TIME_SCALE,
  BRINK_ZONE_MIN_RATIO,
  COIN_ANGLE_COS2_WEIGHT,
  COIN_ANGLE_MIN_FACTOR,
  DOME_HEIGHT_VOLUME_FACTOR,
  DOME_PROFILE_P,
  DROP_HEIGHT_MAX,
  DROP_HEIGHT_MIN,
  DUEL_INITIAL_TENSION,
  FIXED_DT,
  FLOATING_RIM_CONTACT_DIST_MM,
  FLOATING_RIM_PENALTY_MM,
  GLASS_INNER_HEIGHT,
  GLASS_INNER_RADIUS,
  GLASS_RIM_AREA,
  GRAVITY_MM_S2,
  IMPACT_REF_VELOCITY,
  IMPACT_VELOCITY_EXPONENT,
  OVERFLOW_CONSECUTIVE_STEPS,
  OVERFLOW_INSTANT_MULTIPLIER,
  RIM_SECTORS,
  RIPPLE_BASE_DAMPING,
  RIPPLE_SUGAR_DAMPING_BONUS,
  ROUND_INITIAL_TENSIONS,
  SHOT_SETTLE_TIME_S,
  SIGMA_DETERGENT_PENALTY,
  SIGMA_MAX,
  SIGMA_MIN,
  SIGMA_SUGAR_RECOVERY,
  SUB_BRIM_SPAN_ML,
  WAVE_LOAD_MULTIPLIER,
  clamp,
  round6,
  tensionToInitialVolumeMl,
} from './constants.ts';
import { ITEM_CATALOG, drawDraftHand, type ItemId } from './ItemCatalog.ts';
import { Prng } from './Prng.ts';
import { ReplayRecorder, type GameMode, type ReplayLog } from './ReplayRecorder.ts';
import { RippleField } from './RippleField.ts';
import {
  canCashOut,
  computeCashOut,
  computeShotScore,
  type CashOutResult,
  type ShotScoreBreakdown,
} from './ScoreEngine.ts';

export type GamePhase =
  | 'AIMING'
  | 'DROPPING'
  | 'SETTLING'
  | 'BRINK_SLOWMO'
  | 'OVERFLOW'
  | 'RUN_COMPLETE';

export interface FallingPieceState {
  readonly uid: number;
  readonly slotIndex: 0 | 1 | 2;
  readonly itemId: ItemId;
  readonly xMm: number;
  readonly zMm: number;
  readonly releaseYMm: number;
  yMm: number;
  prevYMm: number;
  vyMmS: number;
  readonly tiltDeg: number;
  readonly yawRad: number;
}

export interface PlacedItemState {
  readonly uid: number;
  readonly itemId: ItemId;
  xMm: number;
  yMm: number;
  zMm: number;
  prevXMm: number;
  prevYMm: number;
  prevZMm: number;
  vxMmS: number;
  vzMmS: number;
  readonly tiltDeg: number;
  readonly yawRad: number;
  ageS: number;
  isFloating: boolean;
  currentRadiusMm: number;
  currentScale: number;
  currentDisplacedMl: number;
  absorbedWaterMl: number;
  maxAbsorbableMl: number;
  dissolveProgress: number;
  effectCompleted: boolean;
}

export interface DelayedWaveImpulse {
  stepsRemaining: number;
  readonly xMm: number;
  readonly zMm: number;
  readonly amplitudeMm: number;
  readonly sigmaMm: number;
}

export interface DropPrediction {
  readonly clampedXMm: number;
  readonly clampedZMm: number;
  readonly clampedReleaseYMm: number;
  readonly surfaceYMm: number;
  readonly clearanceMm: number;
  readonly impactVelocityMmS: number;
  readonly angleFactor: number;
  readonly impactAmplitudeMm: number;
  readonly willFloatCoin1: boolean;
  readonly isSilentAngle: boolean;
}

export type CoreSimEvent =
  | {
      readonly type: 'IMPACT';
      readonly uid: number;
      readonly itemId: ItemId;
      readonly xMm: number;
      readonly yMm: number;
      readonly zMm: number;
      readonly tiltDeg: number;
      readonly yawRad: number;
      readonly impactVelocityMmS: number;
      readonly impactAmplitudeMm: number;
      readonly floated: boolean;
      readonly tensionPercent: number;
    }
  | {
      readonly type: 'FLOATING_COIN_SANK';
      readonly uid: number;
      readonly xMm: number;
      readonly zMm: number;
    }
  | {
      readonly type: 'SPONGE_SQUEEZED';
      readonly uid: number;
      readonly squeezedMl: number;
      readonly xMm: number;
      readonly zMm: number;
    }
  | {
      readonly type: 'BRINK_ENTERED';
      readonly peakSector: number;
      readonly peakAzimuthRad: number;
      readonly loadRatio: number;
    }
  | {
      readonly type: 'BRINK_SURVIVED';
    }
  | {
      readonly type: 'SHOT_SCORED';
      readonly breakdown: ShotScoreBreakdown;
      readonly pendingPot: number;
    }
  | {
      readonly type: 'CASHED_OUT';
      readonly roundCompleted: number;
      readonly result: CashOutResult;
      readonly newBankedScore: number;
      readonly runComplete: boolean;
    }
  | {
      readonly type: 'OVERFLOW';
      readonly breachSector: number;
      readonly breachAzimuthRad: number;
      readonly breachStep: number;
      readonly maxTensionReached: number;
    };

/**
 * Deterministic 120Hz Surface Tension & Meniscus Simulation Core.
 * Completely independent of Three.js, Rapier3D, and DOM APIs.
 */
export class TensionCore {
  public readonly rippleField = new RippleField();
  public readonly recorder: ReplayRecorder;
  private prng: Prng;

  public seed: string;
  public mode: GameMode;
  public phase: GamePhase = 'AIMING';
  public stepCount = 0;

  // Round & Score state
  public round = 1; // 1..3 in STANDARD/DAILY
  public totalRounds = 3;
  public pendingPot = 0;
  public bankedScore = 0;
  public shotsInRound = 0;
  public totalShots = 0;
  public maxTensionReached = 0;

  // 2P Pass & Play Duel state
  public activePlayer: 1 | 2 = 1;
  public winnerPlayer: 1 | 2 | null = null;

  // Fluid & Surface Tension physical state
  public waterVolumeMl = tensionToInitialVolumeMl(ROUND_INITIAL_TENSIONS[0]);
  public detergentCount = 0;
  private activeDetergentPenalty = 0.0; // Smoothly ramps +0.25 over 0.5s per detergent_drop
  public sugarDissolvedCount = 0;
  public iridescenceLevel = 0.0; // 0..1 thin-film rainbow intensity

  // Derived surface values (updated every step, with prev values for render interpolation)
  public sigmaEff = 1.0;
  public maxCapVolumeMl = BASE_MAX_CAP_VOLUME;
  public maxDomeHeightMm = BASE_MAX_DOME_HEIGHT;
  public totalVolumeMl = this.waterVolumeMl;
  public excessVolumeMl = 0.0;
  public tensionPercent = ROUND_INITIAL_TENSIONS[0] as number;
  public prevTensionPercent = ROUND_INITIAL_TENSIONS[0] as number;
  public baseWaterYMm = GLASS_INNER_HEIGHT;
  public prevBaseWaterYMm = GLASS_INNER_HEIGHT;
  public domeCenterHeightMm = 0.0;
  public prevDomeCenterHeightMm = 0.0;
  public dampingGamma = RIPPLE_BASE_DAMPING;

  // 72-sector (5 deg) 360-degree rim monitoring
  public readonly rimLoadsMm = new Float64Array(RIM_SECTORS);
  public readonly rimWaveHeightsMm = new Float64Array(RIM_SECTORS);
  public readonly rimFloatPenaltiesMm = new Float64Array(RIM_SECTORS);
  private readonly rimOverStreak = new Int32Array(RIM_SECTORS);
  public peakRimSector = 0;
  public peakRimAzimuthRad = 0.0;
  public peakRimLoadMm = 0.0;
  public peakRimLoadRatio = 0.0;

  // Breach & Brinkmanship Slow-Mo state
  public breachSector: number | null = null;
  public breachAzimuthRad: number | null = null;
  public breachStep: number | null = null;
  public overflowProgress = 0.0; // 0..1 collapse animation driver

  private brinkSlowMoStepsLeft = 0;
  private brinkCooldownSteps = 0;
  private shotTriggeredBrink = false;

  // Draft hand & Pieces
  public draftHand: [ItemId, ItemId, ItemId] = ['coin_1', 'coin_500', 'sugar_cube'];
  public selectedSlotIndex: 0 | 1 | 2 = 0;
  private nextPieceUid = 1;
  public fallingPiece: FallingPieceState | null = null;
  public placedItems: PlacedItemState[] = [];
  private delayedImpulses: DelayedWaveImpulse[] = [];

  // Shot settlement tracking
  private currentShotMeta: {
    itemId: ItemId;
    tiltDeg: number;
    releaseYMm: number;
    dropClearanceMm: number;
    floatedOnSurface: boolean;
    settleElapsedS: number;
  } | null = null;

  public lastShotBreakdown: ShotScoreBreakdown | null = null;
  private pendingEvents: CoreSimEvent[] = [];

  constructor(seed: string, mode: GameMode = 'STANDARD') {
    this.seed = seed;
    this.mode = mode;
    this.prng = new Prng(seed);
    this.recorder = new ReplayRecorder(seed, mode);
    this.reset(seed, mode);
  }

  /**
   * Zero-allocation fast state reset (< 0.1ms, supporting < 200ms instant retry).
   */
  public reset(seed: string = this.seed, mode: GameMode = this.mode): void {
    this.seed = seed;
    this.mode = mode;
    this.prng = new Prng(seed);
    this.recorder.reset(seed, mode);

    this.phase = 'AIMING';
    this.stepCount = 0;
    this.round = 1;
    this.totalRounds = mode === 'DUEL' ? 1 : 3;
    this.pendingPot = 0;
    this.bankedScore = 0;
    this.shotsInRound = 0;
    this.totalShots = 0;
    this.maxTensionReached = 0;

    this.activePlayer = 1;
    this.winnerPlayer = null;
    this.lastShotBreakdown = null;
    this.pendingEvents.length = 0;

    this.setupGlassForCurrentRound(true);
  }

  private setupGlassForCurrentRound(drawInitialHand: boolean): void {
    this.rippleField.reset();
    const initialTension =
      this.mode === 'DUEL'
        ? DUEL_INITIAL_TENSION
        : (ROUND_INITIAL_TENSIONS[clamp(this.round - 1, 0, 2)] ?? 35.0);

    this.waterVolumeMl = tensionToInitialVolumeMl(initialTension);
    this.detergentCount = 0;
    this.activeDetergentPenalty = 0.0;
    this.sugarDissolvedCount = 0;
    this.iridescenceLevel = 0.0;
    this.dampingGamma = RIPPLE_BASE_DAMPING;

    this.placedItems.length = 0;
    this.delayedImpulses.length = 0;
    this.fallingPiece = null;
    this.currentShotMeta = null;
    this.shotsInRound = 0;

    this.rimLoadsMm.fill(0);
    this.rimWaveHeightsMm.fill(0);
    this.rimFloatPenaltiesMm.fill(0);
    this.rimOverStreak.fill(0);
    this.peakRimSector = 0;
    this.peakRimAzimuthRad = 0;
    this.peakRimLoadMm = 0;
    this.peakRimLoadRatio = 0;

    this.breachSector = null;
    this.breachAzimuthRad = null;
    this.breachStep = null;
    this.overflowProgress = 0.0;
    this.brinkSlowMoStepsLeft = 0;
    this.brinkCooldownSteps = 0;
    this.shotTriggeredBrink = false;

    this.recalculateHydrostatics();
    this.prevTensionPercent = this.tensionPercent;
    this.prevBaseWaterYMm = this.baseWaterYMm;
    this.prevDomeCenterHeightMm = this.domeCenterHeightMm;
    if (this.tensionPercent > this.maxTensionReached) {
      this.maxTensionReached = this.tensionPercent;
    }

    if (drawInitialHand) {
      this.draftHand = drawDraftHand(this.prng, this.tensionPercent);
      this.selectedSlotIndex = 0;
    }
  }

  /**
   * Direct water level setter used by deterministic tests (e.g. AC-1 94% fill verification).
   */
  public setExactTensionForTesting(targetTensionPercent: number): void {
    this.placedItems.length = 0;
    this.detergentCount = 0;
    this.activeDetergentPenalty = 0;
    this.sugarDissolvedCount = 0;
    this.recalculateHydrostatics();

    if (targetTensionPercent <= 70.0) {
      this.waterVolumeMl = tensionToInitialVolumeMl(targetTensionPercent);
    } else {
      const excessMl = ((targetTensionPercent - 70.0) / 30.0) * this.maxCapVolumeMl;
      this.waterVolumeMl = round6(BRIM_VOLUME + excessMl);
    }
    this.recalculateHydrostatics();
    this.prevTensionPercent = this.tensionPercent;
    this.prevBaseWaterYMm = this.baseWaterYMm;
    this.prevDomeCenterHeightMm = this.domeCenterHeightMm;
  }

  public drainEvents(): CoreSimEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const out = [...this.pendingEvents];
    this.pendingEvents.length = 0;
    return out;
  }

  public get isBrinkSlowMo(): boolean {
    return this.phase === 'BRINK_SLOWMO';
  }

  public get timeScale(): number {
    return this.phase === 'BRINK_SLOWMO' ? BRINK_SLOWMO_TIME_SCALE : 1.0;
  }

  public getMaxClampRadiusForItem(itemId: ItemId): number {
    const spec = ITEM_CATALOG[itemId];
    return Math.max(2.0, GLASS_INNER_RADIUS - spec.radiusMm - 0.5);
  }

  public clampDropPosition(
    itemId: ItemId,
    xMm: number,
    zMm: number,
  ): { xMm: number; zMm: number } {
    const maxR = this.getMaxClampRadiusForItem(itemId);
    const r = Math.hypot(xMm, zMm);
    if (r <= maxR || r < 1e-9) {
      return { xMm, zMm };
    }
    const scale = maxR / r;
    return { xMm: xMm * scale, zMm: zMm * scale };
  }

  /**
   * Static meniscus surface height y(x, z) in mm (excluding dynamic ripples).
   */
  public getStaticSurfaceYMm(xMm: number, zMm: number): number {
    const r = Math.min(GLASS_INNER_RADIUS, Math.hypot(xMm, zMm));
    if (this.excessVolumeMl > 0) {
      const u = r / GLASS_INNER_RADIUS;
      const hStatic = this.domeCenterHeightMm * (1.0 - Math.pow(u, DOME_PROFILE_P));
      return GLASS_INNER_HEIGHT + hStatic;
    }
    return this.baseWaterYMm;
  }

  /**
   * Instantaneous surface height y(x, z) in mm including dynamic ripples.
   */
  public getSurfaceYMm(xMm: number, zMm: number): number {
    return this.getStaticSurfaceYMm(xMm, zMm) + this.rippleField.sampleHeight(xMm, zMm);
  }

  /**
   * Computes exact impact velocity, angle factor, and shock amplitude A_impact before or on drop.
   */
  public predictDropOutcome(params: {
    itemId: ItemId;
    xMm: number;
    zMm: number;
    releaseYMm: number;
    tiltDeg: number;
  }): DropPrediction {
    const spec = ITEM_CATALOG[params.itemId];
    const clampedPos = this.clampDropPosition(params.itemId, params.xMm, params.zMm);
    const surfaceYMm = this.getStaticSurfaceYMm(clampedPos.xMm, clampedPos.zMm);
    const minReleaseY = Math.max(DROP_HEIGHT_MIN, surfaceYMm + 1.5);
    const clampedReleaseYMm = clamp(params.releaseYMm, minReleaseY, DROP_HEIGHT_MAX);
    const clearanceMm = Math.max(0.5, clampedReleaseYMm - surfaceYMm);
    const impactVelocityMmS = Math.sqrt(2.0 * GRAVITY_MM_S2 * clearanceMm);

    const tiltClamped = clamp(params.tiltDeg, 0.0, 90.0);
    const tiltRad = (tiltClamped * Math.PI) / 180.0;
    const angleFactor = spec.isCoin
      ? COIN_ANGLE_MIN_FACTOR + COIN_ANGLE_COS2_WEIGHT * Math.pow(Math.cos(tiltRad), 2)
      : 1.0;

    const willFloatCoin1 =
      params.itemId === 'coin_1' && tiltClamped <= 12.0 && clearanceMm <= 12.0;

    const floatDamp = willFloatCoin1 ? 0.35 : 1.0;
    const velocityTerm = Math.pow(
      impactVelocityMmS / IMPACT_REF_VELOCITY,
      IMPACT_VELOCITY_EXPONENT,
    );
    const impactAmplitudeMm = spec.rippleCoeff * velocityTerm * angleFactor * floatDamp;

    return {
      clampedXMm: clampedPos.xMm,
      clampedZMm: clampedPos.zMm,
      clampedReleaseYMm,
      surfaceYMm,
      clearanceMm,
      impactVelocityMmS,
      angleFactor,
      impactAmplitudeMm,
      willFloatCoin1,
      isSilentAngle: spec.isCoin && tiltClamped >= 84.0,
    };
  }

  /**
   * Executes a drop from one of the 3 draft slots (or direct item override for testing).
   */
  public dropPiece(params: {
    slotIndex: 0 | 1 | 2;
    xMm: number;
    zMm: number;
    releaseYMm: number;
    tiltDeg: number;
    yawRad?: number;
    overrideItemId?: ItemId;
  }): boolean {
    if (this.phase !== 'AIMING') {
      return false;
    }

    const itemId = params.overrideItemId ?? this.draftHand[params.slotIndex];
    const yawRad = params.yawRad ?? 0.0;
    const pred = this.predictDropOutcome({
      itemId,
      xMm: params.xMm,
      zMm: params.zMm,
      releaseYMm: params.releaseYMm,
      tiltDeg: params.tiltDeg,
    });

    const tiltClamped = clamp(params.tiltDeg, 0.0, 90.0);
    this.selectedSlotIndex = params.slotIndex;

    this.recorder.recordDrop({
      step: this.stepCount,
      slotIndex: params.slotIndex,
      itemId,
      xMm: pred.clampedXMm,
      zMm: pred.clampedZMm,
      releaseYMm: pred.clampedReleaseYMm,
      tiltDeg: tiltClamped,
      yawRad,
    });

    this.fallingPiece = {
      uid: this.nextPieceUid++,
      slotIndex: params.slotIndex,
      itemId,
      xMm: round6(pred.clampedXMm),
      zMm: round6(pred.clampedZMm),
      releaseYMm: round6(pred.clampedReleaseYMm),
      yMm: round6(pred.clampedReleaseYMm),
      prevYMm: round6(pred.clampedReleaseYMm),
      vyMmS: 0.0,
      tiltDeg: round6(tiltClamped),
      yawRad: round6(yawRad),
    };

    this.shotTriggeredBrink = false;
    this.phase = 'DROPPING';
    return true;
  }

  public canCashOutNow(): boolean {
    if (this.mode === 'DUEL') return false;
    const wavesCalm = this.rippleField.getMaxAbsAmplitude() < 0.25;
    return canCashOut(this.tensionPercent, this.phase === 'AIMING' && wavesCalm);
  }

  /**
   * Executes SIP & BANK cash-out, banking the pending pot and advancing to the next round.
   */
  public cashOut(): CashOutResult | null {
    if (!this.canCashOutNow()) {
      return null;
    }

    this.recorder.recordCashOut(this.stepCount);
    const result = computeCashOut(this.pendingPot, this.tensionPercent);
    this.bankedScore += result.bankedAmount;
    this.pendingPot = 0;

    const completedRound = this.round;
    const isFinalRound = this.round >= this.totalRounds;

    this.pendingEvents.push({
      type: 'CASHED_OUT',
      roundCompleted: completedRound,
      result,
      newBankedScore: this.bankedScore,
      runComplete: isFinalRound,
    });

    if (isFinalRound) {
      this.phase = 'RUN_COMPLETE';
    } else {
      this.round += 1;
      this.phase = 'AIMING';
      this.setupGlassForCurrentRound(true);
    }

    return result;
  }

  /**
   * Main 120Hz fixed-timestep deterministic update.
   */
  public step(dt: number = FIXED_DT): void {
    this.stepCount += 1;

    this.prevTensionPercent = this.tensionPercent;
    this.prevBaseWaterYMm = this.baseWaterYMm;
    this.prevDomeCenterHeightMm = this.domeCenterHeightMm;

    if (this.phase === 'OVERFLOW') {
      this.overflowProgress = Math.min(1.0, this.overflowProgress + dt * 1.8);
      this.domeCenterHeightMm = Math.max(0.0, this.domeCenterHeightMm * Math.exp(-4.5 * dt));
      this.rippleField.step(dt, this.dampingGamma + 2.0);
      return;
    }

    if (this.phase === 'RUN_COMPLETE') {
      this.rippleField.step(dt, this.dampingGamma);
      return;
    }

    // 1. Update falling piece free-fall kinematics
    if (this.phase === 'DROPPING' && this.fallingPiece !== null) {
      const fp = this.fallingPiece;
      fp.prevYMm = fp.yMm;
      fp.vyMmS -= GRAVITY_MM_S2 * dt;
      fp.yMm += fp.vyMmS * dt;

      const surfaceY = this.getSurfaceYMm(fp.xMm, fp.zMm);
      if (fp.yMm <= surfaceY) {
        this.handleWaterImpact(fp, surfaceY);
      }
    }

    // 2. Process delayed secondary wave impulses (e.g. knocked-down floating 1-yen coin)
    for (let i = this.delayedImpulses.length - 1; i >= 0; i--) {
      const imp = this.delayedImpulses[i]!;
      imp.stepsRemaining -= 1;
      if (imp.stepsRemaining <= 0) {
        this.rippleField.addSplashImpulse(imp.xMm, imp.zMm, imp.amplitudeMm, imp.sigmaMm);
        this.delayedImpulses.splice(i, 1);
      }
    }

    // 3. Advance time-evolving items (sugar dissolving, sponge absorbing, detergent spreading, ice drifting)
    this.updatePlacedItems(dt);

    // 4. Recalculate total displaced volume, meniscus height, and fill rate T
    this.recalculateHydrostatics();
    if (this.tensionPercent > this.maxTensionReached) {
      this.maxTensionReached = this.tensionPercent;
    }

    // 5. Advance 64x64 shallow-water wave equation
    this.rippleField.step(dt, this.dampingGamma);

    // 6. Evaluate 72-sector (360 deg) rim load, brinkmanship slow-mo, and breach judgment
    if (this.brinkCooldownSteps > 0) {
      this.brinkCooldownSteps -= 1;
    }
    const didOverflow = this.evaluateRimBreachAndBrink();
    if (didOverflow) {
      return;
    }

    // 7. Manage BRINK_SLOWMO timer & shot settlement scoring
    if (this.phase === 'BRINK_SLOWMO') {
      this.brinkSlowMoStepsLeft -= 1;
      if (this.brinkSlowMoStepsLeft <= 0 || this.peakRimLoadRatio < BRINK_ZONE_MIN_RATIO * 0.94) {
        this.phase = this.currentShotMeta !== null ? 'SETTLING' : 'AIMING';
      }
    }

    if (
      (this.phase === 'SETTLING' || this.phase === 'BRINK_SLOWMO') &&
      this.currentShotMeta !== null
    ) {
      this.currentShotMeta.settleElapsedS += dt;
      const maxWave = this.rippleField.getMaxAbsAmplitude();
      const anyActiveOverStreak = this.hasAnyRimOverStreak();

      const readyToSettle =
        this.phase === 'SETTLING' &&
        !anyActiveOverStreak &&
        this.delayedImpulses.length === 0 &&
        ((this.currentShotMeta.settleElapsedS >= SHOT_SETTLE_TIME_S && maxWave < 0.35) ||
          this.currentShotMeta.settleElapsedS >= 2.1);

      if (readyToSettle) {
        this.finalizeSettledShot();
      }
    }
  }

  private handleWaterImpact(fp: FallingPieceState, surfaceYMm: number): void {
    const spec = ITEM_CATALOG[fp.itemId];
    const clearanceMm = Math.max(0.5, fp.releaseYMm - surfaceYMm);
    const impactVelocityMmS = Math.max(Math.abs(fp.vyMmS), Math.sqrt(2.0 * GRAVITY_MM_S2 * clearanceMm));

    const tiltRad = (fp.tiltDeg * Math.PI) / 180.0;
    const angleFactor = spec.isCoin
      ? COIN_ANGLE_MIN_FACTOR + COIN_ANGLE_COS2_WEIGHT * Math.pow(Math.cos(tiltRad), 2)
      : 1.0;

    const floated = fp.itemId === 'coin_1' && fp.tiltDeg <= 12.0 && clearanceMm <= 12.0;
    const floatDamp = floated ? 0.35 : 1.0;

    const impactAmplitudeMm =
      spec.rippleCoeff *
      Math.pow(impactVelocityMmS / IMPACT_REF_VELOCITY, IMPACT_VELOCITY_EXPONENT) *
      angleFactor *
      floatDamp;

    // Check direct-hit interactions against existing floating items
    for (const other of this.placedItems) {
      const dist = Math.hypot(fp.xMm - other.xMm, fp.zMm - other.zMm);
      if (dist <= spec.radiusMm + other.currentRadiusMm) {
        if (other.itemId === 'coin_1' && other.isFloating) {
          other.isFloating = false;
          other.currentDisplacedMl = ITEM_CATALOG.coin_1.initialVolumeMl;
          this.delayedImpulses.push({
            stepsRemaining: 8,
            xMm: other.xMm,
            zMm: other.zMm,
            amplitudeMm: Math.max(0.38, impactAmplitudeMm * 1.4),
            sigmaMm: ITEM_CATALOG.coin_1.impulseSigmaMm,
          });
          this.pendingEvents.push({
            type: 'FLOATING_COIN_SANK',
            uid: other.uid,
            xMm: other.xMm,
            zMm: other.zMm,
          });
        } else if (other.itemId === 'dry_sponge' && other.absorbedWaterMl > 0.05) {
          const squeezedMl = round6(other.absorbedWaterMl * 0.5);
          other.absorbedWaterMl = round6(other.absorbedWaterMl - squeezedMl);
          other.maxAbsorbableMl = round6(Math.max(0, other.maxAbsorbableMl - squeezedMl));
          this.waterVolumeMl = round6(this.waterVolumeMl + squeezedMl);
          this.rippleField.addSplashImpulse(
            other.xMm,
            other.zMm,
            0.95 + squeezedMl * 0.65,
            9.0,
          );
          this.pendingEvents.push({
            type: 'SPONGE_SQUEEZED',
            uid: other.uid,
            squeezedMl,
            xMm: other.xMm,
            zMm: other.zMm,
          });
        }
      }
    }

    // Add primary splash impulse
    this.rippleField.addSplashImpulse(
      fp.xMm,
      fp.zMm,
      impactAmplitudeMm,
      spec.impulseSigmaMm,
    );

    const isSurfaceFloater =
      floated || fp.itemId === 'crushed_ice' || fp.itemId === 'dry_sponge';

    if (fp.itemId === 'detergent_drop') {
      this.detergentCount += 1;
    }

    const placed: PlacedItemState = {
      uid: fp.uid,
      itemId: fp.itemId,
      xMm: fp.xMm,
      yMm: surfaceYMm,
      zMm: fp.zMm,
      prevXMm: fp.xMm,
      prevYMm: surfaceYMm,
      prevZMm: fp.zMm,
      vxMmS: 0.0,
      vzMmS: 0.0,
      tiltDeg: fp.tiltDeg,
      yawRad: fp.yawRad,
      ageS: 0.0,
      isFloating: isSurfaceFloater,
      currentRadiusMm: spec.radiusMm,
      currentScale: 1.0,
      currentDisplacedMl: floated ? spec.floatingVolumeMl : spec.initialVolumeMl,
      absorbedWaterMl: 0.0,
      maxAbsorbableMl: fp.itemId === 'dry_sponge' ? 1.22 : 0.0,
      dissolveProgress: 0.0,
      effectCompleted: false,
    };

    this.placedItems.push(placed);
    this.fallingPiece = null;
    this.shotsInRound += 1;
    this.totalShots += 1;

    this.recalculateHydrostatics();

    this.currentShotMeta = {
      itemId: fp.itemId,
      tiltDeg: fp.tiltDeg,
      releaseYMm: fp.releaseYMm,
      dropClearanceMm: clearanceMm,
      floatedOnSurface: floated,
      settleElapsedS: 0.0,
    };

    this.phase = 'SETTLING';

    this.pendingEvents.push({
      type: 'IMPACT',
      uid: placed.uid,
      itemId: placed.itemId,
      xMm: placed.xMm,
      yMm: surfaceYMm,
      zMm: placed.zMm,
      tiltDeg: placed.tiltDeg,
      yawRad: placed.yawRad,
      impactVelocityMmS,
      impactAmplitudeMm,
      floated,
      tensionPercent: this.tensionPercent,
    });
  }

  private updatePlacedItems(dt: number): void {
    let targetDetergentPenalty = 0.0;
    let maxIridescence = 0.0;

    for (const item of this.placedItems) {
      item.prevXMm = item.xMm;
      item.prevYMm = item.yMm;
      item.prevZMm = item.zMm;
      item.ageS += dt;

      if (item.itemId === 'sugar_cube') {
        // Dissolves over 8.0s from +2.15 ml down to +0.68 ml
        const progress = clamp(item.ageS / 8.0, 0.0, 1.0);
        item.dissolveProgress = progress;
        item.currentDisplacedMl = 2.15 + (0.68 - 2.15) * progress;
        item.currentScale = 1.0 - 0.58 * progress;
        if (progress >= 1.0 && !item.effectCompleted) {
          item.effectCompleted = true;
          this.sugarDissolvedCount += 1;
          this.dampingGamma =
            RIPPLE_BASE_DAMPING + this.sugarDissolvedCount * RIPPLE_SUGAR_DAMPING_BONUS;
        }
      } else if (item.itemId === 'crushed_ice') {
        // Melts over 20.0s; Archimedes' principle keeps volume contribution at +1.80 ml
        const progress = clamp(item.ageS / 20.0, 0.0, 1.0);
        item.dissolveProgress = progress;
        item.currentScale = Math.max(0.05, 1.0 - progress);
        item.currentRadiusMm = ITEM_CATALOG.crushed_ice.radiusMm * item.currentScale;
        if (progress >= 1.0) {
          item.isFloating = false;
          item.effectCompleted = true;
        }
      } else if (item.itemId === 'dry_sponge') {
        // Absorbs up to 1.22 ml from waterVolumeMl over 4.0s (net -0.95 ml total change)
        const progress = clamp(item.ageS / 4.0, 0.0, 1.0);
        item.dissolveProgress = progress;
        const targetAbsorbed = item.maxAbsorbableMl * progress;
        const deltaAbsorb = targetAbsorbed - item.absorbedWaterMl;
        if (deltaAbsorb > 0) {
          item.absorbedWaterMl += deltaAbsorb;
          this.waterVolumeMl -= deltaAbsorb;
        }
        const swellT = item.maxAbsorbableMl > 0 ? item.absorbedWaterMl / 1.22 : 0;
        item.currentRadiusMm = 4.0 + (7.5 - 4.0) * clamp(swellT, 0, 1);
        item.currentScale = item.currentRadiusMm / 4.0;
      } else if (item.itemId === 'detergent_drop') {
        // Spreads thin-film rainbow oil sheen over 0.5s, reducing sigma_eff by 0.25
        const progress = clamp(item.ageS / 0.5, 0.0, 1.0);
        item.dissolveProgress = progress;
        item.currentScale = Math.max(0.0, 1.0 - progress);
        targetDetergentPenalty += SIGMA_DETERGENT_PENALTY * progress;
        maxIridescence = Math.max(maxIridescence, progress);
      }

      // Horizontal wave-driven drift for surface-floating items
      if (item.isFloating) {
        const grad = this.rippleField.sampleGradient(item.xMm, item.zMm);
        const driftGain = item.itemId === 'crushed_ice' ? 0.26 : 0.18;
        item.vxMmS -= GRAVITY_MM_S2 * driftGain * grad.duDx * dt;
        item.vzMmS -= GRAVITY_MM_S2 * driftGain * grad.duDz * dt;

        const drag = Math.exp(-3.1 * dt);
        item.vxMmS *= drag;
        item.vzMmS *= drag;

        item.xMm += item.vxMmS * dt;
        item.zMm += item.vzMmS * dt;

        const maxR = Math.max(1.0, GLASS_INNER_RADIUS - item.currentRadiusMm - 0.25);
        const r = Math.hypot(item.xMm, item.zMm);
        if (r > maxR && r > 1e-6) {
          const nx = item.xMm / r;
          const nz = item.zMm / r;
          item.xMm = nx * maxR;
          item.zMm = nz * maxR;
          const vDotN = item.vxMmS * nx + item.vzMmS * nz;
          if (vDotN > 0) {
            item.vxMmS -= 1.35 * vDotN * nx;
            item.vzMmS -= 1.35 * vDotN * nz;
          }
        }

        item.yMm = this.getSurfaceYMm(item.xMm, item.zMm);
      } else if (item.itemId !== 'detergent_drop') {
        // Gentle deterministic settling depth fallback when used headless without Rapier3D
        const floorY = ITEM_CATALOG[item.itemId].thicknessMm * 0.5;
        if (item.yMm > floorY) {
          item.yMm = Math.max(floorY, item.yMm - 42.0 * dt);
        }
      }
    }

    // Separate overlapping floating items deterministically
    for (let i = 0; i < this.placedItems.length; i++) {
      const a = this.placedItems[i]!;
      if (!a.isFloating) continue;
      for (let j = i + 1; j < this.placedItems.length; j++) {
        const b = this.placedItems[j]!;
        if (!b.isFloating) continue;
        const dx = b.xMm - a.xMm;
        const dz = b.zMm - a.zMm;
        const dist = Math.hypot(dx, dz);
        const minDist = a.currentRadiusMm + b.currentRadiusMm + 0.4;
        if (dist < minDist && dist > 1e-6) {
          const push = (minDist - dist) * 0.5;
          const nx = dx / dist;
          const nz = dz / dist;
          a.xMm -= nx * push;
          a.zMm -= nz * push;
          b.xMm += nx * push;
          b.zMm += nz * push;
        }
      }
    }

    this.activeDetergentPenalty = targetDetergentPenalty;
    this.iridescenceLevel = this.detergentCount > 0 ? Math.max(this.iridescenceLevel, maxIridescence) : 0.0;
  }

  private recalculateHydrostatics(): void {
    this.sigmaEff = clamp(
      1.0 -
        this.activeDetergentPenalty +
        SIGMA_SUGAR_RECOVERY * this.sugarDissolvedCount,
      SIGMA_MIN,
      SIGMA_MAX,
    );

    this.maxCapVolumeMl = BASE_MAX_CAP_VOLUME * this.sigmaEff;
    this.maxDomeHeightMm = BASE_MAX_DOME_HEIGHT * this.sigmaEff;

    let displacedSumMl = 0.0;
    for (const item of this.placedItems) {
      displacedSumMl += item.currentDisplacedMl;
    }

    this.totalVolumeMl = this.waterVolumeMl + displacedSumMl;

    if (this.totalVolumeMl <= BRIM_VOLUME) {
      this.excessVolumeMl = 0.0;
      const ratio = clamp(
        (this.totalVolumeMl - (BRIM_VOLUME - SUB_BRIM_SPAN_ML)) / SUB_BRIM_SPAN_ML,
        0.0,
        1.0,
      );
      this.tensionPercent = 70.0 * ratio;
      this.baseWaterYMm = Math.min(
        GLASS_INNER_HEIGHT,
        (this.totalVolumeMl * 1000.0) / GLASS_RIM_AREA,
      );
      this.domeCenterHeightMm = 0.0;
    } else {
      this.excessVolumeMl = this.totalVolumeMl - BRIM_VOLUME;
      this.tensionPercent = 70.0 + 30.0 * (this.excessVolumeMl / this.maxCapVolumeMl);
      this.baseWaterYMm = GLASS_INNER_HEIGHT;
      this.domeCenterHeightMm =
        ((this.excessVolumeMl * 1000.0) / GLASS_RIM_AREA) * DOME_HEIGHT_VOLUME_FACTOR;
    }
  }

  private evaluateRimBreachAndBrink(): boolean {
    this.rimFloatPenaltiesMm.fill(0);

    // Compute floating rim contact penalty P_float(phi_k) for floating ice or floating 1-yen coin
    for (const item of this.placedItems) {
      if (!item.isFloating) continue;
      if (item.itemId !== 'crushed_ice' && item.itemId !== 'coin_1') continue;

      const rCenter = Math.hypot(item.xMm, item.zMm);
      const outerEdge = rCenter + item.currentRadiusMm;
      if (outerEdge >= GLASS_INNER_RADIUS - FLOATING_RIM_CONTACT_DIST_MM && rCenter > 1e-3) {
        const centerPhi = Math.atan2(item.zMm, item.xMm);
        const halfAngle =
          Math.asin(clamp(item.currentRadiusMm / Math.max(item.currentRadiusMm, rCenter), 0, 1)) *
          0.75;

        for (let k = 0; k < RIM_SECTORS; k++) {
          const phi = (k * 2.0 * Math.PI) / RIM_SECTORS;
          let diff = phi - centerPhi;
          while (diff > Math.PI) diff -= 2.0 * Math.PI;
          while (diff < -Math.PI) diff += 2.0 * Math.PI;
          if (Math.abs(diff) <= halfAngle) {
            this.rimFloatPenaltiesMm[k] = FLOATING_RIM_PENALTY_MM;
          }
        }
      }
    }

    const hMaxRounded = round6(this.maxDomeHeightMm);
    const instantLimitRounded = round6(OVERFLOW_INSTANT_MULTIPLIER * this.maxDomeHeightMm);

    let bestSector = 0;
    let bestLoad = -1.0;

    for (let k = 0; k < RIM_SECTORS; k++) {
      const phi = (k * 2.0 * Math.PI) / RIM_SECTORS;
      const uRim = this.rippleField.sampleRimSector(k, RIM_SECTORS);
      this.rimWaveHeightsMm[k] = uRim;

      // Rim load only applies once water reaches or exceeds the glass rim (or a wave crests above the sub-brim gap)
      const subBrimDeficitMm = Math.max(0.0, GLASS_INNER_HEIGHT - this.baseWaterYMm);
      const waveAboveRim = Math.max(0.0, uRim - subBrimDeficitMm);

      const loadMm =
        this.domeCenterHeightMm +
        WAVE_LOAD_MULTIPLIER * waveAboveRim +
        (this.excessVolumeMl > 0 ? this.rimFloatPenaltiesMm[k]! : 0.0);

      this.rimLoadsMm[k] = loadMm;

      if (loadMm > bestLoad) {
        bestLoad = loadMm;
        bestSector = k;
      }

      const loadRounded = round6(loadMm);
      if (loadRounded > hMaxRounded) {
        this.rimOverStreak[k]! += 1;
      } else {
        this.rimOverStreak[k] = 0;
      }

      if (
        loadRounded > instantLimitRounded ||
        this.rimOverStreak[k]! >= OVERFLOW_CONSECUTIVE_STEPS
      ) {
        this.triggerOverflow(k, phi);
        return true;
      }
    }

    this.peakRimSector = bestSector;
    this.peakRimAzimuthRad = (bestSector * 2.0 * Math.PI) / RIM_SECTORS;
    this.peakRimLoadMm = Math.max(0.0, bestLoad);
    this.peakRimLoadRatio =
      this.maxDomeHeightMm > 0 ? this.peakRimLoadMm / this.maxDomeHeightMm : 0.0;

    // Trigger BRINK_SLOWMO when load enters [0.92 * h_max, 1.12 * h_max) during active risk
    if (
      this.peakRimLoadRatio >= BRINK_ZONE_MIN_RATIO &&
      this.phase === 'SETTLING' &&
      this.brinkCooldownSteps === 0 &&
      !this.shotTriggeredBrink
    ) {
      this.shotTriggeredBrink = true;
      this.phase = 'BRINK_SLOWMO';
      // 0.6s wall-clock duration at 0.25x playback speed = 18 simulation steps at 120Hz
      this.brinkSlowMoStepsLeft = Math.max(
        1,
        Math.round(BRINK_SLOWMO_DURATION_S * BRINK_SLOWMO_TIME_SCALE * (1.0 / FIXED_DT)),
      );
      this.brinkCooldownSteps = 90;
      this.pendingEvents.push({
        type: 'BRINK_ENTERED',
        peakSector: this.peakRimSector,
        peakAzimuthRad: this.peakRimAzimuthRad,
        loadRatio: this.peakRimLoadRatio,
      });
    }

    return false;
  }

  private hasAnyRimOverStreak(): boolean {
    for (let k = 0; k < RIM_SECTORS; k++) {
      if (this.rimOverStreak[k]! > 0) return true;
    }
    return false;
  }

  private triggerOverflow(sector: number, azimuthRad: number): void {
    this.phase = 'OVERFLOW';
    this.breachSector = sector;
    this.breachAzimuthRad = round6(azimuthRad);
    this.breachStep = this.stepCount;
    this.overflowProgress = 0.0;
    this.currentShotMeta = null;

    if (this.mode === 'DUEL') {
      this.winnerPlayer = this.activePlayer === 1 ? 2 : 1;
    } else {
      // Unbanked pending pot in current round is forfeited on breach
      this.pendingPot = 0;
    }

    this.pendingEvents.push({
      type: 'OVERFLOW',
      breachSector: sector,
      breachAzimuthRad: this.breachAzimuthRad,
      breachStep: this.stepCount,
      maxTensionReached: this.maxTensionReached,
    });
  }

  private finalizeSettledShot(): void {
    const meta = this.currentShotMeta;
    if (!meta) return;

    if (this.shotTriggeredBrink) {
      this.pendingEvents.push({ type: 'BRINK_SURVIVED' });
    }

    const breakdown = computeShotScore({
      itemId: meta.itemId,
      tensionAfter: this.tensionPercent,
      tiltDeg: meta.tiltDeg,
      releaseHeightMm: meta.releaseYMm,
      dropClearanceMm: meta.dropClearanceMm,
      floatedOnSurface: meta.floatedOnSurface,
      detergentCount: this.detergentCount,
      brinkSurvived: this.shotTriggeredBrink,
    });

    this.lastShotBreakdown = breakdown;
    this.pendingPot += breakdown.totalScore;
    this.currentShotMeta = null;
    this.shotTriggeredBrink = false;

    if (this.mode === 'DUEL') {
      this.activePlayer = this.activePlayer === 1 ? 2 : 1;
    }

    // Draw fresh 3-card draft hand for next turn
    this.draftHand = drawDraftHand(this.prng, this.tensionPercent);
    this.selectedSlotIndex = 0;
    this.phase = 'AIMING';

    this.pendingEvents.push({
      type: 'SHOT_SCORED',
      breakdown,
      pendingPot: this.pendingPot,
    });
  }

  /**
   * Deterministic replay verifier: replays a serialized ReplayLog from scratch and returns verification hash.
   */
  public static runDeterministicReplay(
    log: ReplayLog,
    maxSteps = 20_000,
    reusableCore?: TensionCore,
  ): {
    core: TensionCore;
    verificationHash: string;
  } {
    const core = reusableCore ?? new TensionCore(log.seed, log.mode);
    if (reusableCore) {
      core.reset(log.seed, log.mode);
    }
    let eventCursor = 0;
    const events = log.events;

    while (core.stepCount < maxSteps) {
      while (eventCursor < events.length && events[eventCursor]!.step === core.stepCount) {
        const ev = events[eventCursor]!;
        if (ev.type === 'DROP') {
          core.dropPiece({
            slotIndex: ev.slotIndex,
            xMm: ev.xMm,
            zMm: ev.zMm,
            releaseYMm: ev.releaseYMm,
            tiltDeg: ev.tiltDeg,
            yawRad: ev.yawRad,
          });
        } else if (ev.type === 'CASH_OUT') {
          core.cashOut();
        }
        eventCursor += 1;
      }

      if (core.phase === 'OVERFLOW' || core.phase === 'RUN_COMPLETE') {
        break;
      }
      if (eventCursor >= events.length && core.phase === 'AIMING') {
        break;
      }

      core.step(FIXED_DT);
    }

    const verificationHash = core.recorder.computeVerificationHash({
      finalStep: core.stepCount,
      finalScore: core.bankedScore + core.pendingPot,
      maxTension: core.maxTensionReached,
      breachStep: core.breachStep,
      breachSector: core.breachSector,
    });

    return { core, verificationHash };
  }
}
