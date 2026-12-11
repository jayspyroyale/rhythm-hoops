/* Thin wrapper around the YouTube IFrame Player API. */
interface YTPlayer {
  loadVideoById(id: string): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  setVolume(v: number): void;
  destroy(): void;
}

interface YTGlobal {
  Player: new (el: HTMLElement | string, opts: unknown) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export function parseYouTubeId(input: string): string | null {
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`);
    if (u.hostname.includes("youtu.be")) return u.pathname.slice(1).split("/")[0] || null;
    const v = u.searchParams.get("v");
    if (v) return v;
    const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/);
    if (m) return m[2];
  } catch {
    /* not a URL */
  }
  return null;
}

let apiPromise: Promise<YTGlobal> | null = null;
function loadApi(): Promise<YTGlobal> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      if (window.YT) resolve(window.YT);
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.onerror = () => {
      apiPromise = null;
      reject(new Error("Could not load the YouTube IFrame API (offline or blocked?)"));
    };
    document.head.appendChild(tag);
  });
  return apiPromise;
}

export class YouTubeController {
  private player: YTPlayer | null = null;
  private ready = false;
  private pending: string | null = null;
  private resumeAfterPause = false;
  playing = false;
  /** fires on PLAYING(1) / anything else */
  onPlayingChange: ((playing: boolean) => void) | null = null;
  onError: ((msg: string) => void) | null = null;

  constructor(private host: HTMLElement) {}

  async load(urlOrId: string): Promise<boolean> {
    const id = parseYouTubeId(urlOrId);
    if (!id) {
      this.onError?.("That doesn't look like a YouTube link.");
      return false;
    }
    const YT = await loadApi();
    if (this.player && this.ready) {
      this.player.loadVideoById(id);
      return true;
    }
    this.pending = id;
    if (!this.player) {
      const mount = document.createElement("div");
      this.host.appendChild(mount);
      this.player = new YT.Player(mount, {
        width: "320",
        height: "180",
        videoId: id,
        playerVars: { playsinline: 1, rel: 0, controls: 0, origin: window.location.origin },
        events: {
          onReady: () => {
            this.ready = true;
            if (this.pending) this.player?.loadVideoById(this.pending);
            this.pending = null;
            this.player?.playVideo();
          },
          onStateChange: (e: { data: number }) => {
            const p = e.data === 1;
            if (p !== this.playing) {
              this.playing = p;
              this.onPlayingChange?.(p);
            }
          },
          onError: (e: { data: number }) =>
            this.onError?.(
              e.data === 101 || e.data === 150
                ? "That video's owner blocks embedding. Try another link."
                : e.data === 100
                  ? "That video is private or removed."
                  : `YouTube could not play that video (error ${e.data}).`,
            ),
        },
      });
    }
    return true;
  }

  /** pause with the game and carry on afterwards only if it was playing */
  setPaused(paused: boolean) {
    if (!this.player || !this.ready) return;
    if (paused) {
      this.resumeAfterPause = this.playing;
      if (this.playing) this.player.pauseVideo();
    } else if (this.resumeAfterPause) {
      this.resumeAfterPause = false;
      this.player.playVideo();
    }
  }

  stop() {
    if (this.player && this.ready && this.playing) this.player.pauseVideo();
  }

  getTime(): number {
    try {
      return this.player && this.ready ? this.player.getCurrentTime() : 0;
    } catch {
      return 0;
    }
  }

  isPlaying() {
    return this.playing;
  }

  toggle() {
    if (!this.player || !this.ready) return;
    if (this.playing) this.player.pauseVideo();
    else this.player.playVideo();
  }

  setVolume(v: number) {
    if (this.player && this.ready) this.player.setVolume(Math.round(v * 100));
  }

  destroy() {
    try {
      this.player?.destroy();
    } catch {
      /* ignore */
    }
    this.player = null;
    this.ready = false;
    this.host.innerHTML = "";
  }
}
