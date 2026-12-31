import {
  DROP_HEIGHT_MAX,
  DROP_HEIGHT_MIN,
  GODLIKE_SIP_TENSION,
  RED_ZONE_TENSION,
  clamp,
} from '../core/constants.ts';
import { ITEM_CATALOG, type ItemId } from '../core/ItemCatalog.ts';
import type { GameMode } from '../core/ReplayRecorder.ts';
import { computeCurseMultiplier, computeTensionMultiplier } from '../core/ScoreEngine.ts';
import type { DropPrediction, TensionCore } from '../core/TensionCore.ts';

export interface HudCallbacks {
  onSelectCard: (slotIndex: 0 | 1 | 2) => void;
  onTiltChange: (tiltDeg: number, fromSnapButton: boolean) => void;
  onHeightChange: (releaseYMm: number) => void;
  onTriggerDrop: () => void;
  onCashOutHoldStart: () => void;
  onCashOutHoldEnd: () => void;
  onSwitchMode: (mode: GameMode) => void;
  onInstantRetry: () => void;
  onToggleAudio: () => boolean;
  onToggleReleaseDrop: () => boolean;
  onToggleZen: () => boolean;
}

/**
 * Non-blocking HTML/CSS HUD Overlay Layer.
 * Uses dirty-checked DOM updates so 60-120fps WebGL rendering experiences zero layout thrashing.
 */
export class HudOverlay {
  private readonly root: HTMLElement;
  private readonly vignetteEl: HTMLElement;
  private readonly floatingBadgeEl: HTMLElement;
  private readonly toastEl: HTMLElement;

  // Top telemetry elements
  private readonly modeButtons: Record<GameMode, HTMLButtonElement>;
  private readonly tensionValEl: HTMLElement;
  private readonly multChipEl: HTMLElement;
  private readonly tensionFillEl: HTMLElement;
  private readonly stat1LabelEl: HTMLElement;
  private readonly stat1ValEl: HTMLElement;
  private readonly stat2LabelEl: HTMLElement;
  private readonly stat2ValEl: HTMLElement;
  private readonly stat3LabelEl: HTMLElement;
  private readonly stat3ValEl: HTMLElement;

  // Utility buttons
  private readonly dropModeBtn: HTMLButtonElement;
  private readonly zenBtn: HTMLButtonElement;
  private readonly audioBtn: HTMLButtonElement;

  // Sliders
  private readonly heightSlider: HTMLInputElement;
  private readonly heightReadoutEl: HTMLElement;
  private readonly tiltSlider: HTMLInputElement;
  private readonly tiltReadoutEl: HTMLElement;
  private readonly snap90Btn: HTMLButtonElement;
  private readonly snap0Btn: HTMLButtonElement;

  // Bottom action & draft cards
  private readonly dropBtn: HTMLButtonElement;
  private readonly cashoutBtn: HTMLButtonElement;
  private readonly cashoutTextEl: HTMLElement;
  private readonly cashoutCircleEl: SVGCircleElement;
  private readonly cardEls: [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];

  private lastDraftKey = '';
  private lastSelectedSlot = -1;
  private toastTimer: number | null = null;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;

