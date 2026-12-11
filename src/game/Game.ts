import * as THREE from "three";
import { AudioEngine } from "./audio/AudioEngine";
import type { UploadResult } from "./audio/AudioEngine";
import { BeatEngine } from "./audio/BeatEngine";
import { YouTubeController } from "./audio/YouTubeController";
import { BALL_R, GOOD_WINDOW, HOOP_X, RIM_Y } from "./constants";
import { Input } from "./input";
import { CameraRig } from "./render/CameraRig";
import { Particles, Shockwaves } from "./render/FX";
import { SpriteActor } from "./render/SpriteActor";
import { World } from "./render/World";
import { loadAssets, type Assets } from "./render/assets";
import { clamp } from "./sim/helpers";
import { EMPTY_CMD, Gauntlet, START_X, type UserCmd } from "./sim/Gauntlet";
import type { AnimName, GameEvent, HudState, Judgement, Player } from "./types";

interface Vis {
  actor: SpriteActor;
  tilt: number;
  glow: number;
  aura: number;
  side: number;
}

const JUDGE_TEXT: Record<Judgement, string> = { perfect: "Perfect", good: "Good", miss: "Off beat" };
const ORANGE: [number, number, number] = [1, 0.36, 0.12];
const INK: [number, number, number] = [0.15, 0.15, 0.2];
const COOL_WORDS = ["Cool", "Smooth", "Sick", "Nasty", "Filthy", "Clean", "Slick"];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

export function emptyHud(): HudState {
  return {
    score: 0, level: 1, lives: 3, clock: 0, progress: 0, combo: 0, mult: 1, overdrive: 0, overdriveActive: false, style: 0,
    bpm: 112, judgement: { text: "", kind: "none", t: 0 }, message: { text: "", t: 0 }, charging: 0, pops: [], slow: 0, phase: "menu",
    musicLabel: "", confidence: 1,
  };
}

export class Game {
  readonly audio = new AudioEngine();
  readonly beat = new BeatEngine();
  hud: HudState = emptyHud();
  match: Gauntlet;
  paused = false;
  onPhase: ((p: HudState["phase"]) => void) | null = null;

  private ytHost: HTMLDivElement | null = null;
  private ytCtl: YouTubeController | null = null;
  private world: World;
  private assets: Assets;
  private rig: CameraRig;
  private particles: Particles;
  private shocks: Shockwaves;
  private input: Input;
  private vis: Vis[] = [];
  private raf = 0;
  private last = 0;
  private time = 0;
  private ro: ResizeObserver;
  private tmpV = new THREE.Vector3();
  private beatPulse = 0;
  private fireAcc = 0;
  private ts = 1; // sim time scale (slow-mo)
  private cine = 0;
  private popId = 0;
  private mile = 0;
  private lastAnkle = -9;
  private passed = new WeakSet<Player>();

  /** 0..1 pulse that peaks on every beat (the HUD edge flash reads this) */
  get pulse() {
    return this.beatPulse;
  }

  private pop(text: string, hot = false) {
    const h = this.hud;
    h.pops.push({ id: ++this.popId, text, hot, x: (Math.random() - 0.5) * 2, rot: (Math.random() - 0.5) * 12, t: 1.1 });
    if (h.pops.length > 4) h.pops.shift();
  }

  private constructor(canvas: HTMLCanvasElement, private host: HTMLElement, assets: Assets) {
    this.assets = assets;
    this.audio.attach(this.beat);
    this.world = new World(canvas, assets);
    this.rig = new CameraRig(this.world.camera);
    this.particles = new Particles(assets);
    this.world.scene.add(this.particles.points);
    this.shocks = new Shockwaves(this.world.scene, assets);
    this.input = new Input(host, () => this.beat.now());
    this.match = new Gauntlet(this.beat);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.beat.onBeat = () => {
      this.beatPulse = 1;
      if (this.hud.phase === "live" && !this.paused) this.rig.punch(this.match.mini ? 3 : 1.7);
    };
    this.syncActors();
    this.rig.snap(this.camTarget());
    this.frame(performance.now());
  }

