import * as THREE from "three";
import { FEET_Y, FRAME_H, FRAME_W, SPRITE_M_PER_PX } from "../constants";
import type { AnimName } from "../types";
import type { Assets, PlayersAtlas } from "./assets";

const W = FRAME_W * SPRITE_M_PER_PX;
const H = FRAME_H * SPRITE_M_PER_PX;
const FEET_DROP = (FRAME_H - FEET_Y) * SPRITE_M_PER_PX; // transparent pixels under the soles

/** A camera-facing 2.5D quad that swaps atlas UVs by animation + view angle. */
export class SpriteActor {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  readonly aura: THREE.Mesh;
  readonly shadow: THREE.Mesh;
  private tex: THREE.Texture;
  private auraTex: THREE.Texture;
  private mat: THREE.MeshBasicMaterial;
  private auraMat: THREE.MeshBasicMaterial;
  private atlas: PlayersAtlas;
  private fxCell: number;
  private fxW: number;
  private fxH: number;
  glow = 0;

  constructor(assets: Assets, team: 0 | 1, skin: number) {
    this.atlas = assets.atlas.players;
    this.tex = assets.sheets[team][skin].clone();
    this.tex.needsUpdate = true;
    this.mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, alphaTest: 0.45, side: THREE.DoubleSide });
    const geo = new THREE.PlaneGeometry(W, H);
    geo.translate(0, H / 2 - FEET_DROP, 0);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.castShadow = true;
    this.mesh.customDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: this.tex,
      alphaTest: 0.5,
    });
    this.group.add(this.mesh);

    // flame aura behind the player
    this.fxCell = assets.atlas.fx.cell;
    this.fxW = assets.atlas.fx.sheet.w;
    this.fxH = assets.atlas.fx.sheet.h;
    this.auraTex = assets.fx.clone();
    this.auraTex.needsUpdate = true;
    this.auraMat = new THREE.MeshBasicMaterial({
      map: this.auraTex,
      transparent: true,
      depthWrite: false,
      color: new THREE.Color(1, 0.55, 0.3),
    });
    const ageo = new THREE.PlaneGeometry(2.6, 3.0);
    ageo.translate(0, 1.5 - FEET_DROP, -0.05);
    this.aura = new THREE.Mesh(ageo, this.auraMat);
    this.aura.visible = false;
    this.group.add(this.aura);

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshBasicMaterial({ map: assets.shadow, transparent: true, depthWrite: false, opacity: 0.8 }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.02;
  }

  addTo(scene: THREE.Scene) {
    scene.add(this.group);
    scene.add(this.shadow);
  }

  private setFrame(key: string) {
    const f = this.atlas.frames[key];
    if (!f) return;
    const { w, h } = this.atlas.sheet;
    this.tex.repeat.set(f.w / w, f.h / h);
    this.tex.offset.set(f.x / w, 1 - (f.y + f.h) / h);
  }

  private setAuraFrame(frame: number) {
    const c = this.fxCell;
    this.auraTex.repeat.set(c / this.fxW, c / this.fxH);
    this.auraTex.offset.set(((frame % 8) * c) / this.fxW, 1 - c / this.fxH); // row 0 (fire)
  }

  /**
   * @param facing  yaw of the player's facing vector (cos,sin in x,z)
   * @param frame   frame index inside the animation
   * @param lift    total height above the floor (m)
   * @param tilt    roll (radians) used for the ankle-broken fall
   */
  update(opts: {
    x: number; z: number; lift: number; facing: number; anim: AnimName; frame: number;
    cam: THREE.Camera; tilt: number; squash: number; glow: number; aura: number; time: number; shadowScale: number;
  }) {
    const { x, z, cam } = opts;
    const dx = x - cam.position.x;
    const dz = z - cam.position.z;
    const dl = Math.hypot(dx, dz) || 1;
    const d = { x: dx / dl, z: dz / dl }; // camera -> player
    const r = { x: -d.z, z: d.x }; // camera right
    const fx = Math.cos(opts.facing);
    const fz = Math.sin(opts.facing);
    const fr = fx * r.x + fz * r.z;
    const fd = fx * d.x + fz * d.z;
    const alpha = Math.atan2(fr, -fd);
    const di = Math.min(4, Math.round(Math.abs(alpha) / (Math.PI / 4)));
    const flip = fr < 0 && di !== 0 && di !== 4;
    this.setFrame(`${opts.anim}_${di}_${Math.max(0, Math.min(this.atlas.framesPerAnim - 1, opts.frame))}`);

    this.group.position.set(x, opts.lift, z);
    // cylindrical billboard: rotate about Y so the quad faces the camera
    this.group.rotation.set(0, Math.atan2(cam.position.x - x, cam.position.z - z), 0);
    this.mesh.scale.set(flip ? -1 : 1, opts.squash, 1);
    this.mesh.rotation.z = opts.tilt;
    this.mesh.position.y = 0;

    // glow flash (HDR colour feeds the bloom pass)
    const g = 1 + opts.glow * 0.9;
    this.mat.color.setRGB(g, g * (1 + opts.glow * 0.1), g);
    this.aura.visible = opts.aura > 0.01;
    if (this.aura.visible) {
      this.auraMat.opacity = Math.min(1, opts.aura);
      this.setAuraFrame(Math.floor(opts.time * 14) % 8);
      this.aura.scale.set(1 + 0.06 * Math.sin(opts.time * 30), 1 + 0.08 * Math.sin(opts.time * 23), 1);
    }
    this.shadow.position.x = x;
    this.shadow.position.z = z;
    const s = opts.shadowScale * (1 - Math.min(0.5, opts.lift * 0.35));
    this.shadow.scale.set(s, s, 1);
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - Math.min(0.6, opts.lift * 0.4));
  }

  dispose() {
    this.tex.dispose();
    this.auraTex.dispose();
    this.mat.dispose();
    this.auraMat.dispose();
    this.mesh.geometry.dispose();
    this.aura.geometry.dispose();
    this.shadow.geometry.dispose();
    (this.shadow.material as THREE.Material).dispose();
    (this.mesh.customDepthMaterial as THREE.Material).dispose();
  }
}
