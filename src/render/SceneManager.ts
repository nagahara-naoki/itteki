import * as THREE from 'three';
import {
  GLASS_INNER_HEIGHT,
  GLASS_INNER_RADIUS,
  MM_TO_WORLD,
  clamp,
} from '../core/constants.ts';
import type { ItemId } from '../core/ItemCatalog.ts';
import type { DropPrediction, TensionCore } from '../core/TensionCore.ts';
import type { SubmergedBodies } from '../physics/SubmergedBodies.ts';
import { DropPreviewGizmo } from './DropPreviewGizmo.ts';
import { GlassVessel } from './GlassVessel.ts';
import { MeniscusMesh } from './MeniscusMesh.ts';
import { PieceMeshFactory } from './PieceMeshes.ts';

/**
 * Three.js WebGL 2.0 Scene, Camera Choreography, Refraction Pass, and Object-Pooled Piece Renderer.
 */
export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  public readonly glassVessel: GlassVessel;
  public readonly meniscusMesh: MeniscusMesh;
  public readonly previewGizmo: DropPreviewGizmo;
  public readonly pieceFactory: PieceMeshFactory;

  private refractionTarget: THREE.WebGLRenderTarget;
  private hoverMesh: THREE.Group | null = null;
  private hoverMeshItemId: ItemId | null = null;

  private fallingMesh: THREE.Group | null = null;
  private fallingMeshItemId: ItemId | null = null;

  private readonly placedMeshes = new Map<number, THREE.Group>();

  // Dissolving sugar rising micro-bubbles (object-pooled points)
  private readonly bubblePoints: THREE.Points;
  private readonly bubblePositions = new Float32Array(36 * 3);

  // Camera state
  private currentElevationDeg = 38.0;
  private currentDistance = 23.5;
  private currentAzimuthRad = Math.PI * 0.5;
  private readonly currentLookAt = new THREE.Vector3(0, 6.4, 0);
  private readonly targetLookAt = new THREE.Vector3(0, 6.4, 0);
  private parallaxNormX = 0.0;
  private shakeIntensity = 0.0;

  // Raycasting plane for intuitive mouse/touch XZ aiming at rim height
  private readonly raycaster = new THREE.Raycaster();
  private readonly aimPlane = new THREE.Plane(
    new THREE.Vector3(0, 1, 0),
    -GLASS_INNER_HEIGHT * MM_TO_WORLD,
  );
  private readonly rayHit = new THREE.Vector3();
  private readonly pointerNdc = new THREE.Vector2();

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07090e);
    this.scene.fog = new THREE.FogExp2(0x07090e, 0.016);

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    // Section 8.3: 36 deg telephoto-leaning FOV for minimal perspective distortion
    this.camera = new THREE.PerspectiveCamera(36, w / h, 0.5, 140);

    const rtW = Math.max(256, Math.floor(w * 0.5));
    const rtH = Math.max(256, Math.floor(h * 0.5));
    this.refractionTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
    });

    this.setupEnvironmentAndLighting();

    this.pieceFactory = new PieceMeshFactory();
    this.glassVessel = new GlassVessel();
    this.scene.add(this.glassVessel.group);

    this.meniscusMesh = new MeniscusMesh(this.refractionTarget.texture);
    this.scene.add(this.meniscusMesh.mesh);

    this.previewGizmo = new DropPreviewGizmo();
    this.scene.add(this.previewGizmo.group);

    // Rising effervescent sugar micro-bubbles
    const bubbleGeo = new THREE.BufferGeometry();
    bubbleGeo.setAttribute('position', new THREE.BufferAttribute(this.bubblePositions, 3));
    const bubbleMat = new THREE.PointsMaterial({
      color: 0xe0f2fe,
      size: 0.09,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    this.bubblePoints = new THREE.Points(bubbleGeo, bubbleMat);
    this.bubblePoints.visible = false;
    this.scene.add(this.bubblePoints);
  }

  private setupEnvironmentAndLighting(): void {
    // Procedural studio-bar environment map for authentic crystal reflections
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x090c12);

    const warmPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 10),
      new THREE.MeshBasicMaterial({ color: 0xffcf87, side: THREE.DoubleSide }),
    );
    warmPanel.position.set(10, 14, 8);
    warmPanel.lookAt(0, 4, 0);
    envScene.add(warmPanel);

    const cyanRimPanel = new THREE.Mesh(
      new THREE.PlaneGeometry(16, 12),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide }),
    );
    cyanRimPanel.position.set(-12, 9, -10);
    cyanRimPanel.lookAt(0, 4, 0);
    envScene.add(cyanRimPanel);

    const envRT = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = envRT.texture;
    pmrem.dispose();

    // Dark walnut bar counter top (y = -1.45)
    const woodTex = this.createProceduralWalnutTexture();
    const counterGeo = new THREE.CylinderGeometry(28, 28, 1.2, 64);
    const counterMat = new THREE.MeshStandardMaterial({
      map: woodTex,
      roughness: 0.42,
      metalness: 0.06,
    });
    const counterMesh = new THREE.Mesh(counterGeo, counterMat);
    counterMesh.position.y = -2.05;
    counterMesh.receiveShadow = true;
    this.scene.add(counterMesh);

    // Subtle emerald-cyan caustic light halo projected onto wood counter beneath crystal glass
    const causticHaloGeo = new THREE.RingGeometry(1.2, 5.2, 64);
    causticHaloGeo.rotateX(-Math.PI * 0.5);
    const causticHaloMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.09,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const causticHalo = new THREE.Mesh(causticHaloGeo, causticHaloMat);
    causticHalo.position.y = -1.435;
    this.scene.add(causticHalo);

    // Warm distant out-of-focus bar bokeh orbs in background
    const bokehColors = [0xf59e0b, 0xfbbf24, 0x38bdf8, 0xfb923c];
    const bokehGeo = new THREE.SphereGeometry(0.65, 16, 12);
    bokehColors.forEach((hex, i) => {
      const mat = new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0.14,
      });
      const orb = new THREE.Mesh(bokehGeo, mat);
      const ang = -2.3 + i * 0.48;
      orb.position.set(Math.cos(ang) * 26, 9 + (i % 2) * 3.5, -18 - (i % 3) * 4);
      orb.scale.setScalar(1.2 + (i % 2) * 0.7);
      this.scene.add(orb);
    });

    // Overhead warm bar spotlight + cool crystal rim light
    const ambient = new THREE.AmbientLight(0x94a3b8, 0.55);
    this.scene.add(ambient);

    const keySpot = new THREE.SpotLight(0xfff3dc, 68.0, 60, Math.PI * 0.24, 0.55, 1.3);
    keySpot.position.set(6.5, 22.0, 7.5);
    keySpot.target.position.set(0, 4.0, 0);
    keySpot.castShadow = true;
    keySpot.shadow.mapSize.set(1024, 1024);
    keySpot.shadow.bias = -0.0005;
    this.scene.add(keySpot);
    this.scene.add(keySpot.target);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.45);
    rimLight.position.set(-8, 9, -10);
    this.scene.add(rimLight);

    const underGlow = new THREE.PointLight(0x06b6d4, 2.2, 12);
    underGlow.position.set(0, 1.2, 0);
    this.scene.add(underGlow);
  }

  private createProceduralWalnutTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#1a110b';
      ctx.fillRect(0, 0, 512, 512);
      for (let y = 0; y < 512; y++) {
        const grain =
          Math.sin(y * 0.14 + Math.sin(y * 0.03) * 4.0) * 8 +
          Math.cos(y * 0.43) * 4;
        const r = clamp(Math.round(28 + grain), 12, 48);
        const g = clamp(Math.round(18 + grain * 0.65), 8, 34);
        const b = clamp(Math.round(13 + grain * 0.45), 6, 24);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(0, y, 512, 1);
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4, 4);
    return tex;
  }

  public resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);

    const rtW = Math.max(256, Math.floor(w * 0.5));
    const rtH = Math.max(256, Math.floor(h * 0.5));
    this.refractionTarget.setSize(rtW, rtH);
  }

  public setParallaxNormalized(nx: number): void {
    this.parallaxNormX = clamp(nx, -1.0, 1.0);
  }

  public addCameraShake(amount: number): void {
    this.shakeIntensity = Math.min(0.45, this.shakeIntensity + amount);
  }

  /**
   * Projects screen client coordinates onto the horizontal aiming plane above the glass rim,
   * returning target coordinates in millimeters (mm).
   */
  public screenToGlassXzMm(clientX: number, clientY: number): { xMm: number; zMm: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2.0 - 1.0;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2.0 + 1.0;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.aimPlane, this.rayHit);
    if (!hit) return null;

    return {
      xMm: hit.x / MM_TO_WORLD,
      zMm: hit.z / MM_TO_WORLD,
    };
  }

  /**
   * Releases all active 3D piece meshes back into the object pool (< 0.05ms, zero memory leak).
   */
  public resetRoundVisuals(): void {
    for (const mesh of this.placedMeshes.values()) {
      this.pieceFactory.release(mesh);
    }
    this.placedMeshes.clear();

    if (this.fallingMesh) {
      this.pieceFactory.release(this.fallingMesh);
      this.fallingMesh = null;
      this.fallingMeshItemId = null;
    }

    this.glassVessel.resetOverflowVisuals();
    this.bubblePoints.visible = false;
  }

  private syncHoverAndFallingPieces(
    core: TensionCore,
    prediction: DropPrediction | null,
    aimTiltDeg: number,
    aimYawRad: number,
    alpha: number,
  ): void {
    // 1. Hover piece during AIMING
    if (core.phase === 'AIMING' && prediction !== null) {
      const selectedId = core.draftHand[core.selectedSlotIndex];
      if (this.hoverMeshItemId !== selectedId) {
        if (this.hoverMesh) {
          this.pieceFactory.release(this.hoverMesh);
        }
        this.hoverMesh = this.pieceFactory.acquire(selectedId);
        this.scene.add(this.hoverMesh);
        this.hoverMeshItemId = selectedId;
      }

      if (this.hoverMesh) {
        this.hoverMesh.visible = true;
        this.hoverMesh.position.set(
          prediction.clampedXMm * MM_TO_WORLD,
          prediction.clampedReleaseYMm * MM_TO_WORLD,
          prediction.clampedZMm * MM_TO_WORLD,
        );
        this.hoverMesh.rotation.set(0, aimYawRad, (aimTiltDeg * Math.PI) / 180.0);
      }
    } else if (this.hoverMesh) {
      this.hoverMesh.visible = false;
    }

    // 2. Falling piece during DROPPING
    if (core.phase === 'DROPPING' && core.fallingPiece !== null) {
      const fp = core.fallingPiece;
      if (this.fallingMeshItemId !== fp.itemId || !this.fallingMesh) {
        if (this.fallingMesh) {
          this.pieceFactory.release(this.fallingMesh);
        }
        this.fallingMesh = this.pieceFactory.acquire(fp.itemId);
        this.scene.add(this.fallingMesh);
        this.fallingMeshItemId = fp.itemId;
      }
      const lerpYMm = fp.prevYMm * (1.0 - alpha) + fp.yMm * alpha;
      this.fallingMesh.visible = true;
      this.fallingMesh.position.set(
        fp.xMm * MM_TO_WORLD,
        lerpYMm * MM_TO_WORLD,
        fp.zMm * MM_TO_WORLD,
      );
      this.fallingMesh.rotation.set(0, fp.yawRad, (fp.tiltDeg * Math.PI) / 180.0);
    } else if (this.fallingMesh) {
      this.pieceFactory.release(this.fallingMesh);
      this.fallingMesh = null;
      this.fallingMeshItemId = null;
    }
  }

  private syncPlacedPieces(
    core: TensionCore,
    submerged: SubmergedBodies,
    alpha: number,
    elapsedTime: number,
  ): void {
    let dissolvingSugarRef: { xW: number; yW: number; zW: number } | null = null;

    for (const item of core.placedItems) {
      if (item.itemId === 'detergent_drop' && item.dissolveProgress >= 0.98) {
        const existing = this.placedMeshes.get(item.uid);
        if (existing) {
          existing.visible = false;
        }
        continue;
      }

      let mesh = this.placedMeshes.get(item.uid);
      if (!mesh) {
        mesh = this.pieceFactory.acquire(item.itemId);
        this.scene.add(mesh);
        this.placedMeshes.set(item.uid, mesh);
      }

      mesh.visible = !(item.itemId === 'crushed_ice' && item.dissolveProgress >= 0.99);
      mesh.scale.setScalar(Math.max(0.05, item.currentScale));

      if (item.isFloating) {
        const lx = (item.prevXMm * (1.0 - alpha) + item.xMm * alpha) * MM_TO_WORLD;
        const ly = (item.prevYMm * (1.0 - alpha) + item.yMm * alpha) * MM_TO_WORLD;
        const lz = (item.prevZMm * (1.0 - alpha) + item.zMm * alpha) * MM_TO_WORLD;

        const submergeOffset =
          item.itemId === 'crushed_ice'
            ? -0.35
            : item.itemId === 'dry_sponge'
              ? -0.08
              : 0.03;

        mesh.position.set(lx, ly + submergeOffset, lz);

        const grad = core.rippleField.sampleGradient(item.xMm, item.zMm);
        mesh.rotation.set(
          clamp(grad.duDz * 0.9, -0.35, 0.35),
          item.yawRad + elapsedTime * 0.12,
          clamp(-grad.duDx * 0.9, -0.35, 0.35),
        );
      } else {
        const pose = submerged.getPose(item.uid);
        if (pose) {
          mesh.position.set(pose.xWorld, pose.yWorld, pose.zWorld);
          mesh.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
        } else {
          mesh.position.set(
            item.xMm * MM_TO_WORLD,
            item.yMm * MM_TO_WORLD,
            item.zMm * MM_TO_WORLD,
          );
          mesh.rotation.set(0, item.yawRad, (item.tiltDeg * Math.PI) / 180.0);
        }

        if (item.itemId === 'sugar_cube' && item.dissolveProgress < 1.0) {
          dissolvingSugarRef = {
            xW: mesh.position.x,
            yW: mesh.position.y,
            zW: mesh.position.z,
          };
        }
      }
    }

    // Animate rising effervescent sugar bubbles while any sugar cube is dissolving
    if (dissolvingSugarRef) {
      this.bubblePoints.visible = true;
      const waterTopW = core.baseWaterYMm * MM_TO_WORLD;
      for (let i = 0; i < 36; i++) {
        const cycle = ((elapsedTime * (0.9 + (i % 5) * 0.18) + i * 0.17) % 1.0);
        const y = dissolvingSugarRef.yW + cycle * Math.max(0.5, waterTopW - dissolvingSugarRef.yW);
        const wobbleX = Math.sin(elapsedTime * 5.0 + i * 1.7) * 0.28;
        const wobbleZ = Math.cos(elapsedTime * 4.3 + i * 2.3) * 0.28;
        this.bubblePositions[i * 3] = dissolvingSugarRef.xW + wobbleX;
        this.bubblePositions[i * 3 + 1] = y;
        this.bubblePositions[i * 3 + 2] = dissolvingSugarRef.zW + wobbleZ;
      }
      (this.bubblePoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    } else {
      this.bubblePoints.visible = false;
    }
  }

  private updateCamera(core: TensionCore, dtReal: number, isDraggingAim: boolean): void {
    // Section 8.3: Standard 38 deg -> glides down to 22 deg in Red Zone (80% -> 98%),
    // temporarily returning to 34 deg while actively dragging horizontal drop coordinates
    const redT = clamp((core.tensionPercent - 80.0) / 18.0, 0.0, 1.0);
    let targetElevDeg = 38.0 - 16.0 * redT;
    if (isDraggingAim && core.phase === 'AIMING') {
      targetElevDeg = Math.max(targetElevDeg, 34.0);
    }

    // Portrait mobile aspect adjustment so glass & hover piece stay comfortably framed
    const portraitBoost = this.camera.aspect < 0.85 ? 4.2 / Math.max(0.52, this.camera.aspect) : 0.0;
    let targetDist = 21.5 + portraitBoost - 2.2 * redT;
    let targetAzimuth = Math.PI * 0.5 + (this.parallaxNormX * 3.0 * Math.PI) / 180.0;

    this.targetLookAt.set(0, 6.3 + 1.1 * redT, 0);

    // Section 4.5 & 8.3: BRINK_SLOWMO dramatic rim macro zoom toward peak rim load sector
    if (core.phase === 'BRINK_SLOWMO') {
      targetElevDeg = 17.5;
      targetDist = 15.2 + portraitBoost * 0.55;
      const rimX = Math.cos(core.peakRimAzimuthRad) * GLASS_INNER_RADIUS * MM_TO_WORLD * 0.55;
      const rimZ = Math.sin(core.peakRimAzimuthRad) * GLASS_INNER_RADIUS * MM_TO_WORLD * 0.55;
      this.targetLookAt.set(rimX, GLASS_INNER_HEIGHT * MM_TO_WORLD, rimZ);
      targetAzimuth = Math.PI * 0.5 + Math.sin(core.peakRimAzimuthRad) * 0.25;
    } else if (core.phase === 'OVERFLOW' && core.breachAzimuthRad !== null) {
      targetElevDeg = 24.0;
      targetDist = 18.5 + portraitBoost * 0.65;
    }

    const lerpRate = 1.0 - Math.exp(-6.5 * dtReal);
    this.currentElevationDeg += (targetElevDeg - this.currentElevationDeg) * lerpRate;
    this.currentDistance += (targetDist - this.currentDistance) * lerpRate;
    this.currentAzimuthRad += (targetAzimuth - this.currentAzimuthRad) * lerpRate;
    this.currentLookAt.lerp(this.targetLookAt, lerpRate);

    const elevRad = (this.currentElevationDeg * Math.PI) / 180.0;
    const horizDist = this.currentDistance * Math.cos(elevRad);
    let camX = this.currentLookAt.x + horizDist * Math.cos(this.currentAzimuthRad);
    let camY = this.currentLookAt.y + this.currentDistance * Math.sin(elevRad);
    let camZ = this.currentLookAt.z + horizDist * Math.sin(this.currentAzimuthRad);

    if (this.shakeIntensity > 0.001) {
      camX += (Math.random() - 0.5) * this.shakeIntensity;
      camY += (Math.random() - 0.5) * this.shakeIntensity;
      camZ += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-10.0 * dtReal);
    } else {
      this.shakeIntensity = 0.0;
    }

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.currentLookAt);
  }

  public renderFrame(params: {
    core: TensionCore;
    submerged: SubmergedBodies;
    prediction: DropPrediction | null;
    aimTiltDeg: number;
    aimYawRad: number;
    isDraggingAim: boolean;
    alpha: number;
    dtReal: number;
    elapsedTime: number;
  }): {
    screenX: number;
    screenY: number;
    badgeText: string | null;
    badgeKind: 'silent' | 'float' | 'danger' | null;
  } | null {
    const {
      core,
      submerged,
      prediction,
      aimTiltDeg,
      aimYawRad,
      isDraggingAim,
      alpha,
      dtReal,
      elapsedTime,
    } = params;

    this.updateCamera(core, dtReal, isDraggingAim);
    this.syncHoverAndFallingPieces(core, prediction, aimTiltDeg, aimYawRad, alpha);
    this.syncPlacedPieces(core, submerged, alpha, elapsedTime);
    this.glassVessel.update(core, alpha, dtReal);
    this.meniscusMesh.update(core, alpha, dtReal, elapsedTime);

    let gizmoBadge: {
      screenX: number;
      screenY: number;
      badgeText: string | null;
      badgeKind: 'silent' | 'float' | 'danger' | null;
    } | null = null;

    if (core.phase === 'AIMING' && prediction !== null) {
      this.previewGizmo.setVisible(true);
      const size = this.renderer.getSize(new THREE.Vector2());
      gizmoBadge = this.previewGizmo.update({
        core,
        prediction,
        elapsedTime,
        camera: this.camera,
        viewportWidth: size.x,
        viewportHeight: size.y,
      });
    } else {
      this.previewGizmo.setVisible(false);
    }

    // Pass 1: Render underwater background (coins, ice, sugar, glass base, wood counter) into refraction target
    this.meniscusMesh.mesh.visible = false;
    const prevGizmoVis = this.previewGizmo.group.visible;
    this.previewGizmo.group.visible = false;
    const prevHoverVis = this.hoverMesh ? this.hoverMesh.visible : false;
    if (this.hoverMesh) this.hoverMesh.visible = false;

    this.renderer.setRenderTarget(this.refractionTarget);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(null);

    // Pass 2: Main beauty render with refracting & iridescent meniscus surface
    this.meniscusMesh.mesh.visible = true;
    this.previewGizmo.group.visible = prevGizmoVis;
    if (this.hoverMesh) this.hoverMesh.visible = prevHoverVis;

    const drawingBufferSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.meniscusMesh.setBackgroundTexture(
      this.refractionTarget.texture,
      drawingBufferSize.x,
      drawingBufferSize.y,
    );

    this.renderer.render(this.scene, this.camera);
    return gizmoBadge;
  }
}
