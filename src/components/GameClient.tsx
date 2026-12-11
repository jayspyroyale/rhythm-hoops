"use client";

import dynamic from "next/dynamic";

// The game touches WebGL, AudioContext and window at import time, so it must never render on the server.
const GameApp = dynamic(() => import("./GameApp"), {
  ssr: false,
  loading: () => <div className="center-msg">Loading…</div>,
});

export default function GameClient() {
  return <GameApp />;
}
