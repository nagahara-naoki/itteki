import {
  GLASS_INNER_RADIUS,
  RIPPLE_GRID_SIZE,
  RIPPLE_INTERNAL_SUBSTEPS,
  RIPPLE_WALL_REFLECTION,
  RIPPLE_WAVE_SPEED,
  clamp,
} from './constants.ts';

/**
 * Deterministic 64x64 2D Damped Shallow-Water Wave Heightmap inside the circular glass rim.
 * Pure TypeScript, zero DOM / Three.js dependencies.
 */
export class RippleField {
  public readonly size = RIPPLE_GRID_SIZE;
  public readonly cellCount = RIPPLE_GRID_SIZE * RIPPLE_GRID_SIZE;
  public readonly dx = (2.0 * GLASS_INNER_RADIUS) / RIPPLE_GRID_SIZE; // ~1.09375 mm

  private uCurr: Float64Array;
  private uPrev: Float64Array;
  private uNext: Float64Array;
  private uBeforeStep: Float64Array;

  private readonly insideMask: Uint8Array;
  private readonly cellX: Float64Array;
  private readonly cellZ: Float64Array;
  private readonly activeIndices: Int32Array;
  private readonly activeCount: number;

  /** Wave impulse gain calibrated to physical meniscus rim coupling */
  private static readonly IMPULSE_WAVE_GAIN = 1.35;
  private readonly isBoundaryCell: Uint8Array;
  private readonly nL: Int32Array;
  private readonly nR: Int32Array;
  private readonly nD: Int32Array;
  private readonly nU: Int32Array;

  constructor() {
    const n = this.cellCount;
    this.uCurr = new Float64Array(n);
    this.uPrev = new Float64Array(n);
    this.uNext = new Float64Array(n);
    this.uBeforeStep = new Float64Array(n);

    this.insideMask = new Uint8Array(n);
    this.isBoundaryCell = new Uint8Array(n);
    this.cellX = new Float64Array(n);
    this.cellZ = new Float64Array(n);

    const active: number[] = [];
    for (let iz = 0; iz < this.size; iz++) {
      const z = -GLASS_INNER_RADIUS + (iz + 0.5) * this.dx;
      for (let ix = 0; ix < this.size; ix++) {
        const x = -GLASS_INNER_RADIUS + (ix + 0.5) * this.dx;
        const idx = iz * this.size + ix;
        this.cellX[idx] = x;
        this.cellZ[idx] = z;
        if (x * x + z * z <= GLASS_INNER_RADIUS * GLASS_INNER_RADIUS) {
          this.insideMask[idx] = 1;
          active.push(idx);
        }
      }
    }
    this.activeIndices = Int32Array.from(active);
    this.activeCount = this.activeIndices.length;

    this.nL = new Int32Array(this.activeCount);
    this.nR = new Int32Array(this.activeCount);
    this.nD = new Int32Array(this.activeCount);
    this.nU = new Int32Array(this.activeCount);

    for (let i = 0; i < this.activeCount; i++) {
      const idx = this.activeIndices[i]!;
      const ix = idx & 63;
      const iz = idx >> 6;

      // Branchless Neumann reflection: outside neighbor points to idx itself (uGhost = uC)
      const leftIdx = ix > 0 && this.insideMask[idx - 1] === 1 ? idx - 1 : idx;
      const rightIdx = ix < this.size - 1 && this.insideMask[idx + 1] === 1 ? idx + 1 : idx;
      const downIdx = iz > 0 && this.insideMask[idx - this.size] === 1 ? idx - this.size : idx;
      const upIdx =
        iz < this.size - 1 && this.insideMask[idx + this.size] === 1 ? idx + this.size : idx;

      this.nL[i] = leftIdx;
      this.nR[i] = rightIdx;
      this.nD[i] = downIdx;
      this.nU[i] = upIdx;

      if (leftIdx === idx || rightIdx === idx || downIdx === idx || upIdx === idx) {
        this.isBoundaryCell[i] = 1;
      }
    }
  }

