import * as THREE from 'three';
import {
  GLASS_INNER_HEIGHT,
  GLASS_INNER_RADIUS,
  GLASS_WALL_THICKNESS,
  MM_TO_WORLD,
  clamp,
} from '../core/constants.ts';
import type { TensionCore } from '../core/TensionCore.ts';

interface OverflowDroplet {
  readonly mesh: THREE.Mesh;
  progress: number;
  speed: number;
  lateralOffset: number;
}

/**
 * Crystal rocks glass vessel, underwater liquid column wall, wet rim highlight,
 * and Section 8.3 overflow water stream + droplets + dark-wood wet stain decal.
 */
export class GlassVessel {
  public readonly group = new THREE.Group();
  public readonly glassMesh: THREE.Mesh;
  public readonly rimHighlightMesh: THREE.Mesh;
  public readonly waterColumnMesh: THREE.Mesh;

  private readonly spillGroup = new THREE.Group();
  private readonly spillRibbonMesh: THREE.Mesh;
  private readonly spillStainMesh: THREE.Mesh;
  private readonly droplets: OverflowDroplet[] = [];

  private readonly rInnerW = GLASS_INNER_RADIUS * MM_TO_WORLD; // 3.5
  private readonly rOuterW = (GLASS_INNER_RADIUS + GLASS_WALL_THICKNESS) * MM_TO_WORLD; // 3.82
  private readonly hRimW = GLASS_INNER_HEIGHT * MM_TO_WORLD; // 8.0
  private readonly baseBottomY = -1.45; // Thick crystal base resting on counter at y = -1.45

