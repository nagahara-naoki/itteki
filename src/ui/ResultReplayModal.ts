import type { TensionCore } from '../core/TensionCore.ts';

/**
 * Section 10: 3-Second Rolling Ring-Buffer Breach Slow-Motion Replay & OGP Share Card Exporter.
 * Pre-allocates 72 offscreen frame canvases (24 fps x 3.0s) so continuous capture allocates zero heap memory.
 */
export class ResultReplayModal {
  private readonly modalRoot: HTMLElement;
  private readonly onInstantRetry: () => void;

  private static readonly BUFFER_FPS = 24;
  private static readonly BUFFER_SECONDS = 3.0;
  private static readonly FRAME_COUNT =
    ResultReplayModal.BUFFER_FPS * ResultReplayModal.BUFFER_SECONDS;
  private static readonly CAPTURE_W = 400;
  private static readonly CAPTURE_H = 300;

  private readonly ringFrames: HTMLCanvasElement[] = [];
  private readonly ringCtxs: CanvasRenderingContext2D[] = [];
  private writeIndex = 0;
  private filledCount = 0;
  private captureAccumS = 0.0;
  private isFrozen = false;

  private orderedFrozenFrames: HTMLCanvasElement[] = [];
  private replayAnimId: number | null = null;
  private replayCursor = 0.0;
  private isVisible = false;

  constructor(modalRoot: HTMLElement, onInstantRetry: () => void) {
    this.modalRoot = modalRoot;
    this.onInstantRetry = onInstantRetry;

    for (let i = 0; i < ResultReplayModal.FRAME_COUNT; i++) {
      const c = document.createElement('canvas');
      c.width = ResultReplayModal.CAPTURE_W;
      c.height = ResultReplayModal.CAPTURE_H;
      const ctx = c.getContext('2d');
      if (ctx) {
        this.ringFrames.push(c);
        this.ringCtxs.push(ctx);
      }
    }
  }

  public get visible(): boolean {
    return this.isVisible;
  }

  public resetBuffer(): void {
    this.writeIndex = 0;
    this.filledCount = 0;
    this.captureAccumS = 0.0;
    this.isFrozen = false;
    this.orderedFrozenFrames = [];
    this.hide();
  }

  /**
   * Captures live WebGL frames into the 3.0-second circular ring buffer right after renderer.render().
   */
  public captureTick(sourceCanvas: HTMLCanvasElement, dtReal: number): void {
    if (this.isFrozen || this.ringCtxs.length === 0) return;

    const interval = 1.0 / ResultReplayModal.BUFFER_FPS;
    this.captureAccumS += dtReal;
    if (this.captureAccumS < interval) return;
    this.captureAccumS %= interval;

    const ctx = this.ringCtxs[this.writeIndex]!;
    ctx.drawImage(
      sourceCanvas,
      0,
      0,
      ResultReplayModal.CAPTURE_W,
      ResultReplayModal.CAPTURE_H,
    );

    this.writeIndex = (this.writeIndex + 1) % this.ringFrames.length;
    if (this.filledCount < this.ringFrames.length) {
      this.filledCount += 1;
    }
  }