  public reset(): void {
    this.uCurr.fill(0);
    this.uPrev.fill(0);
    this.uNext.fill(0);
    this.uBeforeStep.fill(0);
  }

  /**
   * Injects a physical splash wave packet (central impact cavity + outward displaced crown ring)
   * centered at (x0Mm, z0Mm) while strictly conserving total water volume.
   */
  public addSplashImpulse(
    x0Mm: number,
    z0Mm: number,
    amplitudeMm: number,
    sigmaMm: number,
  ): void {
    if (amplitudeMm === 0) return;
    const sigma2 = sigmaMm * sigmaMm;
    const scaledAmp = amplitudeMm * RippleField.IMPULSE_WAVE_GAIN;
    const subDt = 1.0 / (120.0 * RIPPLE_INTERNAL_SUBSTEPS);

    for (let i = 0; i < this.activeCount; i++) {
      const idx = this.activeIndices[i]!;
      const dx = this.cellX[idx]! - x0Mm;
      const dz = this.cellZ[idx]! - z0Mm;
      const u2 = (dx * dx + dz * dz) / sigma2;
      const env = Math.exp(-0.5 * u2);

      // Normalized Mexican-hat splash: central impact cavity (u2 < 1) + raised annular crown (peak 1.0 * scaledAmp at u2 = 3)
      const displacement = scaledAmp * 2.15 * (u2 - 1.0) * env;
      // Downward impact velocity at core that rebounds into a realistic secondary Worthington crest
      const velocityMmS = -scaledAmp * 28.0 * (1.0 - 0.35 * u2) * env;

      this.uCurr[idx]! += displacement;
      this.uPrev[idx]! += displacement - velocityMmS * subDt;
    }

    this.enforceVolumeConservation(this.uCurr);
    this.enforceVolumeConservation(this.uPrev);
  }

  /**
   * Advances the 2D wave equation by one 120Hz physics step (dt = 1/120s),
   * using internal substeps so CFL = c*(dt/3)/dx = 0.47 < 0.707 is strictly satisfied.
   * Applies true Neumann boundary condition (du/dn = 0) with wall energy absorption (1 - 0.82).
   */
  public step(dt: number, dampingGamma: number): void {
    this.uBeforeStep.set(this.uCurr);

    const subDt = dt / RIPPLE_INTERNAL_SUBSTEPS;
    const c2Dt2Dx2 =
      (RIPPLE_WAVE_SPEED * RIPPLE_WAVE_SPEED * (subDt * subDt)) / (this.dx * this.dx);
    const baseDamp = dampingGamma * subDt;
    const boundaryDamp = baseDamp + (1.0 - RIPPLE_WALL_REFLECTION) * 6.5 * subDt;

    const active = this.activeIndices;
    const count = this.activeCount;
    const nL = this.nL;
    const nR = this.nR;
    const nD = this.nD;
    const nU = this.nU;
    const isBound = this.isBoundaryCell;

    for (let sub = 0; sub < RIPPLE_INTERNAL_SUBSTEPS; sub++) {
      const uCurr = this.uCurr;
      const uPrev = this.uPrev;
      const uNext = this.uNext;

      for (let i = 0; i < count; i++) {
        const idx = active[i]!;
        const uC = uCurr[idx]!;
        const uP = uPrev[idx]!;
        const laplacian =
          uCurr[nL[i]!]! + uCurr[nR[i]!]! + uCurr[nD[i]!]! + uCurr[nU[i]!]! - 4.0 * uC;
        const damp = isBound[i] === 1 ? boundaryDamp : baseDamp;
        uNext[idx] = 2.0 * uC - uP + c2Dt2Dx2 * laplacian - damp * (uC - uP);
      }

      this.enforceVolumeConservation(uNext);

      this.uPrev = uCurr;
      this.uCurr = uNext;
      this.uNext = uPrev;
    }
  }

