import { round6 } from './constants.ts';
import type { ItemId } from './ItemCatalog.ts';

export type GameMode = 'STANDARD' | 'DAILY' | 'DUEL';

export type ReplayEvent =
  | {
      readonly type: 'DROP';
      readonly step: number;
      readonly slotIndex: 0 | 1 | 2;
      readonly itemId: ItemId;
      readonly xMm: number;
      readonly zMm: number;
      readonly releaseYMm: number;
      readonly tiltDeg: number;
      readonly yawRad: number;
    }
  | {
      readonly type: 'CASH_OUT';
      readonly step: number;
    };

export interface ReplayLog {
  readonly version: '1.0.0';
  readonly seed: string;
  readonly mode: GameMode;
  readonly events: ReplayEvent[];
}

/**
 * Deterministic input event recorder, serializer, and FNV-1a verification hash generator.
 * Designed for serverless replay validation (e.g., Cloudflare Workers / Durable Objects).
 */
export class ReplayRecorder {
  private seed: string;
  private mode: GameMode;
  private events: ReplayEvent[] = [];

  constructor(seed: string, mode: GameMode = 'STANDARD') {
    this.seed = seed;
    this.mode = mode;
  }

  public reset(seed: string, mode: GameMode): void {
    this.seed = seed;
    this.mode = mode;
    this.events.length = 0;
  }

  public recordDrop(params: {
    step: number;
    slotIndex: 0 | 1 | 2;
    itemId: ItemId;
    xMm: number;
    zMm: number;
    releaseYMm: number;
    tiltDeg: number;
    yawRad: number;
  }): void {
    this.events.push({
      type: 'DROP',
      step: params.step,
      slotIndex: params.slotIndex,
      itemId: params.itemId,
      xMm: round6(params.xMm),
      zMm: round6(params.zMm),
      releaseYMm: round6(params.releaseYMm),
      tiltDeg: round6(params.tiltDeg),
      yawRad: round6(params.yawRad),
    });
  }

  public recordCashOut(step: number): void {
    this.events.push({
      type: 'CASH_OUT',
      step,
    });
  }

  public getEvents(): readonly ReplayEvent[] {
    return this.events;
  }

  public toLog(): ReplayLog {
    return {
      version: '1.0.0',
      seed: this.seed,
      mode: this.mode,
      events: [...this.events],
    };
  }

  public serialize(): string {
    return JSON.stringify(this.toLog());
  }

  public static deserialize(json: string): ReplayLog {
    const parsed = JSON.parse(json) as ReplayLog;
    if (!parsed || parsed.version !== '1.0.0' || !Array.isArray(parsed.events)) {
      throw new Error('Invalid ReplayLog payload');
    }
    return parsed;
  }

  /**
   * Computes a deterministic 32-bit FNV-1a verification hash over simulation result and input log.
   */
  public computeVerificationHash(summary: {
    finalStep: number;
    finalScore: number;
    maxTension: number;
    breachStep: number | null;
    breachSector: number | null;
  }): string {
    const canonical = JSON.stringify({
      log: this.toLog(),
      finalStep: summary.finalStep,
      finalScore: summary.finalScore,
      maxTension: round6(summary.maxTension),
      breachStep: summary.breachStep,
      breachSector: summary.breachSector,
    });
    let hash = 0x811c9dc5;
    for (let i = 0; i < canonical.length; i++) {
      hash ^= canonical.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
  }
}
