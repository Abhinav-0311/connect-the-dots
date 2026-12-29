// Zero-asset procedural Web Audio API SoundEngine for Dots & Boxes.

const PENTATONIC_HZ = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    try {
      this.muted = localStorage.getItem('dots-muted') === '1';
    } catch {}
  }

  unlock() {
    if (this.muted) return;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setMuted(flag) {
    this.muted = Boolean(flag);
    try {
      localStorage.setItem('dots-muted', this.muted ? '1' : '0');
    } catch {}
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  _tone({ freq = 440, endFreq = null, duration = 0.12, type = 'triangle', gain = 0.14, delay = 0 }) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  _noise(duration = 0.16, cutoff = 1200, gain = 0.12) {
    if (this.muted || !this.ctx) return;
    const sampleCount = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, sampleCount, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = cutoff;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(filter);
    filter.connect(g);
    g.connect(this.ctx.destination);
    src.start();
  }

  drawEdge() {
    this.unlock();
    this._tone({ freq: 520, endFreq: 280, duration: 0.065, type: 'triangle', gain: 0.12 });
  }

  shieldCrack() {
    this.unlock();
    this._tone({ freq: 1480, endFreq: 920, duration: 0.11, type: 'sine', gain: 0.11 });
    this._noise(0.06, 2800, 0.08);
  }

  claimBox(streak = 1) {
    this.unlock();
    const idx = Math.max(0, Math.min(PENTATONIC_HZ.length - 1, streak - 1));
    const base = PENTATONIC_HZ[idx];
    this._tone({ freq: base, duration: 0.16, type: 'sine', gain: 0.14 });
    this._tone({ freq: base * 1.25, duration: 0.22, type: 'triangle', gain: 0.09, delay: 0.045 });
  }

  bombBlast() {
    this.unlock();
    this._tone({ freq: 165, endFreq: 42, duration: 0.34, type: 'sine', gain: 0.24 });
    this._noise(0.28, 520, 0.2);
  }

  empCut() {
    this.unlock();
    this._tone({ freq: 980, endFreq: 180, duration: 0.22, type: 'sawtooth', gain: 0.1 });
  }

  laserFire() {
    this.unlock();
    this._tone({ freq: 1120, endFreq: 340, duration: 0.2, type: 'sawtooth', gain: 0.09 });
    this._tone({ freq: 1680, endFreq: 680, duration: 0.14, type: 'sine', gain: 0.07 });
  }

  collapseDrop() {
    this.unlock();
    this._tone({ freq: 340, endFreq: 120, duration: 0.14, type: 'triangle', gain: 0.11 });
  }

  portalJump() {
    this.unlock();
    this._tone({ freq: 440, endFreq: 980, duration: 0.18, type: 'sine', gain: 0.1 });
  }

  matchEnd(won = true) {
    this.unlock();
    if (won) {
      this._tone({ freq: 523.25, duration: 0.16, type: 'triangle', gain: 0.14, delay: 0 });
      this._tone({ freq: 659.25, duration: 0.16, type: 'triangle', gain: 0.14, delay: 0.11 });
      this._tone({ freq: 783.99, duration: 0.3, type: 'sine', gain: 0.16, delay: 0.22 });
    } else {
      this._tone({ freq: 392.0, duration: 0.2, type: 'triangle', gain: 0.12, delay: 0 });
      this._tone({ freq: 329.63, duration: 0.22, type: 'triangle', gain: 0.12, delay: 0.16 });
      this._tone({ freq: 261.63, duration: 0.34, type: 'sine', gain: 0.12, delay: 0.32 });
    }
  }
}
