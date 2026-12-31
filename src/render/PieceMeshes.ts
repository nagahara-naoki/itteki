import * as THREE from 'three';
import { MM_TO_WORLD } from '../core/constants.ts';
import type { ItemId } from '../core/ItemCatalog.ts';

/**
 * Shared procedural PBR geometry & material pool for all 6 drop items.
 * Zero external GLB downloads and zero geometry/material leaks across retries.
 */
export class PieceMeshFactory {
  private readonly geometries: Record<ItemId, THREE.BufferGeometry>;
  private readonly ringGeometries: Partial<Record<ItemId, THREE.BufferGeometry>> = {};
  private readonly materials: Record<ItemId, THREE.Material>;
  private readonly accentMaterials: Partial<Record<ItemId, THREE.Material>> = {};

  private readonly pool: Record<ItemId, THREE.Group[]> = {
    coin_1: [],
    coin_500: [],
    sugar_cube: [],
    crushed_ice: [],
    dry_sponge: [],
    detergent_drop: [],
  };

  constructor() {
    // 1. Aluminum 1-yen coin (diameter 20mm, thickness 1.5mm)
    const coin1Geo = new THREE.CylinderGeometry(
      10.0 * MM_TO_WORLD,
      10.0 * MM_TO_WORLD,
      1.5 * MM_TO_WORLD,
      40,
    );
    const coin1RimGeo = new THREE.TorusGeometry(
      9.4 * MM_TO_WORLD,
      0.78 * MM_TO_WORLD,
      10,
      40,
    );
    coin1RimGeo.rotateX(Math.PI * 0.5);

    // 2. Brass 500-yen coin (diameter 26.5mm, thickness 1.8mm)
    const coin500Geo = new THREE.CylinderGeometry(
      13.25 * MM_TO_WORLD,
      13.25 * MM_TO_WORLD,
      1.8 * MM_TO_WORLD,
      48,
    );
    const coin500RimGeo = new THREE.TorusGeometry(
      12.5 * MM_TO_WORLD,
      0.92 * MM_TO_WORLD,
      12,
      48,
    );
    coin500RimGeo.rotateX(Math.PI * 0.5);

    // 3. Crystalline Sugar Cube (13 x 13 x 13 mm slightly chamfered via subdivided box)
    const sugarGeo = new THREE.BoxGeometry(
      13.0 * MM_TO_WORLD,
      13.0 * MM_TO_WORLD,
      13.0 * MM_TO_WORLD,
      3,
      3,
      3,
    );
    this.softenBoxCorners(sugarGeo, 0.14);

    // 4. Crushed Ice irregular faceted octahedron (circumscribed diameter 16.5mm -> r = 8.25mm)
    const iceGeo = new THREE.IcosahedronGeometry(8.25 * MM_TO_WORLD, 1);
    this.facetIceGeometry(iceGeo);

    // 5. Dry Sponge porous capsule sphere (initial diameter 8.0mm -> r = 4.0mm)
    const spongeGeo = new THREE.IcosahedronGeometry(4.0 * MM_TO_WORLD, 2);

    // 6. Surfactant Detergent Drop (diameter 4.6mm teardrop)
    const dropGeo = new THREE.SphereGeometry(2.3 * MM_TO_WORLD, 20, 16);
    this.shapeTeardrop(dropGeo);

    this.geometries = {
      coin_1: coin1Geo,
      coin_500: coin500Geo,
      sugar_cube: sugarGeo,
      crushed_ice: iceGeo,
      dry_sponge: spongeGeo,
      detergent_drop: dropGeo,
    };

    this.ringGeometries.coin_1 = coin1RimGeo;
    this.ringGeometries.coin_500 = coin500RimGeo;

    this.materials = {
      coin_1: new THREE.MeshStandardMaterial({
        color: 0xdce3ec,
        metalness: 0.72,
        roughness: 0.34,
      }),
      coin_500: new THREE.MeshStandardMaterial({
        color: 0xebbe54,
        metalness: 0.88,
        roughness: 0.2,
      }),
      sugar_cube: new THREE.MeshPhysicalMaterial({
        color: 0xf8fafc,
        roughness: 0.62,
        metalness: 0.02,
        clearcoat: 0.28,
        clearcoatRoughness: 0.45,
      }),
      crushed_ice: new THREE.MeshPhysicalMaterial({
        color: 0xdff9ff,
        roughness: 0.1,
        metalness: 0.02,
        transmission: 0.62,
        ior: 1.31,
        thickness: 0.8,
        transparent: true,
        opacity: 0.86,
      }),
      dry_sponge: new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.9,
        metalness: 0.02,
      }),
      detergent_drop: new THREE.MeshPhysicalMaterial({
        color: 0xfb7185,
        emissive: 0x9f1239,
        emissiveIntensity: 0.38,
        roughness: 0.06,
        metalness: 0.05,
        clearcoat: 1.0,
        transparent: true,
        opacity: 0.92,
      }),
    };

    this.accentMaterials.coin_1 = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      metalness: 0.8,
      roughness: 0.26,
    });
    this.accentMaterials.coin_500 = new THREE.MeshStandardMaterial({
      color: 0xd4a134,
      metalness: 0.92,
      roughness: 0.16,
    });
  }

  private softenBoxCorners(geo: THREE.BoxGeometry, roundness: number): void {
    const pos = geo.attributes.position;
    if (!pos) return;
    const v = new THREE.Vector3();
    const half = 6.5 * MM_TO_WORLD;
    const inner = half * (1.0 - roundness);

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const clampedX = THREE.MathUtils.clamp(v.x, -inner, inner);
      const clampedY = THREE.MathUtils.clamp(v.y, -inner, inner);
      const clampedZ = THREE.MathUtils.clamp(v.z, -inner, inner);
      const dx = v.x - clampedX;
      const dy = v.y - clampedY;
      const dz = v.z - clampedZ;
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-5) {
        const r = half * roundness;
        v.set(
          clampedX + (dx / len) * r,
          clampedY + (dy / len) * r,
          clampedZ + (dz / len) * r,
        );
        pos.setXYZ(i, v.x, v.y, v.z);
      }
    }
    geo.computeVertexNormals();
  }

  private facetIceGeometry(geo: THREE.BufferGeometry): void {
    const pos = geo.attributes.position;
    if (!pos) return;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      // Deterministic crystalline anisotropy
      const wave =
        1.0 +
        0.12 * Math.sin(v.x * 7.3 + v.y * 5.1) +
        0.08 * Math.cos(v.z * 6.7 - v.x * 4.2);
      v.multiplyScalar(wave);
      v.y *= 0.84;
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
  }

  private shapeTeardrop(geo: THREE.BufferGeometry): void {
    const pos = geo.attributes.position;
    if (!pos) return;
    const v = new THREE.Vector3();
    const r = 2.3 * MM_TO_WORLD;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const ny = v.y / r;
      if (ny > 0) {
        const taper = 1.0 - 0.52 * ny;
        v.x *= taper;
        v.z *= taper;
        v.y *= 1.32;
      }
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
  }

  public acquire(itemId: ItemId): THREE.Group {
    const bucket = this.pool[itemId];
    const recycled = bucket.pop();
    if (recycled) {
      recycled.visible = true;
      recycled.scale.set(1, 1, 1);
      recycled.rotation.set(0, 0, 0);
      return recycled;
    }

    const group = new THREE.Group();
    group.userData.itemId = itemId;

    const mainMesh = new THREE.Mesh(this.geometries[itemId], this.materials[itemId]);
    mainMesh.castShadow = true;
    mainMesh.receiveShadow = true;
    group.add(mainMesh);

    const rimGeo = this.ringGeometries[itemId];
    const rimMat = this.accentMaterials[itemId];
    if (rimGeo && rimMat) {
      const rimMesh = new THREE.Mesh(rimGeo, rimMat);
      group.add(rimMesh);
    }

    return group;
  }

  public release(group: THREE.Group): void {
    const itemId = group.userData.itemId as ItemId | undefined;
    group.visible = false;
    if (group.parent) {
      group.parent.remove(group);
    }
    if (itemId) {
      this.pool[itemId].push(group);
    }
  }
}
