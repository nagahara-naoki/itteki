import { describe, expect, it } from 'vitest';
import { FIXED_DT, RIPPLE_BASE_DAMPING } from '../src/core/constants.ts';
import { drawDraftHand } from '../src/core/ItemCatalog.ts';
import { Prng } from '../src/core/Prng.ts';
import { ReplayRecorder } from '../src/core/ReplayRecorder.ts';
import { TensionCore } from '../src/core/TensionCore.ts';

describe('TensionCore — AC-1 & Deterministic Physics Verification', () => {
  it('starts Round 1 at exactly 35.0% tension (V_init = 302.75 ml)', () => {
    const core = new TensionCore('AC1-INIT', 'STANDARD');
    expect(core.waterVolumeMl).toBeCloseTo(302.75, 2);
    expect(core.tensionPercent).toBeCloseTo(35.0, 2);
  });

  it('AC-1: at 94% fill, 500-yen coin from +40mm horizontal (0 deg) overflows, while +5mm vertical (90 deg) survives', () => {
    // Case A: 40mm above water, 0 deg horizontal belly-flop -> MUST OVERFLOW
    const horizontalCore = new TensionCore('AC1-SKILL-SEED', 'STANDARD');
    horizontalCore.setExactTensionForTesting(94.0);
    expect(horizontalCore.tensionPercent).toBeCloseTo(94.0, 2);

    const surfaceYBeforeA = horizontalCore.getStaticSurfaceYMm(0, 0);
    horizontalCore.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_500',
      xMm: 0,
      zMm: 0,
      releaseYMm: surfaceYBeforeA + 40.0,
      tiltDeg: 0,
    });

    for (let i = 0; i < 360 && horizontalCore.phase !== 'OVERFLOW'; i++) {
      horizontalCore.step(FIXED_DT);
    }
    expect(horizontalCore.phase).toBe('OVERFLOW');
    expect(horizontalCore.breachStep).not.toBeNull();

    // Case B: Exact same seed & 94% fill, 5mm above water, 90 deg vertical silent edge drop -> MUST SURVIVE
    const verticalCore = new TensionCore('AC1-SKILL-SEED', 'STANDARD');
    verticalCore.setExactTensionForTesting(94.0);
    expect(verticalCore.tensionPercent).toBeCloseTo(94.0, 2);

    const surfaceYBeforeB = verticalCore.getStaticSurfaceYMm(0, 0);
    verticalCore.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_500',
      xMm: 0,
      zMm: 0,
      releaseYMm: surfaceYBeforeB + 5.0,
      tiltDeg: 90,
    });

    for (let i = 0; i < 360; i++) {
      verticalCore.step(FIXED_DT);
      if (verticalCore.phase === 'AIMING' || verticalCore.phase === 'OVERFLOW') {
        break;
      }
    }

    expect(verticalCore.phase).toBe('AIMING');
    expect(verticalCore.breachStep).toBeNull();
    expect(verticalCore.tensionPercent).toBeGreaterThan(97.5);
    expect(verticalCore.lastShotBreakdown?.skillBonusType).toBe('SILENT_EDGE');
    expect(verticalCore.pendingPot).toBeGreaterThan(5000);
  });

  it('AC-1: 100 consecutive deterministic replay runs breach on the exact same step and azimuth sector', () => {
    // Record a multi-shot gameplay session from initial water level until asymmetric breach
    const master = new TensionCore('REPLAY-FAST-BREACH-7', 'DUEL');
    let safety = 0;
    while (master.phase !== 'OVERFLOW' && safety < 25) {
      safety++;
      let bestSlot: 0 | 1 | 2 = 0;
      if (master.draftHand[1] === 'coin_500' || master.draftHand[1] === 'sugar_cube') bestSlot = 1;
      else if (master.draftHand[2] === 'coin_500' || master.draftHand[2] === 'sugar_cube') bestSlot = 2;

      const angle = safety * 1.15;
      const xMm = Math.cos(angle) * 10.0;
      const zMm = Math.sin(angle) * 10.0;
      master.dropPiece({
        slotIndex: bestSlot,
        xMm,
        zMm,
        releaseYMm: 136.0,
        tiltDeg: 0,
      });
      while (
        (master.phase as string) !== 'AIMING' &&
        (master.phase as string) !== 'OVERFLOW'
      ) {
        master.step(FIXED_DT);
      }
    }
    expect(master.phase).toBe('OVERFLOW');
    expect(master.winnerPlayer).not.toBeNull();
    const serializedLog = master.recorder.serialize();
    const parsedLog = ReplayRecorder.deserialize(serializedLog);

    const firstReplay = TensionCore.runDeterministicReplay(parsedLog);
    expect(firstReplay.core.breachStep).toBe(master.breachStep);
    expect(firstReplay.core.breachSector).toBe(master.breachSector);
    expect(firstReplay.core.breachAzimuthRad).toBe(master.breachAzimuthRad);

    const sharedCore = new TensionCore('INIT', 'STANDARD');
    const startMs = performance.now();
    let totalStepsExecuted = 0;

    for (let run = 0; run < 100; run++) {
      // Alternate fresh instances and zero-allocation reset() reuse to verify both paths!
      const targetCore = run % 2 === 0 ? sharedCore : undefined;
      const { core, verificationHash } = TensionCore.runDeterministicReplay(
        parsedLog,
        20_000,
        targetCore,
      );
      totalStepsExecuted += core.stepCount;
      expect(core.breachStep).toBe(master.breachStep);
      expect(core.breachSector).toBe(master.breachSector);
      expect(core.breachAzimuthRad).toBe(master.breachAzimuthRad);
      expect(verificationHash).toBe(firstReplay.verificationHash);
    }

    const elapsedMs = performance.now() - startMs;
    const avgMsPerStep = elapsedMs / totalStepsExecuted;
    // Spec Section 11 target: < 0.4ms per 120Hz physics step
    expect(avgMsPerStep).toBeLessThan(0.4);
  }, 30_000);
});

