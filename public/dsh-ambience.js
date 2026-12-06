// Native theme transition, ambient audio, and living canvas module

(function () {
  'use strict';

  if (window.__agyAmbienceNative) return;
  window.__agyAmbienceNative = true;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const CSS = `
    .topbar-right-anchor {
      position: relative; display: inline-flex; align-items: center;
      flex: 0 0 auto; overflow: visible; pointer-events: none; font-family: var(--font-ui);
    }
    .hub-amb-radial { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 30; pointer-events: none; }
    .hub-amb-option {
      position: absolute; top: 50%; left: 50%; width: 40px; height: 40px;
      margin: -20px 0 0 -20px; padding: 0; border: 1px solid var(--line-soft); border-radius: 50%;
      background: var(--surface-raised); color: var(--text-2); box-shadow: 0 8px 24px rgba(0,0,0,.16);
      backdrop-filter: blur(16px); display: flex; align-items: center; justify-content: center;
      cursor: pointer; user-select: none; -webkit-touch-callout: none;
      opacity: 0; pointer-events: none; transform: translate3d(0,0,0) scale(.35);
      transition: transform .34s cubic-bezier(.22,1.18,.36,1) var(--delay,0ms),
        opacity .22s ease var(--delay,0ms), background .16s ease, color .16s ease, border-color .16s ease, box-shadow .18s ease;
    }
    .hub-amb-radial.open .hub-amb-option {
      opacity: 1; pointer-events: auto;
      transform: translate3d(var(--tx,0px),var(--ty,0px),0) scale(1);
    }
    .hub-amb-option.on {
      background: var(--surface-active); color: #7c3aed;
      border-color: rgba(139, 92, 246, .45);
      box-shadow: 0 0 0 1.5px #8b5cf6, 0 8px 24px rgba(139,92,246,.22);
    }
    [data-theme="dark"] .hub-amb-option.on {
      color: #c4b5fd; border-color: rgba(167, 139, 250, .5);
      box-shadow: 0 0 0 1.5px #a78bfa, 0 8px 24px rgba(0,0,0,.36);
    }
    .hub-amb-radial.open .hub-amb-option:hover,
    .hub-amb-radial.open .hub-amb-option.sliding-hover,
    .hub-amb-radial.open .hub-amb-option:focus-visible {
      background: linear-gradient(135deg, #a78bfa, #8b5cf6); color: #fff; border-color: transparent; outline: none;
      box-shadow: 0 8px 24px rgba(139,92,246,.38);
      transform: translate3d(var(--tx,0px),var(--ty,0px),0) scale(1.12); transition-delay: 0ms;
    }
    .hub-amb-option svg { width: 18px; height: 18px; display: block; }
    @media (pointer: coarse) {
      .hub-amb-option { width: 44px; height: 44px; margin: -22px 0 0 -22px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .hub-amb-option { transition: none; }
      .topbar-amb-btn.holding svg { transform: none; }
    }
  `;

  const style = document.createElement('style');
  style.textContent = CSS;
  document.documentElement.appendChild(style);

  let activeVt = null;
  let activeThemeAnim = null;
  let lastFlipAt = 0;
  let themeSwitchDepth = 0;
  function flipTheme(x, y, onFlip) {
    const now = performance.now();
    const rapidBurst = (now - lastFlipAt < 120);
    lastFlipAt = now;
    if (activeThemeAnim) {
      try { activeThemeAnim.cancel(); } catch { /* ignore */ }
      activeThemeAnim = null;
    }
    if (activeVt && typeof activeVt.skipTransition === 'function') {
      try { activeVt.skipTransition(); } catch { /* ignore */ }
      activeVt = null;
    }
    const originX = Number.isFinite(x) ? x : Math.max(24, window.innerWidth - 36);
    const originY = Number.isFinite(y) ? y : 28;
    const root = document.documentElement;
    const doFlip = () => {
      if (typeof onFlip === 'function') onFlip();
      else if (typeof window.__agyToggleThemeDirect === 'function') window.__agyToggleThemeDirect();
      else if (typeof runShortcutAction === 'function') runShortcutAction('toggleTheme');
    };
    if (reducedMotion.matches || rapidBurst || typeof document.startViewTransition !== 'function') {
      root.classList.add('is-theme-switching');
      try {
        doFlip();
      } finally {
        requestAnimationFrame(() => root.classList.remove('is-theme-switching'));
      }
      return;
    }
    const maxR = Math.hypot(Math.max(originX, innerWidth - originX), Math.max(originY, innerHeight - originY)) + 24;
    const myDepth = ++themeSwitchDepth;
    root.classList.add('is-theme-switching');
    const canvasWasActive = curTheme !== 'off' && !pausedByOverlay && !document.hidden;
    if (canvasWasActive) renderer.stop();
    let vt;
    try {
      vt = document.startViewTransition(() => {
        doFlip();
        if (curTheme !== 'off' && canvasWasActive) drawStatic();
      });
    } catch {
      if (themeSwitchDepth === myDepth) root.classList.remove('is-theme-switching');
      doFlip();
      if (canvasWasActive) startCanvas();
      return;
    }
    activeVt = vt;
    vt.ready
      .then(() => {
        if (activeVt !== vt) return;
        activeThemeAnim = root.animate(
          {
            clipPath: [
              `circle(0px at ${originX}px ${originY}px)`,
              `circle(${maxR}px at ${originX}px ${originY}px)`
            ]
          },
          { duration: 340, easing: 'cubic-bezier(0.22,1,0.36,1)', pseudoElement: '::view-transition-new(root)', fill: 'both' }
        );
      })
      .catch(() => {});
    Promise.resolve(vt.finished).finally(() => {
      if (activeVt === vt) activeVt = null;
      activeThemeAnim = null;
      if (themeSwitchDepth === myDepth) root.classList.remove('is-theme-switching');
      if (canvasWasActive) startCanvas();
    });
  }

  // ---------------- 环境音引擎（纯 Web Audio 加法合成，双层声场，零外部音频文件） ----------------

  const PENTATONIC = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];
  const CHORDS = [ // Fmaj7 -> G6 -> Em7 -> Am7
    { bass: 87.31,  pad: [174.61, 261.63, 329.63, 440.00], melody: [523.25, 659.25, 587.33] },
    { bass: 98.00,  pad: [196.00, 246.94, 329.63, 392.00], melody: [493.88, 587.33, 440.00] },
    { bass: 82.41,  pad: [164.81, 246.94, 293.66, 392.00], melody: [493.88, 659.25, 587.33] },
    { bass: 110.00, pad: [220.00, 261.63, 329.63, 392.00], melody: [523.25, 493.88, 440.00] },
  ];

  const Amb = {
    ctx: null, master: null, ambientBus: null, reverb: null, cathedralReverb: null,
    live: [], timers: [], stopTimer: null,
    volume: 0.6,
    mode: localStorage.getItem('hub_amb_mode') || 'vinyl',

    ensure() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return false;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0;
        this.master.connect(this.ctx.destination);

        this.ambientBus = this.ctx.createGain();
        this.ambientBus.gain.value = 1.0;
        this.ambientBus.connect(this.master);

        this.reverb = this.createReverbImpulse(3.6, 2.5, 3200);
        this.reverb.connect(this.ambientBus);

        this.cathedralReverb = this.createReverbImpulse(5.0, 2.3, 2100);
        this.cathedralReverb.connect(this.ambientBus);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return true;
    },

    createReverbImpulse(seconds, decay, dampFreq = 2600) {
      const ctx = this.ctx;
      const conv = ctx.createConvolver();
      const rate = ctx.sampleRate;
      const len = Math.floor(rate * seconds);
      const impulse = ctx.createBuffer(2, len, rate);
      const alpha = Math.min(0.95, (2 * Math.PI * dampFreq) / (rate + 2 * Math.PI * dampFreq));
      for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch);
        let prev = 0;
        for (let i = 0; i < len; i++) {
          const env = Math.pow(1 - i / len, decay);
          const pre = i < rate * 0.02 ? (i / (rate * 0.02)) : 1;
          const white = (Math.random() * 2 - 1) * env * pre;
          prev = prev + alpha * (white - prev);
          data[i] = prev;
        }
      }
      conv.buffer = impulse;
      return conv;
    },

    noiseBuf(type = 'pink', seconds = 4) {
      const ctx = this.ctx;
      const len = ctx.sampleRate * seconds;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const out = buf.getChannelData(0);
      if (type === 'pink') {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.045;
          b6 = w * 0.115926;
        }
      } else {
        for (let i = 0; i < len; i++) out[i] = (Math.random() * 2 - 1) * 0.2;
      }
      return buf;
    },

    stopAll(immediate = false) {
      for (const t of this.timers) {
        clearTimeout(t);
        clearInterval(t);
      }
      this.timers = [];
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
      const now = this.ctx ? this.ctx.currentTime : 0;
      for (const item of this.live) {
        try {
          if (immediate) {
            if (item.stop) item.stop(now);
            if (item.gain) item.gain.disconnect();
          } else {
            if (item.gain) item.gain.gain.setTargetAtTime(0.0001, now, 0.35);
            if (item.stop) item.stop(now + 1.0);
          }
        } catch {}
      }
      this.live = [];
    },

    fadeTo(v, sec) {
      const g = this.master.gain;
      g.cancelScheduledValues(this.ctx.currentTime);
      g.setValueAtTime(g.value, this.ctx.currentTime);
      g.linearRampToValueAtTime(v, this.ctx.currentTime + sec);
    },

    spawnVelvetHumVoice({ freq, peakGain = 0.022, attack = 2.0, hold = 3.0, release = 3.4, startTime = null }) {
      const ctx = this.ctx;
      if (!ctx) return null;
      const t0 = startTime != null ? startTime : ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const oscOct = ctx.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'sine';
      oscOct.type = 'sine';
      osc1.frequency.setValueAtTime(freq, t0);
      osc2.frequency.setValueAtTime(freq * 1.0022, t0);
      oscOct.frequency.setValueAtTime(freq * 2, t0);

      const g1 = ctx.createGain(); g1.gain.value = 0.56;
      const g2 = ctx.createGain(); g2.gain.value = 0.38;
      const gOct = ctx.createGain(); gOct.gain.value = 0.09;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(1100, freq * 2.6);
      lp.Q.value = 0.7;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peakGain, t0 + attack);
      const tRel = t0 + attack + hold;
      const tEnd = tRel + release;
      env.gain.setValueAtTime(peakGain, tRel);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc1.connect(g1); g1.connect(lp);
      osc2.connect(g2); g2.connect(lp);
      oscOct.connect(gOct); gOct.connect(lp);
      lp.connect(env);

      const dry = ctx.createGain();
      dry.gain.value = 0.28;
      env.connect(this.cathedralReverb);
      env.connect(dry);
      dry.connect(this.ambientBus);

      osc1.start(t0); osc2.start(t0); oscOct.start(t0);
      const stopAll = (stopTime) => {
        try { osc1.stop(stopTime); osc2.stop(stopTime); oscOct.stop(stopTime); } catch {}
      };
      stopAll(tEnd + 0.15);

      const handle = { gain: env, stop: stopAll };
      this.live.push(handle);
      if (this.live.length > 44) this.live.splice(0, this.live.length - 32);
      return handle;
    },

    playPianoNote(freq = 440, amp = 0.09, duration = 3.4) {
      const ctx = this.ctx;
      if (!ctx || this.mode !== 'vinyl') return;
      const now = ctx.currentTime;
      const effAmp = amp * 0.72;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc.type = 'sine';
      osc2.type = 'triangle';
      osc.frequency.value = freq;
      osc2.frequency.value = freq * 2;

      const g = ctx.createGain();
      const g2 = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(effAmp, now + 0.045);
      g.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      g2.gain.setValueAtTime(0.0001, now);
      g2.gain.linearRampToValueAtTime(effAmp * 0.16, now + 0.035);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.45);

      osc.connect(g);
      osc2.connect(g2);
      g.connect(this.reverb);
      g2.connect(this.reverb);
      osc.start(now);
      osc2.start(now);
      osc.stop(now + duration + 0.1);
      osc2.stop(now + duration * 0.5 + 0.1);
    },

    playFeltHarpNote(freq, amp = 0.052, duration = 3.8) {
      const ctx = this.ctx;
      if (!ctx || this.mode !== 'vocal') return;
      const now = ctx.currentTime;
      const eff = amp * 0.82;

      const f1 = ctx.createOscillator();
      const f2 = ctx.createOscillator();
      const f3 = ctx.createOscillator();
      f1.type = 'sine';
      f2.type = 'triangle';
      f3.type = 'sine';
      f1.frequency.setValueAtTime(freq, now);
      f2.frequency.setValueAtTime(freq * 2, now);
      f3.frequency.setValueAtTime(freq * 3, now);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.min(2800, freq * 4.5), now);
      lp.frequency.exponentialRampToValueAtTime(Math.max(480, freq * 1.4), now + duration * 0.7);
      lp.Q.value = 0.7;

      const g1 = ctx.createGain();
      g1.gain.setValueAtTime(0.0001, now);
      g1.gain.linearRampToValueAtTime(eff, now + 0.028);
      g1.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      const g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.0001, now);
      g2.gain.linearRampToValueAtTime(eff * 0.22, now + 0.02);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.45);

      const g3 = ctx.createGain();
      g3.gain.setValueAtTime(0.0001, now);
      g3.gain.linearRampToValueAtTime(eff * 0.06, now + 0.015);
      g3.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.22);

      f1.connect(g1); g1.connect(lp);
      f2.connect(g2); g2.connect(lp);
      f3.connect(g3); g3.connect(lp);
      lp.connect(this.cathedralReverb);

      const dry = ctx.createGain();
      dry.gain.value = 0.35;
      lp.connect(dry);
      dry.connect(this.ambientBus);

      f1.start(now); f2.start(now); f3.start(now);
      f1.stop(now + duration + 0.1);
      f2.stop(now + duration * 0.5 + 0.1);
      f3.stop(now + duration * 0.25 + 0.1);
    },

    rain() {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf('pink', 6);
      src.loop = true;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1450;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 220;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.26, now + 1.4);

      src.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      gain.connect(this.ambientBus);
      src.start(now);
      this.live.push({ stop: (t) => src.stop(t), gain });

      const cello = ctx.createOscillator();
      cello.type = 'triangle';
      cello.frequency.value = 130.81;
      const cf = ctx.createBiquadFilter();
      cf.type = 'lowpass';
      cf.frequency.value = 260;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.001, now);
      cg.gain.linearRampToValueAtTime(0.042, now + 2.0);
      cello.connect(cf);
      cf.connect(cg);
      cg.connect(this.ambientBus);
      cello.start(now);
      this.live.push({ stop: (t) => cello.stop(t), gain: cg });
    },

    vinyl() {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf('pink', 5);
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800;
      bp.Q.value = 0.8;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.09, now + 1.2);

      src.connect(bp);
      bp.connect(gain);
      gain.connect(this.ambientBus);
      src.start(now);
      this.live.push({ stop: (t) => src.stop(t), gain });

      const timer = setInterval(() => {
        if (this.mode !== 'vinyl') return;
        const note = PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)];
        this.playPianoNote(note, 0.09, 3.4);
      }, 4200);
      this.timers.push(timer);
      this.timers.push(setTimeout(() => this.playPianoNote(329.63, 0.09, 3.2), 400));
    },

    vocal() {
      const ctx = this.ctx;
      const now0 = ctx.currentTime;
      let chordIdx = 0;

      const air = ctx.createBufferSource();
      air.buffer = this.noiseBuf('pink', 6);
      air.loop = true;
      const airLP = ctx.createBiquadFilter();
      airLP.type = 'lowpass';
      airLP.frequency.value = 520;
      const airGain = ctx.createGain();
      airGain.gain.setValueAtTime(0.0001, now0);
      airGain.gain.linearRampToValueAtTime(0.032, now0 + 2.0);
      air.connect(airLP);
      airLP.connect(airGain);
      airGain.connect(this.ambientBus);
      air.start(now0);
      this.live.push({ gain: airGain, stop: (t) => { try { air.stop(t); } catch {} } });

      const padGain = 0.022;
      const melodyAmp = 0.052;
      const playChordBar = () => {
        if (!this.ctx || this.mode !== 'vocal') return;
        const ch = CHORDS[chordIdx % CHORDS.length];
        chordIdx += 1;
        const now = this.ctx.currentTime;

        this.spawnVelvetHumVoice({
          freq: ch.bass,
          peakGain: padGain * 0.95,
          attack: 2.0,
          hold: 3.4,
          release: 3.4,
          startTime: now,
        });

        ch.pad.forEach((f, idx) => {
          this.spawnVelvetHumVoice({
            freq: f,
            peakGain: padGain * (idx === ch.pad.length - 1 ? 0.62 : 0.78),
            attack: 2.0 + idx * 0.28,
            hold: 3.0,
            release: 3.4,
            startTime: now + idx * 0.16,
          });
        });

        const offsets = [650, 2350, 4150];
        ch.melody.forEach((noteFreq, i) => {
          const tid = setTimeout(() => {
            if (this.mode !== 'vocal') return;
            this.playFeltHarpNote(noteFreq, melodyAmp * (i === 1 ? 1.05 : 0.85), 3.8);
          }, offsets[i]);
          this.timers.push(tid);
        });
      };

      playChordBar();
      this.timers.push(setInterval(playChordBar, 6400));
    },

    setMode(m) {
      if (!['rain', 'vinyl', 'vocal', 'off'].includes(m)) return;
      this.mode = m;
      localStorage.setItem('hub_amb_mode', m);
      if (m === 'off') {
        if (this.ctx) {
          this.fadeTo(0, 0.9);
          this.stopAll(false);
        }
        return;
      }
      if (!this.ensure()) {
        this.mode = 'off';
        localStorage.setItem('hub_amb_mode', 'off');
        refreshUI();
        return;
      }
      this.stopAll(false);
      this.fadeTo(this.volume, 1.4);
      this[m]();
    },
  };

