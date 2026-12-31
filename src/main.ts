import './style.css';
import { SoundEngine } from './audio/SoundEngine.ts';
import {
  DEFAULT_DROP_CLEARANCE_MM,
  DROP_HEIGHT_MAX,
  DROP_HEIGHT_MIN,
  FIXED_DT,
  MAX_SUBSTEPS,
  clamp,
} from './core/constants.ts';
import { ITEM_CATALOG } from './core/ItemCatalog.ts';
import { formatDailySeed, generateRandomSeedString } from './core/Prng.ts';
import type { GameMode } from './core/ReplayRecorder.ts';
import { TensionCore, type CoreSimEvent } from './core/TensionCore.ts';
import { SubmergedBodies } from './physics/SubmergedBodies.ts';
import { SceneManager } from './render/SceneManager.ts';
import { HudOverlay } from './ui/HudOverlay.ts';
import { ResultReplayModal } from './ui/ResultReplayModal.ts';

/**
 * Main Application Entry Point — Fixed 120Hz Deterministic Accumulator Loop + Variable FPS Interpolated WebGL2 Render.
 */
class AtoIttekiApp {
  private readonly core: TensionCore;
  private readonly submerged = new SubmergedBodies();
  private readonly sceneManager: SceneManager;
  private readonly sound = new SoundEngine();
  private readonly hud: HudOverlay;
  private readonly resultModal: ResultReplayModal;

  // Player aim state
  private aimXMm = 0.0;
  private aimZMm = 0.0;
  private aimTiltDeg = 0.0;
  private aimYawRad = 0.0;
  private aimReleaseYMm = DROP_HEIGHT_MIN + 1.5;
  private userAdjustedHeight = false;

  // Pointer & Hold interaction state
  private isPointerDragging = false;
  private pointerDownClientX = 0;
  private pointerDownClientY = 0;
  private pointerMovedDist = 0;
  private releaseToDropEnabled = false;
  private zenModeEnabled = false;

  private isHoldingCashOut = false;
  private cashOutHoldElapsedS = 0.0;
  private static readonly CASHOUT_HOLD_DURATION_S = 0.35;

  // Overflow post-breach spill delay before opening replay modal
  private overflowModalDelayS = 0.0;

  // Fixed timestep accumulator
  private accumulatorS = 0.0;
  private lastFrameTimeMs = performance.now();
  private elapsedRealTimeS = 0.0;

  constructor() {
    const { initialSeed, initialMode } = this.parseUrlSeedAndMode();
    this.core = new TensionCore(initialSeed, initialMode);

    const canvasContainer = document.getElementById('canvas-container')!;
    const hudRoot = document.getElementById('hud-root')!;
    const modalRoot = document.getElementById('modal-root')!;

    this.sceneManager = new SceneManager(canvasContainer);
    this.resultModal = new ResultReplayModal(modalRoot, () => this.instantRetry());

    this.hud = new HudOverlay(hudRoot, {
      onSelectCard: (slot) => this.selectCard(slot),
      onTiltChange: (deg, fromButton) => this.setTiltAngle(deg, fromButton),
      onHeightChange: (yMm) => {
        this.sound.unlock();
        this.userAdjustedHeight = true;
        this.aimReleaseYMm = clamp(yMm, DROP_HEIGHT_MIN, DROP_HEIGHT_MAX);
      },
      onTriggerDrop: () => this.executeDrop(),
      onCashOutHoldStart: () => {
        this.sound.unlock();
        if (this.core.canCashOutNow()) {
          this.isHoldingCashOut = true;
        }
      },
      onCashOutHoldEnd: () => {
        this.isHoldingCashOut = false;
        this.cashOutHoldElapsedS = 0.0;
      },
      onSwitchMode: (mode) => this.switchGameMode(mode),
      onInstantRetry: () => this.instantRetry(),
      onToggleAudio: () => {
        this.sound.unlock();
        return this.sound.toggleMute();
      },
      onToggleReleaseDrop: () => {
        this.releaseToDropEnabled = !this.releaseToDropEnabled;
        return this.releaseToDropEnabled;
      },
      onToggleZen: () => {
        this.zenModeEnabled = !this.zenModeEnabled;
        return this.zenModeEnabled;
      },
    });

    this.syncDefaultLowDropHeight();
    this.bindCanvasAndKeyboardControls(canvasContainer);

    window.addEventListener('resize', () => {
      this.sceneManager.resize(window.innerWidth, window.innerHeight);
    });
  }