  private enforceVolumeConservation(buf: Float64Array): void {
    let sum = 0.0;
    for (let i = 0; i < this.activeCount; i++) {
      sum += buf[this.activeIndices[i]!]!;
    }
    const mean = sum / this.activeCount;
    if (Math.abs(mean) > 1e-12) {
      for (let i = 0; i < this.activeCount; i++) {
        buf[this.activeIndices[i]!]! -= mean;
      }
    }
  }

  /**
   * Bilinearly samples wave height (mm) at arbitrary position (xMm, zMm).
   */
  public sampleHeight(xMm: number, zMm: number): number {
    const fx = clamp((xMm + GLASS_INNER_RADIUS) / this.dx - 0.5, 0, this.size - 1.0001);
    const fz = clamp((zMm + GLASS_INNER_RADIUS) / this.dx - 0.5, 0, this.size - 1.0001);

    const ix0 = Math.floor(fx);
    const iz0 = Math.floor(fz);
    const ix1 = Math.min(this.size - 1, ix0 + 1);
    const iz1 = Math.min(this.size - 1, iz0 + 1);

    const tx = fx - ix0;
    const tz = fz - iz0;

    const v00 = this.readClampedCell(ix0, iz0);
    const v10 = this.readClampedCell(ix1, iz0);
    const v01 = this.readClampedCell(ix0, iz1);
    const v11 = this.readClampedCell(ix1, iz1);

    const a = v00 * (1.0 - tx) + v10 * tx;
    const b = v01 * (1.0 - tx) + v11 * tx;
    return a * (1.0 - tz) + b * tz;
  }

  private readClampedCell(ix: number, iz: number): number {
    const idx = iz * this.size + ix;
    if (this.insideMask[idx] === 1) {
      return this.uCurr[idx]!;
    }
    // Pull slightly inward toward center for boundary cells just outside r = R
    const x = this.cellX[idx]!;
    const z = this.cellZ[idx]!;
    const r = Math.hypot(x, z);
    if (r < 1e-6) return 0;
    const scale = (GLASS_INNER_RADIUS - this.dx) / r;
    const cix = clamp(
      Math.round((x * scale + GLASS_INNER_RADIUS) / this.dx - 0.5),
      0,
      this.size - 1,
    );
    const ciz = clamp(
      Math.round((z * scale + GLASS_INNER_RADIUS) / this.dx - 0.5),
      0,
      this.size - 1,
    );
    const cIdx = ciz * this.size + cix;
    return this.insideMask[cIdx] === 1 ? this.uCurr[cIdx]! : 0;
  }

  /**
   * Samples wave height u_rim(phi) near the inner glass wall at azimuth phiRad.
   */
  public sampleRimHeight(phiRad: number): number {
    const rSample = GLASS_INNER_RADIUS - 1.15;
    return this.sampleHeight(rSample * Math.cos(phiRad), rSample * Math.sin(phiRad));
  }

  private rimSectorCache: {
    readonly i00: Int32Array;
    readonly i10: Int32Array;
    readonly i01: Int32Array;
    readonly i11: Int32Array;
    readonly w00: Float64Array;
    readonly w10: Float64Array;
    readonly w01: Float64Array;
    readonly w11: Float64Array;
  } | null = null;

