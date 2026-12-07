// Small synthesized sound kit (no audio files needed): crowd bed, whistle, hits, cheers.
export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.crowdGain = null;
    this.excite = 0;
    const start = () => { this.init(); window.removeEventListener('pointerdown', start); window.removeEventListener('keydown', start); };
    window.addEventListener('pointerdown', start);
    window.addEventListener('keydown', start);
  }

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);
    // brown-noise buffer reused for crowd and impacts
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    this.noise = buf;
    const white = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const wd = white.getChannelData(0);
    for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
    this.white = white;
    // crowd bed
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.5;
    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = 0.12;
    src.connect(bp).connect(this.crowdGain).connect(this.master);
    src.start();
  }

  setExcitement(v) {
    if (!this.ctx) return;
    this.crowdGain.gain.setTargetAtTime(0.1 + v * 0.35, this.ctx.currentTime, 0.4);
  }

  burst({ freq = 400, q = 1, dur = 0.3, gain = 0.5, type = 'lowpass', white = false, attack = 0.005 }) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = white ? this.white : this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  tone(freq, dur, gain = 0.2, type = 'sine', slide = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  whistle() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain(), g = ctx.createGain();
    o.frequency.value = 2750; lfo.frequency.value = 38; lg.gain.value = 140;
    lfo.connect(lg).connect(o.frequency);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09, t + 0.02);
    g.gain.setValueAtTime(0.09, t + 0.45); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    o.connect(g).connect(this.master);
    o.start(t); lfo.start(t); o.stop(t + 0.65); lfo.stop(t + 0.65);
  }

  hut() { this.tone(160, 0.12, 0.25, 'sawtooth', 0.7); this.burst({ freq: 900, dur: 0.12, gain: 0.25, type: 'bandpass' }); }
  throwWhoosh(power) { this.burst({ freq: 900 + power * 900, q: 2, dur: 0.35, gain: 0.25 + power * 0.25, type: 'bandpass', white: true, attack: 0.05 }); }
  catchThud() { this.tone(110, 0.18, 0.45, 'sine', 0.6); this.burst({ freq: 300, dur: 0.12, gain: 0.35 }); }
  tackleHit() { this.burst({ freq: 220, dur: 0.35, gain: 0.9 }); this.tone(70, 0.3, 0.5, 'sine', 0.5); this.burst({ freq: 2500, dur: 0.08, gain: 0.25, white: true, type: 'highpass' }); }
  swat() { this.burst({ freq: 1200, dur: 0.1, gain: 0.35, white: true, type: 'bandpass' }); }
  roar(strength = 1) { this.burst({ freq: 800, q: 0.4, dur: 2.5 * strength, gain: 0.45 * strength, type: 'bandpass', attack: 0.25 }); }
  groan() { this.burst({ freq: 350, q: 0.8, dur: 1.2, gain: 0.3, type: 'bandpass', attack: 0.15 }); }
  horn() { [220, 277, 330].forEach((f) => this.tone(f, 1.2, 0.08, 'sawtooth')); }
}
