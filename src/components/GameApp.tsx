"use client";

import { useEffect, useRef, useState } from "react";
import { Game } from "@/game/Game";
import type { HudState } from "@/game/types";
import HUD from "./HUD";
import MusicPanel from "./MusicPanel";

export default function GameApp() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [phase, setPhase] = useState<HudState["phase"]>("menu");
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [final, setFinal] = useState({ score: 0, level: 1, style: 0 });

  useEffect(() => {
    let g: Game | null = null;
    let dead = false;
    Game.create(canvasRef.current!, hostRef.current!)
      .then((created) => {
        if (dead) {
          created.dispose();
          return;
        }
        g = created;
        g.onPhase = (p) => {
          setPhase(p);
          if (p === "over") setFinal({ score: g!.hud.score, level: g!.hud.level, style: g!.hud.style });
        };
        setGame(g);
        (window as unknown as { __game?: Game }).__game = g;
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      dead = true;
      g?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!game) return;
    const id = setInterval(() => setPaused(game.paused), 120);
    return () => clearInterval(id);
  }, [game]);

  const start = async () => {
    if (!game) return;
    (document.activeElement as HTMLElement | null)?.blur();
    await game.startMatch();
  };

  return (
    <div className="stage" ref={hostRef}>
      <canvas ref={canvasRef} tabIndex={-1} />
      {error && <div className="center-msg">{error}</div>}
      {!game && !error && <div className="center-msg">Loading</div>}

      {game && phase === "menu" && (
        <div className="screen">
          <div className="sheet">
            <h1>Rhythm Hoops</h1>
            <p className="lede">Run the lane past a line of defenders and finish at the rim. Every move lands harder when it is on the beat.</p>
            <div>
              <h2>Controls</h2>
              <dl className="keys">
                <div><dt>WASD</dt><dd>Move</dd></div>
                <div><dt>Shift</dt><dd>Sprint</dd></div>
                <div><dt>Space</dt><dd>Dribble move: crossover, spin, behind the back or between the legs, depending on where you are heading</dd></div>
                <div><dt>Left click</dt><dd>Shoot. Time slows and three beats of the song appear: tap each one as its ring closes. Near the rim at speed it becomes a dunk</dd></div>
                <div><dt>Gamepad</dt><dd>Left stick move, RT shoot, A dribble move, LT sprint</dd></div>
              </dl>
              <h2>Scoring</h2>
              <dl className="keys">
                <div><dt>On the beat</dt><dd>Perfect moves floor nearby defenders and give you a burst of speed</dd></div>
                <div><dt>Overdrive</dt><dd>Fill the meter and the ball catches fire. Defenders cannot take it, and dunks shake the floor</dd></div>
                <div><dt>Lives</dt><dd>Three. A stripped ball costs one and sends you back to the line</dd></div>
              </dl>
            </div>
            <div>
              <h2>Music</h2>
              <MusicPanel game={game} />
              <button className="start" style={{ marginTop: 28 }} onClick={start}>Start</button>
            </div>
          </div>
        </div>
      )}

      {game && (phase === "live" || phase === "over") && <HUD game={game} paused={paused} />}

      {game && phase === "over" && (
        <div className="screen veil">
          <div className="final">
            <h2>Run over</h2>
            <div className="big num">{final.score.toLocaleString()}</div>
            <p>Reached level {final.level} · {final.style.toLocaleString()} style points</p>
            <button className="start" style={{ marginTop: 0 }} onClick={start}>Run again</button>
          </div>
        </div>
      )}
    </div>
  );
}
