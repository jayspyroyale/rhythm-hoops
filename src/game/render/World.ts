import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { BALL_R, BOARD_HALF_W, BOARD_X, BOARD_Y0, BOARD_Y1, HALF_L, HALF_W, HOOP_X, RIM_R, RIM_Y } from "../constants";
import type { Assets } from "./assets";

const INK = 0x16161a;
const ORANGE = 0xec5428;

/** A plain white arena: one lane, one hoop. Everything reads through shadow and the sprites. */
export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  readonly ballMesh: THREE.Mesh;
  private ballMat: THREE.MeshStandardMaterial;
  private net: THREE.Mesh;
  private netKick = 0;
  private ringTarget: THREE.Mesh;
  private ringApproach: THREE.Mesh;
  private ringTargetMat: THREE.MeshBasicMaterial;
  private ringApproachMat: THREE.MeshBasicMaterial;
  private ringFill: THREE.Mesh;
  private ringFillMat: THREE.MeshBasicMaterial;
  private ringRipple: THREE.Mesh;
  private ringRippleMat: THREE.MeshBasicMaterial;
  private ringFlash = 0;
  private ringFlashColor = new THREE.Color(INK);
  bloomBase = 0.0;

  constructor(readonly canvas: HTMLCanvasElement, private assets: Assets) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.NoToneMapping;

    this.scene.background = new THREE.Color(0xf3f3f1);
    this.scene.fog = new THREE.Fog(0xf3f3f1, 26, 64);
    this.camera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);
    this.camera.position.set(-18, 5, 0);

    this.buildLights();
    this.buildRoom();
    this.buildHoop();
    this.net = this.scene.getObjectByName("net") as THREE.Mesh;

    this.ballMat = new THREE.MeshStandardMaterial({ map: assets.ball, roughness: 0.6, metalness: 0, emissive: new THREE.Color(0xff5a10), emissiveIntensity: 0 });
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 28, 18), this.ballMat);
    this.ballMesh.castShadow = true;
    this.scene.add(this.ballMesh);

    this.ringTargetMat = new THREE.MeshBasicMaterial({ color: INK, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.ringApproachMat = new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.ringTarget = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.0, 64), this.ringTargetMat);
    this.ringApproach = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.0, 64), this.ringApproachMat);
    this.ringFillMat = new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, depthWrite: false, opacity: 0 });
    this.ringFill = new THREE.Mesh(new THREE.CircleGeometry(1, 48), this.ringFillMat);
    this.ringRippleMat = new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.ringRipple = new THREE.Mesh(new THREE.RingGeometry(0.93, 1.0, 64), this.ringRippleMat);
    for (const m of [this.ringTarget, this.ringApproach, this.ringFill, this.ringRipple]) {
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 5;
      this.scene.add(m);
    }

    const size = new THREE.Vector2();
    r.getSize(size);
    const rt = new THREE.WebGLRenderTarget(size.x || 2, size.y || 2, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x || 2, size.y || 2), 0.0, 0.4, 0.98);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xe0e0e4, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(-10, 22, 8);
    sun.target.position.set(2, 0, 0);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -24; sc.right = 24; sc.top = 14; sc.bottom = -14; sc.near = 1; sc.far = 70;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = 4;
    this.scene.add(sun, sun.target);
  }

  private buildRoom() {
    const floorMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ef, roughness: 0.95, metalness: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(160, 100), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // faint lane edges + start line: the only markings in the room
    const line = new THREE.MeshBasicMaterial({ color: 0xc4c4c0 });
    const mk = (w: number, d: number, x: number, z: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), line);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, 0.005, z);
      this.scene.add(m);
    };
    mk(HALF_L * 2 + 1.8, 0.07, 0, HALF_W + 0.9);
    mk(HALF_L * 2 + 1.8, 0.07, 0, -HALF_W - 0.9);
    mk(0.07, HALF_W * 2 + 1.8, -11, 0);

    // backstop wall behind the hoop
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(240, 60), new THREE.MeshBasicMaterial({ color: 0xeaeae7 }));
    wall.position.set(HALF_L + 3.2, 20, 0);
    wall.rotation.y = -Math.PI / 2;
    this.scene.add(wall);
  }

  private buildHoop() {
    const frame = new THREE.MeshStandardMaterial({ color: INK, roughness: 0.6, metalness: 0.3 });
    const rimMat = new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.4 });
    const glass = new THREE.MeshStandardMaterial({ color: 0xdfe9f2, transparent: true, opacity: 0.38, roughness: 0.1, depthWrite: false });
    const g = new THREE.Group();
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.05, BOARD_Y1 - BOARD_Y0, BOARD_HALF_W * 2), glass);
    board.position.set(BOARD_X, (BOARD_Y0 + BOARD_Y1) / 2, 0);
    board.castShadow = true;
    g.add(board);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(board.geometry), new THREE.LineBasicMaterial({ color: INK }));
    edges.position.copy(board.position);
    g.add(edges);
    const tgt = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.06, 0.45, 0.59)), new THREE.LineBasicMaterial({ color: ORANGE }));
    tgt.position.set(BOARD_X - 0.02, RIM_Y + 0.22, 0);
    g.add(tgt);
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.4, 0.3), frame);
    pole.position.set(HALF_L + 1.7, 1.7, 0);
    pole.castShadow = true;
    g.add(pole);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(HALF_L + 1.7 - BOARD_X, 0.18, 0.22), frame);
    arm.position.set((HALF_L + 1.7 + BOARD_X) / 2, BOARD_Y1 - 0.1, 0);
    g.add(arm);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(RIM_R, 0.025, 10, 32), rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(HOOP_X, RIM_Y, 0);
    rim.castShadow = true;
    g.add(rim);
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(BOARD_X - HOOP_X - RIM_R, 0.04, 0.12), rimMat);
    bracket.position.set(HOOP_X + RIM_R + (BOARD_X - HOOP_X - RIM_R) / 2, RIM_Y, 0);
    g.add(bracket);
    const geo = new THREE.CylinderGeometry(RIM_R, RIM_R * 0.55, 0.45, 14, 4, true);
    geo.translate(0, -0.225, 0);
    const net = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x55555c, wireframe: true, transparent: true, opacity: 0.9 }));
    net.name = "net";
    net.position.set(HOOP_X, RIM_Y, 0);
    g.add(net);
    this.scene.add(g);
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  pointScale() {
    const h = this.renderer.getDrawingBufferSize(new THREE.Vector2()).y;
    return h / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
  }

  /** squash 0..1: how flat the ball is against the floor */
  setBall(pos: THREE.Vector3, spin: number, heat: number, squash: number, yaw: number) {
    this.ballMesh.position.copy(pos);
    this.ballMesh.rotation.set(0, yaw, spin);
    this.ballMesh.scale.set(1 + squash * 0.12, 1 - squash * 0.22, 1 + squash * 0.12);
    this.ballMat.emissiveIntensity = heat * 1.2;
  }

  kickNet() {
    this.netKick = 1;
  }

  /**
   * Beat ring around the player's feet. The orange ring closes on the ink ring exactly on the beat, the target fills
   * orange while a press would count, and a ripple leaves the target on every beat.
   */
  setRing(x: number, z: number, phase01: number, visible: boolean, overdrive: boolean, inWindow: boolean) {
    this.ringTarget.visible = this.ringApproach.visible = this.ringFill.visible = this.ringRipple.visible = visible;
    if (!visible) return;
    this.ringFlash = Math.max(0, this.ringFlash - 0.05);
    const pulse = 1 + 0.18 * Math.exp(-phase01 * 9);
    this.ringTargetMat.color.set(overdrive ? ORANGE : INK).lerp(this.ringFlashColor, this.ringFlash);
    this.ringTarget.position.set(x, 0.02, z);
    this.ringApproach.position.set(x, 0.025, z);
    this.ringFill.position.set(x, 0.018, z);
    this.ringRipple.position.set(x, 0.022, z);
    this.ringTarget.scale.setScalar(0.85 * pulse);
    this.ringTargetMat.opacity = 0.35 + 0.5 * Math.exp(-phase01 * 6) + this.ringFlash * 0.3;
    this.ringApproach.scale.setScalar((1 + 1.7 * (1 - phase01)) * 0.85);
    this.ringApproachMat.opacity = Math.min(0.9, 0.1 + phase01 * 0.9);
    this.ringFill.scale.setScalar(0.85);
    this.ringFillMat.opacity = inWindow ? 0.42 : 0;
    this.ringRipple.scale.setScalar(0.85 + phase01 * 2.4);
    this.ringRippleMat.opacity = Math.pow(1 - phase01, 3) * 0.7;
  }

  flashRing(color: THREE.ColorRepresentation) {
    this.ringFlashColor.set(color);
    this.ringFlash = 1;
  }

  update(dt: number, time: number, beatPulse: number, overdrive: number) {
    this.netKick = Math.max(0, this.netKick - dt * 1.6);
    const k = this.netKick;
    this.net.scale.set(1 + k * 0.1 * Math.sin(time * 40), 1 + k * 0.35, 1 + k * 0.1 * Math.cos(time * 40));
    this.bloom.strength = this.bloomBase + overdrive * 0.12 + beatPulse * 0.0;
  }

  render() {
    this.composer.render();
  }

  dispose() {
    this.composer.dispose();
    this.renderer.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
  }
}
