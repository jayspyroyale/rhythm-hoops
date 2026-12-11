import { analyzeBuffer, LiveBeatTracker } from "./BeatDetector";
import type { BeatEngine } from "./BeatEngine";

export type MusicMode = "synth" | "upload" | "youtube";
export type Sfx =
  | "bounce" | "swish" | "rim" | "board" | "whoosh" | "laser" | "perfect" | "good" | "miss"
  | "steal" | "block" | "shockwave" | "overdrive" | "cheer" | "buzzer" | "dunk" | "ankle";

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export interface UploadResult {
  bpm: number;
  confidence: number;
  duration: number;
  name: string;
}

/**
 * Owns the AudioContext, the built-in synth track, uploaded-file playback, the YouTube clock,
 * SFX, and the analysers that drive the court equalizer + live beat tracking.
 */
export class AudioEngine {
  ctx!: AudioContext;
  mode: MusicMode = "synth";
  label = "Built-in groove";
  /** 32 smoothed spectrum bands, 0..1 (drives the LED equalizer) */
  bands = new Float32Array(32);
  bass = 0;
  /** live (analyser-based) tempo estimate, uploads only */
  liveBpm = 0;
  liveConfidence = 0;

  private musicBus!: GainNode;
  private sfxBus!: GainNode;
  private master!: GainNode;
  private eq!: AnalyserNode;
  private det!: AnalyserNode;
  private eqData!: Uint8Array<ArrayBuffer>;
  private detData!: Float32Array<ArrayBuffer>;
  private noise!: AudioBuffer;
  private live = new LiveBeatTracker();
  private ready = false;

  // synth
  private synthTimer: number | null = null;
  private nextStep = 0;
  private step = 0;
  private synthStart = 0;
  private synthBpm = 112;

  // upload
  private src: AudioBufferSourceNode | null = null;
  private bufStart = 0;
  private bufDur = 1;

  // youtube clock: pos = ytAnchor + (ctxNow - ctxAnchor)
  private ytAnchor = 0;
  private ctxAnchor = 0;
  private ytPoll: number | null = null;

  private beat: BeatEngine | null = null;