  constructor() {
    // 1. Revolved crystal rocks glass profile (thick shamfered base + cylindrical crystal wall + rounded rim lip)
    const profile: THREE.Vector2[] = [
      new THREE.Vector2(0.0, this.baseBottomY),
      new THREE.Vector2(this.rOuterW * 0.92, this.baseBottomY),
      new THREE.Vector2(this.rOuterW, this.baseBottomY + 0.14),
      new THREE.Vector2(this.rOuterW, this.hRimW - 0.08),
      new THREE.Vector2(this.rOuterW - 0.05, this.hRimW + 0.03),
      new THREE.Vector2((this.rInnerW + this.rOuterW) * 0.5, this.hRimW + 0.05),
      new THREE.Vector2(this.rInnerW + 0.03, this.hRimW + 0.02),
      new THREE.Vector2(this.rInnerW, this.hRimW - 0.06),
      new THREE.Vector2(this.rInnerW, 0.06),
      new THREE.Vector2(this.rInnerW - 0.08, 0.0),
      new THREE.Vector2(0.0, 0.0),
    ];

    const latheGeo = new THREE.LatheGeometry(profile, 72);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xeef9ff,
      metalness: 0.0,
      roughness: 0.05,
      transmission: 0.9,
      ior: 1.52,
      thickness: 0.75,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.glassMesh = new THREE.Mesh(latheGeo, glassMat);
    this.glassMesh.renderOrder = 14;
    this.group.add(this.glassMesh);

    // 2. Wet crystal rim specular highlight ring right at y = 8.0
    const rimGeo = new THREE.TorusGeometry(
      (this.rInnerW + this.rOuterW) * 0.5,
      (this.rOuterW - this.rInnerW) * 0.42,
      16,
      96,
    );
    rimGeo.rotateX(Math.PI * 0.5);
    const rimMat = new THREE.MeshPhysicalMaterial({
      color: 0xdcfce7,
      roughness: 0.03,
      metalness: 0.1,
      transmission: 0.75,
      ior: 1.48,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });
    this.rimHighlightMesh = new THREE.Mesh(rimGeo, rimMat);
    this.rimHighlightMesh.position.y = this.hRimW;
    this.rimHighlightMesh.renderOrder = 15;
    this.group.add(this.rimHighlightMesh);

    // 3. Subtle translucent water side-column inside the glass
    const colGeo = new THREE.CylinderGeometry(
      this.rInnerW * 0.996,
      this.rInnerW * 0.996,
      1.0,
      64,
      1,
      true,
    );
    const colMat = new THREE.MeshPhysicalMaterial({
      color: 0x67e8f9,
      roughness: 0.08,
      metalness: 0.0,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.waterColumnMesh = new THREE.Mesh(colGeo, colMat);
    this.waterColumnMesh.renderOrder = 5;
    this.group.add(this.waterColumnMesh);

    // 4. Overflow water stream ribbon, droplets, and counter wet stain decal (object-pooled)
    const streamMat = new THREE.MeshPhysicalMaterial({
      color: 0xa5f3fc,
      roughness: 0.04,
      metalness: 0.05,
      transmission: 0.85,
      ior: 1.333,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.85,
    });

    const ribbonHeight = this.hRimW - this.baseBottomY;
    const ribbonGeo = new THREE.CylinderGeometry(0.08, 0.15, ribbonHeight, 12);
    this.spillRibbonMesh = new THREE.Mesh(ribbonGeo, streamMat);
    this.spillRibbonMesh.visible = false;
    this.spillGroup.add(this.spillRibbonMesh);

    const dropGeo = new THREE.SphereGeometry(0.12, 12, 10);
    for (let i = 0; i < 24; i++) {
      const mesh = new THREE.Mesh(dropGeo, streamMat);
      mesh.visible = false;
      this.spillGroup.add(mesh);
      this.droplets.push({
        mesh,
        progress: (i / 24) * 0.85,
        speed: 0.85 + (i % 5) * 0.16,
        lateralOffset: ((i % 7) - 3) * 0.055,
      });
    }

    const stainGeo = new THREE.CircleGeometry(1.0, 40);
    stainGeo.rotateX(-Math.PI * 0.5);
    const stainMat = new THREE.MeshStandardMaterial({
      color: 0x070504,
      roughness: 0.06,
      metalness: 0.15,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.spillStainMesh = new THREE.Mesh(stainGeo, stainMat);
    this.spillStainMesh.position.y = this.baseBottomY + 0.012;
    this.spillStainMesh.visible = false;
    this.spillGroup.add(this.spillStainMesh);

    this.group.add(this.spillGroup);
  }

  public resetOverflowVisuals(): void {
    this.spillRibbonMesh.visible = false;
    this.spillStainMesh.visible = false;
    for (let i = 0; i < this.droplets.length; i++) {
      const d = this.droplets[i]!;
      d.mesh.visible = false;
      d.progress = (i / this.droplets.length) * 0.85;
    }
  }

  public update(core: TensionCore, alpha: number, dtReal: number): void {
    const t = clamp(alpha, 0.0, 1.0);
    const waterYMm = core.prevBaseWaterYMm * (1.0 - t) + core.baseWaterYMm * t;
    const waterYW = Math.max(0.1, waterYMm * MM_TO_WORLD);

    this.waterColumnMesh.scale.y = waterYW;
    this.waterColumnMesh.position.y = waterYW * 0.5;

    if (core.phase !== 'OVERFLOW' || core.breachAzimuthRad === null) {
      if (this.spillRibbonMesh.visible) {
        this.resetOverflowVisuals();
      }
      return;
    }

    const phi = core.breachAzimuthRad;
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);
    const prog = core.overflowProgress;

    // Stream running down outer glass wall at azimuth phi
    const totalDropH = this.hRimW - this.baseBottomY;
    const currentLen = Math.max(0.05, totalDropH * clamp(prog * 1.6, 0.0, 1.0));
    const rWall = this.rOuterW + 0.05;

    this.spillRibbonMesh.visible = true;
    this.spillRibbonMesh.scale.set(1.0, currentLen / totalDropH, 1.0);
    this.spillRibbonMesh.position.set(
      rWall * cosP,
      this.hRimW - currentLen * 0.5,
      rWall * sinP,
    );

    // Falling water droplets clinging to outer glass wall
    const tanX = -sinP;
    const tanZ = cosP;
    for (const d of this.droplets) {
      d.mesh.visible = true;
      d.progress += dtReal * d.speed;
      if (d.progress > 1.0) {
        d.progress -= 1.0;
      }
      const p = d.progress;
      // Curve over the lip first (p < 0.12), then stream straight down outer glass wall
      let rDrop = rWall + 0.03;
      let yDrop = this.hRimW;
      if (p < 0.12) {
        const arc = (p / 0.12) * Math.PI * 0.5;
        rDrop = this.rInnerW + (rWall - this.rInnerW) * Math.sin(arc);
        yDrop = this.hRimW + 0.12 * Math.cos(arc);
      } else {
        const downT = (p - 0.12) / 0.88;
        yDrop = this.hRimW - downT * totalDropH;
      }

      d.mesh.position.set(
        rDrop * cosP + tanX * d.lateralOffset,
        yDrop,
        rDrop * sinP + tanZ * d.lateralOffset,
      );
      const stretch = p >= 0.12 ? 1.45 : 1.0;
      d.mesh.scale.set(0.85, stretch, 0.85);
    }

    // Expanding wet puddle decal on dark walnut counter once water reaches bottom
    if (prog > 0.32) {
      const puddleT = clamp((prog - 0.32) / 0.68, 0.0, 1.0);
      const radius = 0.25 + 1.45 * Math.pow(puddleT, 0.65);
      this.spillStainMesh.visible = true;
      this.spillStainMesh.position.set(
        (this.rOuterW + 0.38) * cosP,
        this.baseBottomY + 0.012,
        (this.rOuterW + 0.38) * sinP,
      );
      this.spillStainMesh.scale.set(radius, 1.0, radius * 0.82);
    }
  }
}
