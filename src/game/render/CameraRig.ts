import * as THREE from "three";

export interface CamTarget {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** world point the camera should lean toward (hoop on offense, ball on defense) */
  focusX: number;
  focusZ: number;
  /** +1 / -1: direction the user's team attacks along x */
  attackDir: number;
  speed01: number; // 0..1 of sprint speed
  shooting: boolean;
  overdrive: boolean;
  /** 0..1 cinematic push-in used during the shot minigame / slow-mo */
  cine?: number;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Third-person follow camera: sits behind and above the controlled player, always looking down-court toward the
 * opponent's basket (so WASD never flips), leans toward the action, widens FOV + dollies on sprints and drives,
 * pushes in on shots, rolls slightly into strafes, and shakes on shockwaves.
 */
export class CameraRig {
  private yaw = 0;
  private dist = 8;
  private height = 4.6;
  private fov = 58;
  private roll = 0;
  private look = new THREE.Vector3();
  private shake = 0;
  private kick = 0;
  private time = 0;
  /** forward vector on the floor plane (x,z) the controls are relative to */
  fwd = { x: 1, z: 0 };

  constructor(private cam: THREE.PerspectiveCamera) {}

  addShake(a: number) {
    this.shake = Math.min(1.2, this.shake + a);
  }

  /** short FOV punch, used on every beat so the pulse can be felt without looking at the bar */
  punch(a: number) {
    this.kick = Math.min(4, this.kick + a);
  }

  snap(t: CamTarget) {
    this.yaw = t.attackDir > 0 ? 0 : Math.PI;
    this.update(1, t);
  }

  update(dt: number, t: CamTarget) {
    this.time += dt;
    const base = t.attackDir > 0 ? 0 : Math.PI;
    // lean toward the focus point, but never more than ~38° off the attack axis
    const toFocus = Math.atan2(t.focusZ - t.z, t.focusX - t.x);
    const dev = Math.max(-0.66, Math.min(0.66, wrap(toFocus - base)));
    const want = base + dev * 0.6;
    this.yaw += wrap(want - this.yaw) * (1 - Math.exp(-dt * 2.6));
    const dx = Math.cos(this.yaw);
    const dz = Math.sin(this.yaw);
    this.fwd.x = dx;
    this.fwd.z = dz;

    const c = t.cine ?? 0;
    const wantDist = 7.6 + t.speed01 * 1.8 - (t.shooting ? 1.6 : 0) - c * 3.6;
    const wantH = 4.3 + t.speed01 * 0.3 - (t.shooting ? 0.6 : 0) - c * 2.1;
    const wantFov = 56 + t.speed01 * 9 + (t.overdrive ? 5 : 0) - (t.shooting ? 7 : 0) - c * 9;
    const k = 1 - Math.exp(-dt * 3.2);
    this.dist += (wantDist - this.dist) * k;
    this.height += (wantH - this.height) * k;
    this.fov += (wantFov - this.fov) * k;
    this.kick *= Math.exp(-dt * 10);
    this.cam.fov = this.fov + this.kick;
    this.cam.updateProjectionMatrix();

    // lateral velocity in camera space -> roll + side lead
    const rx = -dz;
    const rz = dx;
    const lat = t.vx * rx + t.vz * rz;
    this.roll += (-lat * 0.012 - this.roll) * (1 - Math.exp(-dt * 4));

    const lead = 0.22;
    const px = t.x + t.vx * lead;
    const pz = t.z + t.vz * lead;
    const cx = px - dx * this.dist + rx * c * 1.8;
    const cz = pz - dz * this.dist + rz * c * 1.8;
    let sx = 0;
    let sy = 0;
    if (this.shake > 0.001) {
      sx = (Math.sin(this.time * 63) + Math.sin(this.time * 41)) * 0.07 * this.shake;
      sy = Math.sin(this.time * 57) * 0.06 * this.shake;
      this.shake *= Math.exp(-dt * 5);
    }
    this.cam.position.set(cx + sx, this.height + sy, cz);
    const ahead = 5.5 - c * 3.4;
    this.look.set(px + dx * ahead, 0.9 + c * 0.7, pz + dz * ahead);
    this.cam.up.set(rx * Math.sin(this.roll), Math.cos(this.roll), rz * Math.sin(this.roll));
    this.cam.lookAt(this.look);
  }
}