  static async create(canvas: HTMLCanvasElement, host: HTMLElement): Promise<Game> {
    const probe = document.createElement("canvas").getContext("webgl2");
    const ext = probe?.getExtension("EXT_texture_filter_anisotropic");
    const aniso = ext && probe ? (probe.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) : 4;
    return new Game(canvas, host, await loadAssets(Math.min(8, aniso)));
  }

  /** (re)create one sprite per player whenever the roster changes (new level => new defenders). */
  private syncActors() {
    const n = this.match.players.length;
    while (this.vis.length > n) {
      const v = this.vis.pop()!;
      this.world.scene.remove(v.actor.group, v.actor.shadow);
      v.actor.dispose();
    }
    for (let i = this.vis.length; i < n; i++) {
      const p = this.match.players[i];
      const actor = new SpriteActor(this.assets, p.team, p.skin);
      actor.addTo(this.world.scene);
      this.vis.push({ actor, tilt: 0, glow: 0, aura: 0, side: i % 2 ? 1 : -1 });
    }
  }

  // ------------------------------------------------------------------ lifecycle
  async startMatch() {
    await this.audio.init();
    this.audio.attach(this.beat);
    if (!this.audio.hasMusic) this.audio.startSynth(this.beat.bpm || 112);
    this.match = new Gauntlet(this.beat);
    this.syncActors();
    this.paused = false;
    this.audio.resume();
    this.rig.snap(this.camTarget());
    this.setPhase("live");
  }

  private setPhase(p: HudState["phase"]) {
    if (this.hud.phase === p) return;
    this.hud.phase = p;
    this.onPhase?.(p);
  }

  togglePause() {
    if (this.hud.phase !== "live") return;
    this.paused = !this.paused;
    if (this.paused) this.audio.pause();
    else this.audio.resume();
    this.ytCtl?.setPaused(this.paused);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.input.dispose();
    this.audio.dispose();
    this.ytCtl?.destroy();
    this.ytHost?.remove();
    this.particles.dispose();
    for (const v of this.vis) v.actor.dispose();
    this.world.dispose();
  }

  private resize() {
    this.world.resize(this.host.clientWidth || 1, this.host.clientHeight || 1);
  }

  // ------------------------------------------------------------------ music API (used by the UI)
  async useSynth(bpm = 112) {
    this.ytCtl?.stop();
    await this.audio.init();
    this.audio.attach(this.beat);
    this.audio.startSynth(bpm);
  }

  async useFile(file: File): Promise<UploadResult> {
    this.ytCtl?.stop();
    await this.audio.init();
    this.audio.attach(this.beat);
    return this.audio.loadFile(file);
  }

  /** The YouTube player lives here (off-screen), not in the menu, so it keeps playing when the menu closes. */
  get yt(): YouTubeController {
    if (!this.ytCtl) {
      const el = document.createElement("div");
      el.style.cssText = "position:fixed;left:-1000px;bottom:0;width:320px;height:180px;pointer-events:none;";
      document.body.appendChild(el);
      this.ytHost = el;
      this.ytCtl = new YouTubeController(el);
    }
    return this.ytCtl;
  }

  async useYouTube(url: string, bpm: number): Promise<boolean> {
    await this.audio.init();
    this.audio.attach(this.beat);
    const yt = this.yt;
    const ok = await yt.load(url);
    if (ok) this.audio.startYouTube(() => yt.getTime(), () => yt.isPlaying(), bpm);
    return ok;
  }

  tapTempo() {
    return this.beat.tapTempo();
  }

  syncBeatNow() {
    this.beat.syncPhaseToNow();
  }

