import {
  CASH_OUT_MIN_TENSION,
  GODLIKE_SIP_BONUS_MULT,
  GODLIKE_SIP_TENSION,
  RED_ZONE_TENSION,
} from './constants.ts';
import { ITEM_CATALOG, type ItemId } from './ItemCatalog.ts';

export type SkillBonusType = 'SILENT_EDGE' | 'FLOAT_MASTER' | 'HIGH_DIVE' | null;

export interface ShotScoreInput {
  readonly itemId: ItemId;
  readonly tensionAfter: number;
  readonly tiltDeg: number;
  readonly releaseHeightMm: number;
  readonly dropClearanceMm: number;
  readonly floatedOnSurface: boolean;
  readonly detergentCount: number;
  readonly brinkSurvived: boolean;
}

export interface ShotScoreBreakdown {
  readonly baseScore: number;
  readonly tensionMultiplier: number;
  readonly skillBonusType: SkillBonusType;
  readonly skillLabel: string | null;
  readonly skillMultiplier: number;
  readonly curseMultiplier: number;
  readonly brinkMultiplier: number;
  readonly totalScore: number;
}

export interface CashOutResult {
  readonly rawPendingPot: number;
  readonly godlikeSip: boolean;
  readonly bonusAdded: number;
  readonly bankedAmount: number;
}

/**
 * Section 6.1 (1): Tension Multiplier M_tension(T)
 * - T <= 70%: 1.0x
 * - 70% < T <= 85%: 1.0 + 5.0 * ((T - 70) / 15)^1.6  (6.0x at 85%)
 * - 85% < T <= 100%: 6.0 + 10.0 * ((T - 85) / 15)^1.8 (capped at 16.0x)
 */
export function computeTensionMultiplier(tensionPercent: number): number {
  if (tensionPercent <= 70.0) {
    return 1.0;
  }
  if (tensionPercent <= RED_ZONE_TENSION) {
    const u = (tensionPercent - 70.0) / 15.0;
    return 1.0 + 5.0 * Math.pow(u, 1.6);
  }
  const u = Math.min(1.0, Math.max(0.0, (tensionPercent - RED_ZONE_TENSION) / 15.0));
  return Math.min(16.0, 6.0 + 10.0 * Math.pow(u, 1.8));
}

export function evaluateSkillBonus(input: {
  itemId: ItemId;
  tiltDeg: number;
  releaseHeightMm: number;
  dropClearanceMm: number;
  floatedOnSurface: boolean;
}): { type: SkillBonusType; label: string | null; multiplier: number } {
  const spec = ITEM_CATALOG[input.itemId];

  if (input.itemId === 'coin_1' && input.floatedOnSurface) {
    return {
      type: 'FLOAT_MASTER',
      label: 'FLOAT MASTER! ×1.35',
      multiplier: 1.35,
    };
  }

  if (spec.isCoin && input.tiltDeg >= 84.0 && input.dropClearanceMm <= 10.0) {
    return {
      type: 'SILENT_EDGE',
      label: 'SILENT EDGE! ×1.50',
      multiplier: 1.5,
    };
  }

  if (input.releaseHeightMm >= 130.0) {
    return {
      type: 'HIGH_DIVE',
      label: 'HIGH DIVE! ×1.80',
      multiplier: 1.8,
    };
  }

  return {
    type: null,
    label: null,
    multiplier: 1.0,
  };
}

export function computeCurseMultiplier(detergentCount: number): number {
  if (detergentCount <= 0) return 1.0;
  return Math.pow(2.0, detergentCount);
}

export function computeShotScore(input: ShotScoreInput): ShotScoreBreakdown {
  const spec = ITEM_CATALOG[input.itemId];
  const baseScore = spec.baseScore;
  const tensionMultiplier = computeTensionMultiplier(input.tensionAfter);
  const skill = evaluateSkillBonus(input);
  const curseMultiplier = computeCurseMultiplier(input.detergentCount);
  const brinkMultiplier = input.brinkSurvived ? 1.5 : 1.0;

  const totalScore = Math.round(
    baseScore *
      tensionMultiplier *
      skill.multiplier *
      curseMultiplier *
      brinkMultiplier,
  );

  return {
    baseScore,
    tensionMultiplier,
    skillBonusType: skill.type,
    skillLabel: skill.label,
    skillMultiplier: skill.multiplier,
    curseMultiplier,
    brinkMultiplier,
    totalScore,
  };
}

export function canCashOut(tensionPercent: number, isAimingAndCalm: boolean): boolean {
  return isAimingAndCalm && tensionPercent >= CASH_OUT_MIN_TENSION;
}

export function computeCashOut(pendingPot: number, tensionPercent: number): CashOutResult {
  const godlikeSip = tensionPercent >= GODLIKE_SIP_TENSION;
  const bankedAmount = godlikeSip
    ? Math.round(pendingPot * GODLIKE_SIP_BONUS_MULT)
    : pendingPot;
  return {
    rawPendingPot: pendingPot,
    godlikeSip,
    bonusAdded: bankedAmount - pendingPot,
    bankedAmount,
  };
}