// 5 Living Animated Themes — Pure Monochrome Night & Day Dual Worlds
// Every theme reacts organically to voice energy & danmaku impulses, with rare poetic easter eggs.

const THEMES = [
  { id: 'willow', name: '大海', defaultAmbience: 'rain' },
  { id: 'cityring', name: '微城', defaultAmbience: 'vinyl' },
  { id: 'window', name: '星穹', defaultAmbience: 'rain' },
  { id: 'vortex', name: '梵高', defaultAmbience: 'vocal' },
  { id: 'dream', name: '重构', defaultAmbience: 'vocal' }
];

const ACTIVE_FRAME_MS = 1000 / 120;
const IDLE_FRAME_MS = 1000 / 30;
const IDLE_AFTER_MS = 10000;
let sharedLastActivityAt = performance.now();
const sharedWakeCallbacks = new Set();
const markSharedUserActivity = () => {
  const now = performance.now();
  const wasIdle = (now - sharedLastActivityAt) > IDLE_AFTER_MS;
  sharedLastActivityAt = now;
  if (wasIdle) {
    for (const fn of sharedWakeCallbacks) {
      try { fn(); } catch { /* ignore */ }
    }
  }
};
for (const evt of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'input', 'touchstart', 'touchmove', 'scroll']) {
  window.addEventListener(evt, markSharedUserActivity, { passive: true, capture: true });
}
window.__agyGetFrameIntervalMs = (now = performance.now()) => (
  (now - sharedLastActivityAt) > IDLE_AFTER_MS ? IDLE_FRAME_MS : ACTIVE_FRAME_MS
);

class LivingThemeRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.themeId = 'willow';
    this.prevThemeId = null;
    this.themeTransition = 1; // 0..1 smooth cross-dissolve & spatial depth breath between worlds
    this.themeTransitionDuration = 0.92;
    this.mode = 'night'; // 'night' | 'day'
    this.nightMix = 1; // smoothly animated 0 (day) -> 1 (night) for building lights & stars
    this.voiceEnergy = 0; // kept at 0 for ambient theme math
    this.running = false;
    this.rafId = null;
    this.lastTs = 0;
    this.lastDrawTs = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.w = 0;
    this.h = 0;
    this._baseGradMap = new Map();
    this._curtainGradMap = new Map();
    this._warmCanvas = document.createElement('canvas');
    this._warmCanvas.width = 320;
    this._warmCanvas.height = 200;
    this._warmCtx = this._warmCanvas.getContext('2d');
    this._warmedKeys = new Set();
    this._warmTimer = null;

    // Seed stars for Window & Willow
    this.stars = Array.from({ length: 54 }, (_, i) => ({
      x: ((i * 73.13) % 100) / 100,
      y: 0.08 + ((i * 41.7) % 66) / 100,
      r: 0.7 + (i % 4) * 0.45,
      phase: i * 1.9,
      speed: 0.7 + (i % 5) * 0.35
    }));

    // Seed city ring buildings (Theme B: rotating planet ring with buildings, park trees, factory, ferris wheel)
    this.cityItems = this._buildCityRing();

    // Seed daytime Window easter eggs (train, plane, falling leaves)
    this.train = { active: false, x: -240, nextAt: 4.5 };
    this.plane = { active: false, x: -80, y: 0.24, nextAt: 9.0 };
    this.leaves = Array.from({ length: 5 }, (_, i) => ({
      x: ((i * 0.23 + 0.1) % 1),
      y: ((i * 0.19) % 1),
      phase: i * 2.1,
      speed: 0.028 + (i % 3) * 0.011
    }));

    // Seed willow shooting star
    this.meteor = { active: false, x: 0, y: 0, p: 0, nextAt: 7 };

    // Seed ultra-clean minimalist signature Van Gogh Starry Sea Night (Theme D)
    // Pure perimeter poetry: crisp top sky wind-scroll + upper-left moon & pinpoint stars,
    // 100% open negative space in the center for avatars, serene bottom village & star-sea horizon.
    this.starryTopStars = [
      { x: 0.34, y: 0.09, r: 2.2, phase: 0.4, diamond: true },
      { x: 0.48, y: 0.14, r: 1.8, phase: 1.7, diamond: false },
      { x: 0.60, y: 0.08, r: 2.5, phase: 2.9, diamond: true },
      { x: 0.71, y: 0.17, r: 1.5, phase: 4.1, diamond: false },
      { x: 0.88, y: 0.22, r: 1.9, phase: 5.0, diamond: true },
      { x: 0.09, y: 0.24, r: 1.4, phase: 1.1, diamond: false }
    ];
    this.starryVillage = [
      { x: 0.34, w: 20, h: 12, lit: 0.85 },
      { x: 0.41, w: 24, h: 15, lit: 0.7 },
      { x: 0.49, w: 18, h: 11, lit: 0.8 },
      { x: 0.56, w: 16, h: 20, spire: true, lit: 1.0 },
      { x: 0.64, w: 24, h: 14, lit: 0.85 },
      { x: 0.72, w: 20, h: 12, lit: 0.7 },
      { x: 0.80, w: 22, h: 14, lit: 0.9 }
    ];

    // Seed dream architectural fragments (Theme E: gentle dissolving/reforming memory structures)
    this.dreamPieces = Array.from({ length: 9 }, (_, i) => ({
      kind: ['arch', 'stairs', 'tower', 'window', 'tree', 'chair'][i % 6],
      x: 0.12 + ((i * 0.31) % 0.76),
      y: 0.18 + ((i * 0.23) % 0.56),
      phase: i * 1.35,
      period: 8.5 + (i % 4) * 2.2,
      scale: 0.75 + (i % 3) * 0.26
    }));

    this.resize();
    window.addEventListener('resize', () => this.resize());
    sharedWakeCallbacks.add(() => {
      // Clear frame-pace gate on wake so the very next vsync renders immediately with zero hitch
      this.lastDrawTs = 0;
    });
  }

  _buildCityRing() {
    // 62 densely packed architectural slots (~2.8x richer skyline density!)
    const slots = [];
    const pattern = [
      'tower', 'building', 'house', 'park', 'tower', 'ferris',
      'building', 'factory', 'house', 'tower', 'building', 'park',
      'house', 'tower', 'building', 'factory', 'park', 'tower',
      'building', 'house', 'ferris', 'tower', 'park', 'building',
      'house', 'factory', 'tower', 'building', 'park', 'house', 'tower'
    ];
    const total = 62;
    for (let i = 0; i < total; i++) {
      const type = pattern[i % pattern.length];
      const angle = (i / total) * Math.PI * 2;
      const height =
        type === 'tower' ? 46 + (i % 4) * 14 :
        type === 'building' ? 26 + (i % 4) * 9 :
        type === 'factory' ? 30 + (i % 2) * 8 :
        type === 'house' ? 16 + (i % 3) * 4 : 20;
      const width =
        type === 'tower' ? 14 + (i % 2) * 4 :
        type === 'building' ? 17 + (i % 3) * 4 :
        type === 'factory' ? 22 : 14;
      const lightDelay = ((i * 0.13) % 1.0);
      slots.push({ type, angle, height, width, lightDelay, seed: i * 5.7 });
    }
    return slots;
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._baseGradMap.clear();
    this._ensureBaseGrads();
  }

  _buildBaseGrad(mode, w, h) {
    const grad = this.ctx.createRadialGradient(w * 0.5, h * 0.42, 20, w * 0.5, h * 0.46, Math.max(w, h) * 0.78);
    if (mode === 'night') {
      grad.addColorStop(0, '#0F0F12');
      grad.addColorStop(0.6, '#070709');
      grad.addColorStop(1, '#020203');
    } else {
      grad.addColorStop(0, '#FFFFFF');
      grad.addColorStop(0.68, '#F9F9F7');
      grad.addColorStop(1, '#EDEDEA');
    }
    return grad;
  }

  _ensureBaseGrads() {
    if (!this.w || !this.h || !this.ctx) return;
    for (const m of ['night', 'day']) {
      const key = `${m}:${this.w}x${this.h}`;
      if (!this._baseGradMap.has(key)) {
        this._baseGradMap.set(key, this._buildBaseGrad(m, this.w, this.h));
      }
    }
  }

  prewarmTheme(themeId, mode = this.mode) {
    if (!this._warmCtx || !themeId || themeId === 'off') return;
    const key = `${themeId}:${mode}`;
    if (this._warmedKeys.has(key)) return;
    this._warmedKeys.add(key);
    const prevCtx = this.ctx;
    const prevW = this.w;
    const prevH = this.h;
    const prevMode = this.mode;
    const prevNightMix = this.nightMix;
    const prevTrain = { ...this.train };
    const prevPlane = { ...this.plane };
    const prevMeteor = { ...this.meteor };
    const prevLeaves = this.leaves.map((lf) => ({ ...lf }));
    try {
      this.ctx = this._warmCtx;
      this.w = this._warmCanvas.width;
      this.h = this._warmCanvas.height;
      this.mode = mode;
      this.nightMix = mode === 'night' ? 1 : 0;
      this._warmCtx.clearRect(0, 0, this.w, this.h);
      this._drawThemeById(themeId, 1.2, 0.016);
      this._drawThemeTransitionVeil(0.5);
    } catch { /* ignore */ } finally {
      this.ctx = prevCtx;
      this.w = prevW;
      this.h = prevH;
      this.mode = prevMode;
      this.nightMix = prevNightMix;
      this.train = prevTrain;
      this.plane = prevPlane;
      this.meteor = prevMeteor;
      this.leaves = prevLeaves;
    }
  }

  prewarmAllThemes(priorityId = this.themeId) {
    if (this._warmTimer) {
      clearTimeout(this._warmTimer);
      this._warmTimer = null;
    }
    const ids = ['willow', 'cityring', 'window', 'vortex', 'dream'];
    const orderedIds = priorityId && ids.includes(priorityId)
      ? [priorityId, ...ids.filter((id) => id !== priorityId)]
      : ids;
    const modes = this.mode === 'night' ? ['night', 'day'] : ['day', 'night'];
    const queue = [];
    for (const m of modes) {
      for (const id of orderedIds) {
        if (!this._warmedKeys.has(`${id}:${m}`)) queue.push([id, m]);
      }
    }
    if (!queue.length) return;
    const step = () => {
      this._warmTimer = null;
      if (!queue.length) return;
      const [id, m] = queue.shift();
      this.prewarmTheme(id, m);
      if (queue.length) {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(() => step(), { timeout: 120 });
        } else {
          this._warmTimer = setTimeout(step, 16);
        }
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => step(), { timeout: 80 });
    } else {
      this._warmTimer = setTimeout(step, 16);
    }
  }

  setTheme(themeId, animate = true) {
    if (!themeId || themeId === this.themeId) return;
    this.prewarmTheme(themeId, this.mode);
    if (animate && this.running) {
      this.prevThemeId = this.themeId;
      this.themeId = themeId;
      this.themeTransition = 0;
    } else {
      this.prevThemeId = null;
      this.themeId = themeId;
      this.themeTransition = 1;
    }
  }

  setMode(mode) {
    this.mode = mode;
    this._ensureBaseGrads();
  }

  start() {
    if (this.running) return;
    this.running = true;
    const nowInit = performance.now();
    this.lastTs = nowInit;
    this.lastDrawTs = 0;
    const tick = (now) => {
      if (!this.running) return;
      const minFrameMs = window.__agyGetFrameIntervalMs(now);
      if (this.lastDrawTs && (now - this.lastDrawTs) < (minFrameMs - 0.5)) {
        this.rafId = requestAnimationFrame(tick);
        return;
      }
      const elapsed = this.lastDrawTs ? (now - this.lastDrawTs) : minFrameMs;
      this.lastDrawTs = this.lastDrawTs ? (now - Math.min(elapsed % minFrameMs, minFrameMs * 0.5)) : now;
      const dt = Math.max(0, Math.min(0.05, (now - this.lastTs) / 1000));
      this.lastTs = now;
      const targetNight = this.mode === 'night' ? 1 : 0;
      this.nightMix += (targetNight - this.nightMix) * Math.min(1, dt * 1.9);
      if (this.themeTransition < 1) {
        this.themeTransition = Math.min(1, this.themeTransition + dt / this.themeTransitionDuration);
        if (this.themeTransition >= 1) {
          this.prevThemeId = null;
        }
      }
      this.draw(now / 1000, dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  _ink(alpha = 1) {
    return this.mode === 'night'
      ? `rgba(248, 248, 245, ${alpha})`
      : `rgba(12, 12, 14, ${alpha})`;
  }

  _fillBase() {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const key = `${this.mode}:${w}x${h}`;
    let grad = this._baseGradMap.get(key);
    if (!grad) {
      grad = this._buildBaseGrad(this.mode, w, h);
      this._baseGradMap.set(key, grad);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  _drawThemeById(id, t, dt) {
    if (id === 'willow') this._drawWillowSea(t, dt);
    else if (id === 'cityring') this._drawCityRing(t, dt);
    else if (id === 'window') this._drawWindowScene(t, dt);
    else if (id === 'vortex') this._drawVortex(t, dt);
    else this._drawDream(t, dt);
  }

  _drawThemeLayer(id, t, dt, alpha, scale, offsetY) {
    const ctx = this.ctx;
    const cx = this.w * 0.5;
    const cy = this.h * 0.5;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    if (scale !== 1 || offsetY !== 0) {
      ctx.translate(cx, cy + offsetY);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
    }
    this._drawThemeById(id, t, dt);
    ctx.restore();
  }

  _drawThemeTransitionVeil(p) {
    const ctx = this.ctx;
    const cx = this.w * 0.5;
    const cy = this.h * 0.48;
    const maxR = Math.hypot(this.w, this.h) * 0.62;
    const bell = Math.sin(p * Math.PI);
    const isNight = this.mode === 'night';

    ctx.save();
    // 1. Soft atmospheric star-mist / paper-mist breath at transition peak
    const mistR = maxR * (0.28 + p * 0.72);
    const mist = ctx.createRadialGradient(cx, cy, 4, cx, cy, mistR);
    if (isNight) {
      mist.addColorStop(0, `rgba(255, 248, 232, ${(bell * 0.085).toFixed(4)})`);
      mist.addColorStop(0.55, `rgba(210, 224, 245, ${(bell * 0.032).toFixed(4)})`);
      mist.addColorStop(1, 'rgba(255, 255, 255, 0)');
    } else {
      mist.addColorStop(0, `rgba(20, 20, 24, ${(bell * 0.055).toFixed(4)})`);
      mist.addColorStop(0.55, `rgba(20, 20, 24, ${(bell * 0.02).toFixed(4)})`);
      mist.addColorStop(1, 'rgba(20, 20, 24, 0)');
    }
    ctx.fillStyle = mist;
    ctx.beginPath();
    ctx.arc(cx, cy, mistR, 0, Math.PI * 2);
    ctx.fill();

    // 2. One ultra-delicate expanding horizon ripple ring
    const ringEase = 1 - Math.pow(1 - p, 2.4);
    const ringR = 24 + ringEase * maxR * 0.92;
    const ringAlpha = bell * (isNight ? 0.24 : 0.16);
    ctx.strokeStyle = this._ink(ringAlpha);
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  draw(t, dt) {
    this._fillBase();

    if (this.prevThemeId && this.themeTransition < 1) {
      const p = this.themeTransition;
      // Smooth S-curve easing (cubic in-out)
      const ease = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      // Outgoing world softly recedes into depth & dissolves
      const outAlpha = Math.pow(1 - ease, 1.35);
      const outScale = 1 - ease * 0.042;
      const outY = -ease * 12;
      if (outAlpha > 0.008) {
        this._drawThemeLayer(this.prevThemeId, t, dt, outAlpha, outScale, outY);
      }
      // Incoming world emerges gently forward into place
      const inProgress = Math.max(0, Math.min(1, (p - 0.08) / 0.92));
      const inEase = 1 - Math.pow(1 - inProgress, 2.6);
      const inAlpha = inEase;
      const inScale = 1.045 - inEase * 0.045;
      const inY = (1 - inEase) * 14;
      if (inAlpha > 0.008) {
        this._drawThemeLayer(this.themeId, t, dt, inAlpha, inScale, inY);
      }
      this._drawThemeTransitionVeil(p);
    } else {
      this._drawThemeById(this.themeId, t, dt);
    }
  }

  // =========================================================================
  // THEME A: 寂静星海 — Gentle Breeze Willow (Top-Right) + Sailing Paper Boat
  // =========================================================================
  _drawWillowSea(t, dt) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const windBoost = 1 + this.voiceEnergy * 1.4;

    // Faint orbital horizon arcs at top
    ctx.save();
    ctx.strokeStyle = this._ink(0.14);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(-20, h * 0.21);
    ctx.bezierCurveTo(w * 0.28, h * 0.07, w * 0.72, h * 0.06, w + 20, h * 0.16);
    ctx.stroke();
    ctx.restore();

    // Subtle breathing stars in night mode
    if (this.nightMix > 0.05) {
      for (let i = 0; i < 20; i++) {
        const s = this.stars[i];
        const a = (0.14 + 0.28 * Math.sin(t * s.speed + s.phase)) * this.nightMix;
        ctx.fillStyle = `rgba(255,255,255,${Math.max(0, a)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h * 0.7, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Rare meteor easter egg
    if (!this.meteor.active && t > this.meteor.nextAt) {
      this.meteor = { active: true, x: w * (0.2 + Math.random() * 0.55), y: h * (0.12 + Math.random() * 0.2), p: 0, nextAt: t + 11 + Math.random() * 12 };
    }
    if (this.meteor.active) {
      this.meteor.p += dt * 1.1;
      const p = this.meteor.p;
      if (p >= 1) this.meteor.active = false;
      else {
        const mx = this.meteor.x - p * 120;
        const my = this.meteor.y + p * 52;
        ctx.strokeStyle = this._ink((1 - p) * 0.45);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx + 34, my - 14);
        ctx.stroke();
      }
    }

    // TOP-RIGHT GENTLE BREEZE WILLOW BRANCHES (asymmetric organic breeze)
    ctx.save();
    const gust = (Math.sin(t * 0.65) * 0.6 + Math.sin(t * 1.45) * 0.35 + Math.sin(t * 0.28) * 0.4) * windBoost;
    const anchorX = w + 16;
    const anchorY = -10;
    const fronds = [
      { ox: -18, oy: 20, len: 215, bend: -42, phase: 0.0 },
      { ox: -52, oy: 6, len: 255, bend: -58, phase: 0.7 },
      { ox: -88, oy: 0, len: 195, bend: -36, phase: 1.5 },
      { ox: -124, oy: -4, len: 150, bend: -26, phase: 2.2 }
    ];
    ctx.strokeStyle = this._ink(0.46);
    ctx.lineCap = 'round';
    for (const f of fronds) {
      const sx = anchorX + f.ox;
      const sy = anchorY + f.oy;
      const sway = (gust * 16 + Math.sin(t * 0.9 + f.phase) * 9);
      const ex = sx + f.bend + sway;
      const ey = sy + f.len;
      const cpx = sx + f.bend * 0.45 + sway * 0.38;
      const cpy = sy + f.len * 0.55;

      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(cpx, cpy, ex, ey);
      ctx.stroke();

      // Delicate willow leaves along the weeping branch
      const leafCount = 9;
      for (let k = 1; k <= leafCount; k++) {
        const u = k / (leafCount + 0.5);
        const lx = (1 - u) * (1 - u) * sx + 2 * (1 - u) * u * cpx + u * u * ex;
        const ly = (1 - u) * (1 - u) * sy + 2 * (1 - u) * u * cpy + u * u * ey;
        const dir = k % 2 === 0 ? 1 : -1;
        const leafAng = dir * 0.65 + sway * 0.012;
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(leafAng);
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(dir * 9, 4, dir * 16, 12);
        ctx.quadraticCurveTo(dir * 5, 10, 0, 0);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();

    // BOTTOM CALM SEA + SAILING PAPER BOAT (gently gliding left -> right with wave bobbing & wake!)
    const seaY = h * 0.835;
    ctx.save();
    // Subtle shimmering sea lines
    for (let i = 0; i < 6; i++) {
      const ry = seaY + i * 11;
      const alpha = 0.22 - i * 0.03;
      ctx.strokeStyle = this._ink(alpha);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 28) {
        const wy = ry + Math.sin(x * 0.016 + t * (0.8 + i * 0.12) + i) * (2.2 + this.voiceEnergy * 2.5);
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.stroke();
    }

    // Sailing paper boat slowly cruising across the sea
    const boatLoop = ((t * 14) % (w + 180)) - 90;
    const boatX = boatLoop;
    const bob = Math.sin(t * 1.9 + boatX * 0.02) * (3.2 + this.voiceEnergy * 3.5);
    const tilt = Math.cos(t * 1.6) * (0.06 + this.voiceEnergy * 0.05);
    const boatY = seaY - 4 + bob;

    // Fading trailing wake behind the boat
    for (let k = 1; k <= 5; k++) {
      const wx = boatX - 24 - k * 22;
      const wa = Math.max(0, 0.26 - k * 0.048);
      ctx.strokeStyle = this._ink(wa);
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.moveTo(wx - 12, seaY + 5 + Math.sin(t * 2 + k) * 1.5);
      ctx.lineTo(wx + 8, seaY + 5 + Math.sin(t * 2 + k) * 1.5);
      ctx.stroke();
    }

    // Hand-drawn minimalist origami paper boat
    ctx.translate(boatX, boatY);
    ctx.rotate(tilt);
    ctx.strokeStyle = this._ink(0.72);
    ctx.lineWidth = 1.15;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-26, 0);
    ctx.lineTo(26, 0);
    ctx.lineTo(18, 11);
    ctx.lineTo(-18, 11);
    ctx.closePath();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-17, 0);
    ctx.lineTo(0, -21);
    ctx.lineTo(17, 0);
    ctx.moveTo(0, -21);
    ctx.lineTo(0, 0);
    ctx.stroke();
    ctx.restore();
  }

  // =========================================================================
  // THEME B: 浮岛回声 — Rotating Planet City Ring + Ferris Wheel + Night Lights
  // =========================================================================
  _drawCityRing(t, dt) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;

    // Top-right eclipse geometric collage
    const ex = Math.min(w - 64, w * 0.82);
    const ey = Math.max(126, h * 0.2);
    ctx.save();
    ctx.strokeStyle = this._ink(0.16);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(ex, 0);
    ctx.lineTo(ex, ey + 55);
    ctx.stroke();

    ctx.strokeStyle = this._ink(0.65);
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.arc(ex, ey, 22, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = this._ink(0.78);
    ctx.beginPath();
    ctx.arc(ex - 4, ey, 16, -Math.PI * 0.45, Math.PI * 0.85, false);
    ctx.arc(ex + 3, ey - 2, 14, Math.PI * 0.85, -Math.PI * 0.45, true);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // ROTATING MINIATURE CITY PLANET RING AT BOTTOM (Refined delicate hollow orbit ring — zero occlusion of bottom dock!)
    const ringRadius = Math.max(w * 0.62, 310);
    const ringCX = w * 0.5;
    const ringCY = h + ringRadius - 94;
    const rot = t * 0.045; // smooth endless slow rotation!

    ctx.save();
    ctx.translate(ringCX, ringCY);

    // Draw each architectural element around the upper visible arc of the rotating ring
    for (const item of this.cityItems) {
      const a = item.angle + rot;
      // Normalize angle into [-PI, PI] around top (-PI/2)
      let rel = ((a + Math.PI * 1.5) % (Math.PI * 2));
      if (rel < 0) rel += Math.PI * 2;
      if (rel > Math.PI) rel -= Math.PI * 2;
      // Only render items near the upper visible hemisphere for ultra-high FPS
      if (Math.abs(rel) > 1.35) continue;

      ctx.save();
      ctx.rotate(rel);
      ctx.translate(0, -ringRadius);

      // Compute staggered night-light illumination (0 in day, staggered glow in night!)
      const lightProgress = Math.max(0, Math.min(1, (this.nightMix - item.lightDelay * 0.42) / 0.55));
      const twinkle = 0.8 + 0.2 * Math.sin(t * 2.2 + item.seed) + this.voiceEnergy * 0.22;

      if (item.type === 'tower' || item.type === 'building') {
        const bw = item.width;
        const bh = item.height;
        ctx.fillStyle = this.mode === 'night' ? '#141418' : '#111114';
        ctx.strokeStyle = this._ink(0.45);
        ctx.lineWidth = 0.85;
        ctx.fillRect(-bw / 2, -bh, bw, bh + 4);
        ctx.strokeRect(-bw / 2, -bh, bw, bh);

        // Nighttime glowing building windows! (ZERO lights in day mode)
        if (lightProgress > 0.02) {
          const cols = bw >= 17 ? 3 : 2;
          const rows = Math.floor((bh - 8) / 7);
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const hash = Math.sin(item.seed + r * 3.1 + c * 7.7);
              if (hash < -0.15) continue; // organic lit/unlit mix
              const wx = -bw / 2 + 3.2 + c * ((bw - 6.4) / cols);
              const wy = -bh + 5 + r * 7;
              ctx.fillStyle = `rgba(255, 250, 232, ${Math.min(1, lightProgress * twinkle * 0.88)})`;
              ctx.fillRect(wx, wy, 2.6, 3.4);
            }
          }
        }
      } else if (item.type === 'ferris') {
        // Slowly spinning Ferris Wheel!
        const wheelY = -36;
        const wheelR = 20;
        ctx.strokeStyle = this._ink(0.75);
        ctx.lineWidth = 1.05;
        // Support legs
        ctx.beginPath();
        ctx.moveTo(-10, 2);
        ctx.lineTo(0, wheelY);
        ctx.lineTo(10, 2);
        ctx.stroke();
        // Spinning wheel rim & spokes
        ctx.save();
        ctx.translate(0, wheelY);
        ctx.rotate(t * 0.35);
        ctx.beginPath();
        ctx.arc(0, 0, wheelR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 0.6;
        for (let k = 0; k < 8; k++) {
          const ka = (k / 8) * Math.PI * 2;
          const gx = Math.cos(ka) * wheelR;
          const gy = Math.sin(ka) * wheelR;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(gx, gy);
          ctx.stroke();
          // Cabin dot — lights up softly at night!
          ctx.fillStyle = lightProgress > 0.05
            ? `rgba(255, 248, 224, ${Math.min(1, lightProgress * twinkle)})`
            : this._ink(0.75);
          ctx.beginPath();
          ctx.arc(gx, gy, lightProgress > 0.05 ? 2.1 : 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (item.type === 'factory') {
        // Minimalist factory silhouette + gentle rising smoke puffs
        ctx.fillStyle = this.mode === 'night' ? '#141418' : '#111114';
        ctx.strokeStyle = this._ink(0.45);
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(-11, 2);
        ctx.lineTo(-11, -18);
        ctx.lineTo(-3, -12);
        ctx.lineTo(-3, -18);
        ctx.lineTo(5, -12);
        ctx.lineTo(5, -34); // chimney
        ctx.lineTo(9, -34);
        ctx.lineTo(9, 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Delicate rising smoke wisps from chimney
        for (let p = 0; p < 3; p++) {
          const sp = ((t * 0.32 + p * 0.33 + item.seed) % 1);
          ctx.strokeStyle = this._ink((1 - sp) * 0.24);
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.arc(7 + sp * 10, -37 - sp * 22, 2.2 + sp * 4.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (lightProgress > 0.05) {
          ctx.fillStyle = `rgba(255, 246, 220, ${lightProgress * 0.75})`;
          ctx.fillRect(-8, -9, 3, 3);
          ctx.fillRect(-2, -9, 3, 3);
        }
      } else if (item.type === 'park') {
        // Minimalist park trees & lamppost
        ctx.strokeStyle = this._ink(0.68);
        ctx.lineWidth = 0.95;
        ctx.beginPath();
        ctx.moveTo(-4, 2);
        ctx.lineTo(-4, -14);
        ctx.moveTo(6, 2);
        ctx.lineTo(6, -10);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-4, -18, 5.5, 0, Math.PI * 2);
        ctx.arc(6, -13, 4.2, 0, Math.PI * 2);
        ctx.stroke();
        // Tiny park lamp glowing at night
        if (lightProgress > 0.05) {
          ctx.fillStyle = `rgba(255, 248, 225, ${lightProgress * 0.9})`;
          ctx.beginPath();
          ctx.arc(1, -11, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Small pitched house
        ctx.fillStyle = this.mode === 'night' ? '#141418' : '#111114';
        ctx.strokeStyle = this._ink(0.45);
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(-7, 2);
        ctx.lineTo(-7, -13);
        ctx.lineTo(0, -20);
        ctx.lineTo(7, -13);
        ctx.lineTo(7, 2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (lightProgress > 0.05) {
          ctx.fillStyle = `rgba(255, 248, 224, ${lightProgress * 0.85})`;
          ctx.fillRect(-2, -10, 4, 4);
        }
      }

      ctx.restore();
    }

    // Crisp minimalist hollow planet orbit rim (keeps bottom whisper input 100% readable!)
    ctx.fillStyle = this.mode === 'night' ? 'rgba(240, 240, 236, 0.07)' : 'rgba(12, 12, 14, 0.06)';
    ctx.beginPath();
    ctx.arc(0, 0, ringRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = this._ink(0.55);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, ringRadius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = this._ink(0.18);
    ctx.lineWidth = 0.8;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(0, 0, ringRadius - 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.restore();
  }

  // =========================================================================
  // THEME C: 深夜窗台 — Night Breathing Stars & Rain | Day Train, Plane & Leaves
  // =========================================================================
  _drawWindowScene(t, dt) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const pad = Math.min(20, w * 0.04);
    const sillY = h * 0.86;

    // 1. NIGHT SKY: Breathing stars + crescent moon + thin diagonal rain streaks
    if (this.nightMix > 0.04) {
      for (const s of this.stars) {
        const pulse = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * s.speed * 1.4 + s.phase));
        ctx.fillStyle = `rgba(255,255,255,${pulse * 0.65 * this.nightMix})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r * (0.85 + pulse * 0.35), 0, Math.PI * 2);
        ctx.fill();
      }
      // Subtle moon
      const mx = w * 0.78;
      const my = h * 0.22;
      ctx.fillStyle = `rgba(255,255,255,${0.72 * this.nightMix})`;
      ctx.beginPath();
      ctx.arc(mx, my, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#09090C';
      ctx.beginPath();
      ctx.arc(mx - 5, my - 3, 11.5, 0, Math.PI * 2);
      ctx.fill();

      // Gentle falling night rain streaks
      ctx.strokeStyle = `rgba(255,255,255,${0.14 * this.nightMix})`;
      ctx.lineWidth = 0.7;
      for (let i = 0; i < 16; i++) {
        const rx = ((i * 83.7 - t * 42) % w + w) % w;
        const ry = ((i * 119.3 + t * 230) % (sillY - 60)) + 30;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 5, ry + 26);
        ctx.stroke();
      }
    }

    // 2. DAYTIME EASTER EGGS: Occasional Passing Train, Tiny Distant Airplane with Contrail, Drifting Leaves
    const dayAlpha = 1 - this.nightMix;
    if (dayAlpha > 0.05) {
      // Pale morning sun ring
      ctx.strokeStyle = `rgba(12,12,14,${0.28 * dayAlpha})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(w * 0.78, h * 0.22, 13, 0, Math.PI * 2);
      ctx.stroke();

      // Occasional distant airplane with soft contrail
      if (!this.plane.active && t > this.plane.nextAt) {
        this.plane = { active: true, x: -60, y: 0.2 + Math.random() * 0.16, nextAt: t + 14 + Math.random() * 10 };
      }
      if (this.plane.active) {
        this.plane.x += dt * 36;
        const px = this.plane.x;
        const py = h * this.plane.y - px * 0.04;
        // Thin fading contrail
        const trail = ctx.createLinearGradient(px - 140, py + 5.6, px, py);
        trail.addColorStop(0, 'rgba(12,12,14,0)');
        trail.addColorStop(1, `rgba(12,12,14,${0.26 * dayAlpha})`);
        ctx.strokeStyle = trail;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px - 140, py + 5.6);
        ctx.lineTo(px - 6, py);
        ctx.stroke();
        // Tiny minimalist airplane silhouette
        ctx.fillStyle = `rgba(12,12,14,${0.62 * dayAlpha})`;
        ctx.beginPath();
        ctx.moveTo(px + 6, py);
        ctx.lineTo(px - 4, py - 3.5);
        ctx.lineTo(px - 2, py);
        ctx.lineTo(px - 4, py + 3.5);
        ctx.closePath();
        ctx.fill();
        if (px > w + 160) this.plane.active = false;
      }

      // Occasional quiet elevated train gliding across lower window skyline!
      const railY = sillY - 38;
      ctx.strokeStyle = `rgba(12,12,14,${0.18 * dayAlpha})`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(pad, railY + 8);
      ctx.lineTo(w - pad, railY + 8);
      ctx.stroke();

      if (!this.train.active && t > this.train.nextAt) {
        this.train = { active: true, x: -240, nextAt: t + 11 + Math.random() * 9 };
      }
      if (this.train.active) {
        this.train.x += dt * 74;
        const tx = this.train.x;
        ctx.save();
        ctx.beginPath();
        ctx.rect(pad, railY - 12, w - pad * 2, 24);
        ctx.clip();
        ctx.fillStyle = `rgba(12,12,14,${0.72 * dayAlpha})`;
        for (let c = 0; c < 4; c++) {
          const cx = tx + c * 46;
          ctx.fillRect(cx, railY - 4, 41, 10);
          ctx.fillStyle = `rgba(255,255,255,${0.8 * dayAlpha})`;
          for (let wIdx = 0; wIdx < 4; wIdx++) {
            ctx.fillRect(cx + 5 + wIdx * 8.5, railY - 1.5, 5, 3.5);
          }
          ctx.fillStyle = `rgba(12,12,14,${0.72 * dayAlpha})`;
        }
        ctx.restore();
        if (tx > w + 60) this.train.active = false;
      }

      // Gently drifting falling leaves across the daytime window
      ctx.strokeStyle = `rgba(12,12,14,${0.38 * dayAlpha})`;
      ctx.lineWidth = 0.9;
      for (const lf of this.leaves) {
        lf.y = (lf.y + dt * lf.speed) % 1;
        const lx = ((lf.x * w + Math.sin(t * 0.9 + lf.phase) * 34) + w) % w;
        const ly = lf.y * sillY;
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(Math.sin(t * 1.4 + lf.phase) * 0.9);
        ctx.beginPath();
        ctx.moveTo(-6, 0);
        ctx.quadraticCurveTo(0, -4.5, 6, 0);
        ctx.quadraticCurveTo(0, 4.5, -6, 0);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Sheer gently billowing left curtain
    const breeze = Math.sin(t * 0.7) * 14 + Math.sin(t * 1.5) * 5;
    ctx.save();
    let cGrad = this._curtainGradMap.get(this.mode);
    if (!cGrad) {
      cGrad = ctx.createLinearGradient(0, 0, 90, 0);
      cGrad.addColorStop(0, this._ink(0.11));
      cGrad.addColorStop(1, this._ink(0));
      this._curtainGradMap.set(this.mode, cGrad);
    }
    ctx.fillStyle = cGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(72 + breeze * 0.3, 0);
    ctx.bezierCurveTo(54 + breeze, h * 0.28, 36 - breeze * 0.5, h * 0.58, 52 + breeze * 0.7, sillY);
    ctx.lineTo(0, sillY);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = this._ink(0.18);
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(64 + breeze * 0.3, 0);
    ctx.bezierCurveTo(46 + breeze, h * 0.28, 28 - breeze * 0.5, h * 0.58, 44 + breeze * 0.7, sillY);
    ctx.stroke();
    ctx.restore();

    // 4. Minimalist architectural window frame & sill
    ctx.strokeStyle = this._ink(0.2);
    ctx.lineWidth = 0.9;
    ctx.strokeRect(pad, pad, w - pad * 2, sillY - pad);
    ctx.beginPath();
    ctx.moveTo(0, sillY);
    ctx.lineTo(w, sillY);
    ctx.stroke();
  }

  // =========================================================================
  // THEME D: 梵高星海夜 — Ultra-Clean Minimalist Line-Art Van Gogh Starry Sea Night
  // Pure uncluttered center stage for avatars & voice ripples; crisp continuous
  // Van Gogh wind-spiral ribbon & luminous crescent moon in the upper sky,
  // organic flame cypress on lower-left, serene village spire & starry sea horizon.
  // =========================================================================
  _drawVortex(t, dt) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const isNight = this.mode === 'night';
    const breath = 1 + this.voiceEnergy * 0.9;

    const lineInk = (a) => this._ink(a);
    const accentGold = (a) => (isNight
      ? `rgba(255, 240, 198, ${a})`
      : `rgba(24, 24, 28, ${a})`);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. UPPER SKY SILKY VAN GOGH FLOWING WIND RIBBON (strictly y = 4%..24%, zero center clutter!)
    const ribbonCount = 5;
    for (let i = 0; i < ribbonCount; i++) {
      const offset = (i - 2) * 11;
      const alpha = (isNight ? 0.22 : 0.20) - Math.abs(i - 2) * 0.045;
      ctx.strokeStyle = lineInk(Math.max(0.06, alpha));
      ctx.lineWidth = i === 2 ? 1.2 : 0.85;
      ctx.beginPath();
      const steps = 64;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = -18 + u * (w + 36);
        const drift = Math.sin(u * Math.PI * 2.4 - t * 0.42 * breath + i * 0.22) * (15 + this.voiceEnergy * 6);
        const swell = Math.cos(u * Math.PI * 4.2 + t * 0.26) * 5;
        const baseY = h * (0.145 + (u - 0.5) * 0.04) + offset + drift + swell;
        if (s === 0) ctx.moveTo(x, baseY);
        else ctx.lineTo(x, baseY);
      }
      ctx.stroke();
    }

    // One single crisp, sculptural Van Gogh logarithmic spiral curl tucked gracefully in upper sky
    const spX = w * 0.48;
    const spY = h * 0.145 + Math.sin(t * 0.55) * 3;
    const spMaxR = Math.min(46, w * 0.11);
    ctx.strokeStyle = lineInk(isNight ? 0.34 : 0.32);
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    const spiralPts = 72;
    for (let k = 0; k <= spiralPts; k++) {
      const p = k / spiralPts;
      const ang = p * Math.PI * 4.4 - t * 0.35;
      const r = p * spMaxR;
      const px = spX + Math.cos(ang) * r * 1.25;
      const py = spY + Math.sin(ang) * r * 0.72;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 2. ICONIC LUMINOUS CRESCENT MOON (Upper-Left, cleanly balanced opposite top-right toolbar!)
    const moonX = Math.max(58, w * 0.17);
    const moonY = Math.max(76, h * 0.125);
    const moonR = Math.min(18, Math.max(13, w * 0.028));
    const moonBreath = 0.88 + 0.12 * Math.sin(t * 1.2);

    // Whisper-soft clean moonlight halo (no muddy fog!)
    if (isNight) {
      const halo = ctx.createRadialGradient(moonX, moonY, moonR * 0.4, moonX, moonY, moonR * 2.8);
      halo.addColorStop(0, `rgba(255, 244, 214, ${(0.22 * moonBreath).toFixed(3)})`);
      halo.addColorStop(1, 'rgba(255, 244, 214, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(moonX, moonY, moonR * 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Two ultra-fine crisp orbiting arcs around the moon (Van Gogh halo distilled to pure line-art)
    for (let rIdx = 1; rIdx <= 2; rIdx++) {
      const rr = moonR * (1.28 + rIdx * 0.55);
      const rot = t * (0.22 / rIdx) * (rIdx === 1 ? 1 : -1);
      ctx.strokeStyle = accentGold(isNight ? (0.34 - rIdx * 0.1) : (0.28 - rIdx * 0.08));
      ctx.lineWidth = rIdx === 1 ? 1.0 : 0.75;
      for (let a = 0; a < 3; a++) {
        const a0 = rot + (a / 3) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(moonX, moonY, rr, a0, a0 + 1.15);
        ctx.stroke();
      }
    }

    // Crisp luminous crescent moon
    ctx.fillStyle = accentGold(isNight ? 0.94 : 0.82);
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR * 0.72, 0.38, Math.PI * 1.65, false);
    ctx.arc(moonX - moonR * 0.25, moonY - moonR * 0.06, moonR * 0.54, Math.PI * 1.54, 0.48, true);
    ctx.closePath();
    ctx.fill();

    // 3. A FEW CRISP PINPOINT STARS IN THE UPPER SKY ONLY (center remains 100% clean!)
    for (const st of this.starryTopStars) {
      const sx = st.x * w;
      const sy = st.y * h;
      const tw = 0.45 + 0.55 * Math.sin(t * 1.5 + st.phase);
      ctx.fillStyle = accentGold((isNight ? 0.78 : 0.52) * tw);
      if (st.diamond) {
        const rr = st.r * (1.6 + tw * 0.5);
        ctx.beginPath();
        ctx.moveTo(sx, sy - rr);
        ctx.quadraticCurveTo(sx, sy, sx + rr, sy);
        ctx.quadraticCurveTo(sx, sy, sx, sy + rr);
        ctx.quadraticCurveTo(sx, sy, sx - rr, sy);
        ctx.quadraticCurveTo(sx, sy, sx, sy - rr);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, st.r * 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. BOTTOM HORIZON: SERENE ROLLING HILLS + MINIMALIST VILLAGE SPIRE + STAR-SEA RIPPLES
    const hillY = h * 0.845;
    for (let layer = 0; layer < 2; layer++) {
      const ly = hillY + layer * 14;
      ctx.strokeStyle = lineInk(layer === 0 ? 0.22 : 0.14);
      ctx.lineWidth = layer === 0 ? 1.0 : 0.8;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 22) {
        const nx = x / w;
        const ridge = Math.sin(nx * Math.PI * 2.1 + layer * 1.6) * 14
                    + Math.cos(nx * Math.PI * 4.2 + layer) * 5;
        if (x === 0) ctx.moveTo(x, ly - ridge);
        else ctx.lineTo(x, ly - ridge);
      }
      ctx.stroke();
    }

    // Minimalist sleeping village & church spire tucked quietly along lower ridge
    for (const v of this.starryVillage) {
      const vx = v.x * w;
      const ridge = Math.sin(v.x * Math.PI * 2.1 + 1.6) * 11;
      const vy = hillY + 12 - ridge;

      ctx.strokeStyle = lineInk(isNight ? 0.34 : 0.44);
      ctx.lineWidth = 0.9;
      if (v.spire) {
        ctx.beginPath();
        ctx.moveTo(vx - v.w * 0.48, vy + 3);
        ctx.lineTo(vx - v.w * 0.48, vy - v.h);
        ctx.lineTo(vx - 3, vy - v.h - 4);
        ctx.lineTo(vx, vy - v.h - 38);
        ctx.lineTo(vx + 3, vy - v.h - 4);
        ctx.lineTo(vx + v.w * 0.48, vy - v.h);
        ctx.lineTo(vx + v.w * 0.48, vy + 3);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(vx - v.w * 0.5, vy + 3);
        ctx.lineTo(vx - v.w * 0.5, vy - v.h + 4);
        ctx.lineTo(vx, vy - v.h - 4);
        ctx.lineTo(vx + v.w * 0.5, vy - v.h + 4);
        ctx.lineTo(vx + v.w * 0.5, vy + 3);
        ctx.stroke();
      }

      if (this.nightMix > 0.08) {
        const wa = this.nightMix * v.lit * (0.72 + 0.28 * Math.sin(t * 1.8 + v.x * 17));
        ctx.fillStyle = `rgba(255, 240, 198, ${wa.toFixed(3)})`;
        ctx.fillRect(vx - 3.5, vy - v.h + 6, 2.5, 3.2);
        if (!v.spire) ctx.fillRect(vx + 1.5, vy - v.h + 6, 2.5, 3.2);
      }
    }

    // 5. GRACEFUL ORGANIC FLAME-CURVED CYPRESS (Compact, poetic, tucked at bottom-left edge)
    const cx0 = Math.max(20, w * 0.08);
    const cyBase = h + 6;
    const cyH = Math.min(230, h * 0.31);
    const sway = Math.sin(t * 0.72) * (5 + this.voiceEnergy * 4);

    ctx.strokeStyle = lineInk(isNight ? 0.36 : 0.48);
    ctx.lineWidth = 1.05;
    for (let k = -1; k <= 1; k++) {
      const ox = k * 8;
      const topH = cyH * (1 - Math.abs(k) * 0.16);
      ctx.beginPath();
      ctx.moveTo(cx0 + ox - 4, cyBase);
      ctx.bezierCurveTo(
        cx0 + ox - 18, cyBase - topH * 0.34,
        cx0 + ox + 14 + sway * 0.4, cyBase - topH * 0.68,
        cx0 + ox * 0.35 + sway, cyBase - topH
      );
      ctx.stroke();
    }

    // 6. DELICATE STAR-SEA SHIMMER LINES AT VERY BOTTOM
    for (let r = 0; r < 3; r++) {
      const ry = h * 0.925 + r * 11;
      ctx.strokeStyle = lineInk((0.18 - r * 0.04));
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 26) {
        const yOff = Math.sin(x * 0.018 + t * (0.85 + r * 0.15) + r) * (2 + this.voiceEnergy * 2);
        if (x === 0) ctx.moveTo(x, ry + yOff);
        else ctx.lineTo(x, ry + yOff);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  // =========================================================================
  // THEME E: 记忆之梦 — Soft Dissolving & Reforming Dream Structures + Anchor Light
  // Strictly gentle pencil-dust fade, zero horror flicker.
  // =========================================================================
  _drawDream(t, dt) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;

    // Permanent warm-calm anchor light in upper center (prevents any uncanny/horror feeling)
    const ax = w * 0.5;
    const ay = h * 0.28;
    const ar = 95 + Math.sin(t * 0.8) * 10;
    const anchor = ctx.createRadialGradient(ax, ay, 2, ax, ay, ar);
    anchor.addColorStop(0, this._ink(0.18));
    anchor.addColorStop(0.5, this._ink(0.05));
    anchor.addColorStop(1, this._ink(0));
    ctx.fillStyle = anchor;
    ctx.beginPath();
    ctx.arc(ax, ay, ar, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = this._ink(0.32);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(ax, ay, 14, 0, Math.PI * 2);
    ctx.stroke();

    // Gently fading, breaking & reforming weightless dream architecture
    for (const p of this.dreamPieces) {
      const cycle = ((t + p.phase) % p.period) / p.period; // 0..1
      // Bell-curve soft appearance & fog dissolution
      const alpha = Math.sin(cycle * Math.PI);
      const driftY = (cycle - 0.5) * -28;
      const dissolve = cycle > 0.65 ? (cycle - 0.65) / 0.35 : 0; // soft pencil-dust gap at end
      const px = p.x * w;
      const py = p.y * h + driftY;

      ctx.save();
      ctx.translate(px, py);
      ctx.scale(p.scale, p.scale);
      ctx.strokeStyle = this._ink(alpha * 0.34);
      ctx.lineWidth = 1;
      if (dissolve > 0) ctx.setLineDash([Math.max(2, 12 * (1 - dissolve)), 4 + dissolve * 14]);

      if (p.kind === 'arch') {
        ctx.beginPath();
        ctx.moveTo(-18, 28);
        ctx.lineTo(-18, -4);
        ctx.arc(0, -4, 18, Math.PI, 0);
        ctx.lineTo(18, 28);
        ctx.stroke();
      } else if (p.kind === 'stairs') {
        ctx.beginPath();
        for (let s = 0; s < 5; s++) {
          ctx.moveTo(-20 + s * 9, 20 - s * 8);
          ctx.lineTo(-11 + s * 9, 20 - s * 8);
          ctx.lineTo(-11 + s * 9, 12 - s * 8);
        }
        ctx.stroke();
      } else if (p.kind === 'tower') {
        ctx.strokeRect(-12, -26, 24, 52);
        ctx.beginPath();
        ctx.moveTo(-12, -26);
        ctx.lineTo(0, -40);
        ctx.lineTo(12, -26);
        ctx.stroke();
      } else if (p.kind === 'window') {
        ctx.strokeRect(-15, -20, 30, 40);
        ctx.beginPath();
        ctx.moveTo(0, -20);
        ctx.lineTo(0, 20);
        ctx.moveTo(-15, 0);
        ctx.lineTo(15, 0);
        ctx.stroke();
      } else if (p.kind === 'tree') {
        ctx.beginPath();
        ctx.moveTo(0, 22);
        ctx.lineTo(0, -8);
        ctx.arc(0, -18, 13, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Floating solitary chair
        ctx.beginPath();
        ctx.moveTo(-10, -20);
        ctx.lineTo(-10, 14);
        ctx.moveTo(-10, 0);
        ctx.lineTo(10, 0);
        ctx.lineTo(10, 14);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}

  // ---------------- 活体主题画布层（Canvas 实时绘制，零外部图片/视频资源） ----------------

  const THEME_CSS = `
    .hub-canvas {
      position: fixed; inset: 0; width: 100vw; height: 100vh;
      z-index: 10; pointer-events: none; opacity: 0; transition: opacity .6s;
    }
    :root[data-theme="light"] .hub-canvas { mix-blend-mode: multiply; }
    :root[data-theme="dark"] .hub-canvas { mix-blend-mode: screen; }
    @media (prefers-reduced-motion: reduce) { .hub-canvas { transition: none; } }
  `;
  const style2 = document.createElement('style');
  style2.textContent = THEME_CSS;
  document.documentElement.appendChild(style2);

  const canvas = document.createElement('canvas');
  canvas.className = 'hub-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.documentElement.appendChild(canvas);

  const renderer = new LivingThemeRenderer(canvas);
  renderer.setMode(document.documentElement.dataset.theme === 'dark' ? 'night' : 'day');

  const THEME_LIST = [
    { id: 'off', name: '关闭背景' },
    { id: 'willow', name: '大海' },
    { id: 'cityring', name: '微城' },
    { id: 'window', name: '星穹' },
    { id: 'vortex', name: '梵高' },
    { id: 'dream', name: '重构' },
  ];
  const THEME_AMBIENCE = { willow: 'rain', window: 'rain', cityring: 'vinyl', vortex: 'vocal', dream: 'vocal' };

  let curTheme = localStorage.getItem('hub_living_theme') || 'cityring';
  if (curTheme !== 'off' && !THEME_LIST.some(t => t.id === curTheme)) curTheme = 'cityring';
  let intensity = Math.min(0.6, Math.max(0.05, Number(localStorage.getItem('hub_living_opacity') || 0.57)));
  let pausedByOverlay = false;
  let previewBoost = false;

  function effectiveCanvasOpacity() {
    return previewBoost ? Math.max(0.76, intensity) : intensity;
  }

  function drawStatic() {
    renderer.draw(performance.now() / 1000, 0);
  }

  function startCanvas() {
    if (pausedByOverlay) {
      renderer.stop();
      return;
    }
    if (reducedMotion.matches) {
      renderer.stop();
      drawStatic();
    } else if (!document.hidden) {
      renderer.start();
    }
  }

  function applyTheme(id, animate, allowAmbience = true) {
    curTheme = id;
    localStorage.setItem('hub_living_theme', id);
    if (id === 'off') {
      renderer.stop();
      canvas.style.opacity = '0';
    } else {
      renderer.setMode(document.documentElement.dataset.theme === 'dark' ? 'night' : 'day');
      renderer.prewarmTheme(id, renderer.mode);
      renderer.setTheme(id, animate !== false && !reducedMotion.matches);
      canvas.style.opacity = String(effectiveCanvasOpacity());
      startCanvas();
      const want = THEME_AMBIENCE[id];
      if (allowAmbience && want && Amb.mode === 'off') applyAmbienceChoice(want);
    }
    renderer.prewarmAllThemes(id !== 'off' ? id : 'cityring');
    refreshUI();
  }

  function setIntensity(value) {
    const next = Number(value);
    if (!Number.isFinite(next)) return intensity;
    intensity = Math.round(Math.min(0.6, Math.max(0.05, next)) * 100) / 100;
    localStorage.setItem('hub_living_opacity', String(intensity));
    if (curTheme !== 'off') {
      canvas.style.opacity = String(effectiveCanvasOpacity());
      if (reducedMotion.matches) drawStatic();
    }
    return intensity;
  }

  window.__agyAmbience = {
    getThemes: () => THEME_LIST.map((theme) => ({ ...theme })),
    getTheme: () => curTheme,
    setTheme: (id, opts) => {
      const allowAmb = opts && opts.allowAmbience === false ? false : true;
      const animate = opts && opts.animate === false ? false : true;
      if (THEME_LIST.some((theme) => theme.id === id)) applyTheme(id, animate, allowAmb);
    },
    getAmbience: () => Amb.mode,
    getAmbienceOptions: () => Object.entries(MODES).map(([id, name]) => ({ id, name, icon: ICONS[id] || '' })),
    setAmbience: (mode) => applyAmbienceChoice(mode),
    setPreviewBoost: (on) => {
      previewBoost = Boolean(on);
      if (curTheme !== 'off') canvas.style.opacity = String(effectiveCanvasOpacity());
    },
    adjustIntensity: (delta) => setIntensity(intensity + Number(delta || 0)),
    setPaused: (paused) => {
      pausedByOverlay = Boolean(paused);
      if (pausedByOverlay) renderer.stop();
      else if (curTheme !== 'off' && !document.hidden) startCanvas();
    },
    flipTheme,
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) renderer.stop();
    else if (curTheme !== 'off' && !pausedByOverlay) startCanvas();
  });

  document.addEventListener('hub:mode', () => {
    renderer.setMode(document.documentElement.dataset.theme === 'dark' ? 'night' : 'day');
    if (curTheme !== 'off' && reducedMotion.matches) drawStatic();
  });

  reducedMotion.addEventListener('change', () => {
    if (curTheme !== 'off') startCanvas();
  });
  window.addEventListener('resize', () => {
    if (curTheme !== 'off' && reducedMotion.matches) drawStatic();
  });

  const MODES = { rain: '雨声', vinyl: '黑胶', vocal: '吟唱', off: '关闭' };
  const ICONS = {
    music: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
    rain: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 14.5H17.5A3.5 3.5 0 0 0 17.8 7.52 5 5 0 0 0 8.1 6.4 3.8 3.8 0 0 0 6.5 14.5Z"/><path d="m8.5 17.5-1 2.5m5-2.5-1 2.5m5-2.5-1 2.5"/></svg>',
    vinyl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11.5" cy="12.5" r="8"/><circle cx="11.5" cy="12.5" r="2.2"/><path d="M7.5 12.5a4 4 0 0 1 4-4M19.5 5.5v7l-2.6 2.2"/></svg>',
    vocal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.8"/><ellipse cx="12" cy="12" rx="10.2" ry="3.3" transform="rotate(-24 12 12)"/><circle cx="18.8" cy="5.8" r=".9" fill="currentColor" stroke="none"/></svg>',
    off: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5zM21.5 9.5 16 15m0-5.5 5.5 5.5"/></svg>',
  };

  const existingCapsule = document.querySelector('.topbar .topbar-right-capsule');
  if (!existingCapsule) return;

  const anchor = document.createElement('div');
  anchor.className = 'topbar-right-anchor';
  existingCapsule.before(anchor);
  anchor.appendChild(existingCapsule);

  const ambBtn = document.createElement('button');
  ambBtn.type = 'button';
  ambBtn.className = 'topbar-right-btn topbar-amb-btn';
  ambBtn.id = 'hubAmbBtn';
  ambBtn.title = '轻点开关 · 长按选择环境音';
  ambBtn.setAttribute('aria-label', '轻点开关环境音，长按选择');
  ambBtn.setAttribute('aria-expanded', 'false');
  ambBtn.setAttribute('aria-controls', 'hubAmbRadial');

  existingCapsule.prepend(ambBtn);

  const radial = document.createElement('div');
  radial.className = 'hub-amb-radial';
  radial.id = 'hubAmbRadial';
  radial.setAttribute('role', 'menu');
  radial.setAttribute('aria-label', '选择环境音');
  radial.setAttribute('aria-hidden', 'true');
  radial.innerHTML = `
    <button type="button" class="hub-amb-option" data-m="rain" role="menuitemradio" title="雨声" aria-label="雨声" style="--tx:-50px;--ty:48px;--delay:0ms">${ICONS.rain}</button>
    <button type="button" class="hub-amb-option" data-m="vinyl" role="menuitemradio" title="黑胶" aria-label="黑胶" style="--tx:-20px;--ty:76px;--delay:26ms">${ICONS.vinyl}</button>
    <button type="button" class="hub-amb-option" data-m="vocal" role="menuitemradio" title="吟唱" aria-label="吟唱" style="--tx:20px;--ty:76px;--delay:52ms">${ICONS.vocal}</button>
    <button type="button" class="hub-amb-option" data-m="off" role="menuitemradio" title="关闭环境音" aria-label="关闭环境音" style="--tx:50px;--ty:48px;--delay:78ms">${ICONS.off}</button>
  `;
  anchor.appendChild(radial);

  const radialItems = [...radial.querySelectorAll('.hub-amb-option')];
  let lastActiveMode = localStorage.getItem('hub_amb_last') || (Amb.mode !== 'off' ? Amb.mode : 'rain');
  let audioHold = null;
  radial.inert = true;
  radialItems.forEach((button) => { button.tabIndex = -1; });
  ambBtn.innerHTML = ICONS.music;

  function syncRadialAnchor() {
    const aRect = anchor.getBoundingClientRect();
    const bRect = ambBtn.getBoundingClientRect();
    const rawLeft = bRect.left - aRect.left + bRect.width / 2;
    const rawTop = bRect.top - aRect.top + bRect.height / 2;
    const maxViewportLeft = window.innerWidth - aRect.left - 72;
    const minViewportLeft = 72 - aRect.left;
    const clampedLeft = Math.max(minViewportLeft, Math.min(rawLeft, maxViewportLeft));
    radial.style.left = `${clampedLeft}px`;
    radial.style.top = `${rawTop}px`;
  }

  function refreshUI() {
    ambBtn.classList.toggle('on', Amb.mode !== 'off');
    ambBtn.setAttribute('aria-label', `环境音：${MODES[Amb.mode] || '关闭'}，轻点开关，长按选择`);
    radialItems.forEach((button) => {
      const on = button.dataset.m === Amb.mode;
      button.classList.toggle('on', on);
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function applyAmbienceChoice(mode) {
    if (!MODES[mode]) return;
    if (mode !== 'off') {
      lastActiveMode = mode;
      localStorage.setItem('hub_amb_last', mode);
    }
    Amb.setMode(mode);
    refreshUI();
  }

  function clearSlideHighlight() {
    radialItems.forEach((button) => button.classList.remove('sliding-hover'));
  }

  function openMenu(moveFocus = false) {
    syncRadialAnchor();
    clearSlideHighlight();
    radial.inert = false;
    radial.classList.add('open');
    radial.setAttribute('aria-hidden', 'false');
    ambBtn.setAttribute('aria-expanded', 'true');
    refreshUI();
    if (moveFocus) (radialItems.find((button) => button.classList.contains('on')) || radialItems[0]).focus();
  }

  function closeMenu(moveFocus = false) {
    clearSlideHighlight();
    radial.classList.remove('open');
    radial.inert = true;
    radial.setAttribute('aria-hidden', 'true');
    ambBtn.setAttribute('aria-expanded', 'false');
    if (moveFocus) ambBtn.focus({ preventScroll: true });
  }

  function hitAmbienceItem(clientX, clientY) {
    const origin = radial.getBoundingClientRect();
    const originX = origin.left + origin.width / 2;
    const originY = origin.top + origin.height / 2;
    let closest = null;
    let bestDist = 34;
    for (const button of radialItems) {
      const tx = Number.parseFloat(button.style.getPropertyValue('--tx')) || 0;
      const ty = Number.parseFloat(button.style.getPropertyValue('--ty')) || 0;
      const distance = Math.hypot(clientX - (originX + tx), clientY - (originY + ty));
      if (distance < bestDist) {
        bestDist = distance;
        closest = button;
      }
    }
    return closest;
  }

  document.addEventListener('hub:mode', refreshUI);

  radialItems.forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      applyAmbienceChoice(button.dataset.m);
      closeMenu(true);
    });
  });

  document.addEventListener('pointerdown', (event) => {
    if (!anchor.contains(event.target)) closeMenu();
  });
  anchor.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && radial.classList.contains('open')) {
      event.preventDefault();
      closeMenu(true);
    }
  });
  ambBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      openMenu(true);
    }
  });
  ambBtn.addEventListener('click', (event) => {
    if (event.detail !== 0) return;
    if (radial.classList.contains('open')) closeMenu();
    else applyAmbienceChoice(Amb.mode === 'off' ? lastActiveMode : 'off');
  });
  radial.addEventListener('keydown', (event) => {
    const current = radialItems.indexOf(document.activeElement);
    let next = current;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1 + radialItems.length) % radialItems.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + radialItems.length) % radialItems.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = radialItems.length - 1;
    else return;
    event.preventDefault();
    radialItems[next].focus();
  });

  ambBtn.addEventListener('contextmenu', (event) => event.preventDefault());
  ambBtn.addEventListener('pointerdown', (event) => {
    if ((event.button && event.button !== 0) || audioHold) return;
    event.preventDefault();
    event.stopPropagation();
    ambBtn.classList.add('holding');
    const hold = {
      pointerId: event.pointerId,
      wasOpen: radial.classList.contains('open'),
      openedByHold: false,
      hoveredEl: null,
      timer: null,
    };
    audioHold = hold;
    hold.timer = setTimeout(() => {
      if (audioHold !== hold) return;
      hold.openedByHold = true;
      openMenu();
      if (navigator.vibrate) {
        try { navigator.vibrate(12); } catch { /* ignore */ }
      }
    }, 230);

    const onMove = (moveEvent) => {
      if (audioHold !== hold || moveEvent.pointerId !== hold.pointerId || !hold.openedByHold) return;
      const hit = hitAmbienceItem(moveEvent.clientX, moveEvent.clientY);
      if (hit === hold.hoveredEl) return;
      clearSlideHighlight();
      hold.hoveredEl = hit;
      if (hit) hit.classList.add('sliding-hover');
    };
    const cleanup = () => {
      clearTimeout(hold.timer);
      ambBtn.classList.remove('holding');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (audioHold === hold) audioHold = null;
    };
    const onUp = (upEvent) => {
      if (audioHold !== hold || upEvent.pointerId !== hold.pointerId) return;
      const finalHit = hold.openedByHold ? hitAmbienceItem(upEvent.clientX, upEvent.clientY) : null;
      const openedByHold = hold.openedByHold;
      const wasOpen = hold.wasOpen;
      cleanup();
      if (openedByHold) {
        clearSlideHighlight();
        if (finalHit) {
          applyAmbienceChoice(finalHit.dataset.m);
          closeMenu();
        }
        return;
      }
      if (wasOpen) closeMenu();
      else applyAmbienceChoice(Amb.mode === 'off' ? lastActiveMode : 'off');
    };
    const onCancel = () => {
      cleanup();
      clearSlideHighlight();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });

  document.addEventListener('pointerdown', () => {
    if (Amb.mode !== 'off') Amb.setMode(Amb.mode);
  }, { once: true });

  refreshUI();
  if (curTheme !== 'off') setTimeout(() => applyTheme(curTheme, false, false), 0);
  else renderer.prewarmAllThemes('cityring');
})();
