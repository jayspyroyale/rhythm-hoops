import {
  BALL_R, BOARD_HALF_W, BOARD_X, BOARD_Y0, BOARD_Y1, GRAVITY, HALF_L, HALF_W, HOOP_X, OVERDRIVE_SECONDS,
  PLAYER_RADIUS, RIM_R, RIM_Y, SPRINT_SPEED, THREE_PT, WALK_SPEED,
} from "../constants";
import type { BeatEngine } from "../audio/BeatEngine";
import type { Ball, FlowState, GameEvent, Judgement, MoveKind, Player, Vec2 } from "../types";
import { clamp, clampToCourt, dist, lerp, norm2, rand, wrapAngle } from "./helpers";

/** What the game layer feeds the simulation each frame. */
export interface UserCmd {
  moveX: number;
  moveZ: number;
  fwd: number;
  side: number;
  sprint: boolean;
  shootDown: boolean;
  shootUp: boolean;
  shootHeld: boolean;
  dribble: boolean;
  tShootDown: number;
  tShootUp: number;
  tDribble: number;
}

/** Beat minigame played in slow motion before a jump shot: tap on three upcoming beats of the song. */
export interface ShotGame {
  beats: number[]; // absolute beat indices to hit
  results: (Judgement | null)[];
  released: boolean;
  scale: number; // timing-window multiplier: longer shots are tighter
  label: string;
}

export const EMPTY_CMD: UserCmd = {
  moveX: 0, moveZ: 0, fwd: 0, side: 0, sprint: false,
  shootDown: false, shootUp: false, shootHeld: false, dribble: false, tShootDown: 0, tShootUp: 0, tDribble: 0,
};

const MOVE_DUR: Record<MoveKind, number> = { crossover: 0.5, spin: 0.7, shamgod: 0.6, behind: 0.56 };
const MOVE_CYCLE: MoveKind[] = ["crossover", "spin", "behind", "shamgod"];
const JUMP_DUR = 0.78;
const RELEASE_AT = 0.36;
const DUNK_DUR = 0.95;
export const GAME_SECONDS = 150;
export const START_X = -11;
const BASKET_BONUS_SECONDS = 15;
const HOOP: Vec2 = { x: HOOP_X, z: 0 };

const mkPlayer = (id: number, team: 0 | 1, isUser: boolean, skin: number): Player => ({
  id, team, role: "SG", isUser, skin,
  pos: { x: 0, z: 0 }, vel: { x: 0, z: 0 }, facing: 0, hasBall: false, stun: 0, boost: 0, buff: 0, buffAmount: 0, protect: 0,
  action: "none", actionT: 0, actionDur: 0, actionJudge: "miss", dashVel: { x: 0, z: 0 }, lift: 0,
  stride: Math.random(), animClock: Math.random() * 3,
  marking: 0, aiMode: "spot", aiTimer: 0, aiThink: 0, aiCutTarget: { x: 0, z: 0 }, stealCd: rand(0.4, 1.2),
  mass: isUser ? 1 : 1.3, sprinting: false, slow: 0, wish: { x: 0, z: 0 },
  released: false, dunkFrom: { x: 0, z: 0 }, dunkBlocked: false, celebrate: 0,
});

interface Defender {
  p: Player;
  home: Vec2;
  rim: boolean; // rim protector: stays home near the basket and contests the finish
  sway: number;
}

export class Gauntlet {
  players: Player[] = [];
  ball: Ball;
  score = 0;
  level = 1;
  lives = 3;
  clock = GAME_SECONDS;
  /** kept for the renderer (defenders show a defensive stance while the user always has the ball) */
  possession: 0 = 0;
  phase: "live" | "dead" | "over" = "dead";
  deadTimer = 1.0;
  user: Player;
  flow: FlowState = { combo: 0, mult: 1, overdrive: 0, active: false, activeT: 0, style: 0 };
  charging = false;
  chargeT = 0;
  mini: ShotGame | null = null;
  private shotScore = 3;
  private shotMax = 6;
  private shotDist = 0;
  /** after an off-beat move the defenders smell blood for a moment */
  private exposed = 0;
  events: GameEvent[] = [];
  time = 0;
  /** index of the last dribble floor contact, to emit one sound per bounce */
  private contact = 0;
  private lastMove: MoveKind | null = null;
  private crossSign = 1;
  private defs: Defender[] = [];
  private pendingScore = false;
  private beatsPerBounce = 1;

  constructor(public beat: BeatEngine) {
    this.user = mkPlayer(0, 0, true, 0);
    this.players.push(this.user);
    this.ball = {
      pos: { x: 0, y: 1, z: 0 }, vel: { x: 0, y: 0, z: 0 }, mode: "loose", holder: null, target: null, shooter: null,
      lastTeam: 0, willScore: false, scored: false, touchedRim: false, laser: false,
      passFrom: { x: 0, y: 1, z: 0 }, points: 2, spin: 0, age: 0, blockable: 0,
    };
    this.startRun();
    this.emit({ type: "message", text: "Level 1", color: "#111" });
  }

  emit(e: GameEvent) {
    this.events.push(e);
  }

  drainEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ------------------------------------------------------------------ run setup
  /** Reset the runner to the start line and (re)build the defender gauntlet for the current level. */
  private startRun() {
    this.players.length = 1;
    this.defs = [];
    const u = this.user;
    u.pos = { x: START_X, z: 0 };
    u.vel = { x: 0, z: 0 };
    u.dashVel = { x: 0, z: 0 };
    u.wish = { x: 0, z: 0 };
    u.facing = 0;
    u.action = "none";
    u.lift = 0;
    u.stun = u.boost = u.protect = u.slow = 0;
    this.charging = false;
    this.mini = null;
    this.giveBall(u);

    const n = Math.min(3 + this.level, 8);
    const x0 = -6.5;
    const x1 = 6.0;
    for (let i = 0; i < n; i++) {
      const rim = i === n - 1;
      const p = mkPlayer(i + 1, 1, false, (i + this.level) % 2);
      const x = rim ? HOOP_X - 3.6 : lerp(x0, x1, n <= 2 ? 0.5 : i / (n - 2));
      const z = rim ? 0 : (i % 2 ? 1 : -1) * rand(1.2, 3.8);
      p.pos = { x, z };
      p.facing = Math.PI;
      p.aiCutTarget = { x, z };
      p.aiTimer = 3;
      this.players.push(p);
      this.defs.push({ p, home: { x, z }, rim, sway: rand(0, 6.28) });
    }
    for (const p of this.players) p.stun = 0;
  }

  giveBall(p: Player) {
    for (const q of this.players) q.hasBall = false;
    p.hasBall = true;
    const b = this.ball;
    b.mode = "held";
    b.holder = p;
    b.shooter = null;
    b.age = 0;
    b.scored = false;
    b.willScore = false;
    b.touchedRim = false;
  }

  // ------------------------------------------------------------------ flow / overdrive
  register(kind: "dribble" | "shot", j: Judgement, delta: number, at: Vec2) {
    const f = this.flow;
    if (j === "miss") {
      f.combo = 0;
      f.mult = 1;
      if (!f.active) f.overdrive = Math.max(0, f.overdrive - 4);
    } else {
      f.combo += j === "perfect" ? 2 : 1;
      f.mult = 1 + Math.min(f.combo, 24) / 8;
      const gain = (j === "perfect" ? 9 : 5) * (0.5 + 0.5 * f.mult);
      f.style += Math.round((j === "perfect" ? 200 : 100) * f.mult);
      if (f.active) f.activeT = Math.min(OVERDRIVE_SECONDS, f.activeT + (j === "perfect" ? 0.8 : 0.3));
      else {
        f.overdrive = Math.min(100, f.overdrive + gain);
        if (f.overdrive >= 100) {
          f.active = true;
          f.activeT = OVERDRIVE_SECONDS;
          this.emit({ type: "overdrive", on: true });
          this.emit({ type: "message", text: "Overdrive", color: "#ec5428" });
        }
      }
    }
    this.emit({ type: "judge", kind, judgement: j, delta, x: at.x, z: at.z });
  }

  private updateFlow(dt: number) {
    const f = this.flow;
    if (!f.active) return;
    f.activeT -= dt;
    f.overdrive = Math.max(0, (f.activeT / OVERDRIVE_SECONDS) * 100);
    if (f.activeT <= 0) {
      f.active = false;
      f.overdrive = 0;
      this.emit({ type: "overdrive", on: false });
    }
  }

  // ------------------------------------------------------------------ main update
  update(dt: number, cmd: UserCmd) {
    this.time += dt;
    this.exposed = Math.max(0, this.exposed - dt);
    this.beat.windowScale = this.flow.active ? 1.6 : 1;
    this.updateFlow(dt);
    for (const p of this.players) {
      p.stun = Math.max(0, p.stun - dt);
      p.boost = Math.max(0, p.boost - dt);
      p.protect = Math.max(0, p.protect - dt);
      p.slow = Math.max(0, p.slow - dt);
      p.stealCd = Math.max(0, p.stealCd - dt);
      p.celebrate = Math.max(0, p.celebrate - dt);
      p.animClock += dt;
      p.mass = p.stun > 0 ? 4 : p.isUser ? 1 : 1.3;
    }

    if (this.phase === "over") {
      for (const p of this.players) p.wish = { x: 0, z: 0 };
      this.movePlayers(dt);
      this.updateBall(dt);
      return;
    }
    if (this.phase === "dead") {
      this.deadTimer -= dt;
      for (const p of this.players) p.wish = { x: 0, z: 0 };
      this.movePlayers(dt);
      this.updateBall(dt);
      if (this.deadTimer <= 0) {
        if (this.lives <= 0) this.endGame();
        else {
          this.phase = "live";
          this.startRun();
        }
      }
      return;
    }

    this.clock -= dt;
    if (this.clock <= 0) {
      this.clock = 0;
      this.endGame();
      return;
    }
    this.userControl(dt, cmd);
    this.runDefenders(dt);
    this.processActions(dt);
    this.movePlayers(dt);
    this.defenderSteals();
    this.updateBall(dt);
    this.pickups();
  }

  private endGame() {
    this.phase = "over";
    this.emit({ type: "buzzer" });
    this.emit({ type: "message", text: this.lives <= 0 ? "Out of lives" : "Time", color: "#111" });
    if (this.ball.holder) {
      this.ball.holder.hasBall = false;
      this.ball.holder = null;
      this.ball.mode = "loose";
    }
  }