  async init() {
    if (this.ready) {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AC({ latencyHint: "interactive" });
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(this.ctx.destination);
    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.value = 0.7;
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = 0.8;
    this.musicBus.connect(this.master);
    this.sfxBus.connect(this.master);
    this.eq = this.ctx.createAnalyser();
    this.eq.fftSize = 1024;
    this.eq.smoothingTimeConstant = 0.7;
    this.det = this.ctx.createAnalyser();
    this.det.fftSize = 1024;
    this.det.smoothingTimeConstant = 0;
    this.musicBus.connect(this.eq);
    this.musicBus.connect(this.det);
    this.eqData = new Uint8Array(new ArrayBuffer(this.eq.frequencyBinCount));
    this.detData = new Float32Array(new ArrayBuffer(this.det.frequencyBinCount * 4));
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;
    this.ready = true;
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  get hasMusic() {
    return this.synthTimer !== null || this.src !== null || this.ytPoll !== null;
  }

  now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  get sysLatency() {
    if (!this.ctx) return 0;
    return (this.ctx.baseLatency || 0) + ((this.ctx as unknown as { outputLatency?: number }).outputLatency || 0);
  }

  attach(beat: BeatEngine) {
    this.beat = beat;
    beat.bind(() => this.now(), () => this.trackPos());
    beat.sysLatency = this.sysLatency;
  }

  setMusicVolume(v: number) {
    if (this.musicBus) this.musicBus.gain.value = v;
  }

  setSfxVolume(v: number) {
    if (this.sfxBus) this.sfxBus.gain.value = v;
  }

  /** current position (seconds) on the active music source's timeline */
  trackPos(): number {
    if (!this.ready) return 0;
    const t = this.ctx.currentTime;
    switch (this.mode) {
      case "synth":
        return t - this.synthStart;
      case "upload":
        return (t - this.bufStart) % this.bufDur;
      case "youtube":
        return this.ytAnchor + (t - this.ctxAnchor);
    }
  }

  // ------------------------------------------------------------------ transport
  stopMusic() {
    if (this.synthTimer !== null) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    if (this.src) {
      try {
        this.src.stop();
      } catch {
        /* already stopped */
      }
      this.src.disconnect();
      this.src = null;
    }
    if (this.ytPoll !== null) {
      clearInterval(this.ytPoll);
      this.ytPoll = null;
    }
  }

  pause() {
    if (this.ready) void this.ctx.suspend();
  }

  resume() {
    if (this.ready) void this.ctx.resume();
  }

  startSynth(bpm = 112) {
    this.stopMusic();
    this.mode = "synth";
    this.label = `Built-in groove · ${bpm} BPM`;
    this.synthBpm = bpm;
    this.synthStart = this.ctx.currentTime + 0.15;
    this.nextStep = this.synthStart;
    this.step = 0;
    this.live.reset();
    this.liveBpm = 0;
    this.synthTimer = window.setInterval(() => this.scheduleSynth(), 25);
    if (this.beat) {
      this.beat.setBpm(bpm);
      this.beat.phase = 0;
      this.beat.confidence = 1;
    }
  }

  /** Decode + analyse + loop a local .mp3/.wav. Beat grid is derived from the audio itself. */
  async loadFile(file: File): Promise<UploadResult> {
    await this.init();
    const data = await file.arrayBuffer();
    const buf = await this.ctx.decodeAudioData(data);
    const est = analyzeBuffer(buf);
    this.stopMusic();
    this.mode = "upload";
    this.label = file.name;
    this.bufDur = buf.duration;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.musicBus);
    this.bufStart = this.ctx.currentTime + 0.12;
    src.start(this.bufStart);
    this.src = src;
    this.live.reset();
    this.liveBpm = 0;
    if (this.beat) {
      if (est) {
        this.beat.setBpm(est.bpm);
        this.beat.phase = est.phase;
        this.beat.confidence = est.confidence;
      } else {
        this.beat.confidence = 0;
      }
    }
    return { bpm: est?.bpm ?? this.beat?.bpm ?? 120, confidence: est?.confidence ?? 0, duration: buf.duration, name: file.name };
  }

  /** YouTube: the player is the clock (polled), the user supplies BPM / taps the phase. */
  startYouTube(getTime: () => number, isPlaying: () => boolean, bpm: number) {
    this.stopMusic();
    this.mode = "youtube";
    this.label = "YouTube";
    this.ytAnchor = getTime() || 0;
    this.ctxAnchor = this.ctx.currentTime;
    this.live.reset();
    this.liveBpm = 0;
    if (this.beat) {
      this.beat.setBpm(bpm);
      this.beat.confidence = 0.5;
    }
    this.ytPoll = window.setInterval(() => {
      if (!isPlaying()) return;
      const t = getTime();
      const expect = this.trackPos();
      if (Number.isFinite(t) && Math.abs(t - expect) > 0.12) {
        // seek / buffering / drift: re-anchor, keeping the beat grid glued to the *song*
        this.ytAnchor = t;
        this.ctxAnchor = this.ctx.currentTime;
      }
    }, 250);
  }

  // ------------------------------------------------------------------ analysis (call once per frame)
  update() {
    if (!this.ready) return;
    this.eq.getByteFrequencyData(this.eqData);
    // log-spaced 32 bands from ~60Hz to ~12kHz
    const binHz = this.ctx.sampleRate / this.eq.fftSize;
    for (let b = 0; b < 32; b++) {
      const f0 = 55 * Math.pow(12000 / 55, b / 32);
      const f1 = 55 * Math.pow(12000 / 55, (b + 1) / 32);
      const i0 = Math.max(1, Math.floor(f0 / binHz));
      const i1 = Math.max(i0 + 1, Math.ceil(f1 / binHz));
      let s = 0;
      for (let i = i0; i < i1; i++) s += this.eqData[i];
      const v = s / (i1 - i0) / 255;
      this.bands[b] += (v - this.bands[b]) * (v > this.bands[b] ? 0.6 : 0.2);
    }
    this.bass = (this.bands[0] + this.bands[1] + this.bands[2] + this.bands[3]) / 4;

    if (this.mode === "upload") {
      this.det.getFloatFrequencyData(this.detData);
      const tp = this.trackPos();
      this.live.push(this.detData, this.ctx.currentTime);
      const est = this.live.estimate(this.ctx.currentTime);
      if (est) {
        this.liveBpm = est.bpm;
        this.liveConfidence = est.confidence;
      }
      const b = this.beat;
      if (b) {
        if (b.confidence < 0.15 && est && est.confidence > 0.2) {
          // offline analysis was unsure: adopt the live estimate (smoothed), phase anchored near "now"
          b.setBpm(b.bpm + (est.bpm - b.bpm) * 0.35);
          const spb = b.spb;
          const trackNow = tp - (this.ctx.currentTime - est.windowStart);
          const ph = trackNow + est.phase;
          b.phase = ph + spb * Math.round((tp - ph) / spb);
          b.confidence = Math.max(b.confidence, est.confidence * 0.7);
        } else if (this.live.bassOnset && b.confidence >= 0.1) {
          // gentle PLL: nudge the grid toward real kick onsets that land near a predicted beat
          const spb = b.spb;
          const e = ((tp - b.phase + spb * 1000) % spb);
          const err = e > spb / 2 ? e - spb : e;
          if (Math.abs(err) < 0.07) b.phase += err * 0.04;
        }
      }
    }
  }

  // ------------------------------------------------------------------ synth track
  private scheduleSynth() {
    const spb = 60 / this.synthBpm;
    const sixteenth = spb / 4;
    while (this.nextStep < this.ctx.currentTime + 0.14) {
      this.playStep(this.step, this.nextStep);
      this.nextStep += sixteenth;
      this.step++;
    }
  }

  private playStep(step: number, t: number) {
    const s16 = step % 16;
    const bar = Math.floor(step / 16) % 4;
    const roots = [45, 41, 48, 43]; // Am F C G
    const chord = [[0, 3, 7, 12], [0, 4, 7, 12], [0, 4, 7, 12], [0, 4, 7, 11]][bar];
    if (s16 % 4 === 0) this.kick(t);
    if (s16 === 4 || s16 === 12) this.snare(t);
    if (s16 % 2 === 0) this.hat(t, s16 % 4 === 2 ? 0.16 : 0.07);
    if ([0, 3, 6, 10, 12].includes(s16)) this.bassNote(mtof(roots[bar]), t, 0.2);
    if (s16 % 2 === 0) {
      const n = chord[(s16 / 2 + bar) % chord.length];
      this.lead(mtof(roots[bar] + 24 + n), t, 0.12);
    }
    if (s16 === 0) for (const n of chord.slice(0, 3)) this.pad(mtof(roots[bar] + 12 + n), t, 60 / this.synthBpm * 4);
  }

  private env(g: GainNode, t: number, peak: number, attack: number, dec: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dec);
  }