    this.root.innerHTML = `
      <div class="screen-vignette" id="screen-vignette"></div>
      <div class="gizmo-floating-badge" id="gizmo-floating-badge">SILENT ANGLE</div>
      <div class="event-toast" id="event-toast">SILENT EDGE!</div>

      <header class="hud-topbar">
        <div class="brand-cluster hud-main-chrome">
          <div class="brand-title-row">
            <h1 class="brand-title">あと一滴</h1>
            <span class="brand-subtitle">ATO ITTEKI</span>
          </div>
          <nav class="mode-switcher" aria-label="ゲームモード切替">
            <button type="button" class="mode-btn active" id="mode-standard">STANDARD</button>
            <button type="button" class="mode-btn" id="mode-daily">DAILY</button>
            <button type="button" class="mode-btn" id="mode-duel">2P DUEL</button>
          </nav>
        </div>

        <section class="telemetry-panel hud-main-chrome" aria-label="表面張力メーター">
          <div class="tension-header">
            <span class="tension-label" id="seed-display-label">SURFACE TENSION</span>
            <div class="tension-readout">
              <span class="multiplier-chip" id="hud-multiplier-chip">1.00×</span>
              <span class="tension-value" id="hud-tension-value">35.0%</span>
            </div>
          </div>
          <div class="tension-bar-track">
            <div class="tension-bar-fill" id="hud-tension-fill"></div>
            <div class="tension-bar-marker" style="left: 70%" title="グラス縁満水 (70%)"></div>
            <div class="tension-bar-marker" style="left: 85%" title="レッドゾーン (85%)"></div>
          </div>
          <div class="score-row">
            <div class="score-stat">
              <span class="score-stat-label" id="stat1-label">GLASS</span>
              <span class="score-stat-val" id="stat1-val">1 / 3</span>
            </div>
            <div class="score-stat">
              <span class="score-stat-label" id="stat2-label">PENDING POT</span>
              <span class="score-stat-val pot-val" id="stat2-val">0</span>
            </div>
            <div class="score-stat" style="text-align: right">
              <span class="score-stat-label" id="stat3-label">BANKED</span>
              <span class="score-stat-val" id="stat3-val">0</span>
            </div>
          </div>
        </section>

        <div class="utility-cluster">
          <button type="button" class="icon-btn hud-main-chrome" id="btn-drop-mode" title="投下操作方式の切替">
            BTN DROP
          </button>
          <button type="button" class="icon-btn" id="btn-zen-toggle" title="UI非表示・水面鑑賞モード (H)">
            ZEN [H]
          </button>
          <button type="button" class="icon-btn hud-main-chrome" id="btn-audio-toggle" title="サウンド切替 (M)">
            SOUND ON
          </button>
          <button type="button" class="icon-btn hud-main-chrome" id="btn-quick-retry" title="即リトライ (R)">
            RETRY [R]
          </button>
        </div>
      </header>

      <aside class="side-rail left-rail hud-main-chrome" aria-label="落下高度スライダー">
        <span class="rail-title">HEIGHT</span>
        <span class="rail-readout" id="hud-height-readout">86mm</span>
        <div class="vertical-slider-wrap">
          <input
            type="range"
            class="vertical-range"
            id="slider-drop-height"
            min="${DROP_HEIGHT_MIN}"
            max="${DROP_HEIGHT_MAX}"
            step="0.5"
            value="86"
            aria-label="落下高度"
          />
        </div>
        <button type="button" class="snap-quick-btn" id="btn-height-low" title="静音低高度 (+6mm)">LOW</button>
        <button type="button" class="snap-quick-btn" id="btn-height-high" title="高空ダイブ (×1.8)">DIVE</button>
      </aside>

      <aside class="side-rail right-rail hud-main-chrome" aria-label="姿勢角チルトスライダー">
        <span class="rail-title">ANGLE</span>
        <span class="rail-readout" id="hud-tilt-readout">0°</span>
        <button type="button" class="snap-quick-btn" id="btn-snap-90" title="垂直エッジ縦入れ (90°)">90° EDGE</button>
        <div class="vertical-slider-wrap">
          <input
            type="range"
            class="vertical-range"
            id="slider-tilt-angle"
            min="0"
            max="90"
            step="1"
            value="0"
            aria-label="姿勢角チルト"
          />
        </div>
        <button type="button" class="snap-quick-btn active" id="btn-snap-0" title="水平ドロップ (0°)">0° FLAT</button>
      </aside>

      <footer class="hud-bottom-dock hud-main-chrome">
        <div class="action-bar">
          <button type="button" class="drop-trigger-btn" id="btn-drop">
            DROP / 投下 [SPACE]
          </button>
          <button type="button" class="cashout-hold-btn" id="btn-cashout">
            <svg class="cashout-ring-svg" viewBox="0 0 24 24" aria-hidden="true">
              <circle
                cx="12"
                cy="12"
                r="9.5"
                fill="none"
                stroke="rgba(255,255,255,0.16)"
                stroke-width="2.5"
              />
              <circle
                id="cashout-progress-circle"
                cx="12"
                cy="12"
                r="9.5"
                fill="none"
                stroke="#fbbf24"
                stroke-width="2.5"
                stroke-dasharray="59.69"
                stroke-dashoffset="59.69"
                stroke-linecap="round"
              />
            </svg>
            <span id="cashout-btn-label">SIP &amp; BANK (75%〜)</span>
          </button>
        </div>

        <div class="draft-cards-row" role="radiogroup" aria-label="3択ドラフトカード">
          <button type="button" class="draft-card selected" id="draft-card-0"></button>
          <button type="button" class="draft-card" id="draft-card-1"></button>
          <button type="button" class="draft-card" id="draft-card-2"></button>
        </div>

        <div class="controls-hint-bar">
          MOVE: マウス / 1本指スライド ｜ TILT: ホイール / Q・E / 右バー ｜ HEIGHT: Shift+ホイール / 左バー ｜ CASH OUT: C長押し ｜ RETRY: R
        </div>
      </footer>
    `;