  // ------------------------------------------------------------------ defenders
  /**
   * Team defence. The nearest un-beaten defender ahead is the on-ball man: he stays goal-side at arm's length, backs up
   * when you charge him and leads your path. The next one traps from the side you are not covering. A rim protector
   * holds the paint and steps up when you get near. Beaten defenders sprint back on a pursuit angle, the rest slide
   * in a zone and re-space so they never stack. Decisions refresh a few times a second with a little noise.
   */
  private runDefenders(dt: number) {
    const u = this.user;
    const lvl = this.level;
    const base = Math.min(6.1, 4.0 + lvl * 0.25);
    const uvx = u.vel.x + u.dashVel.x * 0.5;
    const uvz = u.vel.z + u.dashVel.z * 0.5;
    const ready = this.defs.filter((d) => d.p.stun <= 0 && d.p.action === "none");
    const ahead = ready.filter((d) => !d.rim && d.p.pos.x > u.pos.x - 0.6).sort((a, b) => dist(a.p.pos, u.pos) - dist(b.p.pos, u.pos));
    const primary = ahead[0] ?? null;
    const secondary = lvl >= 2 ? ahead[1] ?? null : null;
    const nearHoop = dist(u.pos, HOOP) < 7.5;
    const lim = HALF_W - 0.8;

    for (const d of this.defs) {
      const p = d.p;
      p.sprinting = false;
      if (p.stun > 0 || p.action !== "none") {
        p.wish = { x: 0, z: 0 };
        continue;
      }
      p.aiThink -= dt;
      if (p.aiThink <= 0) {
        p.aiThink = Math.max(0.05, 0.14 - lvl * 0.006) + Math.random() * 0.07;
        const px = u.pos.x + uvx * 0.28;
        const pz = u.pos.z + uvz * 0.28;
        const du = dist(p.pos, u.pos);
        const v = norm2(HOOP.x - px, HOOP.z - pz);
        let tx: number;
        let tz: number;
        let spd: number;
        if (d === primary || (d.rim && nearHoop)) {
          const closing = ((u.vel.x * (p.pos.x - u.pos.x) + u.vel.z * (p.pos.z - u.pos.z)) / Math.max(du, 0.1));
          const gap = 1.15 + clamp(closing, 0, 7) * 0.12;
          tx = px + v.x * gap;
          tz = pz + v.z * gap;
          spd = base * (du < 1.8 ? 0.92 : 1.05);
        } else if (d === secondary && du < 7) {
          const side = Math.sign(p.pos.z - pz) || 1;
          tx = px + v.x * 0.9 - v.z * side * 1.25;
          tz = pz + v.z * 0.9 + v.x * side * 1.25;
          spd = base * 0.95;
        } else if (d.rim) {
          tx = HOOP_X - 3.4;
          tz = clamp(u.pos.z * 0.6, -2.2, 2.2);
          spd = base * 0.8;
        } else if (p.pos.x < u.pos.x - 0.6) {
          // beaten: if the runner is well clear, cut the angle instead of trailing
          const far = du > 6;
          tx = far ? u.pos.x + 3.5 : px;
          tz = far ? pz : pz + uvz * 0.15;
          spd = base * (far ? 0.95 : 0.84);
        } else {
          d.sway += 0.14;
          tx = d.home.x;
          tz = lerp(d.home.z, u.pos.z, 0.6) + Math.sin(d.sway * 1.3) * 0.35;
          spd = 2.8 + lvl * 0.12;
        }
        for (const o of this.defs) {
          if (o === d) continue;
          const dx = p.pos.x - o.p.pos.x;
          const dz = p.pos.z - o.p.pos.z;
          const l = Math.hypot(dx, dz);
          if (l < 1.7 && l > 0.01) {
            tx += (dx / l) * 0.8;
            tz += (dz / l) * 0.8;
          }
        }
        p.aiCutTarget = { x: tx, z: clamp(tz, -lim, lim) };
        p.aiTimer = spd; // reused as this defender's current speed
      }
      const dx = p.aiCutTarget.x - p.pos.x;
      const dz = p.aiCutTarget.z - p.pos.z;
      const l = Math.hypot(dx, dz);
      if (l < 0.12) p.wish = { x: 0, z: 0 };
      else {
        const k = Math.min(1, l * 1.4) * (p.aiTimer / SPRINT_SPEED);
        p.wish = { x: (dx / l) * k, z: (dz / l) * k };
        p.sprinting = true;
      }
    }
  }

  private defenderSteals() {
    const u = this.user;
    if (this.ball.mode !== "held") return;
    for (const d of this.defs) {
      const p = d.p;
      if (p.stun > 0 || p.stealCd > 0 || dist(p.pos, u.pos) > 1.05 + Math.min(0.2, this.level * 0.03)) continue;
      p.stealCd = rand(0.9, 1.5);
      let chance = 0.15 + this.level * 0.01;
      if (u.protect > 0) chance *= 0.12;
      if (u.boost > 0) chance *= 0.3;
      if (this.exposed > 0) chance *= 2.4;
      if (this.flow.active) chance = 0;
      if (u.action !== "none" && u.action !== "charge") chance *= 0.3;
      if (u.pos.x > p.pos.x + 0.5) chance *= 0.5; // swiping from behind is harder
      if (Math.random() < chance) {
        this.stripped(p);
        return;
      }
    }
  }

  private stripped(by: Player | null) {
    const u = this.user;
    this.lives -= 1;
    u.hasBall = false;
    u.action = "none";
    this.charging = false;
    this.mini = null;
    const b = this.ball;
    b.holder = null;
    b.mode = "loose";
    b.vel = { x: rand(-2, 2), y: 2.4, z: rand(-2, 2) };
    b.age = 0;
    this.flow.combo = 0;
    this.flow.mult = 1;
    this.emit({ type: "steal", thief: by ?? this.user, victim: u });
    this.emit({ type: "message", text: this.lives > 0 ? "Stripped" : "Out of lives", color: "#111" });
    this.phase = "dead";
    this.deadTimer = 1.6;
  }

