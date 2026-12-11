export type TeamId = 0 | 1;
export type Role = "PG" | "SG" | "SF" | "PF" | "C";
export type Judgement = "perfect" | "good" | "miss";

export type AnimName =
  | "idle"
  | "dribble"
  | "sprint"
  | "crossover"
  | "spin"
  | "shamgod"
  | "behind"
  | "jumpshot"
  | "dunk"
  | "defense";

export type MoveKind = "crossover" | "spin" | "shamgod" | "behind";

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type ActionKind = "none" | MoveKind | "charge" | "jumpshot" | "dunk" | "steal" | "block";

export interface Player {
  id: number;
  team: TeamId;
  role: Role;
  isUser: boolean;
  skin: number;
  pos: Vec2;
  vel: Vec2;
  facing: number; // yaw: facing vector = (cos, sin) in (x, z)
  hasBall: boolean;
  stun: number; // seconds of ankle-broken state remaining
  boost: number; // speed burst timer
  buff: number; // accuracy buff timer (laser pass recipient)
  buffAmount: number;
  protect: number; // immune to steals (after on-beat dribble move)
  // action state
  action: ActionKind;
  actionT: number;
  actionDur: number;
  actionJudge: Judgement;
  dashVel: Vec2;
  lift: number; // world-space jump offset (m)
  stride: number; // run-cycle phase 0..1
  animClock: number;
  // ai
  marking: number; // opponent id being guarded
  aiMode: "spot" | "cut" | "screen" | "roll";
  aiTimer: number;
  aiThink: number;
  aiCutTarget: Vec2;
  stealCd: number;
  mass: number;
  sprinting: boolean;
  slow: number; // movement slow timer (failed steal etc.)
  wish: Vec2; // desired move direction (|v| <= 1), written by user input or AI
  released: boolean; // shot ball already released during the current jumpshot action
  dunkFrom: Vec2;
  dunkBlocked: boolean;
  celebrate: number;
}

export type BallMode = "held" | "pass" | "shot" | "loose";

export interface Ball {
  pos: Vec3;
  vel: Vec3;
  mode: BallMode;
  holder: Player | null;
  target: Player | null; // pass receiver
  shooter: Player | null;
  lastTeam: TeamId;
  willScore: boolean;
  scored: boolean;
  touchedRim: boolean;
  laser: boolean;
  passFrom: Vec3;
  points: 2 | 3;
  spin: number;
  age: number; // seconds since last mode change
  blockable: number; // time window after release in which it can be blocked
}

export interface FlowState {
  combo: number;
  mult: number;
  overdrive: number; // 0..100
  active: boolean;
  activeT: number;
  style: number;
}

export type GameEvent =
  | { type: "judge"; kind: "dribble" | "pass" | "shot" | "steal" | "block"; judgement: Judgement; delta: number; x: number; z: number }
  | { type: "ankle"; x: number; z: number; strong: boolean; victim: Player }
  | { type: "shockwave"; x: number; z: number; radius: number; strong: boolean }
  | { type: "laser"; from: Vec3; to: Vec3; receiver: Player }
  | { type: "release"; shooter: Player; judgement: Judgement; willScore: boolean }
  | { type: "score"; team: TeamId; points: number; dunk: boolean; shooter: Player }
  | { type: "rim"; strong: boolean }
  | { type: "bounce" }
  | { type: "steal"; thief: Player; victim: Player | null }
  | { type: "block"; blocker: Player; shooter: Player }
  | { type: "overdrive"; on: boolean }
  | { type: "message"; text: string; color?: string }
  | { type: "buzzer" }
  | { type: "turnover"; shotClock: boolean }
  | { type: "dunk"; player: Player };

export interface HudState {
  score: number;
  level: number;
  lives: number;
  clock: number;
  progress: number; // 0..1 distance from start line to the rim
  combo: number;
  mult: number;
  overdrive: number;
  overdriveActive: boolean;
  style: number;
  bpm: number;
  judgement: { text: string; kind: Judgement | "none"; t: number };
  message: { text: string; t: number };
  charging: number;
  pops: { id: number; text: string; hot: boolean; x: number; rot: number; t: number }[];
  slow: number; // 0..1 how deep the slow-mo is
  phase: "menu" | "live" | "dead" | "over";
  musicLabel: string;
  confidence: number;
}