  public freezeAndShow(core: TensionCore): void {
    if (this.isVisible) return;
    this.isFrozen = true;
    this.isVisible = true;

    // Order frames chronologically from oldest to newest
    this.orderedFrozenFrames = [];
    const total = this.filledCount;
    const start =
      total < this.ringFrames.length ? 0 : this.writeIndex;
    for (let i = 0; i < total; i++) {
      const idx = (start + i) % this.ringFrames.length;
      this.orderedFrozenFrames.push(this.ringFrames[idx]!);
    }

    const isVictory = core.phase === 'RUN_COMPLETE';
    const isDuel = core.mode === 'DUEL';
    const finalScore = core.bankedScore;
    const breachDeg =
      core.breachAzimuthRad !== null
        ? `${Math.round(((core.breachAzimuthRad * 180) / Math.PI + 360) % 360)}°`
        : '—';

    let headline = 'MENISCUS BREACHED';
    let kicker = `SEED: ${core.seed} · ROUND ${core.round}`;
    if (isVictory) {
      headline = '3 GLASSES COMPLETE!';
      kicker = `PERFECT RUN · ${core.seed}`;
    } else if (isDuel && core.winnerPlayer !== null) {
      headline = `PLAYER ${core.winnerPlayer} WINS!`;
      kicker = `PLAYER ${core.activePlayer} OVERFLOWED AT ${breachDeg}`;
    }

    this.modalRoot.innerHTML = `
      <div class="result-modal-backdrop" id="result-modal-backdrop">
        <div class="result-modal-card" role="dialog" aria-modal="true" aria-labelledby="result-headline">
          <div class="replay-column">
            <div class="replay-viewport">
              <canvas id="breach-replay-canvas" width="${ResultReplayModal.CAPTURE_W}" height="${ResultReplayModal.CAPTURE_H}"></canvas>
              <span class="replay-rec-pill">● ${isVictory ? 'FINAL GLASS REPLAY' : '3.0s SLOW REPLAY (0.45×)'}</span>
            </div>
            <div class="share-actions-row">
              <button type="button" class="secondary-action-btn" id="btn-download-card">
                スコア画像保存 (PNG)
              </button>
              <button type="button" class="secondary-action-btn" id="btn-download-video">
                リプレイ動画保存
              </button>
              <button type="button" class="secondary-action-btn" id="btn-share-seed">
                挑戦URLを共有
              </button>
            </div>
          </div>

          <div class="summary-column">
            <div>
              <div class="result-kicker">${kicker}</div>
              <h2 class="result-headline ${isVictory || isDuel ? 'victory' : 'breach'}" id="result-headline">
                ${headline}
              </h2>
            </div>

            <div class="result-stats-grid">
              <div class="result-stat-box">
                <div class="label">${isDuel ? 'SURVIVED TURNS' : 'FINAL BANKED SCORE'}</div>
                <div class="val" style="color:#fbbf24">
                  ${isDuel ? `${core.totalShots} DROPS` : `${finalScore.toLocaleString()} pts`}
                </div>
              </div>
              <div class="result-stat-box">
                <div class="label">MAX TENSION</div>
                <div class="val" style="color:#f43f5e">${core.maxTensionReached.toFixed(1)}%</div>
              </div>
              <div class="result-stat-box">
                <div class="label">BREACH AZIMUTH</div>
                <div class="val">${breachDeg}</div>
              </div>
              <div class="result-stat-box">
                <div class="label">TOTAL PIECES</div>
                <div class="val">${core.totalShots} pcs</div>
              </div>
            </div>

            <div>
              <button type="button" class="retry-primary-btn" id="btn-modal-retry">
                もう一杯挑戦する / INSTANT RETRY [R]
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const replayCanvas = this.modalRoot.querySelector<HTMLCanvasElement>('#breach-replay-canvas');
    if (replayCanvas) {
      this.startSlowReplayLoop(replayCanvas);
    }

    this.modalRoot
      .querySelector('#btn-modal-retry')
      ?.addEventListener('click', () => this.onInstantRetry());

    // Mobile quick-retry by tapping outside the modal card on the backdrop
    this.modalRoot
      .querySelector('#result-modal-backdrop')
      ?.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) {
          this.onInstantRetry();
        }
      });

    this.modalRoot
      .querySelector('#btn-download-card')
      ?.addEventListener('click', () => this.downloadSummaryPng(core));

    this.modalRoot
      .querySelector('#btn-download-video')
      ?.addEventListener('click', (e) => {
        void this.exportReplayWebm(e.currentTarget as HTMLButtonElement, core.seed);
      });

    this.modalRoot
      .querySelector('#btn-share-seed')
      ?.addEventListener('click', (e) => {
        void this.shareChallengeUrl(core, e.currentTarget as HTMLButtonElement);
      });
  }

  private startSlowReplayLoop(targetCanvas: HTMLCanvasElement): void {
    const ctx = targetCanvas.getContext('2d');
    if (!ctx || this.orderedFrozenFrames.length === 0) return;

    this.replayCursor = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      if (!this.isVisible) return;
      const dt = Math.min(0.1, (now - lastTs) / 1000);
      lastTs = now;

      // 0.45x slow-motion playback of 24fps buffer
      this.replayCursor += dt * ResultReplayModal.BUFFER_FPS * 0.45;
      if (this.replayCursor >= this.orderedFrozenFrames.length) {
        this.replayCursor = 0;
      }

      const idx = Math.floor(this.replayCursor) % this.orderedFrozenFrames.length;
      const frame = this.orderedFrozenFrames[idx];
      if (frame) {
        ctx.drawImage(frame, 0, 0, targetCanvas.width, targetCanvas.height);
      }

      this.replayAnimId = window.requestAnimationFrame(tick);
    };

    this.replayAnimId = window.requestAnimationFrame(tick);
  }

  private buildSummaryCardCanvas(core: TensionCore): HTMLCanvasElement {
    const card = document.createElement('canvas');
    card.width = 1200;
    card.height = 630;
    const ctx = card.getContext('2d')!;

    ctx.fillStyle = '#07090e';
    ctx.fillRect(0, 0, 1200, 630);

    // Draw captured breach frame on left side
    const snap =
      this.orderedFrozenFrames[Math.max(0, this.orderedFrozenFrames.length - 8)] ??
      this.orderedFrozenFrames[0];
    if (snap) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(48, 54, 520, 522, 20);
      ctx.clip();
      ctx.drawImage(snap, 48, 54, 520, 522);
      ctx.restore();
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(48, 54, 520, 522, 20);
    ctx.stroke();

    // Typography on right side
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 22px "JetBrains Mono", monospace';
    ctx.fillText(`ATO ITTEKI · ${core.mode} · ${core.seed}`, 616, 110);

    ctx.fillStyle = '#f1f5f9';
    ctx.font = '900 58px "Noto Sans JP", sans-serif';
    ctx.fillText('あと一滴', 616, 185);

    ctx.fillStyle = '#f43f5e';
    ctx.font = '700 34px "JetBrains Mono", monospace';
    ctx.fillText(`MAX TENSION ${core.maxTensionReached.toFixed(1)}%`, 616, 265);

    ctx.fillStyle = '#fbbf24';
    ctx.font = '800 64px "JetBrains Mono", monospace';
    const scoreText =
      core.mode === 'DUEL'
        ? `P${core.winnerPlayer ?? 1} VICTORY`
        : `${core.bankedScore.toLocaleString()} pts`;
    ctx.fillText(scoreText, 616, 360);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 24px "Noto Sans JP", sans-serif';
    ctx.fillText(`総投入ピース: ${core.totalShots}個  /  到達グラス: Round ${core.round}`, 616, 435);

    const shareUrl = `${window.location.origin}${window.location.pathname}?seed=${encodeURIComponent(core.seed)}`;
    ctx.fillStyle = '#64748b';
    ctx.font = '500 20px "JetBrains Mono", monospace';
    ctx.fillText(shareUrl.slice(0, 52), 616, 545);

    return card;
  }

  private downloadSummaryPng(core: TensionCore): void {
    const card = this.buildSummaryCardCanvas(core);
    card.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ato-itteki-${core.seed}.png`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 3000);
    }, 'image/png');
  }

  private async exportReplayWebm(btn: HTMLButtonElement, seed: string): Promise<void> {
    if (typeof MediaRecorder === 'undefined' || this.orderedFrozenFrames.length === 0) {
      btn.textContent = '非対応ブラウザ';
      return;
    }

    const originalLabel = btn.textContent;
    btn.textContent = '録画生成中...';
    btn.disabled = true;

    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = ResultReplayModal.CAPTURE_W;
    exportCanvas.height = ResultReplayModal.CAPTURE_H;
    const ctx = exportCanvas.getContext('2d')!;

    const stream = exportCanvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime });
    const chunks: BlobPart[] = [];

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start();
    for (const frame of this.orderedFrozenFrames) {
      ctx.drawImage(frame, 0, 0);
      await new Promise((r) => window.setTimeout(r, 42));
    }
    recorder.stop();
    await donePromise;

    const blob = new Blob(chunks, { type: 'video/webm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ato-itteki-replay-${seed}.webm`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);

    btn.textContent = originalLabel;
    btn.disabled = false;
  }

  private async shareChallengeUrl(core: TensionCore, btn: HTMLButtonElement): Promise<void> {
    const shareUrl = `${window.location.origin}${window.location.pathname}?seed=${encodeURIComponent(core.seed)}`;
    const text = `『あと一滴 (ATO ITTEKI)』MAX TENSION ${core.maxTensionReached.toFixed(1)}% / ${core.bankedScore.toLocaleString()} pts! 同じグラスに挑戦:`;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'あと一滴 — ATO ITTEKI', text, url: shareUrl });
        return;
      } catch {
        // Fallback to clipboard copy
      }
    }

    try {
      await navigator.clipboard.writeText(`${text} ${shareUrl}`);
      const prev = btn.textContent;
      btn.textContent = 'URLコピー完了！';
      window.setTimeout(() => {
        btn.textContent = prev;
      }, 1600);
    } catch {
      window.prompt('共有用シードURL:', shareUrl);
    }
  }

  public hide(): void {
    this.isVisible = false;
    if (this.replayAnimId !== null) {
      window.cancelAnimationFrame(this.replayAnimId);
      this.replayAnimId = null;
    }
    this.modalRoot.innerHTML = '';
  }
}