  // ------------------------------------------------------------------ user control
  private userControl(dt: number, cmd: UserCmd) {
    const u = this.user;
    const busy = u.action !== "none" && u.action !== "charge";
    u.sprinting = cmd.sprint && !this.charging;
    u.wish = busy && u.action !== "crossover" ? { x: cmd.moveX * 0.4, z: cmd.moveZ * 0.4 } : { x: cmd.moveX, z: cmd.moveZ };

    if (cmd.dribble && !busy && u.stun <= 0 && u.hasBall && !this.mini) this.doMove(u, cmd);

    if (this.mini) this.runMini(cmd);
    else if (cmd.shootDown && u.hasBall && !busy && u.stun <= 0) {
      const dh = Math.hypot(HOOP.x - u.pos.x, HOOP.z - u.pos.z);
      const speed = Math.hypot(u.vel.x, u.vel.z);
      if (dh < 4.2 && (cmd.sprint || speed > 2.6 || this.flow.active)) {
        this.shotScore = 1;
        this.shotMax = 1;
        this.shotDist = 0;
        this.startDunk(u, this.beat.judge(cmd.tShootDown));
      } else this.startMini();
    }
  }

  /** Slow-mo target for the game layer: the minigame crawls, the ball flight is a soft slow-mo. */
  get slowTarget() {
    if (this.phase !== "live") return 1;
    if (this.mini && !this.mini.released) return 0.25;
    const b = this.ball;
    if (this.user.action === "jumpshot" || (b.mode === "shot" && b.shooter === this.user && !b.scored && b.age < 2)) return 0.5;
    return 1;
  }

  private startMini() {
    const u = this.user;
    const d = Math.hypot(HOOP.x - u.pos.x, HOOP.z - u.pos.z);
    // closer shots: fewer beats and a wide window. Long shots: more beats, tighter window, and a hard ceiling on odds.
    const [n, scale, label] =
      d < 3 ? [2, 1.3, "Layup"] : d < 5.5 ? [3, 1.05, "Mid range"] : d < THREE_PT + 0.6 ? [3, 0.9, "Three"] : d < 11 ? [4, 0.75, "Deep three"] : [5, 0.6, "Heave"];
    const b0 = Math.ceil(this.beat.beatPos() + 0.9);
    const beats = Array.from({ length: n }, (_, i) => b0 + i);
    this.mini = { beats, results: beats.map(() => null), released: false, scale, label };
    this.shotDist = d;
    u.action = "charge";
    u.actionT = 0;
  }

  private runMini(cmd: UserCmd) {
    const m = this.mini!;
    const u = this.user;
    const bp = this.beat.beatPos();
    if (m.released) {
      if (bp > m.beats[m.beats.length - 1] + 2) this.mini = null;
      return;
    }
    if (!u.hasBall) {
      this.mini = null;
      if (u.action === "charge") u.action = "none";
      return;
    }
    const taps: number[] = [];
    if (cmd.shootDown) taps.push(cmd.tShootDown);
    if (cmd.dribble) taps.push(cmd.tDribble);
    for (const t of taps) {
      const i = m.beats.indexOf(Math.round(this.beat.beatPos(t)));
      if (i < 0 || m.results[i] !== null) continue;
      const ws = this.beat.windowScale;
      this.beat.windowScale = ws * m.scale;
      const j = this.beat.judge(t);
      this.beat.windowScale = ws;
      m.results[i] = j.judgement;
      this.register("shot", j.judgement, j.delta, u.pos);
    }
    m.results.forEach((r, i) => {
      if (r === null && bp > m.beats[i] + 0.3) {
        m.results[i] = "miss";
        this.register("shot", "miss", 0, u.pos);
      }
    });
    if (m.results.every((r) => r !== null) && bp > m.beats[m.beats.length - 1] + 0.15) {
      const P = m.results.filter((r) => r === "perfect").length;
      const G = m.results.filter((r) => r === "good").length;
      this.shotScore = 2 * P + G;
      this.shotMax = 2 * m.beats.length;
      m.released = true;
      const q = this.shotScore / this.shotMax;
      this.startJumpshot(u, q >= 0.8 ? "perfect" : q >= 0.45 ? "good" : "miss");
    }
  }

  private startJumpshot(p: Player, j: Judgement) {
    p.action = "jumpshot";
    p.actionT = 0;
    p.actionDur = JUMP_DUR;
    p.actionJudge = j;
    p.released = false;
    p.facing = Math.atan2(HOOP.z - p.pos.z, HOOP.x - p.pos.x);
  }

  private startDunk(p: Player, j: { judgement: Judgement; delta: number }) {
    this.register("shot", j.judgement, j.delta, p.pos);
    p.action = "dunk";
    p.actionT = 0;
    p.actionDur = DUNK_DUR;
    p.actionJudge = j.judgement;
    p.released = false;
    p.dunkFrom = { x: p.pos.x, z: p.pos.z };
    let near = 0;
    for (const d of this.defs) if (d.p.stun <= 0 && dist(d.p.pos, HOOP) < 2.4) near++;
    const mod = this.flow.active ? 0.1 : j.judgement === "perfect" ? 0.3 : j.judgement === "good" ? 0.6 : 1;
    p.dunkBlocked = Math.random() < 0.22 * near * mod;
    this.emit({ type: "dunk", player: p });
  }