    this.vignetteEl = this.root.querySelector('#screen-vignette')!;
    this.floatingBadgeEl = this.root.querySelector('#gizmo-floating-badge')!;
    this.toastEl = this.root.querySelector('#event-toast')!;

    this.modeButtons = {
      STANDARD: this.root.querySelector('#mode-standard')!,
      DAILY: this.root.querySelector('#mode-daily')!,
      DUEL: this.root.querySelector('#mode-duel')!,
    };

    this.tensionValEl = this.root.querySelector('#hud-tension-value')!;
    this.multChipEl = this.root.querySelector('#hud-multiplier-chip')!;
    this.tensionFillEl = this.root.querySelector('#hud-tension-fill')!;
    this.stat1LabelEl = this.root.querySelector('#stat1-label')!;
    this.stat1ValEl = this.root.querySelector('#stat1-val')!;
    this.stat2LabelEl = this.root.querySelector('#stat2-label')!;
    this.stat2ValEl = this.root.querySelector('#stat2-val')!;
    this.stat3LabelEl = this.root.querySelector('#stat3-label')!;
    this.stat3ValEl = this.root.querySelector('#stat3-val')!;

    this.dropModeBtn = this.root.querySelector('#btn-drop-mode')!;
    this.zenBtn = this.root.querySelector('#btn-zen-toggle')!;
    this.audioBtn = this.root.querySelector('#btn-audio-toggle')!;

    this.heightSlider = this.root.querySelector('#slider-drop-height')!;
    this.heightReadoutEl = this.root.querySelector('#hud-height-readout')!;
    this.tiltSlider = this.root.querySelector('#slider-tilt-angle')!;
    this.tiltReadoutEl = this.root.querySelector('#hud-tilt-readout')!;
    this.snap90Btn = this.root.querySelector('#btn-snap-90')!;
    this.snap0Btn = this.root.querySelector('#btn-snap-0')!;

    this.dropBtn = this.root.querySelector('#btn-drop')!;
    this.cashoutBtn = this.root.querySelector('#btn-cashout')!;
    this.cashoutTextEl = this.root.querySelector('#cashout-btn-label')!;
    this.cashoutCircleEl = this.root.querySelector('#cashout-progress-circle')!;

    this.cardEls = [
      this.root.querySelector('#draft-card-0')!,
      this.root.querySelector('#draft-card-1')!,
      this.root.querySelector('#draft-card-2')!,
    ];

