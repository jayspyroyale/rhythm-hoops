import * as THREE from "three";
import type { Assets } from "./assets";

export type FxRow = "fire" | "shockwave" | "spark" | "glow";
const ROW: Record<FxRow, number> = { fire: 0, shockwave: 1, spark: 2, glow: 3 };

const MAX = 700;

const vert = /* glsl */ `
attribute float aSize;
attribute vec4 aColor;
attribute vec2 aCell;
uniform float uScale;
varying vec4 vColor;
varying vec2 vCell;
void main() {
  vColor = aColor;
  vCell = aCell;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * uScale / max(0.1, -mv.z), 0.0, 512.0);
  gl_Position = projectionMatrix * mv;
}`;

const frag = /* glsl */ `
uniform sampler2D uMap;
varying vec4 vColor;
varying vec2 vCell;
void main() {
  vec2 uv = vec2((vCell.x + gl_PointCoord.x) / 8.0, 1.0 - (vCell.y + gl_PointCoord.y) / 4.0);
  vec4 t = texture2D(uMap, uv);
  gl_FragColor = vec4(t.rgb * vColor.rgb, t.a * vColor.a);
  if (gl_FragColor.a < 0.01) discard;
}`;

interface Emit {
  x: number; y: number; z: number;
  vx?: number; vy?: number; vz?: number;
  life: number; size: number; size1?: number;
  row: FxRow; color?: [number, number, number]; gravity?: number; drag?: number; fps?: number; alpha?: number;
}

/** One draw call GPU point-sprite particle pool, sampling the fx atlas. */
export class Particles {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private size = new Float32Array(MAX);
  private color = new Float32Array(MAX * 4);
  private cell = new Float32Array(MAX * 2);
  private vel = new Float32Array(MAX * 3);
  private age = new Float32Array(MAX);
  private life = new Float32Array(MAX);
  private s0 = new Float32Array(MAX);
  private s1 = new Float32Array(MAX);
  private grav = new Float32Array(MAX);
  private drag = new Float32Array(MAX);
  private fps = new Float32Array(MAX);
  private row = new Float32Array(MAX);
  private base = new Float32Array(MAX * 4);
  private next = 0;
  private mat: THREE.ShaderMaterial;
  private geo = new THREE.BufferGeometry();

  constructor(assets: Assets) {
    this.life.fill(0);
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aColor", new THREE.BufferAttribute(this.color, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("aCell", new THREE.BufferAttribute(this.cell, 2).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: assets.fx }, uScale: { value: 800 } },
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  emit(e: Emit) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    this.pos[i * 3] = e.x; this.pos[i * 3 + 1] = e.y; this.pos[i * 3 + 2] = e.z;
    this.vel[i * 3] = e.vx ?? 0; this.vel[i * 3 + 1] = e.vy ?? 0; this.vel[i * 3 + 2] = e.vz ?? 0;
    this.age[i] = 0;
    this.life[i] = e.life;
    this.s0[i] = e.size;
    this.s1[i] = e.size1 ?? e.size;
    this.grav[i] = e.gravity ?? 0;
    this.drag[i] = e.drag ?? 0;
    this.fps[i] = e.fps ?? 14;
    this.row[i] = ROW[e.row];
    const c = e.color ?? [1, 1, 1];
    this.base[i * 4] = c[0]; this.base[i * 4 + 1] = c[1]; this.base[i * 4 + 2] = c[2]; this.base[i * 4 + 3] = e.alpha ?? 1;
  }

  burst(x: number, y: number, z: number, n: number, speed: number, row: FxRow, color: [number, number, number], size = 0.4) {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const up = Math.random() * 0.8 + 0.1;
      const s = speed * (0.4 + Math.random() * 0.8);
      this.emit({
        x, y, z, vx: Math.cos(a) * s * (1 - up * 0.4), vy: up * s, vz: Math.sin(a) * s * (1 - up * 0.4),
        life: 0.5 + Math.random() * 0.4, size, size1: size * 0.2, row, color, gravity: 6, drag: 1.5, fps: 12,
      });
    }
  }

  update(dt: number, pointScale: number) {
    this.mat.uniforms.uScale.value = pointScale;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) {
        this.size[i] = 0;
        this.color[i * 4 + 3] = 0;
        continue;
      }
      this.age[i] += dt;
      const k = this.age[i] / this.life[i];
      if (k >= 1) {
        this.life[i] = 0;
        this.size[i] = 0;
        this.color[i * 4 + 3] = 0;
        continue;
      }
      const dr = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= dr; this.vel[i * 3 + 2] *= dr;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * dr - this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.pos[i * 3 + 1] < 0.02) this.pos[i * 3 + 1] = 0.02;
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * k;
      const fade = k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85;
      this.color[i * 4] = this.base[i * 4];
      this.color[i * 4 + 1] = this.base[i * 4 + 1];
      this.color[i * 4 + 2] = this.base[i * 4 + 2];
      this.color[i * 4 + 3] = this.base[i * 4 + 3] * fade;
      this.cell[i * 2] = Math.floor(this.age[i] * this.fps[i]) % 8;
      this.cell[i * 2 + 1] = this.row[i];
    }
    for (const a of ["position", "aSize", "aColor", "aCell"] as const) (this.geo.getAttribute(a) as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}

/** Expanding floor rings (the shockwave row of the fx atlas). */
export class Shockwaves {
  private waves: { mesh: THREE.Mesh; tex: THREE.Texture; age: number; life: number; radius: number; mat: THREE.MeshBasicMaterial }[] = [];
  private cell: number;
  private w: number;
  private h: number;

  constructor(scene: THREE.Scene, assets: Assets, n = 6) {
    this.cell = assets.atlas.fx.cell;
    this.w = assets.atlas.fx.sheet.w;
    this.h = assets.atlas.fx.sheet.h;
    for (let i = 0; i < n; i++) {
      const tex = assets.fx.clone();
      tex.needsUpdate = true;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, color: new THREE.Color(1, 1, 1) });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.06;
      mesh.visible = false;
      mesh.renderOrder = 4;
      scene.add(mesh);
      this.waves.push({ mesh, tex, age: 0, life: 0, radius: 1, mat });
    }
  }

  spawn(x: number, z: number, radius: number, life = 0.65, tint?: [number, number, number]) {
    const w = this.waves.find((v) => v.life <= 0) ?? this.waves[0];
    w.age = 0;
    w.life = life;
    w.radius = radius;
    w.mesh.position.set(x, 0.06, z);
    w.mesh.scale.setScalar(radius);
    w.mesh.visible = true;
    const t = tint ?? [1.5, 1.5, 1.5];
    w.mat.color.setRGB(t[0], t[1], t[2]);
  }

  update(dt: number) {
    for (const w of this.waves) {
      if (w.life <= 0) continue;
      w.age += dt;
      const k = w.age / w.life;
      if (k >= 1) {
        w.life = 0;
        w.mesh.visible = false;
        continue;
      }
      const f = Math.min(7, Math.floor(k * 8));
      w.tex.repeat.set(this.cell / this.w, this.cell / this.h);
      w.tex.offset.set((f * this.cell) / this.w, 1 - (2 * this.cell) / this.h); // row 1
    }
  }
}
