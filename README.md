# Light Wars AR — Laser Tag Party

Turn your physical room, yard, or hallway into a live-action laser tag arena
using only your smartphone's camera and motion sensors — no infrared vests,
headsets, or external hardware. This is an independent, lightweight web
implementation inspired by that concept, engineered to run smoothly on
**even 2 GB RAM phones**.

> Status: playable solo prototype (v0.1). Multiplayer is roadmap, see below.

## Play it

```bash
npm install
npm run dev     # then open the printed URL on your phone (same Wi-Fi)
npm run build   # production bundle in dist/
npm test        # pure game-rule tests
```

Camera access needs a secure context: `localhost` works on desktop, phones
need HTTPS (any static host, or `npx vite --host` behind a tunnel). Without
camera permission the game still runs on a practice backdrop.

## How it plays

- **Your phone is the blaster.** The camera feed fills the screen; a virtual
  blaster, crosshair, and laser beams are overlaid on the real world.
- **You are the joystick.** There is no walk stick — you physically walk,
  duck behind furniture, and turn your body to aim. Device tilt adds parallax.
- **Controls:** big FIRE button (or tap / Space), Flash Bang / Smoke /
  Cooldown tacticals, heat management with overheat lockout.
- **Getting tagged:** screen flashes red and the shooter's Tag Card pops up.
- **Solo waves:** AI drones spawn into your room in escalating waves, with a
  tougher boss drone every fifth wave. Matches end on a local podium
  (top scores, stored on-device).

## Why it is light (the 2 GB budget)

| Budget | Rule |
| --- | --- |
| JS payload | < 120 KB gzipped total. No framework, no ML runtime in v0.1. |
| Rendering | One 2D canvas overlay. The camera video is composited by the GPU, never copied through JS. |
| Frame rate | Capped work per frame; heavy effects (glow) are pre-baked gradients, not per-pixel filters. |
| Memory | Backing store DPR capped at 1.5; beams/drones reused arrays; zero per-frame allocations in the hot loop. |
| Camera | 640×480 @ 24 fps ideal — enough for aim, gentle on sensor and battery. |
| Audio | Synthesized WebAudio blips. Zero audio assets. |

### Honest trade-offs vs. a native app

The reference experience uses on-device computer vision (depth estimation,
person/body-pose detection) so shots register against real bodies and real
furniture acts as cover. That stack (YOLOX/RTMPose-class models) is far too
heavy to bundle responsibly into a 2 GB web app, so v0.1 uses anchored
virtual drones with tilt parallax — the same *feel* and loop, at a fraction
of the weight. The roadmap below adds body detection as an **opt-in,
capability-gated** module (only loads on phones that can handle it).

## Architecture

```
index.html          lobby (name, blaster, podium) · game screen · end screen
src/main.ts         engine: camera, loop, rendering, input, audio, storage
src/style.css       all UI + blaster/HUD styling (no images)
src/game/logic.ts   pure rules: weapons, heat, waves, hit tests, parallax
tests/logic.test.ts rule tests (node, no DOM)
```

## Roadmap

1. **v0.2 — body targets:** opt-in lightweight pose detection (lazy-loaded,
   capability-gated, off by default on ≤2 GB devices) so friends become
   targets the same way drones are now.
2. **v0.3 — local multiplayer:** room-code lobbies over WebRTC data channels
   (free-for-all up to 4, then 3v3) syncing health/hits/timers; no server.
3. **v0.4 — depth cover:** manual "scan the room" calibration that marks
   walls/furniture zones where shots are blocked.
4. **Gunsmith-lite:** unlockable blasters (23 in the reference game) as pure
   stat cards — sights, barrels, batteries affecting shake/heat — with
   supply-drop rewards between matches.

## Privacy

Camera frames never leave the device in v0.1 (there is no backend at all).
Scores live in `localStorage`. No accounts, no telemetry, no ads.

## Research notes (sources behind the design)

- Core loop, Tag Cards, podium, tacticals (Flash Bang / Smoke / Cooldown),
  Onyx & Viper starters, 23-blaster gunsmith, drone waves with boss every
  few waves, solo boss cadence — from the Light Wars AR product guides and
  coverage linked in the project brief (lightwarsar.com, Sports Digest,
  PlayMods guides, India Today video).
- Known quirks respected in design: aim shake from motion sensors, dim
  light hurting tracking (we cap exposure expectations and keep the
  backdrop fallback), bystander confusion (future pose mode will require
  explicit "I am a player" opt-in shapes rather than any human silhouette).
