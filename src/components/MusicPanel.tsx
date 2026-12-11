"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Game } from "@/game/Game";

type Tab = "synth" | "upload" | "youtube";

export default function MusicPanel({ game }: { game: Game }) {
  const [tab, setTab] = useState<Tab>("synth");
  const [status, setStatus] = useState("");
  const [err, setErr] = useState(false);
  const [bpmInput, setBpmInput] = useState(String(Math.round(game.beat.bpm)));
  const [offset, setOffset] = useState(0);
  const [vol, setVol] = useState(70);
  const [ytUrl, setYtUrl] = useState("");
  const [live, setLive] = useState({ bpm: game.beat.bpm, conf: game.beat.confidence, label: game.audio.label });
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = setInterval(() => setLive({ bpm: game.beat.bpm, conf: game.beat.confidence, label: game.audio.label }), 300);
    return () => clearInterval(id);
  }, [game]);

  const note = (s: string, bad = false) => {
    setStatus(s);
    setErr(bad);
  };

  const pickTab = useCallback(
    async (t: Tab) => {
      setTab(t);
      if (t === "synth") {
        await game.useSynth(112);
        setBpmInput("112");
        note("Built-in groove · 112 BPM. Perfectly in sync, no setup.");
      } else if (t === "upload") note("Choose an .mp3 / .wav — the beat is detected automatically.");
      else note("Paste a YouTube link, set the BPM (or tap it) and hit “Beat is now” on a downbeat.");
    },
    [game],
  );

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    note(`Analysing ${f.name}…`);
    try {
      const r = await game.useFile(f);
      setBpmInput(r.bpm.toFixed(1));
      note(
        r.confidence > 0.15
          ? `Detected ${r.bpm.toFixed(1)} BPM (confidence ${(r.confidence * 100).toFixed(0)}%). Nudge with Tap Tempo / the offset slider if it feels off.`
          : `Weak beat lock (${r.bpm.toFixed(1)} BPM). Live detection is refining it — or tap the tempo yourself.`,
        r.confidence <= 0.15,
      );
    } catch (e) {
      note(`Could not decode that file: ${(e as Error).message}`, true);
    }
  };

  const loadYt = async () => {
    game.yt.onError = (msg) => note(msg, true);
    note("Loading…");
    try {
      const ok = await game.useYouTube(ytUrl, parseFloat(bpmInput) || 120);
      if (ok) note("Playing. Tap the tempo (or type the BPM), then press “Beat is now” exactly on a downbeat.");
    } catch (e) {
      note((e as Error).message, true);
    }
  };

  const setBpm = (v: string) => {
    setBpmInput(v);
    const n = parseFloat(v);
    if (n >= 60 && n <= 200) game.beat.setBpm(n);
  };

  return (
    <div className="music" onKeyDown={(e) => e.stopPropagation()}>
      <div className="tabs">
        {(["synth", "upload", "youtube"] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => pickTab(t)}>
            {t === "synth" ? "Built-in" : t === "upload" ? "Upload" : "YouTube"}
          </button>
        ))}
      </div>

      {tab === "upload" && (
        <div className="row">
          <input ref={fileRef} type="file" accept="audio/*,.mp3,.wav" hidden onChange={(e) => onFile(e.target.files?.[0])} />
          <button className="btn solid" onClick={() => fileRef.current?.click()}>Choose audio file</button>
        </div>
      )}

      {tab === "youtube" && (
        <>
          <div className="row">
            <input type="text" placeholder="https://www.youtube.com/watch?v=…" value={ytUrl} onChange={(e) => setYtUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && loadYt()} />
            <button className="btn solid" onClick={loadYt}>Load</button>
          </div>
          <div className="row">
            <button className="btn" onClick={() => game.yt.toggle()}>Play / Pause</button>
            <button className="btn" onClick={() => game.syncBeatNow()}>Beat is now</button>
          </div>
        </>
      )}

      <div className="row">
        <label>BPM</label>
        <input type="number" min={60} max={200} step={0.1} value={bpmInput} onChange={(e) => setBpm(e.target.value)} />
        <button className="btn" onClick={() => setBpmInput(game.tapTempo().toFixed(1))}>Tap tempo</button>
        {tab !== "youtube" && <button className="btn" onClick={() => game.syncBeatNow()}>Beat is now</button>}
      </div>
      <div className="row">
        <label>Sync {offset > 0 ? "+" : ""}{offset}ms</label>
        <input type="range" min={-200} max={200} value={offset} onChange={(e) => { const v = +e.target.value; setOffset(v); game.beat.userOffset = v / 1000; }} />
      </div>
      <div className="row">
        <label>Volume</label>
        <input type="range" min={0} max={100} value={vol} onChange={(e) => { const v = +e.target.value; setVol(v); game.audio.setMusicVolume(v / 100); game.yt.setVolume(v / 100); }} />
      </div>
      <div className="readout">
        <span>{live.label}</span>
        <span>
          <b>{live.bpm.toFixed(1)}</b> BPM · lock {(live.conf * 100).toFixed(0)}%
        </span>
      </div>
      <div className={`note ${err ? "err" : ""}`}>{status}</div>
    </div>
  );
}
