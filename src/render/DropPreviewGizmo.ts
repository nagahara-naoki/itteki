import * as THREE from 'three';
import { GLASS_INNER_RADIUS, MM_TO_WORLD, RED_ZONE_TENSION, clamp } from '../core/constants.ts';
import { ITEM_CATALOG } from '../core/ItemCatalog.ts';
import type { DropPrediction, TensionCore } from '../core/TensionCore.ts';

/**
 * Section 7.2: Real-time Drop Prediction Gizmo.
 * 1. Cyan dashed vertical laser line from hovered piece to water surface.
 * 2. Landing footprint ring (turns GOLD at 84..90 deg Silent Angle, EMERALD on Float Coin).
 * 3. Predicted shock wave dotted ring proportional to A_impact + 0.3mm Red-Zone tremor.
 */
export class DropPreviewGizmo {
  public readonly group = new THREE.Group();

  private readonly laserLine: THREE.Line;
  private readonly laserPositions = new Float32Array(6);

  private readonly footprintRing: THREE.Mesh;
  private readonly footprintMat: THREE.MeshBasicMaterial;

  private readonly shockRing: THREE.LineLoop;
  private readonly shockMat: THREE.LineDashedMaterial;

  private readonly rimTremorRing: THREE.LineLoop;
  private readonly rimTremorMat: THREE.LineBasicMaterial;

  private readonly projVec = new THREE.Vector3();

