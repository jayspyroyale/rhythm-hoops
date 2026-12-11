export interface TempoEstimate {
  bpm: number;
  /** seconds (relative to env index 0) of a beat */
  phase: number;
  confidence: number;
}

/**
 * Estimate tempo + beat phase from an onset-strength envelope sampled at `fs` Hz.
 * 1) detrend + rectify, 2) autocorrelation with harmonic comb scoring and a mild tempo prior,
 * 3) fine search of bpm/phase against a beat comb over the whole signal (keeps long tracks drift-free).
 */
export function estimateTempo(envIn: ArrayLike<number>, fs: number, minBpm = 75, maxBpm = 175): TempoEstimate | null {
  const n = envIn.length;
  if (n < fs * 4) return null;

  // detrend
  const ps = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i] + envIn[i];
  const w = Math.max(2, Math.round(fs * 0.4));
  const env = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w);
    const b = Math.min(n, i + w + 1);
    const mean = (ps[b] - ps[a]) / (b - a);
    const v = envIn[i] - mean;
    env[i] = v > 0 ? v : 0;
    sum += env[i];
  }
  const meanEnv = sum / n;
  if (meanEnv < 1e-6) return null;

  // autocorrelation
  const lagMin = Math.max(2, Math.floor((fs * 60) / maxBpm));
  const lagMax = Math.ceil((fs * 60) / minBpm);
  const maxLag = Math.min(lagMax * 4 + 2, Math.floor(n / 2));
  const ac = new Float64Array(maxLag + 1);
  for (let lag = lagMin; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += env[i] * env[i + lag];
    ac[lag] = s / (n - lag);
  }
  let bestLag = lagMin;
  let bestScore = -1;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const bpm = (60 * fs) / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    let sc = ac[lag];
    if (lag * 2 <= maxLag) sc += 0.5 * ac[lag * 2];
    if (lag * 4 <= maxLag) sc += 0.25 * ac[lag * 4];
    sc *= prior;
    if (sc > bestScore) {
      bestScore = sc;
      bestLag = lag;
    }
  }
  // parabolic refine on the raw autocorrelation
  let lagRef = bestLag;
  if (bestLag > lagMin && bestLag < maxLag) {
    const y0 = ac[bestLag - 1];
    const y1 = ac[bestLag];
    const y2 = ac[bestLag + 1];
    const den = y0 - 2 * y1 + y2;
    if (Math.abs(den) > 1e-12) lagRef = bestLag + (0.5 * (y0 - y2)) / den;
  }
  const bpm0 = (60 * fs) / lagRef;

  // light smoothing for comb search
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) sm[i] = 0.25 * env[Math.max(0, i - 1)] + 0.5 * env[i] + 0.25 * env[Math.min(n - 1, i + 1)];
  const at = (p: number) => {
    const i = Math.floor(p);
    if (i < 0 || i >= n - 1) return 0;
    const f = p - i;
    return sm[i] * (1 - f) + sm[i + 1] * f;
  };

  let best = { bpm: bpm0, off: 0, score: -1 };
  const span = Math.min(3, bpm0 * 0.025);
  for (let b = bpm0 - span; b <= bpm0 + span + 1e-6; b += span / 40) {
    const lagF = (fs * 60) / b;
    for (let off = 0; off < lagF; off += 0.5) {
      let s = 0;
      let cnt = 0;
      for (let p = off; p < n - 1; p += lagF) {
        s += at(p);
        cnt++;
      }
      s /= Math.max(1, cnt);
      if (s > best.score) best = { bpm: b, off, score: s };
    }
  }
  const confidence = Math.max(0, Math.min(1, (best.score / meanEnv - 1) / 3));
  return { bpm: best.bpm, phase: (best.off + 0.5) / fs, confidence };
}