  private osc(type: OscillatorType, freq: number, t: number, dur: number, dest: AudioNode = this.musicBus) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.connect(dest);
    o.start(t);
    o.stop(t + dur);
    return o;
  }

  private kick(t: number) {
    const g = this.ctx.createGain();
    g.connect(this.musicBus);
    const o = this.osc("sine", 160, t, 0.4, g);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    this.env(g, t, 1.0, 0.002, 0.3);
  }

  private snare(t: number) {
    const g = this.ctx.createGain();
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = 1900;
    f.Q.value = 0.7;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    n.connect(f);
    f.connect(g);
    g.connect(this.musicBus);
    n.start(t);
    n.stop(t + 0.25);
    this.env(g, t, 0.55, 0.001, 0.18);
    const tg = this.ctx.createGain();
    tg.connect(this.musicBus);
    this.osc("triangle", 190, t, 0.15, tg);
    this.env(tg, t, 0.35, 0.001, 0.1);
  }

  private hat(t: number, vol: number) {
    const g = this.ctx.createGain();
    const f = this.ctx.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = 7500;
    const n = this.ctx.createBufferSource();
    n.buffer = this.noise;
    n.connect(f);
    f.connect(g);
    g.connect(this.musicBus);
    n.start(t);
    n.stop(t + 0.1);
    this.env(g, t, vol, 0.001, vol > 0.1 ? 0.08 : 0.035);
  }

  private bassNote(freq: number, t: number, dur: number) {
    const g = this.ctx.createGain();
    const f = this.ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(160, t + dur);
    f.connect(g);
    g.connect(this.musicBus);
    this.osc("sawtooth", freq, t, dur + 0.05, f);
    this.env(g, t, 0.42, 0.004, dur);
  }

  private lead(freq: number, t: number, vol: number) {
    const g = this.ctx.createGain();
    g.connect(this.musicBus);
    this.osc("square", freq, t, 0.2, g);
    this.env(g, t, vol * 0.5, 0.003, 0.15);
  }

  private pad(freq: number, t: number, dur: number) {
    const g = this.ctx.createGain();
    g.connect(this.musicBus);
    this.osc("triangle", freq, t, dur, g);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.06, t + 0.3);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
  }

  // ------------------------------------------------------------------ sfx
  sfx(name: Sfx, vol = 1) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    const bus = this.sfxBus;
    const tone = (type: OscillatorType, f0: number, f1: number, dur: number, peak: number, delay = 0) => {
      const g = this.ctx.createGain();
      g.connect(bus);
      const o = this.osc(type, f0, t + delay, dur + 0.05, g);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + delay + dur);
      this.env(g, t + delay, peak * vol, 0.003, dur);
    };
    const noise = (freq: number, q: number, dur: number, peak: number, type: BiquadFilterType = "bandpass", sweepTo?: number) => {
      const g = this.ctx.createGain();
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.setValueAtTime(freq, t);
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
      f.Q.value = q;
      const n = this.ctx.createBufferSource();
      n.buffer = this.noise;
      n.connect(f);
      f.connect(g);
      g.connect(bus);
      n.start(t);
      n.stop(t + dur + 0.05);
      this.env(g, t, peak * vol, 0.004, dur);
    };
    switch (name) {
      case "bounce": tone("sine", 120, 60, 0.12, 0.5); break;
      case "swish": noise(2800, 1.2, 0.35, 0.5, "bandpass", 900); break;
      case "rim": tone("triangle", 520, 480, 0.25, 0.45); tone("square", 910, 800, 0.12, 0.12); break;
      case "board": tone("triangle", 220, 180, 0.2, 0.5); break;
      case "whoosh": noise(700, 0.8, 0.22, 0.3, "bandpass", 2400); break;
      case "laser": tone("sawtooth", 2200, 260, 0.2, 0.28); break;
      case "perfect": tone("sine", 880, 880, 0.25, 0.35); tone("sine", 1320, 1320, 0.3, 0.3, 0.06); break;
      case "good": tone("sine", 660, 660, 0.2, 0.28); break;
      case "miss": tone("sawtooth", 110, 80, 0.14, 0.2); break;
      case "steal": tone("square", 300, 700, 0.12, 0.25); break;
      case "block": tone("square", 180, 90, 0.2, 0.45); noise(1500, 0.8, 0.12, 0.3); break;
      case "shockwave": tone("sine", 90, 30, 0.5, 0.8); noise(300, 0.7, 0.4, 0.4, "lowpass"); break;
      case "overdrive": tone("sawtooth", 150, 900, 0.7, 0.3); noise(500, 0.7, 0.7, 0.35, "bandpass", 5000); break;
      case "cheer": noise(1400, 0.6, 1.1, 0.35); break;
      case "buzzer": tone("square", 140, 140, 0.9, 0.5); tone("square", 144, 144, 0.9, 0.5); break;
      case "dunk": tone("sine", 100, 40, 0.3, 0.8); noise(800, 0.6, 0.2, 0.4); break;
      case "ankle": tone("square", 700, 120, 0.22, 0.3); break;
    }
  }

  dispose() {
    this.stopMusic();
    if (this.ready) void this.ctx.close();
    this.ready = false;
  }
}
