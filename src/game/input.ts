export interface InputFrame {
  move: { x: number; y: number }; // x = right, y = forward (screen up)
  sprint: boolean;
  /** mouse position in NDC (-1..1), or null if the gamepad is the active device */
  mouseNdc: { x: number; y: number } | null;
  /** right-stick aim (x right, y forward) when the pad is active and the stick is deflected */
  padAim: { x: number; y: number } | null;
  shootDown: boolean;
  shootUp: boolean;
  shootHeld: boolean;
  pass: boolean;
  dribble: boolean;
  pause: boolean;
  tShootDown: number;
  tShootUp: number;
  tPass: number;
  tDribble: number;
  usingPad: boolean;
}

const DEAD = 0.2;

export class Input {
  private keys = new Set<string>();
  private mouse = { x: 0, y: 0, seen: false };
  private shootHeld = false;
  private pend = { shootDown: false, shootUp: false, pass: false, dribble: false, pause: false };
  private t = { shootDown: 0, shootUp: 0, pass: 0, dribble: 0 };
  private padPrev: boolean[] = [];
  private usingPad = false;
  private disposers: Array<() => void> = [];

  /** @param clock returns the audio clock (seconds) so action timestamps share the beat timeline. */
  constructor(private el: HTMLElement, private clock: () => number) {
    const on = <K extends keyof WindowEventMap>(t: Window, k: K, f: (e: WindowEventMap[K]) => void) => {
      t.addEventListener(k, f as EventListener);
      this.disposers.push(() => t.removeEventListener(k, f as EventListener));
    };
    const typing = (e: Event) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    };
    on(window, "keydown", (e) => {
      if (typing(e)) return;
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      this.usingPad = false;
      if (e.code === "Space") this.fire("dribble");
      if (e.code === "Escape" || e.code === "KeyP") this.pend.pause = true;
    });
    on(window, "keyup", (e) => this.keys.delete(e.code));
    on(window, "blur", () => {
      this.keys.clear();
      this.shootHeld = false;
    });
    on(window, "mousemove", (e) => {
      const r = this.el.getBoundingClientRect();
      this.mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.mouse.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      this.mouse.seen = true;
      this.usingPad = false;
    });
    const down = (e: MouseEvent) => {
      if (!this.el.contains(e.target as Node)) return;
      this.usingPad = false;
      if (e.button === 0) {
        this.shootHeld = true;
        this.fire("shootDown");
      } else if (e.button === 2) this.fire("pass");
    };
    const up = (e: MouseEvent) => {
      if (e.button === 0 && this.shootHeld) {
        this.shootHeld = false;
        this.fire("shootUp");
      }
    };
    on(window, "mousedown", down);
    on(window, "mouseup", up);
    const ctx = (e: Event) => {
      if (this.el.contains(e.target as Node)) e.preventDefault();
    };
    on(window, "contextmenu", ctx);
  }

  private fire(k: "shootDown" | "shootUp" | "pass" | "dribble") {
    this.pend[k] = true;
    this.t[k] = this.clock();
  }

  poll(): InputFrame {
    // keyboard
    let mx = 0;
    let my = 0;
    if (this.keys.has("KeyW")) my += 1;
    if (this.keys.has("KeyS")) my -= 1;
    if (this.keys.has("KeyD")) mx += 1;
    if (this.keys.has("KeyA")) mx -= 1;
    let sprint = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    let padAim: { x: number; y: number } | null = null;

    // gamepad
    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = Array.from(pads).find((p) => p && p.connected);
    if (gp) {
      const ax = (i: number) => {
        const v = gp.axes[i] ?? 0;
        return Math.abs(v) < DEAD ? 0 : v;
      };
      const lx = ax(0);
      const ly = -ax(1);
      const rx = ax(2);
      const ry = -ax(3);
      const b = (i: number) => !!gp.buttons[i]?.pressed;
      const cur = gp.buttons.map((x) => x.pressed);
      const edge = (i: number) => !!cur[i] && !this.padPrev[i];
      const rel = (i: number) => !cur[i] && !!this.padPrev[i];
      const tNow = this.clock();
      let active = lx !== 0 || ly !== 0 || rx !== 0 || ry !== 0 || cur.some(Boolean);
      if (lx !== 0 || ly !== 0) {
        mx = lx;
        my = ly;
      }
      sprint = sprint || b(6) || b(10);
      if (rx !== 0 || ry !== 0) padAim = { x: rx, y: ry };
      if (edge(7)) {
        this.pend.shootDown = true;
        this.t.shootDown = tNow;
        this.shootHeld = true;
      }
      if (rel(7)) {
        this.pend.shootUp = true;
        this.t.shootUp = tNow;
        this.shootHeld = false;
      }
      if (edge(5) || edge(2)) {
        this.pend.pass = true;
        this.t.pass = tNow;
      }
      if (edge(0)) {
        this.pend.dribble = true;
        this.t.dribble = tNow;
      }
      if (edge(9)) this.pend.pause = true;
      if (active) this.usingPad = true;
      this.padPrev = cur;
      active = false;
    }

    const len = Math.hypot(mx, my);
    if (len > 1) {
      mx /= len;
      my /= len;
    }
    const f: InputFrame = {
      move: { x: mx, y: my },
      sprint,
      mouseNdc: this.mouse.seen && !this.usingPad ? { x: this.mouse.x, y: this.mouse.y } : null,
      padAim,
      shootDown: this.pend.shootDown,
      shootUp: this.pend.shootUp,
      shootHeld: this.shootHeld,
      pass: this.pend.pass,
      dribble: this.pend.dribble,
      pause: this.pend.pause,
      tShootDown: this.t.shootDown,
      tShootUp: this.t.shootUp,
      tPass: this.t.pass,
      tDribble: this.t.dribble,
      usingPad: this.usingPad,
    };
    this.pend = { shootDown: false, shootUp: false, pass: false, dribble: false, pause: false };
    return f;
  }

  dispose() {
    this.disposers.forEach((d) => d());
    this.disposers = [];
  }
}
