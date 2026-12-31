import * as THREE from 'three';
import {
  GLASS_INNER_RADIUS,
  MM_TO_WORLD,
  RIPPLE_GRID_SIZE,
  SUB_BRIM_CONCAVE_RIM_MM,
  clamp,
} from '../core/constants.ts';
import type { TensionCore } from '../core/TensionCore.ts';
import meniscusFrag from './shaders/meniscus.frag.glsl?raw';
import meniscusVert from './shaders/meniscus.vert.glsl?raw';

/**
 * High-subdivision polar meniscus mesh (72 concentric rings x 96 angular segments,
 * 2.5x radial density in 0.85R..1.0R) driven by custom WebGL2 vertex & fragment shaders.
 */
export class MeniscusMesh {
  public readonly mesh: THREE.Mesh;
  public readonly material: THREE.ShaderMaterial;

  private readonly rippleFloatBuffer = new Float32Array(RIPPLE_GRID_SIZE * RIPPLE_GRID_SIZE);
  private readonly rippleHalfBuffer = new Uint16Array(RIPPLE_GRID_SIZE * RIPPLE_GRID_SIZE);
  private readonly rippleTexture: THREE.DataTexture;

  private pulsePhase = 0.0;

  constructor(initialBackgroundTexture: THREE.Texture) {
    const geometry = this.buildDenseRimDiscGeometry(GLASS_INNER_RADIUS * MM_TO_WORLD, 72, 96);

    // HalfFloatType (R16F) is guaranteed bilinearly filterable in core WebGL 2.0 across all desktop & mobile GPUs
    this.rippleTexture = new THREE.DataTexture(
      this.rippleHalfBuffer,
      RIPPLE_GRID_SIZE,
      RIPPLE_GRID_SIZE,
      THREE.RedFormat,
      THREE.HalfFloatType,
    );
    this.rippleTexture.minFilter = THREE.LinearFilter;
    this.rippleTexture.magFilter = THREE.LinearFilter;
    this.rippleTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.rippleTexture.wrapT = THREE.ClampToEdgeWrapping;
    this.rippleTexture.needsUpdate = true;

    this.material = new THREE.ShaderMaterial({
      vertexShader: meniscusVert,
      fragmentShader: meniscusFrag,
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      uniforms: {
        uBaseYMm: { value: 80.0 },
        uCenterHeightMm: { value: 0.0 },
        uSubBrimConcaveMm: { value: SUB_BRIM_CONCAVE_RIM_MM },
        uRadiusMm: { value: GLASS_INNER_RADIUS },
        uMmToWorld: { value: MM_TO_WORLD },
        uOverflowProgress: { value: 0.0 },
        uBreachAzimuthRad: { value: 0.0 },
        tRipple: { value: this.rippleTexture },
        tBackground: { value: initialBackgroundTexture },
        uResolution: { value: new THREE.Vector2(1280, 720) },
        uTime: { value: 0.0 },
        uTensionPercent: { value: 35.0 },
        uPulsePhase: { value: 0.0 },
        uIridescence: { value: 0.0 },
        uPeakAzimuthRad: { value: 0.0 },
        uPeakLoadRatio: { value: 0.0 },
      },
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }

  /**
   * Builds a polar disc geometry with 72 radial rings and 96 angular segments (~7,009 vertices),
   * concentrating >2x radial density in the 0.85R..1.00R rim curvature zone.
   */
  private buildDenseRimDiscGeometry(
    radiusWorld: number,
    radialRings: number,
    angularSegments: number,
  ): THREE.BufferGeometry {
    const innerRings = 48; // 0.00R -> 0.85R
    const outerRings = radialRings - innerRings; // 0.85R -> 1.00R (24 rings over 0.15R = 2.8x denser!)

    const radii: number[] = [0];
    for (let i = 1; i <= innerRings; i++) {
      radii.push(radiusWorld * 0.85 * (i / innerRings));
    }
    for (let j = 1; j <= outerRings; j++) {
      radii.push(radiusWorld * (0.85 + 0.15 * (j / outerRings)));
    }

    const vertexCount = 1 + radialRings * angularSegments;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);

    // Center vertex (index 0)
    positions[0] = 0;
    positions[1] = 0;
    positions[2] = 0;
    uvs[0] = 0.5;
    uvs[1] = 0.5;

    let vCursor = 1;
    for (let rIdx = 1; rIdx <= radialRings; rIdx++) {
      const r = radii[rIdx]!;
      for (let aIdx = 0; aIdx < angularSegments; aIdx++) {
        const phi = (aIdx / angularSegments) * Math.PI * 2.0;
        const cosP = Math.cos(phi);
        const sinP = Math.sin(phi);
        const x = r * cosP;
        const z = r * sinP;

        positions[vCursor * 3] = x;
        positions[vCursor * 3 + 1] = 0;
        positions[vCursor * 3 + 2] = z;

        uvs[vCursor * 2] = 0.5 + 0.5 * (x / radiusWorld);
        uvs[vCursor * 2 + 1] = 0.5 + 0.5 * (z / radiusWorld);
        vCursor++;
      }
    }

    const indices: number[] = [];
    // Center fan to ring 1
    for (let aIdx = 0; aIdx < angularSegments; aIdx++) {
      const nextA = (aIdx + 1) % angularSegments;
      indices.push(0, 1 + nextA, 1 + aIdx);
    }

    // Ring-to-ring quads
    for (let rIdx = 1; rIdx < radialRings; rIdx++) {
      const ringStartA = 1 + (rIdx - 1) * angularSegments;
      const ringStartB = 1 + rIdx * angularSegments;
      for (let aIdx = 0; aIdx < angularSegments; aIdx++) {
        const nextA = (aIdx + 1) % angularSegments;
        const i0 = ringStartA + aIdx;
        const i1 = ringStartA + nextA;
        const i2 = ringStartB + aIdx;
        const i3 = ringStartB + nextA;

        indices.push(i0, i1, i2);
        indices.push(i1, i3, i2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  public setBackgroundTexture(tex: THREE.Texture, width: number, height: number): void {
    this.material.uniforms.tBackground!.value = tex;
    (this.material.uniforms.uResolution!.value as THREE.Vector2).set(width, height);
  }

  public update(core: TensionCore, alpha: number, dtReal: number, elapsedTime: number): void {
    const t = clamp(alpha, 0.0, 1.0);
    const interpBaseY = core.prevBaseWaterYMm * (1.0 - t) + core.baseWaterYMm * t;
    const interpDomeH = core.prevDomeCenterHeightMm * (1.0 - t) + core.domeCenterHeightMm * t;
    const interpTension = core.prevTensionPercent * (1.0 - t) + core.tensionPercent * t;

    // Heartbeat BPM phase integration (75 BPM at T=85% -> 150 BPM at T=98%)
    const bpmRatio = clamp((interpTension - 85.0) / 13.0, 0.0, 1.0);
    const bpm = 75.0 + 75.0 * bpmRatio;
    this.pulsePhase = (this.pulsePhase + dtReal * (bpm / 60.0) * Math.PI * 2.0) % (Math.PI * 200.0);

    // Upload interpolated 64x64 ripple heightmap into HalfFloat DataTexture without heap allocations
    core.rippleField.fillInterpolatedTexture(t, this.rippleFloatBuffer);
    for (let i = 0; i < this.rippleFloatBuffer.length; i++) {
      this.rippleHalfBuffer[i] = THREE.DataUtils.toHalfFloat(this.rippleFloatBuffer[i]!);
    }
    this.rippleTexture.needsUpdate = true;

    const u = this.material.uniforms;
    u.uBaseYMm!.value = interpBaseY;
    u.uCenterHeightMm!.value = interpDomeH;
    u.uTensionPercent!.value = interpTension;
    u.uPulsePhase!.value = this.pulsePhase;
    u.uTime!.value = elapsedTime;
    u.uIridescence!.value = core.iridescenceLevel;
    u.uPeakAzimuthRad!.value = core.peakRimAzimuthRad;
    u.uPeakLoadRatio!.value = core.peakRimLoadRatio;
    u.uOverflowProgress!.value = core.overflowProgress;
    u.uBreachAzimuthRad!.value = core.breachAzimuthRad ?? 0.0;
  }
}