  public start(): void {
    void this.submerged.init();
    this.lastFrameTimeMs = performance.now();
    window.requestAnimationFrame((now) => this.frameLoop(now));
  }

  private parseUrlSeedAndMode(): { initialSeed: string; initialMode: GameMode } {
    const params = new URLSearchParams(window.location.search);
    const seedParam = params.get('seed')?.trim();
    if (seedParam && seedParam.length > 0) {
      const mode: GameMode = seedParam.startsWith('DAILY-') ? 'DAILY' : 'STANDARD';
      return { initialSeed: seedParam, initialMode: mode };
    }
    return {
      initialSeed: generateRandomSeedString(),
      initialMode: 'STANDARD',
    };
  }

  private syncDefaultLowDropHeight(): void {
    if (!this.userAdjustedHeight) {
      const surfY = this.core.getStaticSurfaceYMm(this.aimXMm, this.aimZMm);
      this.aimReleaseYMm = clamp(
        surfY + DEFAULT_DROP_CLEARANCE_MM,
        DROP_HEIGHT_MIN,
        DROP_HEIGHT_MAX,
      );
    }
  }

  private selectCard(slotIndex: 0 | 1 | 2): void {
    this.sound.unlock();
    if (this.core.phase !== 'AIMING') return;
    this.core.selectedSlotIndex = slotIndex;
    const clamped = this.core.clampDropPosition(
      this.core.draftHand[slotIndex],
      this.aimXMm,
      this.aimZMm,
    );
    this.aimXMm = clamped.xMm;
    this.aimZMm = clamped.zMm;
    this.sound.playSnapTick(false);
  }

  /**
   * Section 7.1: 1-degree tilt precision with +/-3 degree magnet snap at 0 deg and 90 deg.
   */
  private setTiltAngle(rawDeg: number, fromSnapButton = false): void {
    this.sound.unlock();
    let target = clamp(Math.round(rawDeg), 0, 90);
    if (!fromSnapButton) {
      if (target <= 3) target = 0;
      else if (target >= 87) target = 90;
    }

    const prevWasSnapped = this.aimTiltDeg === 0 || this.aimTiltDeg === 90;
    const nowSnapped = target === 0 || target === 90;
    if (target !== this.aimTiltDeg && nowSnapped && !prevWasSnapped) {
      this.sound.playSnapTick(target === 90);
    }

    this.aimTiltDeg = target;
  }

  private executeDrop(): void {
    this.sound.unlock();
    if (this.core.phase !== 'AIMING' || this.resultModal.visible) return;

    const didDrop = this.core.dropPiece({
      slotIndex: this.core.selectedSlotIndex,
      xMm: this.aimXMm,
      zMm: this.aimZMm,
      releaseYMm: this.aimReleaseYMm,
      tiltDeg: this.aimTiltDeg,
      yawRad: this.aimYawRad,
    });

    if (didDrop) {
      this.userAdjustedHeight = false;
    }
  }

  /**
   * Section 1.2 (3) & 11: Zero-allocation < 200ms instant retry.
   * Reuses WebGL context, compiled shaders, object-pooled meshes, and Rapier3D WASM world.
   */
  private instantRetry(customSeed?: string, customMode?: GameMode): void {
    this.sound.unlock();
    const targetMode = customMode ?? this.core.mode;
    let targetSeed = customSeed ?? this.core.seed;

    if (!customSeed) {
      if (targetMode === 'DAILY') {
        targetSeed = formatDailySeed();
      } else if (
        !new URLSearchParams(window.location.search).has('seed') &&
        this.core.phase !== 'AIMING'
      ) {
        // Keep seed if retrying from URL challenge, otherwise fresh glass seed or fast same-mode retry
        targetSeed = generateRandomSeedString();
      }
    }

    this.resultModal.resetBuffer();
    this.submerged.clearDynamicBodies();
    this.sceneManager.resetRoundVisuals();
    this.core.reset(targetSeed, targetMode);

    this.accumulatorS = 0.0;
    this.overflowModalDelayS = 0.0;
    this.isHoldingCashOut = false;
    this.cashOutHoldElapsedS = 0.0;
    this.aimXMm = 0.0;
    this.aimZMm = 0.0;
    this.userAdjustedHeight = false;
    this.syncDefaultLowDropHeight();
  }

  private switchGameMode(mode: GameMode): void {
    const seed =
      mode === 'DAILY' ? formatDailySeed() : generateRandomSeedString();
    this.instantRetry(seed, mode);
    this.hud.showToast(
      mode === 'DAILY'
        ? `DAILY GLASS (${seed})`
        : mode === 'DUEL'
          ? '2P PASS & PLAY DUEL!'
          : 'STANDARD 3-GLASS RUN',
      '#38bdf8',
    );
  }

