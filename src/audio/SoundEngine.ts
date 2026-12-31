import { clamp } from '../core/constants.ts';
import type { ItemId } from '../core/ItemCatalog.ts';

/**
 * Section 9: Procedural Web Audio API Sound & Haptics Engine.
 * - Fill-rate linked pitch-shifted water plop/clink (1.00x at T=50% -> 1.35x at T=99%)
 * - Red-zone (T >= 90%) -18dB ambient ducking + tension creak + sub-bass heartbeat pulse
 * - Pentatonic crystal chime / marimba chord on BRINK SURVIVED & SIP & BANK
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private isMuted = false;
  private isInitialized = false;

  private heartbeatAccumS = 0;
  private creakAccumS = 0;
  private ambientClinkAccumS = 4.0;

  public get muted(): boolean {
    return this.isMuted;
  }

  public unlock(): void {
    if (this.isInitialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.isMuted ? 0.0 : 0.8;
    this.masterGain.connect(this.ctx.destination);

    this.setupAmbientPad();
    this.isInitialized = true;
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0.0 : 0.8, this.ctx.currentTime, 0.03);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.isMuted);
    return this.isMuted;
  }

  private setupAmbientPad(): void {
    if (!this.ctx || !this.masterGain) return;
    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = 0.055;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 1.2;

    // Warm late-night bar chord drone (Dmaj9 low voicing)
    const freqs = [146.83, 220.0, 277.18, 329.63];
    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.value = 0.18;
      osc.connect(g);
      g.connect(filter);
      osc.start();
    }

    filter.connect(this.ambientGain);
    this.ambientGain.connect(this.masterGain);
  }

  /**
   * Frame-level continuous audio modulation (Red-zone ducking, heartbeat pulse, surface creak).
   */
  public updateContinuous(dt: number, tensionPercent: number, isActivePlay: boolean): void {
    if (!this.ctx || !this.masterGain || !this.ambientGain || this.isMuted) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const inDeepRedZone = isActivePlay && tensionPercent >= 90.0;

    // Section 9 (2): -18dB (~0.125x) ambient ducking when T >= 90.0%
    const targetAmbient = inDeepRedZone ? 0.007 : 0.055;
    this.ambientGain.gain.setTargetAtTime(targetAmbient, now, 0.12);

    if (inDeepRedZone) {
      const redT = clamp((tensionPercent - 85.0) / 13.0, 0.0, 1.0);
      const bpm = 75.0 + 75.0 * redT; // 75 BPM -> 150 BPM
      const beatIntervalS = 60.0 / bpm;

      this.heartbeatAccumS += dt;
      if (this.heartbeatAccumS >= beatIntervalS) {
        this.heartbeatAccumS %= beatIntervalS;
        this.playHeartbeatPulse(0.16 + 0.22 * redT);
      }

      this.creakAccumS += dt;
      if (this.creakAccumS >= 2.1 - redT * 0.9) {
        this.creakAccumS = 0;
        this.playTensionCreak(redT);
      }
    } else if (isActivePlay) {
      // Occasional distant crystal ice clink in calm bar ambiance
      this.ambientClinkAccumS -= dt;
      if (this.ambientClinkAccumS <= 0) {
        this.ambientClinkAccumS = 6.5 + Math.random() * 5.0;
        this.playDistantGlassClink();
      }
    }
  }

  /**
   * Section 9 (1): Fill-rate linked pitch-shifted water landing sound (1.00x at T=50% -> 1.35x at T=99%).
   */
  public playWaterImpact(params: {
    itemId: ItemId;
    tensionPercent: number;
    amplitudeMm: number;
    isSilentEdge: boolean;
    floated: boolean;
  }): void {
    this.haptic(params.isSilentEdge ? 8 : 16);
    if (!this.ctx || !this.masterGain || this.isMuted) return;

    const now = this.ctx.currentTime;
    const pitchScale = 1.0 + 0.35 * clamp((params.tensionPercent - 50.0) / 49.0, 0.0, 1.0);
    const intensity = clamp(0.25 + params.amplitudeMm * 0.55, 0.18, 0.95);

    // Classic upward-sweeping bubble/droplet formant ("plop")
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';

    const baseFreq =
      params.itemId === 'coin_500'
        ? 290
        : params.itemId === 'detergent_drop'
          ? 620
          : params.floated
            ? 540
            : 380;

    const fStart = baseFreq * pitchScale;
    const fEnd = fStart * (params.isSilentEdge ? 1.85 : 2.35);

    osc.frequency.setValueAtTime(fStart, now);
    osc.frequency.exponentialRampToValueAtTime(fEnd, now + 0.095);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.32 * intensity, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.16);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);

    // Metallic / crystalline high partial for coins & ice
    if (params.itemId === 'coin_1' || params.itemId === 'coin_500' || params.itemId === 'crushed_ice') {
      const bell = this.ctx.createOscillator();
      const bellGain = this.ctx.createGain();
      bell.type = 'triangle';
      const bellFreq = (params.itemId === 'coin_500' ? 1480 : 2120) * pitchScale;
      bell.frequency.setValueAtTime(bellFreq, now);
      bellGain.gain.setValueAtTime(params.isSilentEdge ? 0.12 : 0.06, now);
      bellGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.22);
      bell.connect(bellGain);
      bellGain.connect(this.masterGain);
      bell.start(now);
      bell.stop(now + 0.23);
    }

    // Eerie glassy shimmer when detergent curse spreads
    if (params.itemId === 'detergent_drop') {
      this.playCurseShimmer();
    }
  }

  private playCurseShimmer(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const freqs = [622.25, 587.33, 466.16];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = f * 1.5;
      osc.frequency.setValueAtTime(f, now + idx * 0.06);
      g.gain.setValueAtTime(0.05, now + idx * 0.06);
      g.gain.exponentialRampToValueAtTime(0.0005, now + idx * 0.06 + 0.42);
      osc.connect(filter);
      filter.connect(g);
      g.connect(this.masterGain);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 0.45);
    });
  }

  private playHeartbeatPulse(volume: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    // Lub-dub sub-bass pulse
    const offsets = [0.0, 0.14];
    const gains = [volume, volume * 0.68];
    offsets.forEach((offset, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(64, now + offset);
      osc.frequency.exponentialRampToValueAtTime(34, now + offset + 0.12);
      g.gain.setValueAtTime(0.001, now + offset);
      g.gain.linearRampToValueAtTime(gains[i]!, now + offset + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0008, now + offset + 0.15);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now + offset);
      osc.stop(now + offset + 0.16);
    });
  }

  private playTensionCreak(intensity: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    const base = 1650 + intensity * 480;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.linearRampToValueAtTime(base * 1.04, now + 0.18);
    g.gain.setValueAtTime(0.0005, now);
    g.gain.linearRampToValueAtTime(0.024 * (0.5 + intensity), now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0004, now + 0.24);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  private playDistantGlassClink(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2480, now);
    g.gain.setValueAtTime(0.015, now);
    g.gain.exponentialRampToValueAtTime(0.0003, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  /**
   * Section 9 (3): Pentatonic crystal chime / marimba arpeggio on BRINK SURVIVED or SIP & BANK.
   */
  public playPentatonicReward(isGodlikeOrCashOut: boolean): void {
    this.haptic(isGodlikeOrCashOut ? [18, 30, 24] : 15);
    if (!this.ctx || !this.masterGain || this.isMuted) return;

    const now = this.ctx.currentTime;
    // D major pentatonic crystal notes (D5, E5, F#5, A5, B5, D6)
    const notes = isGodlikeOrCashOut
      ? [587.33, 659.25, 739.99, 880.0, 1174.66]
      : [587.33, 739.99, 880.0, 1174.66];

    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const t0 = now + i * 0.055;
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const g = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(freq * 2.0, t0);

      const overGain = this.ctx.createGain();
      overGain.gain.value = 0.18;

      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0006, t0 + 0.55);

      osc.connect(g);
      overtone.connect(overGain);
      overGain.connect(g);
      g.connect(this.masterGain);

      osc.start(t0);
      overtone.start(t0);
      osc.stop(t0 + 0.58);
      overtone.stop(t0 + 0.58);
    });
  }

  /**
   * Subtle marimba tick on shot score or 90-deg magnet snap.
   */
  public playSnapTick(highPitch = false): void {
    this.haptic(6);
    if (!this.ctx || !this.masterGain || this.isMuted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(highPitch ? 1320 : 880, now);
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.0005, now + 0.045);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  /**
   * Dramatic surface membrane rupture & water spill sound on OVERFLOW.
   */
  public playOverflowBreach(): void {
    this.haptic([35, 40, 65]);
    if (!this.ctx || !this.masterGain || this.isMuted) return;
    const now = this.ctx.currentTime;

    // Low membrane snap + filtered noise rush of spilling water
    const snap = this.ctx.createOscillator();
    const snapGain = this.ctx.createGain();
    snap.type = 'sine';
    snap.frequency.setValueAtTime(240, now);
    snap.frequency.exponentialRampToValueAtTime(52, now + 0.28);
    snapGain.gain.setValueAtTime(0.32, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    snap.connect(snapGain);
    snapGain.connect(this.masterGain);
    snap.start(now);
    snap.stop(now + 0.34);

    const bufferSize = Math.floor(this.ctx.sampleRate * 0.65);
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (this.ctx.sampleRate * 0.25));
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(950, now);
    filter.frequency.exponentialRampToValueAtTime(380, now + 0.6);
    filter.Q.value = 1.4;

    const noiseGain = this.ctx.createGain();
    noiseGain.gain.setValueAtTime(0.22, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(this.masterGain);
    noise.start(now);
  }

  private haptic(pattern: number | number[]): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore on unsupported desktop browsers
      }
    }
  }
}