/** Onset envelope from raw PCM: log-energy flux of a low band (kick/bass) plus a lighter broadband term. */
export function envelopeFromBuffer(buf: AudioBuffer, hop = 512): { env: Float32Array; fs: number } {
  const sr = buf.sampleRate;
  const len = buf.length;
  const chans = Math.min(2, buf.numberOfChannels);
  const data: Float32Array[] = [];
  for (let c = 0; c < chans; c++) data.push(buf.getChannelData(c));
  const frames = Math.floor(len / hop);
  const env = new Float32Array(frames);
  const a = 1 - Math.exp((-2 * Math.PI * 180) / sr);
  let y = 0;
  let prevL = 0;
  let prevH = 0;
  for (let f = 0; f < frames; f++) {
    let eL = 0;
    let eH = 0;
    const base = f * hop;
    for (let i = 0; i < hop; i++) {
      let x = 0;
      for (let c = 0; c < chans; c++) x += data[c][base + i];
      x /= chans;
      y += a * (x - y);
      const h = x - y;
      eL += y * y;
      eH += h * h;
    }
    const vL = Math.log1p(1000 * Math.sqrt(eL / hop));
    const vH = Math.log1p(1000 * Math.sqrt(eH / hop));
    env[f] = Math.max(0, vL - prevL) + 0.6 * Math.max(0, vH - prevH);
    prevL = vL;
    prevH = vH;
  }
  return { env, fs: sr / hop };
}

export function analyzeBuffer(buf: AudioBuffer): TempoEstimate | null {
  const { env, fs } = envelopeFromBuffer(buf);
  return estimateTempo(env, fs);
}

/**
 * Real-time tracker fed once per animation frame from an AnalyserNode (float dB spectrum).
 * Produces spectral-flux onsets (for phase nudging / visuals) and a rolling tempo estimate.
 */
export class LiveBeatTracker {
  readonly fs = 100;
  private env = new Float32Array(this.fs * 16);
  private head = 0; // index of the newest bin
  private tHead = 0; // time of newest bin
  private started = false;
  private filled = 0;
  private prev: Float32Array | null = null;
  private hist: number[] = [];
  private lastOnset = -1;
  lastEstimate: (TempoEstimate & { windowStart: number }) | null = null;
  private lastEstT = 0;
  bassOnset = false;
  flux = 0;

  reset() {
    this.env.fill(0);
    this.started = false;
    this.filled = 0;
    this.prev = null;
    this.hist = [];
    this.lastEstimate = null;
    this.lastOnset = -1;
  }

  /** @param t current track/audio time in seconds */
  push(raw: Float32Array, t: number) {
    const db = Float32Array.from(raw, (v) => (v < -100 || Number.isNaN(v) ? -100 : v));
    if (!this.started) {
      this.started = true;
      this.tHead = t;
      this.head = 0;
    }
    let flux = 0;
    let low = 0;
    if (this.prev) {
      const top = Math.min(db.length, 70);
      for (let i = 1; i < top; i++) {
        const d = db[i] - this.prev[i];
        if (d > 0 && db[i] > -90) {
          const wgt = i < 8 ? 3 : 1;
          flux += d * wgt;
          if (i < 8) low += d;
        }
      }
      flux /= top;
      low /= 8;
    }
    this.prev = db;
    this.flux = flux;
    // write into 100 Hz ring buffer (max-pool when several frames land in one bin)
    const steps = Math.round((t - this.tHead) * this.fs);
    if (steps > 0) {
      for (let s = 1; s <= Math.min(steps, this.env.length); s++) {
        this.head = (this.head + 1) % this.env.length;
        this.env[this.head] = 0;
      }
      this.tHead += steps / this.fs;
      this.filled = Math.min(this.env.length, this.filled + steps);
    }
    this.env[this.head] = Math.max(this.env[this.head], flux);

    // adaptive-threshold onset
    this.hist.push(flux);
    if (this.hist.length > 90) this.hist.shift();
    const mean = this.hist.reduce((a, b) => a + b, 0) / this.hist.length;
    this.bassOnset = false;
    if (flux > mean * 1.6 + 0.6 && t - this.lastOnset > 0.22) {
      this.lastOnset = t;
      this.bassOnset = low > flux * 0.5;
    }
  }

  /** Re-estimate at most every `every` seconds once ≥ 8 s of audio has been seen. */
  estimate(t: number, every = 1.5): (TempoEstimate & { windowStart: number }) | null {
    if (t - this.lastEstT < every) return this.lastEstimate;
    this.lastEstT = t;
    const len = this.env.length;
    const avail = Math.min(len, this.filled + 1);
    if (avail < this.fs * 8) return this.lastEstimate;
    const out = new Float32Array(avail);
    for (let i = 0; i < avail; i++) out[i] = this.env[(this.head - (avail - 1 - i) + len * 2) % len];
    const est = estimateTempo(out, this.fs);
    if (est) this.lastEstimate = { ...est, windowStart: this.tHead - (avail - 1) / this.fs };
    return this.lastEstimate;
  }
}
