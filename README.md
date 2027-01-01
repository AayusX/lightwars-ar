# Light Wars AR — Real World Laser Tag

Turn your physical room, yard, or hallway into a live-action laser tag arena
using only your smartphone's camera and motion sensors — no infrared vests,
headsets, or external hardware. The real camera feed stays visible; virtual
3D characters, laser beams, impact particles and elimination physics are
rendered over it, and friends are recognized by the QR marker each player
displays. Built to stay as light as possible for **2 GB RAM phones**:
Three.js, Socket.IO, QR scanning/generation are all lazy-loaded chunks —
the lobby itself ships ~19 KB gzipped.

> Status: AR team battle prototype (v0.3) — phases 1–7 below, desktop +
> phone tested. Solo drone waves remain as practice mode.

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
index.html          lobby (name, mode, blaster, marker) · game screen · podium
src/main.ts         solo engine + AR wiring: camera, loop, input, audio
src/ar/engine.ts    Three.js scene: characters, raycast hits, bursts, cells
src/ar/character.ts procedural 3D character rig + animations (lazy three)
src/ar/scanner.ts   QR marker detection (BarcodeDetector / lazy jsQR)
src/ar/session.ts   Socket.IO client session (lazy socket.io-client)
src/game/logic.ts   pure rules: weapons, heat, drone waves, hit tests
src/game/ar.ts      pure AR helpers: marker codec, smoothing, cell physics
src/game/multiplayer.ts protocol types, teams, team scores
server.mjs          Socket.IO relay: rooms, teams, validation, timer
tests/              pure rule tests (node, no DOM)
```

## AR implementation status (phases)

1. **Camera overlay** — live feed (640×480) with transparent WebGL + 2D FX layers above it. ✅
2. **Marker recognition** — each player shows a QR (`My marker`); opponents
   detect it with the native `BarcodeDetector` (Android Chrome) or a
   lazy-loaded jsQR fallback, throttled to ~6 fps on a downscaled frame. ✅
3. **Virtual character over marker** — Three.js character (procedural idle/
   walk animation, team colours) placed at the smoothed marker position;
   last-known ghost from the synced anchor when the marker leaves frame. ✅
4. **Projectiles & impacts** — centre-aim raycast into the 3D characters,
   beam tracer, particle bursts, hit knockback + visor flash. ✅
5. **Elimination + dropped objects** — character falls with ease-out to the
   floor, an energy cell drops with gravity, bounces and settles; synced
   to the whole room by the server's elim event. ✅
6. **Socket.IO multiplayer** — `server.mjs` relay: teams auto-balanced,
   server-validated shots (rate/alive/team checks), authoritative health/
   score/respawn, 5-minute match timer + podium. ✅
7. **Shared anchors** — marker positions are per-viewer (each phone sees the
   marker where it is in *its* frame); anchors/health/events are the shared
   state. True world-space SLAM anchors need WebXR and are device-gated. 🚧
8. **Polish/perf** — DPR caps, lazy chunks (Three.js 197 KB gz only loads
   in AR multiplayer; jsQR 48 KB gz only without BarcodeDetector),
   no shadow filters in the hot loop. Ongoing.

Not yet: WebXR native AR (Android Chrome experimental), depth-based cover,
pose detection. The reference app's body/depth AI (YOLOX/RTMPose-class) is
far too heavy for a 2 GB browser budget; QR markers are the deliberate
lightweight substitute that still gives real recognition.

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