  // ------------------------------------------------------------------ dribble moves
  private chooseMove(cmd: UserCmd): MoveKind {
    const moving = Math.hypot(cmd.fwd, cmd.side) > 0.25;
    let k: MoveKind;
    if (!moving) k = MOVE_CYCLE[(MOVE_CYCLE.indexOf(this.lastMove ?? "shamgod") + 1) % 4];
    else if (cmd.fwd < -0.5) k = "spin";
    else if (cmd.sprint) k = "behind";
    else if (Math.abs(cmd.side) > 0.5) k = "crossover";
    else k = "shamgod";
    if (k === this.lastMove) k = MOVE_CYCLE[(MOVE_CYCLE.indexOf(k) + 1) % 4];
    this.lastMove = k;
    return k;
  }

  private doMove(p: Player, cmd: UserCmd) {
    const j = this.beat.judge(cmd.tDribble);
    this.register("dribble", j.judgement, j.delta, p.pos);
    const kind = this.chooseMove(cmd);
    p.action = kind;
    p.actionT = 0;
    p.actionDur = MOVE_DUR[kind];
    p.actionJudge = j.judgement;
    const mv = norm2(cmd.moveX, cmd.moveZ);
    const dir = mv.x === 0 && mv.z === 0 ? { x: Math.cos(p.facing), z: Math.sin(p.facing) } : mv;
    const perp = { x: -dir.z, z: dir.x };
    let dash: Vec2;
    switch (kind) {
      case "crossover":
        this.crossSign *= -1;
        dash = { x: dir.x * 3.4 + perp.x * 3.4 * this.crossSign, z: dir.z * 3.4 + perp.z * 3.4 * this.crossSign };
        break;
      case "spin": dash = { x: dir.x * 6.4, z: dir.z * 6.4 }; break;
      case "behind": dash = { x: dir.x * 7.0, z: dir.z * 7.0 }; break;
      default: dash = { x: dir.x * 5.2 + perp.x * 2.2 * this.crossSign, z: dir.z * 5.2 + perp.z * 2.2 * this.crossSign }; break;
    }
    p.dashVel = dash;
    p.facing = Math.atan2(dir.z, dir.x);
    if (j.judgement === "miss") {
      p.slow = 0.45;
      p.protect = 0;
      this.exposed = 0.9;
      return;
    }
    const perfect = j.judgement === "perfect";
    const od = this.flow.active;
    p.boost = perfect ? 1.7 : 1.05;
    p.protect = perfect ? 2.4 : 1.5;
    const R = (perfect ? 3.0 : 2.2) * (od ? 1.35 : 1);
    let any = false;
    for (const d of this.defs) {
      const o = d.p;
      if (dist(o.pos, p.pos) > R) continue;
      const v = norm2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
      if (v.x * dir.x + v.z * dir.z < -0.35) continue;
      o.stun = (perfect ? 1.6 : 1.1) * (od ? 1.4 : 1);
      o.vel = { x: 0, z: 0 };
      this.emit({ type: "ankle", x: o.pos.x, z: o.pos.z, strong: perfect, victim: o });
      any = true;
    }
    if (perfect || any) this.emit({ type: "shockwave", x: p.pos.x, z: p.pos.z, radius: perfect ? 3.2 : 2.2, strong: false });
  }

  // ------------------------------------------------------------------ actions over time
  private processActions(dt: number) {
    for (const p of this.players) {
      if (p.action === "none") {
        p.lift = Math.max(0, p.lift - dt * 6);
        continue;
      }
      p.actionT += dt;
      if (p.action === "charge") {
        p.lift = 0;
        continue;
      }
      if (p.action === "jumpshot") {
        p.lift = 0.3 * Math.sin(Math.PI * clamp((p.actionT - 0.1) / 0.55, 0, 1));
        if (!p.released && p.actionT >= RELEASE_AT) {
          p.released = true;
          if (p.hasBall) this.releaseShot(p);
        }
      } else if (p.action === "dunk") {
        p.lift = 0.85 * Math.sin(Math.PI * clamp((p.actionT - 0.1) / 0.8, 0, 1));
        if (!p.released && p.actionT >= 0.5) {
          p.released = true;
          if (p.hasBall) this.finishDunk(p);
        }
      } else p.lift = 0;
      if (p.actionT >= p.actionDur) {
        p.action = "none";
        p.lift = 0;
      }
    }
  }