  // ------------------------------------------------------------------ main loop
  private frame = (tms: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0.001, (tms - (this.last || tms)) / 1000));
    this.last = tms;
    this.time += dt;
    this.audio.update();
    this.beat.sysLatency = this.audio.sysLatency;
    this.beat.update();
    this.beatPulse = Math.max(0, this.beatPulse - dt * 4.2);

    const inp = this.input.poll();
    if (inp.pause) this.togglePause();
    const live = this.hud.phase === "live" && !this.paused;
    let sdt = dt;
    if (live) {
      this.ts += (this.match.slowTarget - this.ts) * Math.min(1, dt * 7);
      sdt = dt * this.ts;
      this.match.update(sdt, this.buildCmd(inp));
      this.syncActors();
      if (this.match.phase === "over") this.setPhase("over");
    }
    else if (!this.paused) this.ts += (1 - this.ts) * Math.min(1, dt * 7);
    for (const e of this.match.drainEvents()) this.handleEvent(e);

    this.updateFx(sdt);
    this.render(dt);
    this.updateHud(dt);
  };

  private buildCmd(inp: ReturnType<Input["poll"]>): UserCmd {
    const fx = this.rig.fwd.x;
    const fz = this.rig.fwd.z;
    const rx = -fz;
    const rz = fx;
    return {
      moveX: fx * inp.move.y + rx * inp.move.x,
      moveZ: fz * inp.move.y + rz * inp.move.x,
      fwd: inp.move.y, side: inp.move.x, sprint: inp.sprint,
      shootDown: inp.shootDown, shootUp: inp.shootUp, shootHeld: inp.shootHeld, dribble: inp.dribble,
      tShootDown: inp.tShootDown, tShootUp: inp.tShootUp, tDribble: inp.tDribble,
    };
  }

  // ------------------------------------------------------------------ events -> fx/sfx/hud
  private handleEvent(e: GameEvent) {
    const a = this.audio;
    const u = this.match.user;
    const P = this.particles;
    switch (e.type) {
      case "judge": {
        this.hud.judgement = { text: JUDGE_TEXT[e.judgement], kind: e.judgement, t: 1 };
        if (e.kind === "dribble") {
          if (e.judgement === "perfect") {
            this.pop(pick(COOL_WORDS), true);
            this.rig.addShake(0.4);
          } else if (e.judgement === "good") {
            this.pop("Nice");
            this.rig.addShake(0.15);
          }
          const mile = Math.floor(this.match.flow.combo / 4);
          if (mile > this.mile && mile > 0) this.pop(`Combo x${this.match.flow.mult.toFixed(1)}`, true);
          this.mile = this.match.flow.combo === 0 ? 0 : mile;
        } else if (e.judgement !== "miss") {
          this.pop(e.judgement === "perfect" ? "On beat" : "Close", e.judgement === "perfect");
          this.rig.addShake(e.judgement === "perfect" ? 0.45 : 0.2);
          this.rig.punch(3);
        } else this.mile = 0;
        a.sfx(e.judgement === "perfect" ? "perfect" : e.judgement === "good" ? "good" : "miss");
        this.world.flashRing(e.judgement === "perfect" ? 0xec5428 : e.judgement === "good" ? 0x16161a : 0xc01818);
        if (e.judgement !== "miss") P.burst(u.pos.x, 0.9, u.pos.z, e.judgement === "perfect" ? 20 : 8, 4.2, "spark", e.judgement === "perfect" ? ORANGE : INK, 0.4);
        break;
      }
      case "ankle":
        if (e.strong && this.time - this.lastAnkle > 0.4) {
          this.lastAnkle = this.time;
          this.pop(pick(["Ankle breaker", "Crossed up", "Gone"]), true);
          this.rig.addShake(0.7);
        }
        a.sfx("ankle");
        P.burst(e.x, 1.0, e.z, e.strong ? 22 : 12, 4.5, "spark", ORANGE, 0.45);
        break;
      case "shockwave":
        this.shocks.spawn(e.x, e.z, e.radius * 1.15, 0.7, e.strong ? [1, 0.45, 0.2] : [0.25, 0.25, 0.3]);
        a.sfx("shockwave", e.strong ? 1 : 0.6);
        this.rig.addShake(e.strong ? 0.9 : 0.3);
        break;
      case "release":
        a.sfx("whoosh", 0.7);
        this.pop(e.judgement === "perfect" ? "Pure form" : e.judgement === "good" ? "Good look" : "Heavy", e.judgement === "perfect");
        if (e.judgement === "perfect") this.rig.addShake(0.5);
        break;
      case "score":
        this.world.kickNet();
        this.rig.addShake(0.5);
        this.pop(e.dunk ? "Slam" : "Swish", true);
        a.sfx(e.dunk ? "dunk" : "swish");
        a.sfx("cheer", 0.6);
        P.burst(HOOP_X, RIM_Y, 0, e.dunk ? 28 : 16, 3.5, "spark", ORANGE, 0.45);
        if (e.dunk) this.rig.addShake(0.5);
        break;
      case "rim":
        a.sfx("rim", e.strong ? 1 : 0.6);
        break;
      case "bounce":
        a.sfx("bounce", 0.55);
        break;
      case "steal":
        a.sfx("steal");
        break;
      case "block":
        a.sfx("block");
        this.rig.addShake(0.3);
        break;
      case "overdrive":
        if (e.on) {
          a.sfx("overdrive");
          this.rig.addShake(0.6);
          this.shocks.spawn(u.pos.x, u.pos.z, 6, 0.9, [1, 0.45, 0.2]);
          P.burst(u.pos.x, 0.4, u.pos.z, 36, 6, "fire", [1, 0.8, 0.7], 0.8);
        }
        break;
      case "message":
        this.hud.message = { text: e.text, t: 1.6 };
        break;
      case "buzzer":
        a.sfx("buzzer");
        break;
      case "dunk":
        a.sfx("whoosh", 0.8);
        break;
    }
  }

  // ------------------------------------------------------------------ continuous fx
  private updateFx(dt: number) {
    const m = this.match;
    const u = m.user;
    const P = this.particles;
    this.fireAcc += dt;
    while (this.fireAcc > 1 / 45) {
      this.fireAcc -= 1 / 45;
      if (m.flow.active && this.hud.phase === "live") {
        P.emit({ x: u.pos.x + (Math.random() - 0.5) * 0.6, y: 0.2, z: u.pos.z + (Math.random() - 0.5) * 0.6, vy: 1.6 + Math.random(), life: 0.5, size: 0.9, size1: 0.2, row: "fire", color: [1, 0.85, 0.75], fps: 16 });
        if (m.ball.holder === u || m.ball.shooter === u)
          P.emit({ x: m.ball.pos.x, y: m.ball.pos.y, z: m.ball.pos.z, vy: 0.8, life: 0.4, size: 0.5, size1: 0.1, row: "fire", color: [1, 0.85, 0.75], fps: 18 });
      }
      if (u.boost > 0) P.emit({ x: u.pos.x, y: 0.4, z: u.pos.z, life: 0.35, size: 0.8, size1: 0.1, row: "glow", color: [1, 0.55, 0.35], alpha: 0.35 });
    }
    P.update(dt, this.world.pointScale());
    this.shocks.update(dt);
  }

  // ------------------------------------------------------------------ render sync
  private pickAnim(p: Player): { anim: AnimName; frame: number } {
    const m = this.match;
    const speed = Math.hypot(p.vel.x + p.dashVel.x, p.vel.z + p.dashVel.z);
    const prog = clamp(p.actionT / Math.max(0.01, p.actionDur), 0, 0.999);
    const fr = (k: number) => Math.min(5, Math.floor(k * 6));
    switch (p.action) {
      case "crossover": case "spin": case "shamgod": case "behind": return { anim: p.action, frame: fr(prog) };
      case "jumpshot": return { anim: "jumpshot", frame: fr(prog) };
      case "dunk": return { anim: "dunk", frame: fr(prog) };
      case "charge": return { anim: "jumpshot", frame: p.actionT > 0.7 ? 1 : 0 };
      default:
    }
    if (p.celebrate > 0) return { anim: "jumpshot", frame: 2 };
    if (p.stun > 0) return { anim: "idle", frame: 0 };
    if (p.hasBall) {
      if (speed > 1.2) return { anim: "sprint", frame: Math.floor(p.stride * 6) % 6 };
      return { anim: "dribble", frame: Math.floor(m.dribblePhase() * 6) % 6 };
    }
    if (!p.isUser) {
      if (speed > 3.4) return { anim: "sprint", frame: Math.floor(p.stride * 6) % 6 };
      return { anim: "defense", frame: Math.floor(p.animClock * 8) % 6 };
    }
    if (speed > 1.3) return { anim: "sprint", frame: Math.floor(p.stride * 6) % 6 };
    return { anim: "idle", frame: Math.floor(p.animClock * 6) % 6 };
  }

  private camTarget() {
    const m = this.match;
    const u = m.user;
    return {
      x: u.pos.x, z: u.pos.z, vx: u.vel.x + u.dashVel.x * 0.4, vz: u.vel.z + u.dashVel.z * 0.4,
      focusX: HOOP_X, focusZ: 0, attackDir: 1,
      speed01: clamp(Math.hypot(u.vel.x, u.vel.z) / 7.0, 0, 1),
      shooting: u.action === "charge" || u.action === "jumpshot",
      overdrive: m.flow.active,
      cine: this.cine,
    };
  }

  private render(dt: number) {
    const m = this.match;
    const cam = this.world.camera;
    const cineWant = m.mini && !m.mini.released ? 1 : this.ts < 0.8 ? 0.5 : 0;
    this.cine += (cineWant - this.cine) * Math.min(1, dt * 4);
    this.rig.update(dt, this.camTarget());
    this.detectBlowBys();

    m.players.forEach((p, i) => {
      const v = this.vis[i];
      if (!v) return;
      const { anim, frame } = this.pickAnim(p);
      v.tilt += ((p.stun > 0 ? 1.35 * v.side : 0) - v.tilt) * Math.min(1, dt * 14);
      const od = p.isUser && m.flow.active;
      const glowT = od ? 0.35 + 0.2 * Math.sin(this.time * 18) : 0;
      v.glow += (glowT - v.glow) * Math.min(1, dt * 10);
      v.aura += ((od ? 0.8 : 0) - v.aura) * Math.min(1, dt * 8);
      const bob = p.celebrate > 0 ? 0.18 * Math.abs(Math.sin(this.time * 9)) : 0;
      v.actor.update({
        x: p.pos.x, z: p.pos.z, lift: p.lift + bob, facing: p.facing, anim, frame, cam, tilt: v.tilt,
        squash: 1 - Math.abs(v.tilt) * 0.06, glow: v.glow, aura: v.aura, time: this.time, shadowScale: 1.35,
      });
    });

    const b = m.ball;
    const near = clamp((BALL_R * 1.7 - b.pos.y) / (BALL_R * 0.7), 0, 1);
    this.tmpV.set(b.pos.x, b.pos.y, b.pos.z);
    this.world.setBall(this.tmpV, b.spin, Math.max(m.flow.active && b.holder?.isUser ? 1 : 0, this.beatPulse * 0.55), near, m.user.facing);
    this.world.update(dt, this.time, this.beatPulse, m.flow.active ? 1 : 0);
    const win = Math.min(GOOD_WINDOW, this.beat.spb * 0.22) * this.beat.windowScale;
    this.world.setRing(m.user.pos.x, m.user.pos.z, this.beat.phase01(), this.hud.phase === "live", m.flow.active, Math.abs(this.beat.delta()) <= win);
    this.world.render();
    void cam;
  }

  /** "Blow by" call-out when the runner clears a live defender at close range */
  private detectBlowBys() {
    const m = this.match;
    if (this.hud.phase !== "live" || m.phase !== "live") return;
    const u = m.user;
    for (const p of m.players) {
      if (p.isUser || this.passed.has(p)) continue;
      if (u.pos.x > p.pos.x + 0.6 && Math.abs(u.pos.z - p.pos.z) < 2.2) {
        this.passed.add(p);
        if (p.stun <= 0) {
          this.pop("Blow by");
          this.rig.addShake(0.2);
        }
      }
    }
  }

  // ------------------------------------------------------------------ hud
  private updateHud(dt: number) {
    const m = this.match;
    const h = this.hud;
    h.score = m.score;
    h.level = m.level;
    h.lives = m.lives;
    h.clock = m.clock;
    h.progress = clamp((m.user.pos.x - START_X) / (HOOP_X - 2 - START_X), 0, 1);
    h.combo = m.flow.combo;
    h.mult = m.flow.mult;
    h.overdrive = m.flow.overdrive;
    h.overdriveActive = m.flow.active;
    h.style = m.flow.style;
    h.bpm = this.beat.bpm;
    h.charging = 0;
    h.slow = clamp((1 - this.ts) / 0.75, 0, 1);
    for (const p of h.pops) p.t -= dt;
    h.pops = h.pops.filter((p) => p.t > 0);
    h.judgement.t = Math.max(0, h.judgement.t - dt * 1.8);
    h.message.t = Math.max(0, h.message.t - dt);
    h.musicLabel = this.audio.label;
    h.confidence = this.beat.confidence;
  }
}
