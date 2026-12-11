import * as THREE from "three";

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlayersAtlas {
  frame: { w: number; h: number };
  feetY: number;
  pixelsPerMeter: number;
  sheet: { w: number; h: number };
  dirs: number[];
  framesPerAnim: number;
  sheets: { team: "home" | "away"; skin: number; file: string }[];
  anims: Record<string, { row: number; fps: number; loop: boolean; frames: number }>;
  frames: Record<string, FrameRect>;
}

export interface Atlas {
  players: PlayersAtlas;
  fx: { cell: number; cols: number; rows: Record<string, number>; file: string; sheet: { w: number; h: number } };
  textures: Record<string, { file: string }>;
}

export interface Assets {
  atlas: Atlas;
  sheets: THREE.Texture[][]; // [team][skin]
  ball: THREE.Texture;
  shadow: THREE.Texture;
  fx: THREE.Texture;
}

export async function loadAssets(maxAniso: number): Promise<Assets> {
  const atlas: Atlas = await fetch("/assets/atlas.json").then((r) => {
    if (!r.ok) throw new Error("atlas.json missing - run `python generate_assets.py`");
    return r.json();
  });
  const loader = new THREE.TextureLoader();
  const load = (file: string, pixel: boolean, srgb = true) =>
    loader.loadAsync(`/assets/${file}`).then((t) => {
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.magFilter = pixel ? THREE.NearestFilter : THREE.LinearFilter;
      t.minFilter = pixel ? THREE.NearestFilter : THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = !pixel;
      t.anisotropy = pixel ? 1 : maxAniso;
      return t;
    });

  const sheets: THREE.Texture[][] = [[], []];
  await Promise.all(
    atlas.players.sheets.map(async (s) => {
      sheets[s.team === "home" ? 0 : 1][s.skin] = await load(s.file, true);
    }),
  );
  const [ball, shadow, fx] = await Promise.all([
    load(atlas.textures.ball.file, false),
    load(atlas.textures.shadow.file, false),
    load(atlas.fx.file, true),
  ]);
  ball.wrapS = THREE.RepeatWrapping;
  return { atlas, sheets, ball, shadow, fx };
}