    this.bindEvents(callbacks);
  }

  private bindEvents(cb: HudCallbacks): void {
    (['STANDARD', 'DAILY', 'DUEL'] as const).forEach((mode) => {
      this.modeButtons[mode].addEventListener('click', () => cb.onSwitchMode(mode));
    });

    this.cardEls.forEach((btn, index) => {
      btn.addEventListener('click', () => cb.onSelectCard(index as 0 | 1 | 2));
    });

    this.tiltSlider.addEventListener('input', () => {
      cb.onTiltChange(Number(this.tiltSlider.value), false);
    });

    this.snap90Btn.addEventListener('click', () => cb.onTiltChange(90, true));
    this.snap0Btn.addEventListener('click', () => cb.onTiltChange(0, true));

    this.heightSlider.addEventListener('input', () => {
      cb.onHeightChange(Number(this.heightSlider.value));
    });

    this.root.querySelector('#btn-height-low')!.addEventListener('click', () => {
      cb.onHeightChange(DROP_HEIGHT_MIN + 1.5);
    });
    this.root.querySelector('#btn-height-high')!.addEventListener('click', () => {
      cb.onHeightChange(138.0);
    });

    this.dropBtn.addEventListener('click', () => cb.onTriggerDrop());

    // 0.35s Hold-to-Cash-Out pointer handlers
    this.cashoutBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      cb.onCashOutHoldStart();
    });
    window.addEventListener('pointerup', () => cb.onCashOutHoldEnd());
    window.addEventListener('pointercancel', () => cb.onCashOutHoldEnd());

    this.dropModeBtn.addEventListener('click', () => {
      const releaseDrop = cb.onToggleReleaseDrop();
      this.dropModeBtn.textContent = releaseDrop ? 'RELEASE DROP' : 'BTN DROP';
      this.dropModeBtn.classList.toggle('active', releaseDrop);
    });

    this.zenBtn.addEventListener('click', () => {
      const zen = cb.onToggleZen();
      this.setZenVisual(zen);
    });

    this.audioBtn.addEventListener('click', () => {
      const muted = cb.onToggleAudio();
      this.audioBtn.textContent = muted ? 'MUTED' : 'SOUND ON';
      this.audioBtn.classList.toggle('active', muted);
    });

    this.root.querySelector('#btn-quick-retry')!.addEventListener('click', () => {
      cb.onInstantRetry();
    });
  }

  public setZenVisual(zen: boolean): void {
    this.root.classList.toggle('zen-hidden', zen);
    this.zenBtn.classList.toggle('active', zen);
    this.zenBtn.textContent = zen ? 'SHOW HUD [H]' : 'ZEN [H]';
  }

  public showToast(message: string, accentHex = '#fbbf24'): void {
    this.toastEl.textContent = message;
    this.toastEl.style.color = accentHex;
    this.toastEl.classList.add('show');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
    }, 1550);
  }

  private formatVolumeLabel(itemId: ItemId): string {
    if (itemId === 'sugar_cube') return '+2.15→0.68ml';
    if (itemId === 'dry_sponge') return '-0.95ml吸水';
    if (itemId === 'detergent_drop') return 'σ-0.25 / ×2';
    if (itemId === 'coin_1') return '+0.47(浮0.37)ml';
    const spec = ITEM_CATALOG[itemId];
    return `+${spec.initialVolumeMl.toFixed(2)}ml`;
  }

  public update(params: {
    core: TensionCore;
    aimTiltDeg: number;
    aimReleaseYMm: number;
    prediction: DropPrediction | null;
    cashOutHoldProgress: number;
    gizmoBadge: {
      screenX: number;
      screenY: number;
      badgeText: string | null;
      badgeKind: 'silent' | 'float' | 'danger' | null;
    } | null;
  }): void {
    const { core, aimTiltDeg, aimReleaseYMm, cashOutHoldProgress, gizmoBadge } = params;

    // Mode active tab
    (['STANDARD', 'DAILY', 'DUEL'] as const).forEach((m) => {
      this.modeButtons[m].classList.toggle('active', core.mode === m);
    });

    const seedLabel = this.root.querySelector('#seed-display-label');
    if (seedLabel) {
      seedLabel.textContent = `TENSION · ${core.seed}`;
    }

    // Tension readout & color zone
    const t = core.tensionPercent;
    this.tensionValEl.textContent = `${t.toFixed(1)}%`;
    this.tensionValEl.classList.toggle('dome-zone', t > 70.0 && t < RED_ZONE_TENSION);
    this.tensionValEl.classList.toggle('red-zone', t >= RED_ZONE_TENSION);

    const fillWidth = clamp(t, 0.0, 100.0);
    this.tensionFillEl.style.width = `${fillWidth.toFixed(1)}%`;
    this.tensionFillEl.style.backgroundColor =
      t >= RED_ZONE_TENSION ? '#f43f5e' : t > 70.0 ? '#fbbf24' : '#38bdf8';

    // Screen red-zone vignette & Brink slow-mo gold border pulse
    if (core.phase === 'BRINK_SLOWMO') {
      this.vignetteEl.classList.add('brink-active');
    } else {
      this.vignetteEl.classList.remove('brink-active');
      const redOpacity = t >= RED_ZONE_TENSION ? clamp((t - RED_ZONE_TENSION) / 14.0, 0.15, 0.95) : 0.0;
      this.vignetteEl.style.opacity = redOpacity.toFixed(2);
    }

    // Live total multiplier preview
    const mTension = computeTensionMultiplier(t);
    const bCurse = computeCurseMultiplier(core.detergentCount);
    const liveMult = mTension * bCurse;
    this.multChipEl.textContent = `${liveMult.toFixed(2)}×${core.detergentCount > 0 ? ` (呪×${bCurse})` : ''}`;
    this.multChipEl.classList.toggle('cursed', core.detergentCount > 0);

    // Score vs 2P Duel stats
    if (core.mode === 'DUEL') {
      this.stat1LabelEl.textContent = 'ACTIVE TURN';
      this.stat1ValEl.textContent = `PLAYER ${core.activePlayer}`;
      this.stat1ValEl.className = `score-stat-val ${core.activePlayer === 1 ? 'duel-p1' : 'duel-p2'}`;

      this.stat2LabelEl.textContent = 'DROPPED';
      this.stat2ValEl.textContent = `${core.totalShots} pcs`;
      this.stat2ValEl.className = 'score-stat-val';

      this.stat3LabelEl.textContent = 'TENSION σ';
      this.stat3ValEl.textContent = `${core.sigmaEff.toFixed(2)}`;
    } else {
      this.stat1LabelEl.textContent = 'GLASS';
      this.stat1ValEl.textContent = `${core.round} / ${core.totalRounds}`;
      this.stat1ValEl.className = 'score-stat-val';

      this.stat2LabelEl.textContent = 'PENDING POT';
      this.stat2ValEl.textContent = core.pendingPot.toLocaleString();
      this.stat2ValEl.className = 'score-stat-val pot-val';

      this.stat3LabelEl.textContent = 'BANKED SCORE';
      this.stat3ValEl.textContent = core.bankedScore.toLocaleString();
    }

    // Side rails sync
    const roundedTilt = Math.round(aimTiltDeg);
    if (document.activeElement !== this.tiltSlider) {
      this.tiltSlider.value = String(roundedTilt);
    }
    this.tiltReadoutEl.textContent = `${roundedTilt}°`;
    const isSilentSnap = roundedTilt >= 84;
    this.tiltReadoutEl.classList.toggle('snap-gold', isSilentSnap);
    this.snap90Btn.classList.toggle('active', roundedTilt >= 87);
    this.snap0Btn.classList.toggle('active', roundedTilt <= 3);

    const roundedH = Math.round(aimReleaseYMm);
    if (document.activeElement !== this.heightSlider) {
      this.heightSlider.value = String(aimReleaseYMm);
    }
    this.heightReadoutEl.textContent = `${roundedH}mm`;
    this.heightReadoutEl.classList.toggle('snap-gold', aimReleaseYMm >= 130.0);

    // Drop & Cash-out buttons
    this.dropBtn.disabled = core.phase !== 'AIMING';

    if (core.mode === 'DUEL') {
      this.cashoutBtn.style.display = 'none';
    } else {
      this.cashoutBtn.style.display = 'inline-flex';
      const canBank = core.canCashOutNow();
      const isGodlike = canBank && t >= GODLIKE_SIP_TENSION;
      this.cashoutBtn.classList.toggle('ready', canBank);
      this.cashoutBtn.classList.toggle('godlike', isGodlike);

      if (isGodlike) {
        this.cashoutTextEl.textContent = 'GODLIKE SIP! (+25%) [C]';
      } else if (canBank) {
        this.cashoutTextEl.textContent = `SIP & BANK (${core.round === 3 ? 'FINISH' : 'NEXT'}) [C]`;
      } else {
        this.cashoutTextEl.textContent = 'SIP & BANK (75%〜)';
      }

      const circumference = 59.69;
      const offset = circumference * (1.0 - clamp(cashOutHoldProgress, 0.0, 1.0));
      this.cashoutCircleEl.style.strokeDashoffset = offset.toFixed(2);
    }

    // 3-Card Draft Tray (dirty-checked)
    const draftKey = core.draftHand.join('|');
    if (draftKey !== this.lastDraftKey || core.selectedSlotIndex !== this.lastSelectedSlot) {
      this.lastDraftKey = draftKey;
      this.lastSelectedSlot = core.selectedSlotIndex;

      core.draftHand.forEach((itemId, idx) => {
        const spec = ITEM_CATALOG[itemId];
        const btn = this.cardEls[idx as 0 | 1 | 2];
        btn.classList.toggle('selected', idx === core.selectedSlotIndex);
        btn.innerHTML = `
          <div class="card-top-line">
            <span class="card-hotkey">[${idx + 1}]</span>
            <span class="card-vol-badge">${this.formatVolumeLabel(itemId)}</span>
          </div>
          <div class="card-title">
            <span class="card-dot" style="background:${spec.accentHex}"></span>
            <span>${spec.nameJa}</span>
          </div>
          <div class="card-meta-row">
            <span>${spec.tagJa}</span>
            <span class="card-pts">${spec.baseScore}pt</span>
          </div>
        `;
      });
    }

    // Floating gizmo micro-badge
    if (gizmoBadge && gizmoBadge.badgeText && core.phase === 'AIMING') {
      this.floatingBadgeEl.textContent = gizmoBadge.badgeText;
      this.floatingBadgeEl.style.left = `${gizmoBadge.screenX.toFixed(1)}px`;
      this.floatingBadgeEl.style.top = `${gizmoBadge.screenY.toFixed(1)}px`;
      this.floatingBadgeEl.className = `gizmo-floating-badge visible ${gizmoBadge.badgeKind ?? ''}`;
    } else {
      this.floatingBadgeEl.className = 'gizmo-floating-badge';
    }
  }
}
