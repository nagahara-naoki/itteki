import type RAPIERTypes from '@dimforge/rapier3d-compat';
import { GLASS_INNER_HEIGHT, GLASS_INNER_RADIUS, MM_TO_WORLD } from '../core/constants.ts';
import { ITEM_CATALOG, type ItemId } from '../core/ItemCatalog.ts';

export interface RigidBodyPose {
  readonly xWorld: number;
  readonly yWorld: number;
  readonly zWorld: number;
  readonly qx: number;
  readonly qy: number;
  readonly qz: number;
  readonly qw: number;
}

interface TrackedBody {
  readonly uid: number;
  readonly itemId: ItemId;
  readonly body: RAPIERTypes.RigidBody;
}

/**
 * Rapier3D WASM wrapper managing underwater settling and bottom stacking of submerged pieces.
 * Dynamically imports @dimforge/rapier3d-compat so initial TTI bundle stays < 160 KB gzip,
 * and reuses a single persistent WASM World + static cup colliders for < 0.1ms instant reset.
 */
export class SubmergedBodies {
  private rapier: typeof RAPIERTypes | null = null;
  private world: RAPIERTypes.World | null = null;
  private bodies = new Map<number, TrackedBody>();
  private initialized = false;

  public async init(): Promise<void> {
    if (this.initialized) return;
    const mod = await import('@dimforge/rapier3d-compat');
    const RAPIER = mod.default;
    await RAPIER.init();
    this.rapier = RAPIER;

    // Underwater effective gravity (buoyancy-reduced downward acceleration in world units: 1u = 10mm)
    this.world = new RAPIER.World({ x: 0.0, y: -14.0, z: 0.0 });
    this.buildStaticGlassCupColliders();
    this.initialized = true;
  }

  private buildStaticGlassCupColliders(): void {
    if (!this.world || !this.rapier) return;
    const RAPIER = this.rapier;

    const rWorld = GLASS_INNER_RADIUS * MM_TO_WORLD; // 3.5
    const hWorld = GLASS_INNER_HEIGHT * MM_TO_WORLD; // 8.0

    // Thick glass floor slab top at y = 0
    const floorBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cylinder(0.5, rWorld + 0.5)
        .setFriction(0.65)
        .setRestitution(0.08),
      floorBody,
    );

    // 28-sided static cylindrical inner glass wall
    const wallSegments = 28;
    const wallHalfThickness = 0.22;
    const chordHalfWidth = rWorld * Math.tan(Math.PI / wallSegments) * 1.06;

    for (let i = 0; i < wallSegments; i++) {
      const phi = (i * 2.0 * Math.PI) / wallSegments;
      const cx = (rWorld + wallHalfThickness) * Math.cos(phi);
      const cz = (rWorld + wallHalfThickness) * Math.sin(phi);

      const wallBody = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(cx, hWorld * 0.5, cz)
          .setRotation({
            x: 0,
            y: -Math.sin(phi * 0.5),
            z: 0,
            w: Math.cos(phi * 0.5),
          }),
      );

      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(wallHalfThickness, hWorld * 0.55, chordHalfWidth)
          .setFriction(0.25)
          .setRestitution(0.1),
        wallBody,
      );
    }
  }

  /**
   * Spawns a dynamic underwater rigid body when an item sinks beneath the meniscus.
   */
  public spawnSubmergedBody(params: {
    uid: number;
    itemId: ItemId;
    xMm: number;
    yMm: number;
    zMm: number;
    tiltDeg: number;
    yawRad: number;
    impactVelocityMmS: number;
  }): void {
    if (!this.world || !this.rapier || this.bodies.has(params.uid)) return;
    if (params.itemId === 'detergent_drop') return;
    const RAPIER = this.rapier;

    const spec = ITEM_CATALOG[params.itemId];
    const xW = params.xMm * MM_TO_WORLD;
    const yW = Math.max(0.4, (params.yMm - 2.0) * MM_TO_WORLD);
    const zW = params.zMm * MM_TO_WORLD;

    const tiltRad = (params.tiltDeg * Math.PI) / 180.0;
    const cy = Math.cos(params.yawRad * 0.5);
    const sy = Math.sin(params.yawRad * 0.5);
    const ct = Math.cos(tiltRad * 0.5);
    const st = Math.sin(tiltRad * 0.5);

    const qw = cy * ct;
    const qx = sy * st;
    const qy = sy * ct;
    const qz = cy * st;

    const isHeavyBrass = params.itemId === 'coin_500';
    const linDamping = isHeavyBrass ? 2.8 : 4.6;
    const angDamping = isHeavyBrass ? 2.6 : 4.2;

    const entryVy = -Math.min(7.5, params.impactVelocityMmS * MM_TO_WORLD * 0.16);
    const flutterSpin =
      spec.isCoin && params.tiltDeg < 75 ? (params.uid % 2 === 0 ? 1.4 : -1.4) : 0.15;

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(xW, yW, zW)
      .setRotation({ x: qx, y: qy, z: qz, w: qw })
      .setLinvel(0, entryVy, 0)
      .setAngvel({ x: flutterSpin * 0.4, y: 0.1, z: flutterSpin })
      .setLinearDamping(linDamping)
      .setAngularDamping(angDamping)
      .setCanSleep(true);

    const body = this.world.createRigidBody(bodyDesc);

    let colliderDesc: RAPIERTypes.ColliderDesc;
    if (spec.isCoin) {
      colliderDesc = RAPIER.ColliderDesc.cylinder(
        Math.max(0.075, spec.thicknessMm * 0.5 * MM_TO_WORLD),
        spec.radiusMm * MM_TO_WORLD * 0.96,
      )
        .setDensity(spec.specificGravity)
        .setFriction(0.55)
        .setRestitution(0.08);
    } else if (params.itemId === 'sugar_cube') {
      const half = 6.2 * MM_TO_WORLD;
      colliderDesc = RAPIER.ColliderDesc.cuboid(half, half, half)
        .setDensity(spec.specificGravity)
        .setFriction(0.65)
        .setRestitution(0.04);
    } else {
      colliderDesc = RAPIER.ColliderDesc.ball(spec.radiusMm * MM_TO_WORLD * 0.85)
        .setDensity(Math.max(1.1, spec.specificGravity))
        .setFriction(0.4)
        .setRestitution(0.05);
    }

    this.world.createCollider(colliderDesc, body);
    this.bodies.set(params.uid, { uid: params.uid, itemId: params.itemId, body });
  }

  public hasBody(uid: number): boolean {
    return this.bodies.has(uid);
  }

  public step(): void {
    if (!this.world) return;
    this.world.step();
  }

  public getPose(uid: number): RigidBodyPose | null {
    const entry = this.bodies.get(uid);
    if (!entry) return null;
    const t = entry.body.translation();
    const r = entry.body.rotation();
    return {
      xWorld: t.x,
      yWorld: t.y,
      zWorld: t.z,
      qx: r.x,
      qy: r.y,
      qz: r.z,
      qw: r.w,
    };
  }

  /**
   * Instant zero-rebuild clear of dynamic bodies (< 0.1ms) for < 200ms retry.
   */
  public clearDynamicBodies(): void {
    if (!this.world) return;
    for (const entry of this.bodies.values()) {
      this.world.removeRigidBody(entry.body);
    }
    this.bodies.clear();
  }
}