  private bindCanvasAndKeyboardControls(canvasContainer: HTMLElement): void {
    const updateAimFromPointer = (clientX: number, clientY: number, isTouch: boolean) => {
      // Section 7.1: +48px upward screen offset on mobile touch so finger never occludes the piece
      const offsetY = isTouch ? clientY - 48 : clientY;
      const hit = this.sceneManager.screenToGlassXzMm(clientX, offsetY);
      if (hit && this.core.phase === 'AIMING') {
        const activeId = this.core.draftHand[this.core.selectedSlotIndex];
        const clamped = this.core.clampDropPosition(activeId, hit.xMm, hit.zMm);
        this.aimXMm = clamped.xMm;
        this.aimZMm = clamped.zMm;
        this.syncDefaultLowDropHeight();
      }

      const normX = (clientX / Math.max(1, window.innerWidth)) * 2.0 - 1.0;
      this.sceneManager.setParallaxNormalized(normX);
    };

    canvasContainer.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.isPointerDragging = true;
      this.pointerDownClientX = e.clientX;
      this.pointerDownClientY = e.clientY;
      this.pointerMovedDist = 0;
      updateAimFromPointer(e.clientX, e.clientY, e.pointerType === 'touch');
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && !this.isPointerDragging) {
        updateAimFromPointer(e.clientX, e.clientY, false);
        return;
      }
      if (this.isPointerDragging) {
        const d = Math.hypot(
          e.clientX - this.pointerDownClientX,
          e.clientY - this.pointerDownClientY,
        );
        if (d > this.pointerMovedDist) {
          this.pointerMovedDist = d;
        }
        updateAimFromPointer(e.clientX, e.clientY, e.pointerType === 'touch');
      }
    });

    canvasContainer.addEventListener('pointerup', (e) => {
      if (!this.isPointerDragging) return;
      this.isPointerDragging = false;

      if (e.pointerType === 'mouse') {
        // PC: Left click drops (unless user dragged across the glass, unless releaseToDropEnabled)
        if (this.pointerMovedDist < 7 || this.releaseToDropEnabled) {
          this.executeDrop();
        }
      } else if (this.releaseToDropEnabled) {
        // Mobile optional release-to-drop setting
        this.executeDrop();
      }
    });

    window.addEventListener('pointercancel', () => {
      this.isPointerDragging = false;
    });

    // Mouse wheel: Tilt angle (or Shift + Wheel = Drop Height)
    canvasContainer.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.sound.unlock();
        const dir = Math.sign(e.deltaY);
        if (e.shiftKey) {
          this.userAdjustedHeight = true;
          this.aimReleaseYMm = clamp(
            this.aimReleaseYMm - dir * 3.0,
            DROP_HEIGHT_MIN,
            DROP_HEIGHT_MAX,
          );
        } else {
          // Step smoothly out of magnet zone on wheel tick
          let delta = -dir * 3;
          if ((this.aimTiltDeg === 0 && delta > 0) || (this.aimTiltDeg === 90 && delta < 0)) {
            delta = -dir * 5;
          }
          this.setTiltAngle(this.aimTiltDeg + delta, false);
        }
      },
      { passive: false },
    );

    // Keyboard shortcuts (1/2/3, Q/E, W/S, Space, C hold, R instant retry, H Zen HUD)
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      this.sound.unlock();

      switch (e.code) {
        case 'Digit1':
          this.selectCard(0);
          break;
        case 'Digit2':
          this.selectCard(1);
          break;
        case 'Digit3':
          this.selectCard(2);
          break;
        case 'KeyQ':
          this.setTiltAngle(this.aimTiltDeg - (this.aimTiltDeg === 90 ? 4 : 2), true);
          break;
        case 'KeyE':
          this.setTiltAngle(this.aimTiltDeg + (this.aimTiltDeg === 0 ? 4 : 2), true);
          break;
        case 'KeyW':
          this.userAdjustedHeight = true;
          this.aimReleaseYMm = clamp(this.aimReleaseYMm + 2.5, DROP_HEIGHT_MIN, DROP_HEIGHT_MAX);
          break;
        case 'KeyS':
          this.userAdjustedHeight = true;
          this.aimReleaseYMm = clamp(this.aimReleaseYMm - 2.5, DROP_HEIGHT_MIN, DROP_HEIGHT_MAX);
          break;
        case 'Space':
          e.preventDefault();
          if (!e.repeat) this.executeDrop();
          break;
        case 'KeyC':
          if (!e.repeat && this.core.canCashOutNow()) {
            this.isHoldingCashOut = true;
          }
          break;
        case 'KeyR':
          if (!e.repeat) {
            // Keep exact seed if Shift+R, otherwise instant fresh retry
            this.instantRetry(e.shiftKey ? this.core.seed : undefined);
          }
          break;
        case 'KeyH':
          if (!e.repeat) {
            this.zenModeEnabled = !this.zenModeEnabled;
            this.hud.setZenVisual(this.zenModeEnabled);
          }
          break;
        case 'KeyM':
          if (!e.repeat) {
            this.sound.toggleMute();
          }
          break;
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'KeyC') {
        this.isHoldingCashOut = false;
        this.cashOutHoldElapsedS = 0.0;
      }
    });
  }

  private processCoreEvents(events: CoreSimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'IMPACT') {
        const spec = ITEM_CATALOG[ev.itemId];
        const isSilent = spec.isCoin && ev.tiltDeg >= 84.0;
        this.sound.playWaterImpact({
          itemId: ev.itemId,
          tensionPercent: ev.tensionPercent,
          amplitudeMm: ev.impactAmplitudeMm,
          isSilentEdge: isSilent,
          floated: ev.floated,
        });

        if (!isSilent && ev.impactAmplitudeMm > 0.65) {
          this.sceneManager.addCameraShake(Math.min(0.22, ev.impactAmplitudeMm * 0.14));
        }

        // Spawn Rapier3D underwater rigid body if the piece sinks
        if (!ev.floated && ev.itemId !== 'crushed_ice' && ev.itemId !== 'dry_sponge' && ev.itemId !== 'detergent_drop') {
          this.submerged.spawnSubmergedBody({
            uid: ev.uid,
            itemId: ev.itemId,
            xMm: ev.xMm,
            yMm: ev.yMm,
            zMm: ev.zMm,
            tiltDeg: ev.tiltDeg,
            yawRad: ev.yawRad,
            impactVelocityMmS: ev.impactVelocityMmS,
          });
        }

        if (ev.itemId === 'detergent_drop') {
          this.hud.showToast("DEVIL'S PACT! σ -0.25 / SCORE ×2.0", '#f43f5e');
        }
      } else if (ev.type === 'FLOATING_COIN_SANK') {
        this.submerged.spawnSubmergedBody({
          uid: ev.uid,
          itemId: 'coin_1',
          xMm: ev.xMm,
          yMm: this.core.baseWaterYMm - 1.0,
          zMm: ev.zMm,
          tiltDeg: 12,
          yawRad: 0,
          impactVelocityMmS: 320,
        });
        this.hud.showToast('FLOATING 1-YEN KNOCKED DOWN!', '#f59e0b');
      } else if (ev.type === 'SPONGE_SQUEEZED') {
        this.sceneManager.addCameraShake(0.2);
        this.hud.showToast(`SPONGE SQUEEZED! +${ev.squeezedMl.toFixed(2)}ml`, '#f43f5e');
      } else if (ev.type === 'BRINK_ENTERED') {
        this.hud.showToast('BRINK! 限界表面張力...', '#fbbf24');
      } else if (ev.type === 'BRINK_SURVIVED') {
        this.sound.playPentatonicReward(false);
        this.hud.showToast('BRINK SURVIVED! +50% BONUS', '#34d399');
      } else if (ev.type === 'SHOT_SCORED') {
        const b = ev.breakdown;
        if (b.skillLabel) {
          this.hud.showToast(`${b.skillLabel}  +${b.totalScore.toLocaleString()} pts`, '#fbbf24');
        } else if (this.core.mode === 'DUEL') {
          this.hud.showToast(`PLAYER ${this.core.activePlayer} TURN`, '#38bdf8');
        } else {
          this.sound.playSnapTick(true);
        }
        this.syncDefaultLowDropHeight();
      } else if (ev.type === 'CASHED_OUT') {
        this.sound.playPentatonicReward(true);
        if (ev.runComplete) {
          this.hud.showToast(
            `RUN COMPLETE! +${ev.result.bankedAmount.toLocaleString()} pts`,
            '#fbbf24',
          );
          this.resultModal.freezeAndShow(this.core);
        } else {
          this.submerged.clearDynamicBodies();
          this.sceneManager.resetRoundVisuals();
          this.syncDefaultLowDropHeight();
          const tag = ev.result.godlikeSip ? 'GODLIKE SIP (+25%)!' : 'SIP & BANK!';
          this.hud.showToast(
            `${tag} GLASS ${this.core.round} / ${this.core.totalRounds}`,
            '#fbbf24',
          );
        }
      } else if (ev.type === 'OVERFLOW') {
        this.sound.playOverflowBreach();
        this.sceneManager.addCameraShake(0.32);
        this.overflowModalDelayS = 0.58; // Capture 0.58s of spilling water into the 3s replay buffer
      }
    }
  }

  private frameLoop(nowMs: number): void {
    const rawDt = Math.min(0.1, Math.max(0.0, (nowMs - this.lastFrameTimeMs) / 1000.0));
    this.lastFrameTimeMs = nowMs;
    this.elapsedRealTimeS += rawDt;

    // 0.35s Hold-to-Cash-Out progress update
    if (this.isHoldingCashOut && this.core.canCashOutNow()) {
      this.cashOutHoldElapsedS += rawDt;
      if (this.cashOutHoldElapsedS >= AtoIttekiApp.CASHOUT_HOLD_DURATION_S) {
        this.isHoldingCashOut = false;
        this.cashOutHoldElapsedS = 0.0;
        this.core.cashOut();
      }
    } else {
      this.isHoldingCashOut = false;
      this.cashOutHoldElapsedS = Math.max(0.0, this.cashOutHoldElapsedS - rawDt * 3.0);
    }

    // Section 2.1: Fixed 120Hz Deterministic Physics Accumulator (scaled by 0.25x during BRINK_SLOWMO)
    const simDtScaled = rawDt * this.core.timeScale;
    this.accumulatorS += simDtScaled;

    let substeps = 0;
    while (this.accumulatorS >= FIXED_DT && substeps < MAX_SUBSTEPS) {
      this.core.step(FIXED_DT);
      if (substeps % 2 === 0) {
        this.submerged.step();
      }
      this.processCoreEvents(this.core.drainEvents());
      this.accumulatorS -= FIXED_DT;
      substeps += 1;
    }
    if (substeps === MAX_SUBSTEPS && this.accumulatorS > FIXED_DT) {
      this.accumulatorS = 0.0;
    }

    const alpha = clamp(this.accumulatorS / FIXED_DT, 0.0, 1.0);

    // Compute live drop prediction during AIMING
    const activeItemId = this.core.draftHand[this.core.selectedSlotIndex];
    const prediction =
      this.core.phase === 'AIMING'
        ? this.core.predictDropOutcome({
            itemId: activeItemId,
            xMm: this.aimXMm,
            zMm: this.aimZMm,
            releaseYMm: this.aimReleaseYMm,
            tiltDeg: this.aimTiltDeg,
          })
        : null;

    // Continuous interactive audio update
    this.sound.updateContinuous(
      rawDt,
      this.core.tensionPercent,
      this.core.phase !== 'OVERFLOW' && this.core.phase !== 'RUN_COMPLETE',
    );

    // Render interpolated 3D WebGL2 frame
    const gizmoBadge = this.sceneManager.renderFrame({
      core: this.core,
      submerged: this.submerged,
      prediction,
      aimTiltDeg: this.aimTiltDeg,
      aimYawRad: this.aimYawRad,
      isDraggingAim: this.isPointerDragging,
      alpha,
      dtReal: rawDt,
      elapsedTime: this.elapsedRealTimeS,
    });

    // Capture rendered WebGL canvas into 3.0-second circular ring buffer right after draw
    this.resultModal.captureTick(this.sceneManager.renderer.domElement, rawDt);

    // Show slow-motion replay modal shortly after overflow stream spills down the glass
    if (this.core.phase === 'OVERFLOW' && !this.resultModal.visible) {
      this.overflowModalDelayS -= rawDt;
      if (this.overflowModalDelayS <= 0) {
        this.resultModal.freezeAndShow(this.core);
      }
    }

    // Update non-blocking HTML HUD
    this.hud.update({
      core: this.core,
      aimTiltDeg: this.aimTiltDeg,
      aimReleaseYMm: prediction ? prediction.clampedReleaseYMm : this.aimReleaseYMm,
      prediction,
      cashOutHoldProgress:
        this.cashOutHoldElapsedS / AtoIttekiApp.CASHOUT_HOLD_DURATION_S,
      gizmoBadge,
    });

    window.requestAnimationFrame((nextNow) => this.frameLoop(nextNow));
  }
}

const app = new AtoIttekiApp();
void app.start();