  private releaseShot(p: Player) {
    const b = this.ball;
    const d = Math.hypot(HOOP.x - p.pos.x, HOOP.z - p.pos.z);
    let dd = 99;
    for (const o of this.defs) if (o.p.stun <= 0) dd = Math.min(dd, dist(o.p.pos, p.pos));
    const j = p.actionJudge;
    const od = this.flow.active;
    // base odds fall steadily with distance, minigame quality moves them, and each range has a hard ceiling
    const q = this.shotScore / this.shotMax;
    let prob = 0.72 - 0.045 * Math.max(0, d - 2) + (q - 0.5) * 0.6;
    prob -= dd < 0.9 ? 0.26 : dd < 1.6 ? 0.15 : dd < 2.4 ? 0.06 : 0;
    prob += 0.03 * (this.flow.mult - 1);
    if (od) prob += 0.1;
    const ceil = d < 4 ? 0.97 : d < 7 ? 0.88 : d < 11 ? 0.62 : d < 16 ? 0.35 : 0.14;
    prob = clamp(prob, 0.02, ceil);
    const will = Math.random() < prob;

    if (!od && j !== "perfect") {
      for (const o of this.defs) {
        if (o.p.stun > 0) continue;
        if (dist(o.p.pos, p.pos) < (o.rim ? 1.7 : 1.2) && Math.random() < (o.rim ? 0.17 : 0.1)) {
          this.blocked(o.p, p);
          return;
        }
      }
    }
    p.hasBall = false;
    b.holder = null;
    b.mode = "shot";
    b.shooter = p;
    b.age = 0;
    b.scored = false;
    b.touchedRim = false;
    b.willScore = will;
    b.points = d > THREE_PT ? 3 : 2;
    const fx = Math.cos(p.facing);
    const fz = Math.sin(p.facing);
    b.pos = { x: p.pos.x + fx * 0.15, y: 2.45 + p.lift, z: p.pos.z + fz * 0.15 };
    const tf = clamp(0.62 + d * 0.055, 0.7, 1.7);
    let tx = HOOP.x;
    let tz = HOOP.z;
    if (!will) {
      const a = rand(0, Math.PI * 2);
      const r = rand(0.38, 0.7) + Math.max(0, d - 6) * 0.05;
      tx += Math.cos(a) * r;
      tz += Math.sin(a) * r;
    }
    b.vel = {
      x: (tx - b.pos.x) / tf,
      y: (RIM_Y + 0.02 - b.pos.y + 0.5 * GRAVITY * tf * tf) / tf,
      z: (tz - b.pos.z) / tf,
    };
    this.emit({ type: "release", shooter: p, judgement: j, willScore: will });
  }

  private blocked(blocker: Player, shooter: Player) {
    const b = this.ball;
    this.emit({ type: "block", blocker, shooter });
    shooter.action = "none";
    shooter.lift = 0;
    shooter.hasBall = false;
    b.holder = null;
    b.mode = "loose";
    b.age = 0;
    b.shooter = null;
    const v = norm2(shooter.pos.x - blocker.pos.x, shooter.pos.z - blocker.pos.z);
    b.pos = { x: shooter.pos.x + v.x * 0.5, y: 2.5, z: shooter.pos.z + v.z * 0.5 };
    b.vel = { x: v.x * 6 + rand(-1, 1), y: 2.5, z: v.z * 6 + rand(-1, 1) };
    this.emit({ type: "message", text: "Blocked", color: "#111" });
  }

  private finishDunk(p: Player) {
    const b = this.ball;
    p.hasBall = false;
    b.holder = null;
    b.shooter = p;
    b.age = 0;
    b.scored = false;
    b.touchedRim = false;
    b.points = 2;
    if (p.dunkBlocked) {
      const o = this.defs.map((d) => d.p).find((q) => dist(q.pos, p.pos) < 2.6 && q.stun <= 0) ?? this.defs[0]?.p;
      if (o) this.blocked(o, p);
      return;
    }
    b.mode = "shot";
    b.willScore = true;
    b.pos = { x: HOOP.x, y: RIM_Y + 0.45, z: 0 };
    b.vel = { x: 0, y: -4, z: 0 };
    this.pendingScore = true; // marks the next basket as a dunk
    const strong = this.flow.active;
    if (strong || p.actionJudge === "perfect") {
      const R = strong ? 5.8 : 3.6;
      for (const d of this.defs) {
        if (dist(d.p.pos, HOOP) < R + 1.5) {
          d.p.stun = strong ? 1.9 : 1.1;
          d.p.vel = { x: 0, z: 0 };
          this.emit({ type: "ankle", x: d.p.pos.x, z: d.p.pos.z, strong, victim: d.p });
        }
      }
      this.emit({ type: "shockwave", x: HOOP.x - 0.7, z: 0, radius: R, strong });
    }
  }

