# Rhythm Hoops

A rhythm-action basketball arcade game for the browser. Run a lane of defenders in a white arena and finish at the rim. Dribble moves and shots land harder when they are on the beat of your music.

Built with Next.js, TypeScript and Three.js. Player sprites are generated with Pillow.

## Play

- **WASD** move, **Shift** sprint
- **Space** dribble move, timed to the beat (watch the ripple under your feet)
- **Left click** shoot: time slows and you tap along to upcoming beats. Longer shots mean more beats and tighter timing
- Near the rim at speed, left click dunks
- Three lives. A stripped ball costs one. Baskets add time and a level

Music: built-in groove, upload an mp3/wav (tempo is detected), or paste a YouTube link and set the BPM (tap tempo, then "Beat is now" on a downbeat).

## Run locally

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Regenerate the sprites

The generated art in `public/assets` is committed. To rebuild it:

```bash
pip install pillow
python generate_assets.py
```

## License

MIT
