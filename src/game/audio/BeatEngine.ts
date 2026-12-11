import { GOOD_WINDOW, PERFECT_WINDOW } from "../constants";
import type { Judgement } from "../types";

/**
 * One beat grid for every music source. The grid lives in *track time*:
 *   beat k happens at  phase + k * (60 / bpm)   seconds of track position.
 * Sources (synth / uploaded file / YouTube / free-running metronome) only have to provide `getPos()`.
 * "Perceived" time subtracts output latency + the user's calibration offset so the ring, the audio and the
 * judgement window all line up with what the player actually hears.
 */
export class BeatEngine {
  bpm = 112;
  phase = 0;
  confidence = 1;
  userOffset = 0; // seconds, positive = beats are heard later than the clock says
  sysLatency = 0;
  windowScale = 1; // Overdrive widens the windows
  private getPos: () => number = () => 0;
  private clock: () => number = () => 0;
  private lastIndex = Number.NaN;
  private taps: number[] = [];
  onBeat: ((index: number) => void) | null = null;

  bind(clock: () => number, getPos: () => number) {
    this.clock = clock;
    this.getPos = getPos;
    this.lastIndex = Number.NaN;
  }

  now() {
    return this.clock();
  }

  get spb() {
    return 60 / this.bpm;
  }

  /** perceived track position at audio-clock time `t` */
  private posAt(t: number) {
    return this.getPos() + (t - this.clock()) - this.sysLatency - this.userOffset;
  }

  /** beat position in beats (fractional) at audio-clock time t (defaults to now) */
  beatPos(t = this.clock()) {
    return (this.posAt(t) - this.phase) / this.spb;
  }

  /** 0..1, 0 == exactly on the beat */
  phase01(t = this.clock()) {
    const b = this.beatPos(t);
    return b - Math.floor(b);
  }

  /** seconds until the next beat */
  untilNext(t = this.clock()) {
    return (1 - this.phase01(t)) * this.spb;
  }

  /** signed seconds from the nearest beat (negative = early) */
  delta(t = this.clock()) {
    const b = this.beatPos(t);
    return (b - Math.round(b)) * this.spb;
  }

  judge(t: number): { judgement: Judgement; delta: number } {
    const d = this.delta(t);
    const ad = Math.abs(d);
    const cap = this.spb * 0.22;
    const perfect = Math.min(PERFECT_WINDOW, cap * 0.5) * this.windowScale;
    const good = Math.min(GOOD_WINDOW, cap) * this.windowScale;
    return { judgement: ad <= perfect ? "perfect" : ad <= good ? "good" : "miss", delta: d };
  }

  update() {
    const idx = Math.floor(this.beatPos());
    if (Number.isNaN(this.lastIndex)) this.lastIndex = idx;
    if (idx !== this.lastIndex) {
      this.lastIndex = idx;
      this.onBeat?.(idx);
    }
  }

  setBpm(bpm: number) {
    this.bpm = Math.max(60, Math.min(200, bpm));
  }

  /** align a beat to "now" as perceived by the player (used by Tap Tempo and the Sync button) */
  syncPhaseToNow(t = this.clock()) {
    // the grid is expressed in perceived track time, so the beat the player just felt is exactly posAt(t)
    this.phase = this.posAt(t);
  }

  tapTempo(t = this.clock()): number {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && t - last > 2) this.taps = [];
    this.taps.push(t);
    if (this.taps.length > 9) this.taps.shift();
    if (this.taps.length >= 2) {
      const iv = (this.taps[this.taps.length - 1] - this.taps[0]) / (this.taps.length - 1);
      if (iv > 0.25 && iv < 1.5) this.setBpm(60 / iv);
    }
    this.syncPhaseToNow(t);
    this.confidence = 1;
    return this.bpm;
  }
}