  // ------------------------------------------------------------------ movement
  private movePlayers(dt: number) {
    for (const p of this.players) {
      if (p.action === "dunk") {
        const tgt = { x: HOOP.x - 0.8, z: 0 };
        const k = clamp(p.actionT / 0.5, 0, 1);
        const e = k * k * (3 - 2 * k);
        p.pos.x = lerp(p.dunkFrom.x, tgt.x, e);
        p.pos.z = lerp(p.dunkFrom.z, tgt.z, e);
        p.vel = { x: 0, z: 0 };
        p.facing = Math.atan2(HOOP.z - p.pos.z, HOOP.x - p.pos.x);
        continue;
      }
      let max = p.sprinting ? SPRINT_SPEED : WALK_SPEED;
      if (p.hasBall) max *= 0.95;
      if (p.boost > 0) max *= 1.35;
      if (p.isUser && this.flow.active) max *= 1.22;
      if (p.slow > 0) max *= 0.55;
      if (p.action === "charge") max *= 0.35;
      if (p.action === "jumpshot") max *= 0.3;
      const w = p.stun > 0 ? { x: 0, z: 0 } : p.wish;
      const wl = Math.hypot(w.x, w.z);
      const wn = wl > 1 ? { x: w.x / wl, z: w.z / wl } : w;
      const dvx = wn.x * max - p.vel.x;
      const dvz = wn.z * max - p.vel.z;
      const acc = (p.stun > 0 ? 40 : 30) * dt;
      const dl = Math.hypot(dvx, dvz);
      const f = dl > acc ? acc / dl : 1;
      p.vel.x += dvx * f;
      p.vel.z += dvz * f;
      p.pos.x += (p.vel.x + p.dashVel.x) * dt;
      p.pos.z += (p.vel.z + p.dashVel.z) * dt;
      const dec = Math.exp(-6.5 * dt);
      p.dashVel.x *= dec;
      p.dashVel.z *= dec;
      const speed = Math.hypot(p.vel.x, p.vel.z);
      p.stride = (p.stride + (speed * dt) / 1.7) % 1;
      const locked = p.action === "jumpshot" || p.action === "charge";
      if (!locked && p.stun <= 0) {
        let want: number | null = null;
        if (speed > 1.2 && wl > 0.1) want = Math.atan2(p.vel.z, p.vel.x);
        else if (!p.isUser) want = Math.atan2(this.user.pos.z - p.pos.z, this.user.pos.x - p.pos.x);
        if (want !== null && !(p.action !== "none" && p.isUser)) {
          p.facing = wrapAngle(p.facing + clamp(wrapAngle(want - p.facing), -14 * dt, 14 * dt));
        }
      } else if (p.action === "charge") {
        p.facing = Math.atan2(HOOP.z - p.pos.z, HOOP.x - p.pos.x);
      }
      clampToCourt(p.pos);
    }
    const min = PLAYER_RADIUS * 2;
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        if (a.action === "dunk" || b.action === "dunk") continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d >= min || d < 1e-4) continue;
        const ov = min - d;
        const nx = dx / d;
        const nz = dz / d;
        const ra = (b.mass / (a.mass + b.mass)) * ov;
        const rb = (a.mass / (a.mass + b.mass)) * ov;
        a.pos.x -= nx * ra;
        a.pos.z -= nz * ra;
        b.pos.x += nx * rb;
        b.pos.z += nz * rb;
      }
    }
  }

  // ------------------------------------------------------------------ ball
  /** Bounces per beat: double-time when the runner is at speed. */
  get bounceRate() {
    return this.beatsPerBounce;
  }

  /** 0..1 phase of the dribble; 0 = ball on the floor. Locked to the beat grid. */
  dribblePhase() {
    const bp = this.beat.beatPos() * (1 / this.beatsPerBounce);
    return bp - Math.floor(bp);
  }

  /**
   * Ball position for the dribbler. The ball follows a real parabola between floor contacts, is pushed out in front
   * of the runner at contact and comes back to the hand at the top, bounces lower at speed.
   */
  heldPosition(p: Player, out: { x: number; y: number; z: number }) {
    const fx = Math.cos(p.facing);
    const fz = Math.sin(p.facing);
    const rx = -fz;
    const rz = fx;
    let fwd = 0.5;
    let side = 0.26;
    let y: number;
    const k = clamp(p.actionT / Math.max(0.01, p.actionDur), 0, 1);
    switch (p.action) {
      case "charge":
        y = 1.55 + Math.min(0.5, p.actionT * 0.8);
        fwd = 0.25;
        side = 0.05;
        break;
      case "jumpshot":
        y = 1.5 + 1.2 * Math.min(1, k / 0.45) + p.lift;
        fwd = 0.2;
        side = 0.05;
        break;
      case "dunk": {
        const e = clamp(p.actionT / 0.5, 0, 1);
        y = lerp(1.4, 3.2, e) + p.lift * 0.2;
        fwd = lerp(0.3, 0.7, e);
        side = 0.05;
        break;
      }
      case "crossover": {
        // low, fast, in front: right hand -> left hand along a flat arc that kisses the floor mid-way
        side = 0.34 * Math.cos(Math.PI * k) * this.crossSign;
        fwd = 0.6 + 0.15 * Math.sin(Math.PI * k);
        const q = k * 2 - 1;
        y = BALL_R + 0.78 * q * q;
        break;
      }
      case "behind":
        fwd = 0.5 - 1.0 * Math.sin(Math.PI * k);
        side = lerp(0.3, -0.3, k);
        y = 0.75 + 0.1 * Math.sin(Math.PI * k);
        break;
      case "spin":
        fwd = 0.4 * Math.cos(Math.PI * 2 * k);
        side = 0.4 * Math.sin(Math.PI * 2 * k);
        y = 0.7 + 0.1 * Math.sin(Math.PI * k);
        break;
      case "shamgod":
        side = lerp(0.36, -0.36, k);
        fwd = 0.72;
        y = BALL_R + 0.7 * Math.sin(Math.PI * k) ** 2;
        break;
      default: {
        const speed = Math.hypot(p.vel.x, p.vel.z);
        this.beatsPerBounce = speed > 4.2 ? 0.5 : 1; // two bounces per beat at speed
        const ph = this.dribblePhase();
        const s = clamp(speed / SPRINT_SPEED, 0, 1);
        const apex = lerp(1.0, 0.66, s);
        const q = 2 * ph - 1;
        y = BALL_R + (apex - BALL_R) * (1 - q * q);
        fwd = 0.42 + 0.55 * s * (0.5 + 0.5 * Math.cos(2 * Math.PI * ph));
        side = 0.26;
        const idx = Math.floor(this.beat.beatPos() / this.beatsPerBounce);
        if (idx !== this.contact) {
          this.contact = idx;
          this.emit({ type: "bounce" });
        }
        break;
      }
    }
    out.x = p.pos.x + fx * fwd + rx * side;
    out.z = p.pos.z + fz * fwd + rz * side;
    out.y = y;
  }

  private updateBall(dt: number) {
    const b = this.ball;
    b.age += dt;
    if (b.mode === "held" && b.holder) {
      const prev = { ...b.pos };
      this.heldPosition(b.holder, b.pos);
      b.vel = { x: (b.pos.x - prev.x) / dt, y: (b.pos.y - prev.y) / dt, z: (b.pos.z - prev.z) / dt };
      b.spin += dt * 9;
      return;
    }
    const prevY = b.pos.y;
    b.vel.y -= GRAVITY * dt;
    b.pos.x += b.vel.x * dt;
    b.pos.y += b.vel.y * dt;
    b.pos.z += b.vel.z * dt;
    b.spin += dt * (4 + Math.hypot(b.vel.x, b.vel.z));
    if (b.pos.y < BALL_R) {
      b.pos.y = BALL_R;
      if (b.vel.y < -1.2) {
        if (b.vel.y < -3) this.emit({ type: "bounce" });
        b.vel.y = -b.vel.y * 0.72;
      } else b.vel.y = 0;
      const fr = Math.exp(-1.6 * dt);
      b.vel.x *= fr;
      b.vel.z *= fr;
      if (b.mode === "shot") {
        b.mode = "loose";
        b.age = 0;
      }
    }
    if (Math.abs(b.pos.x) > HALF_L + 2.4) {
      b.pos.x = Math.sign(b.pos.x) * (HALF_L + 2.4);
      b.vel.x *= -0.5;
    }
    if (Math.abs(b.pos.z) > HALF_W + 2.4) {
      b.pos.z = Math.sign(b.pos.z) * (HALF_W + 2.4);
      b.vel.z *= -0.5;
    }
    if (!b.willScore || b.touchedRim) this.hoopCollisions(b);
    if (b.mode === "shot" && !b.scored && prevY > RIM_Y && b.pos.y <= RIM_Y && b.vel.y < 0) {
      if (Math.hypot(b.pos.x - HOOP_X, b.pos.z) < RIM_R - 0.05) this.scoreBasket();
    }
    if (b.scored && b.pos.y < RIM_Y && b.pos.y > RIM_Y - 0.6) {
      b.vel.x *= 0.9;
      b.vel.z *= 0.9;
      b.vel.y = Math.min(b.vel.y, -2.2);
    }
  }

  private hoopCollisions(b: Ball) {
    const px = b.pos.x - HOOP_X;
    const pz = b.pos.z;
    const hl = Math.hypot(px, pz);
    if (hl > 1e-4 && b.pos.y > RIM_Y - 0.4 && b.pos.y < RIM_Y + 0.4) {
      const cx = HOOP_X + (px / hl) * RIM_R;
      const cz = (pz / hl) * RIM_R;
      const dx = b.pos.x - cx;
      const dy = b.pos.y - RIM_Y;
      const dz = b.pos.z - cz;
      const dd = Math.hypot(dx, dy, dz);
      const r = BALL_R + 0.03;
      if (dd < r && dd > 1e-4) {
        const nx = dx / dd;
        const ny = dy / dd;
        const nz = dz / dd;
        b.pos.x += nx * (r - dd);
        b.pos.y += ny * (r - dd);
        b.pos.z += nz * (r - dd);
        const vn = b.vel.x * nx + b.vel.y * ny + b.vel.z * nz;
        if (vn < 0) {
          b.vel.x -= 1.55 * vn * nx;
          b.vel.y -= 1.55 * vn * ny;
          b.vel.z -= 1.55 * vn * nz;
          b.touchedRim = true;
          this.emit({ type: "rim", strong: vn < -2.5 });
        }
      }
    }
    if (b.pos.x + BALL_R > BOARD_X - 0.03 && b.vel.x > 0 && Math.abs(b.pos.z) < BOARD_HALF_W && b.pos.y > BOARD_Y0 && b.pos.y < BOARD_Y1) {
      b.pos.x = BOARD_X - 0.03 - BALL_R;
      b.vel.x *= -0.55;
      b.touchedRim = true;
      this.emit({ type: "rim", strong: true });
    }
  }

  private scoreBasket() {
    const b = this.ball;
    b.scored = true;
    const dunk = this.pendingScore;
    this.pendingScore = false;
    const base = b.points;
    const bonus = Math.round(this.flow.mult);
    this.score += base * 100 * this.level + bonus * 10 + Math.round(this.shotDist) * 10;
    this.clock = Math.min(GAME_SECONDS, this.clock + BASKET_BONUS_SECONDS);
    this.emit({ type: "score", team: 0, points: base, dunk, shooter: this.user });
    this.emit({ type: "message", text: dunk ? "Slam" : base === 3 ? "Three" : "Bucket", color: "#111" });
    this.user.celebrate = 1.5;
    this.level += 1;
    this.phase = "dead";
    this.deadTimer = 2.1;
    this.user.action = "none";
    this.user.lift = 0;
    this.charging = false;
    this.mini = null;
  }

  private pickups() {
    const b = this.ball;
    if (b.scored) return;
    const loose = b.mode === "loose" || (b.mode === "shot" && b.touchedRim && b.vel.y < 0.5);
    if (!loose || b.age < 0.25 || b.pos.y > 2.7) return;
    let best: Player | null = null;
    let bd = 1.0;
    for (const p of this.players) {
      if (p.stun > 0 || p.action === "jumpshot" || p.action === "dunk") continue;
      const d = Math.hypot(p.pos.x - b.pos.x, p.pos.z - b.pos.z) - (p.isUser ? 0.15 : 0) - rand(0, 0.1);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    if (!best) return;
    if (best.isUser) {
      this.giveBall(best);
      this.emit({ type: "message", text: "Rebound", color: "#111" });
    } else this.stripped(best);
  }
}