describe('TensionCore — AC-2 All 6 Items, Draft Lottery, & 3-Round Cash-Out', () => {
  it('AC-2: sugar_cube dissolves over 8.0s, lowering meniscus dome & fill rate and boosting wave damping', () => {
    const core = new TensionCore('SUGAR-TEST', 'STANDARD');
    core.setExactTensionForTesting(76.0);

    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'sugar_cube',
      xMm: 0,
      zMm: 0,
      releaseYMm: 86.0,
      tiltDeg: 0,
    });

    // Step until impact occurs
    while (core.phase === 'DROPPING') {
      core.step(FIXED_DT);
    }
    const tensionRightAfterImpact = core.tensionPercent;
    const domeRightAfterImpact = core.domeCenterHeightMm;
    expect(tensionRightAfterImpact).toBeGreaterThan(84.0);

    // Advance 8.2 seconds (984 steps at 120Hz) for complete dissolution
    for (let i = 0; i < 984; i++) {
      core.step(FIXED_DT);
    }

    expect(core.phase).toBe('AIMING');
    expect(core.sugarDissolvedCount).toBe(1);
    expect(core.dampingGamma).toBeCloseTo(RIPPLE_BASE_DAMPING + 0.45, 5);
    expect(core.sigmaEff).toBeCloseTo(1.03, 5);
    expect(core.domeCenterHeightMm).toBeLessThan(domeRightAfterImpact - 0.5);
    expect(core.tensionPercent).toBeLessThan(tensionRightAfterImpact - 5.0);
  });

  it('AC-2: detergent_drop spreads rainbow iridescence, slashes sigma_eff by 0.25, jumps tension, and doubles score multiplier', () => {
    const core = new TensionCore('DETERGENT-TEST', 'STANDARD');
    core.setExactTensionForTesting(78.0);
    const beforeTension = core.tensionPercent;

    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'detergent_drop',
      xMm: 0,
      zMm: 0,
      releaseYMm: 86.0,
      tiltDeg: 0,
    });

    for (let i = 0; i < 200; i++) {
      core.step(FIXED_DT);
      if (core.phase === 'AIMING') break;
    }

    expect(core.phase).toBe('AIMING');
    expect(core.iridescenceLevel).toBeCloseTo(1.0, 3);
    expect(core.sigmaEff).toBeCloseTo(0.75, 5);
    expect(core.tensionPercent).toBeGreaterThan(beforeTension + 2.5);
    expect(core.lastShotBreakdown?.curseMultiplier).toBe(2.0);
  });

  it('dry_sponge absorbs 1.22ml over 4s (lowering tension) and squeezes half back when hit directly', () => {
    const core = new TensionCore('SPONGE-TEST', 'STANDARD');
    core.setExactTensionForTesting(82.0);
    const startTension = core.tensionPercent;

    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'dry_sponge',
      xMm: 0,
      zMm: 0,
      releaseYMm: 86.0,
      tiltDeg: 0,
    });

    // Advance 4.2 seconds (504 steps) so absorption completes
    for (let i = 0; i < 504; i++) {
      core.step(FIXED_DT);
    }
    expect(core.phase).toBe('AIMING');
    const afterAbsorbTension = core.tensionPercent;
    expect(afterAbsorbTension).toBeLessThan(startTension - 3.0);

    // Direct hit on the floating sponge at (0, 0)
    const spongeItem = core.placedItems[0]!;
    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_1',
      xMm: spongeItem.xMm,
      zMm: spongeItem.zMm,
      releaseYMm: 98.0,
      tiltDeg: 45,
    });

    let squeezedDetected = false;
    for (let i = 0; i < 120; i++) {
      core.step(FIXED_DT);
      for (const ev of core.drainEvents()) {
        if (ev.type === 'SPONGE_SQUEEZED') {
          squeezedDetected = true;
          expect(ev.squeezedMl).toBeCloseTo(0.61, 2);
        }
      }
    }
    expect(squeezedDetected).toBe(true);
  });

  it('coin_1 surface floats when gently placed horizontally and sinks when struck by a second coin', () => {
    const core = new TensionCore('FLOAT-COIN-TEST', 'STANDARD');
    core.setExactTensionForTesting(74.0);

    const surfY = core.getStaticSurfaceYMm(0, 0);
    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_1',
      xMm: 0,
      zMm: 0,
      releaseYMm: surfY + 5.0,
      tiltDeg: 0,
    });

    while (core.phase !== 'AIMING') {
      core.step(FIXED_DT);
    }
    expect(core.placedItems[0]?.isFloating).toBe(true);
    expect(core.placedItems[0]?.currentDisplacedMl).toBeCloseTo(0.37, 3);
    expect(core.lastShotBreakdown?.skillBonusType).toBe('FLOAT_MASTER');

    // Drop another coin directly onto the floating 1-yen coin
    const target = core.placedItems[0]!;
    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_1',
      xMm: target.xMm,
      zMm: target.zMm,
      releaseYMm: 100.0,
      tiltDeg: 45,
    });

    let sankEventFired = false;
    while (core.phase !== 'AIMING' && core.phase !== 'OVERFLOW') {
      core.step(FIXED_DT);
      for (const ev of core.drainEvents()) {
        if (ev.type === 'FLOATING_COIN_SANK') {
          sankEventFired = true;
        }
      }
    }
    expect(sankEventFired).toBe(true);
    expect(target.isFloating).toBe(false);
    expect(target.currentDisplacedMl).toBeCloseTo(0.47, 3);
  });

  it('draft lottery guarantees 3 distinct items and includes a high-risk temptation card in Red Zone (>=85%)', () => {
    const prng = new Prng('DRAFT-VERIFY');
    for (let i = 0; i < 200; i++) {
      const hand = drawDraftHand(prng, 90.0);
      expect(new Set(hand).size).toBe(3);
      expect(hand.includes('coin_500') || hand.includes('detergent_drop')).toBe(true);
    }
  });

  it('3-round SIP & BANK progression applies GODLIKE SIP (+25%) at >=95% and completes on Round 3', () => {
    const core = new TensionCore('CASHOUT-RUN', 'STANDARD');

    // Round 1: set 95.5% tension, score a silent drop, cash out with GODLIKE SIP
    core.setExactTensionForTesting(92.0);
    core.dropPiece({
      slotIndex: 0,
      overrideItemId: 'coin_500',
      xMm: 0,
      zMm: 0,
      releaseYMm: core.getStaticSurfaceYMm(0, 0) + 4.5,
      tiltDeg: 90,
    });
    while (core.phase !== 'AIMING') core.step(FIXED_DT);
    // Let ripples calm below 0.25mm
    for (let i = 0; i < 120; i++) core.step(FIXED_DT);

    expect(core.tensionPercent).toBeGreaterThanOrEqual(95.0);
    expect(core.canCashOutNow()).toBe(true);
    const potBefore = core.pendingPot;
    const r1 = core.cashOut();
    expect(r1?.godlikeSip).toBe(true);
    expect(r1?.bankedAmount).toBe(Math.round(potBefore * 1.25));
    expect(core.round).toBe(2);
    expect(core.tensionPercent).toBeCloseTo(55.0, 1);

    // Round 2 -> Round 3 -> RUN_COMPLETE
    core.setExactTensionForTesting(78.0);
    core.pendingPot = 2000;
    expect(core.cashOut()?.bankedAmount).toBe(2000);
    expect(core.round).toBe(3);
    expect(core.tensionPercent).toBeCloseTo(68.0, 1);

    core.setExactTensionForTesting(80.0);
    core.pendingPot = 4000;
    core.cashOut();
    expect(core.phase).toBe('RUN_COMPLETE');
  });
});