  constructor() {
    // 1. Dashed vertical guide laser
    const laserGeo = new THREE.BufferGeometry();
    laserGeo.setAttribute('position', new THREE.BufferAttribute(this.laserPositions, 3));
    const laserMat = new THREE.LineDashedMaterial({
      color: 0x38bdf8,
      dashSize: 0.16,
      gapSize: 0.1,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
    });
    this.laserLine = new THREE.Line(laserGeo, laserMat);
    this.laserLine.renderOrder = 22;
    this.group.add(this.laserLine);

    // 2. Landing footprint ring
    const footGeo = new THREE.RingGeometry(0.88, 1.0, 48);
    footGeo.rotateX(-Math.PI * 0.5);
    this.footprintMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.footprintRing = new THREE.Mesh(footGeo, this.footprintMat);
    this.footprintRing.renderOrder = 23;
    this.group.add(this.footprintRing);

    // 3. Predicted shock ripple dotted ring
    const shockPoints: THREE.Vector3[] = [];
    const segs = 64;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2.0;
      shockPoints.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    const shockGeo = new THREE.BufferGeometry().setFromPoints(shockPoints);
    this.shockMat = new THREE.LineDashedMaterial({
      color: 0x38bdf8,
      dashSize: 0.14,
      gapSize: 0.1,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
    });
    this.shockRing = new THREE.LineLoop(shockGeo, this.shockMat);
    this.shockRing.computeLineDistances();
    this.shockRing.renderOrder = 22;
    this.group.add(this.shockRing);

    // 4. Red-Zone rim tremor warning ring (T >= 85%)
    const rimGeo = new THREE.BufferGeometry().setFromPoints(shockPoints);
    this.rimTremorMat = new THREE.LineBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.0,
      depthTest: false,
    });
    this.rimTremorRing = new THREE.LineLoop(rimGeo, this.rimTremorMat);
    this.rimTremorRing.scale.setScalar(GLASS_INNER_RADIUS * MM_TO_WORLD);
    this.rimTremorRing.renderOrder = 21;
    this.group.add(this.rimTremorRing);
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public update(params: {
    core: TensionCore;
    prediction: DropPrediction;
    elapsedTime: number;
    camera: THREE.Camera;
    viewportWidth: number;
    viewportHeight: number;
  }): {
    screenX: number;
    screenY: number;
    badgeText: string | null;
    badgeKind: 'silent' | 'float' | 'danger' | null;
  } {
    const { core, prediction, elapsedTime, camera, viewportWidth, viewportHeight } = params;
    const itemId = core.draftHand[core.selectedSlotIndex];
    const spec = ITEM_CATALOG[itemId];

    const xW = prediction.clampedXMm * MM_TO_WORLD;
    const zW = prediction.clampedZMm * MM_TO_WORLD;
    const yTopW = prediction.clampedReleaseYMm * MM_TO_WORLD;
    const ySurfW = prediction.surfaceYMm * MM_TO_WORLD + 0.025;

    // Red-zone high-frequency 0.3mm (0.03 world unit) tremor
    const inRedZone = core.tensionPercent >= RED_ZONE_TENSION;
    const redSeverity = inRedZone ? clamp((core.tensionPercent - RED_ZONE_TENSION) / 14.0, 0.2, 1.0) : 0.0;
    const tremorX = inRedZone ? Math.sin(elapsedTime * 67.0) * 0.03 * redSeverity : 0.0;
    const tremorZ = inRedZone ? Math.cos(elapsedTime * 73.0) * 0.03 * redSeverity : 0.0;

    // Update vertical laser
    this.laserPositions[0] = xW;
    this.laserPositions[1] = yTopW;
    this.laserPositions[2] = zW;
    this.laserPositions[3] = xW;
    this.laserPositions[4] = ySurfW;
    this.laserPositions[5] = zW;
    (this.laserLine.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.laserLine.computeLineDistances();

    // Update footprint ring color & scale
    let ringColor = 0x38bdf8; // Cyan
    let badgeText: string | null = null;
    let badgeKind: 'silent' | 'float' | 'danger' | null = null;

    if (prediction.isSilentAngle) {
      ringColor = 0xfbbf24; // Gold
      badgeText =
        prediction.clearanceMm <= 10.0 ? 'SILENT EDGE ×1.5' : 'SILENT ANGLE';
      badgeKind = 'silent';
    } else if (prediction.willFloatCoin1) {
      ringColor = 0x34d399; // Emerald
      badgeText = 'SURFACE FLOAT ×1.35';
      badgeKind = 'float';
    } else if (prediction.impactAmplitudeMm >= 0.85 && core.tensionPercent >= 82.0) {
      ringColor = 0xf43f5e; // Crimson
      badgeText = 'HIGH SHOCK!';
      badgeKind = 'danger';
    }

    this.footprintMat.color.setHex(ringColor);
    (this.laserLine.material as THREE.LineDashedMaterial).color.setHex(ringColor);

    const footRadiusW = Math.max(0.28, spec.radiusMm * MM_TO_WORLD * 0.92);
    this.footprintRing.position.set(xW + tremorX * 0.5, ySurfW, zW + tremorZ * 0.5);
    this.footprintRing.scale.setScalar(footRadiusW);

    // Predicted shock wave ring scaled by A_impact
    const maxAllowedR = Math.max(
      footRadiusW + 0.15,
      GLASS_INNER_RADIUS * MM_TO_WORLD - Math.hypot(xW, zW) - 0.05,
    );
    const rawShockRadiusW = footRadiusW + 0.35 + prediction.impactAmplitudeMm * 1.65;
    const shockRadiusW = Math.min(GLASS_INNER_RADIUS * MM_TO_WORLD * 0.98, Math.max(footRadiusW + 0.18, Math.min(rawShockRadiusW, maxAllowedR + 0.7)));

    if (prediction.impactAmplitudeMm > 0.8) {
      this.shockMat.color.setHex(0xf43f5e);
    } else if (prediction.impactAmplitudeMm > 0.35) {
      this.shockMat.color.setHex(0xf59e0b);
    } else {
      this.shockMat.color.setHex(prediction.isSilentAngle ? 0xfbbf24 : 0x38bdf8);
    }

    this.shockRing.position.set(xW + tremorX, ySurfW + 0.01, zW + tremorZ);
    this.shockRing.scale.setScalar(shockRadiusW);
    this.shockRing.computeLineDistances();

    // Red-zone glass rim tremor ring
    if (inRedZone) {
      this.rimTremorMat.opacity = 0.25 + 0.45 * redSeverity;
      this.rimTremorRing.position.set(
        tremorX,
        GLASS_INNER_HEIGHT_WORLD + 0.04,
        tremorZ,
      );
    } else {
      this.rimTremorMat.opacity = 0.0;
    }

    // Project landing ring to 2D screen coordinates for crisp floating HUD badge
    this.projVec.set(xW, ySurfW + 0.25, zW).project(camera);
    const screenX = (this.projVec.x * 0.5 + 0.5) * viewportWidth;
    const screenY = (-this.projVec.y * 0.5 + 0.5) * viewportHeight;

    return {
      screenX,
      screenY,
      badgeText,
      badgeKind,
    };
  }
}

const GLASS_INNER_HEIGHT_WORLD = 8.0;
