import { HALF_L, HALF_W, HOOP_X } from "../constants";
import type { Role, TeamId, Vec2 } from "../types";

export const ROLES: Role[] = ["PG", "SG", "SF", "PF", "C"];

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);
export const rand = (a = 0, b = 1) => a + Math.random() * (b - a);

/** x of the basket a team attacks */
export const hoopX = (team: TeamId) => (team === 0 ? HOOP_X : -HOOP_X);
/** +1 if the team attacks +x */
export const attackDir = (team: TeamId) => (team === 0 ? 1 : -1);
export const attackHoop = (team: TeamId): Vec2 => ({ x: hoopX(team), z: 0 });

export function norm2(x: number, z: number): Vec2 {
  const l = Math.hypot(x, z);
  return l < 1e-6 ? { x: 0, z: 0 } : { x: x / l, z: z / l };
}

/** Half-court offensive spacing spots (attack-relative), mirrored for the team attacking -x. */
export function spotFor(role: Role, team: TeamId): Vec2 {
  const s = attackDir(team);
  const table: Record<Role, [number, number]> = {
    PG: [6.3, 0],
    SG: [8.0, 5.0],
    SF: [11.6, 6.3],
    PF: [11.6, -6.3],
    C: [10.0, -1.8],
  };
  const [u, z] = table[role];
  return { x: s * u, z };
}

export function clampToCourt(p: Vec2, pad = 0.6) {
  p.x = clamp(p.x, -HALF_L - 0.9 + pad, HALF_L + 0.9 - pad);
  p.z = clamp(p.z, -HALF_W - 0.9 + pad, HALF_W + 0.9 - pad);
}

export const ROLE_COLORS: Record<Role, string> = { PG: "PG", SG: "SG", SF: "SF", PF: "PF", C: "C" };
