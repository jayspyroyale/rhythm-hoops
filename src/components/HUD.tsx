"use client";

import { useEffect, useRef, useState } from "react";
import type { Game } from "@/game/Game";
import type { HudState } from "@/game/types";
import { GOOD_WINDOW } from "@/game/constants";
import MusicPanel from "./MusicPanel";

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Ticks slide in from both sides and meet the centre line on the beat (60fps via refs, not React state). */
function BeatBar({ game }: { game: Game }) {
  const root = useRef<HTMLDivElement>(null);
  const ticks = useRef<HTMLDivElement[]>([]);
  const zone = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const el = root.current;
      if (!el) return;
      const half = el.clientWidth / 2;
      const bp = game.beat.beatPos();
      const f = bp - Math.floor(bp);
      const span = 2;
      const scale = half / span;
      ticks.current.forEach((t, i) => {
        if (!t) return;
        const d = 1 - f + Math.floor(i / 2);
        t.style.transform = `translateX(${(i % 2 ? 1 : -1) * d * scale}px)`;
        t.style.opacity = String(Math.max(0, 1 - d / span));
      });
      if (zone.current) {
        const win = Math.min(GOOD_WINDOW, game.beat.spb * 0.22) * game.beat.windowScale;
        zone.current.style.width = `${(win * 2 * scale) / game.beat.spb}px`;
      }
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [game]);

  return (
    <div className="beatbar" ref={root}>
      <div className="rail" />
      <div className="zone" ref={zone} />
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="tick" ref={(e) => { if (e) ticks.current[i] = e; }} style={{ left: "50%" }} />
      ))}
      <div className="target" />
    </div>
  );
}

/** Edge flash on every beat: you can feel the pulse in your peripheral vision. */
function EdgePulse({ game }: { game: Game }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const el = ref.current;
      if (!el) return;
      const p = game.pulse;
      el.style.opacity = String(p * (game.match.flow.active ? 1 : 0.8));
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [game]);
  return <div className="edge" ref={ref} />;
}

/** The shot minigame: three beats of the song. A ring closes on each target exactly on its beat. */
function ShotGame({ game }: { game: Game }) {
  const root = useRef<HTMLDivElement>(null);
  const targets = useRef<HTMLDivElement[]>([]);
  const rings = useRef<HTMLDivElement[]>([]);
  const cap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const el = root.current;
      const mini = game.match.mini;
      if (!el) return;
      el.style.display = mini ? "" : "none";
      if (!mini) return;
      if (cap.current && cap.current.dataset.l !== mini.label) {
        cap.current.dataset.l = mini.label;
        cap.current.textContent = `${mini.label} \u00b7 tap on the beat`;
      }
      const bp = game.beat.beatPos();
      for (let i = mini.beats.length; i < 5; i++) if (targets.current[i]) targets.current[i].style.display = "none";
      mini.beats.forEach((b, i) => {
        const t = targets.current[i];
        const r = rings.current[i];
        if (!t || !r) return;
        t.style.display = "";
        const res = mini.results[i];
        t.className = `sg-t ${res ?? ""}`;
        const left = b - bp; // beats until this target
        if (res || left > 1.25) {
          r.style.opacity = "0";
          return;
        }
        r.style.opacity = String(Math.min(1, (1.25 - left) * 2));
        r.style.transform = `scale(${1 + Math.max(0, left) * 1.7})`;
      });
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [game]);

  return (
    <div className="sg" ref={root} style={{ display: "none" }}>
      <div className="sg-cap" ref={cap} />
      <div className="sg-row">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="sg-t" ref={(e) => { if (e) targets.current[i] = e; }}>
            <div className="sg-r" ref={(e) => { if (e) rings.current[i] = e; }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function HUD({ game, paused }: { game: Game; paused: boolean }) {
  const [h, setH] = useState<HudState>(() => ({ ...game.hud }));
  const [showMusic, setShowMusic] = useState(false);

  useEffect(() => {
    const id = setInterval(() => {
      const s = game.hud;
      setH({ ...s, judgement: { ...s.judgement }, message: { ...s.message }, pops: [...s.pops] });
    }, 66);
    return () => clearInterval(id);
  }, [game]);

  const odReady = h.overdrive >= 99.5 && !h.overdriveActive;
  return (
    <div className="hud">
      <div className="dim" style={{ opacity: h.slow }} />
      <EdgePulse game={game} />
      <div className="track"><i style={{ width: `${h.progress * 100}%` }} /></div>

      <div className="score">
        <div className="v num">{h.score.toLocaleString()}</div>
        <div className="l">Level {h.level}</div>
      </div>

      <div className={`clock ${h.clock < 20 ? "low" : ""}`}>
        <div className="v num">{fmt(h.clock)}</div>
      </div>

      <div className="status">
        <div className="lives" aria-label={`${h.lives} lives`}>
          {[0, 1, 2].map((i) => <i key={i} className={i < h.lives ? "on" : ""} />)}
        </div>
        <button className="musicbtn" style={{ pointerEvents: "auto" }} onClick={(e) => { setShowMusic((v) => !v); e.currentTarget.blur(); }}>
          Music · {h.bpm.toFixed(0)} bpm
        </button>
        {showMusic && (
          <div className="musicpop" style={{ pointerEvents: "auto" }}>
            <MusicPanel game={game} />
          </div>
        )}
      </div>

      {h.message.t > 0 && (
        <div className="message" style={{ opacity: Math.min(1, h.message.t * 2) }}>{h.message.text}</div>
      )}
      {h.pops.map((p) => (
        <div
          key={p.id}
          className={`pop ${p.hot ? "hot" : ""}`}
          style={{ left: `${50 + p.x * 16}%`, ["--rot" as string]: `${p.rot}deg` }}
        >
          {p.text}
        </div>
      ))}
      <ShotGame game={game} />

      {h.judgement.t > 0 && (
        <div className="judge" style={{ opacity: h.judgement.t, color: h.judgement.kind === "perfect" ? "var(--accent)" : h.judgement.kind === "miss" ? "var(--mute)" : "var(--ink)" }}>
          {h.judgement.text}
        </div>
      )}
      <BeatBar game={game} />

      <div className={`flow ${h.overdriveActive ? "od" : ""}`}>
        <div className="v num">×{h.mult.toFixed(1)}</div>
        <div className="l">{h.combo} in a row</div>
      </div>

      <div className={`od ${h.overdriveActive ? "on" : odReady ? "ready" : ""}`}>
        <div className="l"><span>Overdrive</span><span className="num">{Math.round(h.overdrive)}</span></div>
        <div className="bar"><i style={{ width: `${h.overdrive}%` }} /></div>
      </div>

      <div className="hint">Space on the pulse for a dribble move · left click to shoot, then tap three beats · Esc to pause</div>

      {paused && (
        <div className="screen veil" style={{ pointerEvents: "auto" }}>
          <div className="final">
            <h2>Paused</h2>
            <div className="big">Paused</div>
            <p>Esc or the button to continue.</p>
            <button className="start" style={{ marginTop: 0 }} onClick={(e) => { game.togglePause(); e.currentTarget.blur(); }}>Resume</button>
          </div>
        </div>
      )}
    </div>
  );
}
