# Light Wars AR — Laser Tag Party

Turn your physical room, yard, or hallway into a live-action laser tag arena
using only your smartphone's camera and motion sensors — no infrared vests,
headsets, or external hardware. This is an independent, lightweight web
implementation inspired by that concept, engineered to run smoothly on
**even 2 GB RAM phones**.

> Status: playable solo + same-Wi-Fi multiplayer (v0.2).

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

## Multiplayer (same Wi-Fi)

1. On the computer everyone trusts, run `npm run server` (tiny relay on
   port 8787, no internet needed).
2. Each player opens the game page on their phone, picks
   **Multiplayer**, sets the relay address to that computer
   (e.g. `ws://192.168.1.10:8787`).
3. One player taps **Create room** (optionally enabling
   **Even Footing** — identical damage for everyone, the reference game's
   lobby rule) and shares the 4-letter code. Friends tap **Join** with it.
4. Everyone taps **Enter the arena**. Friends appear as named targets with
   live health bars in your camera view. Land a shot and their health
   drops on *their* phone immediately — the relay is authoritative for
   damage, eliminations (150 pts), and 5-second respawns. Up to 6 players.

Arena rules follow the reference game: **stand still and turn** (markers
sway gently; there is no running with the camera up), auto-refilling
heat instead of ammo pickups, and a private room — play at home, not in
public spaces.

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

1. **v0.3 — body targets:** opt-in lightweight pose detection (lazy-loaded,
   capability-gated, off by default on ≤2 GB devices) so friends become
   targets the same way drones are now; bystanders lock the trigger, like
   the reference solo mode.
2. **v0.4 — serverless sync:** WebRTC data channels with manual/QR pairing
   so rooms work without running the relay; teams (3v3) on top of rooms.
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