  private ensureRimSectorCache(sectors: number): void {
    if (this.rimSectorCache && this.rimSectorCache.i00.length === sectors) return;
    const i00 = new Int32Array(sectors);
    const i10 = new Int32Array(sectors);
    const i01 = new Int32Array(sectors);
    const i11 = new Int32Array(sectors);
    const w00 = new Float64Array(sectors);
    const w10 = new Float64Array(sectors);
    const w01 = new Float64Array(sectors);
    const w11 = new Float64Array(sectors);

    const rSample = GLASS_INNER_RADIUS - 1.5; // Guaranteed inside circular mask for all 4 bilinear neighbors
    for (let k = 0; k < sectors; k++) {
      const phi = (k * 2.0 * Math.PI) / sectors;
      const xMm = rSample * Math.cos(phi);
      const zMm = rSample * Math.sin(phi);
      const fx = clamp((xMm + GLASS_INNER_RADIUS) / this.dx - 0.5, 0, this.size - 1.0001);
      const fz = clamp((zMm + GLASS_INNER_RADIUS) / this.dx - 0.5, 0, this.size - 1.0001);
      const ix0 = Math.floor(fx);
      const iz0 = Math.floor(fz);
      const ix1 = Math.min(this.size - 1, ix0 + 1);
      const iz1 = Math.min(this.size - 1, iz0 + 1);
      const tx = fx - ix0;
      const tz = fz - iz0;

      const resolveInside = (ix: number, iz: number): number => {
        const raw = iz * this.size + ix;
        if (this.insideMask[raw] === 1) return raw;
        const x = this.cellX[raw]!;
        const z = this.cellZ[raw]!;
        const r = Math.hypot(x, z) || 1.0;
        const s = (GLASS_INNER_RADIUS - this.dx * 1.2) / r;
        const cix = clamp(Math.round((x * s + GLASS_INNER_RADIUS) / this.dx - 0.5), 0, this.size - 1);
        const ciz = clamp(Math.round((z * s + GLASS_INNER_RADIUS) / this.dx - 0.5), 0, this.size - 1);
        return ciz * this.size + cix;
      };

      i00[k] = resolveInside(ix0, iz0);
      i10[k] = resolveInside(ix1, iz0);
      i01[k] = resolveInside(ix0, iz1);
      i11[k] = resolveInside(ix1, iz1);
      w00[k] = (1.0 - tx) * (1.0 - tz);
      w10[k] = tx * (1.0 - tz);
      w01[k] = (1.0 - tx) * tz;
      w11[k] = tx * tz;
    }

    this.rimSectorCache = { i00, i10, i01, i11, w00, w10, w01, w11 };
  }

  /**
   * Fast O(1) bilinear rim wave lookup for sector k in [0, sectors).
   */
  public sampleRimSector(k: number, sectors: number): number {
    this.ensureRimSectorCache(sectors);
    const c = this.rimSectorCache!;
    const u = this.uCurr;
    return (
      u[c.i00[k]!]! * c.w00[k]! +
      u[c.i10[k]!]! * c.w10[k]! +
      u[c.i01[k]!]! * c.w01[k]! +
      u[c.i11[k]!]! * c.w11[k]!
    );
  }

  /**
   * Computes spatial wave gradient (du/dx, du/dz) for floating object drift.
   */
  public sampleGradient(xMm: number, zMm: number): { duDx: number; duDz: number } {
    const eps = this.dx;
    const hR = this.sampleHeight(xMm + eps, zMm);
    const hL = this.sampleHeight(xMm - eps, zMm);
    const hU = this.sampleHeight(xMm, zMm + eps);
    const hD = this.sampleHeight(xMm, zMm - eps);
    return {
      duDx: (hR - hL) / (2.0 * eps),
      duDz: (hU - hD) / (2.0 * eps),
    };
  }

  /**
   * Returns current peak absolute wave amplitude (mm) across the entire disc.
   */
  public getMaxAbsAmplitude(): number {
    let maxAbs = 0.0;
    for (let i = 0; i < this.activeCount; i++) {
      const v = Math.abs(this.uCurr[this.activeIndices[i]!]!);
      if (v > maxAbs) maxAbs = v;
    }
    return maxAbs;
  }

  /**
   * Fills a Float32Array(64*64) with interpolated wave heights for WebGL DataTexture upload.
   */
  public fillInterpolatedTexture(alpha: number, target: Float32Array): void {
    const t = clamp(alpha, 0.0, 1.0);
    const oneMinusT = 1.0 - t;
    const n = this.cellCount;
    for (let i = 0; i < n; i++) {
      if (this.insideMask[i] === 1) {
        target[i] = this.uBeforeStep[i]! * oneMinusT + this.uCurr[i]! * t;
      } else {
        target[i] = 0;
      }
    }
  }
}
