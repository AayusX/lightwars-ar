import './style.css';
import {
  TACTICALS,
  WEAPONS,
  applyShot,
  canFire,
  consumeAmmo,
  coolDown,
  createAmmo,
  finishReload,
  isReloading,
  startReload as startReloadAmmo,
  isHit,
  isOverheated,
  projectAnchor,
  seededRandom,
  waveComposition,
  type DroneSpec,
  type WeaponSpec,
} from './game/logic';
import {
  playerMarkerRadius,
  swayAnchor,
  type RemotePlayer,
  type ScoreLine,
  type Team,
} from './game/multiplayer';
import { decodeMarker, detectionToScreen, smoothPoint, encodeMarker, type ScreenPoint } from './game/ar';
import { GameSession } from './ar/session';
import { MarkerScanner, type MarkerDetection } from './ar/scanner';
import { ArEngine } from './ar/engine';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const lobby = $<HTMLElement>('lobby');
const gameScreen = $<HTMLElement>('game');
const endScreen = $<HTMLElement>('end');
const video = $<HTMLVideoElement>('cam');
const canvas = $<HTMLCanvasElement>('fx');
const ctx = canvas.getContext('2d')!;
const waveLabel = $<HTMLElement>('waveLabel');
const scoreLabel = $<HTMLElement>('scoreLabel');
const hpBar = $<HTMLElement>('hpBar');
const heatBar = $<HTMLElement>('heatBar');
const fireBtn = $<HTMLButtonElement>('fireBtn');
const banner = $<HTMLElement>('banner');
const tagCard = $<HTMLElement>('tagCard');
const tagCardName = $<HTMLElement>('tagCardName');
const pausedOverlay = $<HTMLElement>('pausedOverlay');

interface Drone {
  name: string;
  spec: DroneSpec;
  hp: number;
  ax: number; // world anchor, normalized
  ay: number;
  vx: number;
  vy: number;
  fireIn: number; // seconds until next shot at player
  stunLeft: number;
  spawnAt: number; // performance.now() when it appears
  seed: number;
}

interface Beam {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  born: number;
  life: number;
}

const state = {
  running: false,
  paused: false,
  weapon: WEAPONS.onyx as WeaponSpec,
  playerName: 'AayusX',
  hp: 100,
  heat: 0,
  lastShotAt: 0,
  score: 0,
  wave: 0,
  drones: [] as Drone[],
  beams: [] as Beam[],
  aimX: 0.5,
  aimY: 0.5,
  tiltX: 0,
  tiltY: 0,
  pointerAim: false,
  flashCharges: TACTICALS.flashCharges,
  smokeCharges: TACTICALS.smokeCharges,
  coolCharges: TACTICALS.cooldownCharges,
  smokeLeft: 0,
  flashAlpha: 0,
  damageAlpha: 0,
  betweenWaves: false,
  sound: true,
  raf: 0,
  lastTs: 0,
  spawnQueue: [] as DroneSpec[],
  nextSpawnAt: 0,
  mode: 'solo' as 'solo' | 'mp',
  session: null as GameSession | null,
  myId: '',
  myTeam: 'red' as Team,
  roomCode: '',
  players: new Map<string, RemotePlayer>(),
  lastSyncAt: 0,
  evenFooting: false,
  endsAt: 0,
  arEngine: null as ArEngine | null,
  scanner: null as MarkerScanner | null,
  tracked: new Map<string, { point: ScreenPoint; widthPx: number; lastSeenAt: number }>(),
  lobbyStream: null as MediaStream | null,
  ammo: createAmmo(WEAPONS.onyx),
};

let audioCtx: AudioContext | null = null;

function beep(freqFrom: number, freqTo: number, dur: number, type: OscillatorType = 'square', gain = 0.05) {
  if (!state.sound) return;
  try {
    audioCtx ??= new AudioContext();
    const t0 = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqFrom, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(freqTo, 1), t0 + dur);
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur);
  } catch {
    /* audio is optional garnish on low-end devices */
  }
}

let noiseBuffer: AudioBuffer | null = null;

/** Short filtered noise burst — the body of a synthesized gunshot/click. */
function noiseBurst(dur = 0.09, freq = 2000, gain = 0.1) {
  if (!state.sound) return;
  try {
    audioCtx ??= new AudioContext();
    if (!noiseBuffer) {
      const len = Math.floor(audioCtx.sampleRate * 0.3);
      noiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
    }
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = freq;
    const g = audioCtx.createGain();
    const t0 = audioCtx.currentTime;
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(g).connect(audioCtx.destination);
    src.start(t0);
    src.stop(t0 + dur);
  } catch {
    /* optional */
  }
}

const sfx = {
  shot: () => {
    beep(720, 90, 0.11, 'square', 0.05);
    noiseBurst(0.09, 2400, 0.11);
  },
  dry: () => beep(900, 650, 0.045, 'square', 0.04),
  reloadOut: () => {
    noiseBurst(0.05, 3200, 0.07);
    beep(320, 170, 0.05, 'square', 0.04);
  },
  reloadIn: () => {
    noiseBurst(0.05, 2200, 0.08);
    beep(240, 140, 0.05, 'square', 0.04);
  },
  rack: () => {
    noiseBurst(0.07, 1400, 0.12);
    beep(520, 160, 0.08, 'square', 0.05);
  },
  hit: () => beep(520, 300, 0.07, 'triangle', 0.05),
  down: () => beep(300, 40, 0.28, 'sawtooth', 0.07),
  hurt: () => beep(160, 70, 0.18, 'sawtooth', 0.08),
  wave: () => beep(440, 660, 0.16, 'triangle', 0.05),
};

function resizeCanvas() {
  // Cap DPR at 1.5: full retina backing stores are a top RAM/battery cost.
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  state.arEngine?.resize();
}

function showBanner(text: string, ms = 1800) {
  banner.textContent = text;
  banner.hidden = false;
  window.setTimeout(() => {
    banner.hidden = true;
  }, ms);
}

function refreshHud() {
  waveLabel.textContent = state.mode === 'mp' ? 'VS' : String(Math.max(state.wave, 1));
  scoreLabel.textContent = String(state.score);
  hpBar.style.width = `${Math.max(state.hp, 0)}%`;
  hpBar.classList.toggle('low', state.hp <= 30);
  heatBar.style.width = `${state.heat}%`;
  fireBtn.disabled =
    isOverheated(state.heat) || state.paused || !state.running || isReloading(state.ammo, performance.now());
  const ammoLabel = document.getElementById('ammoLabel');
  if (ammoLabel) ammoLabel.textContent = String(state.ammo.rounds);
  const ammoState = document.getElementById('ammoState');
  if (ammoState) {
    ammoState.textContent = isReloading(state.ammo, performance.now())
      ? 'RELOADING'
      : state.ammo.rounds === 0
        ? 'EMPTY — RELOAD'
        : '';
  }
  const setCount = (id: string, n: number) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(n);
  };
  setCount('flashCount', state.flashCharges);
  setCount('smokeCount', state.smokeCharges);
  setCount('coolCount', state.coolCharges);
  ($<HTMLButtonElement>('flashBtn')).disabled = state.flashCharges <= 0;
  ($<HTMLButtonElement>('smokeBtn')).disabled = state.smokeCharges <= 0;
  ($<HTMLButtonElement>('coolBtn')).disabled = state.coolCharges <= 0;
}

function startWave(wave: number) {
  state.wave = wave;
  state.spawnQueue = waveComposition(wave);
  state.nextSpawnAt = performance.now() + 400;
  state.betweenWaves = false;
  const boss = state.spawnQueue.some((d) => d.boss);
  showBanner(boss ? `WAVE ${wave} — BOSS DRONE` : `WAVE ${wave}`, boss ? 2200 : 1500);
  sfx.wave();
  refreshHud();
}

function spawnDrone(spec: DroneSpec, index: number) {
  const rand = seededRandom(state.wave * 1000 + index * 77 + 13);
  state.drones.push({
    name: spec.boss ? 'Boss Drone' : `Drone-${index + 1}`,
    spec,
    hp: spec.hp,
    ax: 0.12 + rand() * 0.76,
    ay: 0.18 + rand() * 0.5,
    vx: (rand() - 0.5) * 2 * spec.speed,
    vy: (rand() - 0.5) * 2 * spec.speed,
    fireIn: 1.2 + rand() * spec.fireIntervalSec,
    stunLeft: 0,
    spawnAt: performance.now(),
    seed: index,
  });
}

function droneScreenPos(d: Drone, w: number, h: number) {
  const p = projectAnchor(d.ax, d.ay, w, h, state.tiltX, state.tiltY);
  const bounce = Math.sin(performance.now() / 700 + d.seed * 1.7) * 6;
  return { x: p.x, y: p.y + bounce, r: d.spec.radius * w };
}

/* ---------- multiplayer + AR session (Socket.IO) ---------- */

function mpSendShot(targetId: string) {
  state.session?.shot(targetId);
}

function mpSendState(ax: number, ay: number) {
  state.session?.state(ax, ay);
}

function mpSendTactical(kind: string) {
  state.session?.tactical(kind);
}

function mpStatus(text: string) {
  const el = document.getElementById('mpStatus');
  if (el) el.textContent = text;
}

function teamColorHex(team: string): string {
  return team === 'red' ? '#d2483f' : '#5a86c9';
}

function renderPlayersHud() {
  const hud = $('playersHud');
  hud.hidden = state.mode !== 'mp';
  if (hud.hidden) return;
  const chips: string[] = [];
  for (const p of state.players.values()) {
    const me = p.id === state.myId;
    const tracked = state.tracked.has(p.id);
    chips.push(
      `<span class="player-chip${p.alive ? '' : ' player-chip--out'}">` +
        `<span class="player-chip__dot" style="background:${teamColorHex(p.team)}"></span>` +
        `${escapeHtml(p.name)}${me ? ' (you)' : ''} <span class="player-chip__hp">${p.hp}</span>` +
        `${tracked ? '<span class="player-chip__track" title="Marker locked">locked</span>' : ''}</span>`,
    );
  }
  hud.innerHTML = chips.join('');
}

const sessionEvents = {
  onRoom(code: string, id: string, team: Team, evenFooting: boolean) {
    state.myId = id;
    state.roomCode = code;
    state.myTeam = team;
    state.evenFooting = evenFooting;
    mpStatus(
      `Room ${code} — you are on the ${team.toUpperCase()} team. Share the code, then press "Enter the arena".` +
        (evenFooting ? ' Even Footing is ON: equal damage for everyone.' : ''),
    );
    setRelayPill('on', `Room ${code} · ${team}`);
    setSlotRoom(code, `${team} team · press Play when friends join`);
  },
  onPlayers(players: RemotePlayer[], evenFooting: boolean, endsAt: number) {
    state.players = new Map(players.map((p) => [p.id, p]));
    state.evenFooting = evenFooting;
    if (endsAt) state.endsAt = endsAt;
    const me = state.players.get(state.myId);
    if (me) {
      state.hp = me.hp;
      state.score = me.score;
      state.myTeam = me.team;
    }
    renderPlayersHud();
    refreshHud();
  },
  onPos(id: string, ax: number, ay: number) {
    const p = state.players.get(id);
    if (p) {
      p.ax = ax;
      p.ay = ay;
    }
  },
  onHit(data: { targetId: string; shooterId: string; shooterName: string; hp: number }) {
    if (data.targetId === state.myId) {
      state.damageAlpha = 0.6;
      sfx.hurt();
      tagCardName.textContent = data.shooterName;
      tagCard.hidden = false;
      window.setTimeout(() => {
        tagCard.hidden = true;
      }, 1200);
    }
    if (data.shooterId === state.myId) {
      sfx.hit();
      state.arEngine?.playerHit(data.targetId);
    }
    if (data.targetId !== state.myId) state.arEngine?.playerHit(data.targetId);
  },
  onElim(data: { victimId: string; victimName: string; killerId: string; killerName: string }) {
    state.arEngine?.playerEliminated(data.victimId);
    showBanner(
      data.killerId === state.myId
        ? `You tagged out ${data.victimName}`
        : data.victimId === state.myId
          ? `Tagged out by ${data.killerName} — respawning in 5s`
          : `${data.killerName} tagged out ${data.victimName}`,
      2200,
    );
    beep(300, 60, 0.3, 'sawtooth', 0.07);
    if (data.killerId === state.myId) bumpStat('arKills', 1);
  },
  onRespawn(id: string) {
    state.arEngine?.playerRespawned(id);
    if (id === state.myId) showBanner('Back in — good hunting', 1400);
  },
  onTactical(data: { fromId: string; kind: string }) {
    if (data.fromId !== state.myId && data.kind === 'flash') state.flashAlpha = 0.35;
  },
  onMatchStart(endsAt: number) {
    state.endsAt = endsAt;
    showBanner('Match started — 5 minutes', 1800);
  },
  onMatchEnd(scores: ScoreLine[]) {
    state.running = false;
    cancelAnimationFrame(state.raf);
    stopCamera();
    gameScreen.hidden = true;
    $('podium').innerHTML = scores
      .map((s) => `<li>${escapeHtml(s.name)} (${s.team}) — ${s.score} pts</li>`)
      .join('');
    $<HTMLElement>('finalScore').textContent = 'Match over. The arena resets for the next round.';
    endScreen.hidden = false;
    document.body.style.overflow = '';
  },
  onError(message: string) {
    mpStatus(message);
  },
  onDisconnect() {
    state.myId = '';
    state.roomCode = '';
    state.players.clear();
    mpStatus('Disconnected from relay. Tap Create or Join to reconnect.');
    setRelayPill('off', 'Relay offline');
    setSlotRoom('—', 'Create or join in the panel below');
    renderPlayersHud();
  },
};

async function connectMultiplayer(kind: 'create' | 'join') {
  const name = $<HTMLInputElement>('playerName').value.trim() || 'AayusX';
  const chosen = document.querySelector<HTMLInputElement>('input[name="weapon"]:checked');
  const weapon = chosen?.value ?? 'onyx';
  const url =
    $<HTMLInputElement>('serverUrl').value.trim() ||
    `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
  state.session ??= new GameSession();
  mpStatus(`Connecting to ${url} …`);
  setRelayPill('wait', 'Connecting…');
  try {
    await state.session.connect(
      url,
      kind,
      {
        name: name.slice(0, 16),
        weapon,
        evenFooting: $<HTMLInputElement>('evenFooting').checked,
        code: $<HTMLInputElement>('roomCode').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4),
      },
      sessionEvents,
    );
  } catch {
    mpStatus(`Could not reach the relay at ${url}. Is "npm run server" running there?`);
  }
}

function playerSeed(id: string): number {
  let hash = 7;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 33 + id.charCodeAt(i)) >>> 0;
  return hash % 1000;
}

function finishReloadIfDone() {
  if (finishReload(state.ammo, state.weapon, performance.now())) {
    document.querySelector('.blaster')?.classList.remove('is-reloading');
    refreshHud();
  }
}

function startReload() {
  if (!state.running || state.paused) return;
  const now = performance.now();
  const end = startReloadAmmo(state.ammo, state.weapon, now);
  if (!end) return;
  document.querySelector('.blaster')?.classList.add('is-reloading');
  sfx.reloadOut();
  window.setTimeout(() => sfx.reloadIn(), state.weapon.reloadMs * 0.55);
  window.setTimeout(() => sfx.rack(), state.weapon.reloadMs * 0.85);
  refreshHud();
}

function shoot() {
  const now = performance.now();
  if (!state.running || state.paused) return;
  if (isReloading(state.ammo, now)) {
    sfx.dry();
    return;
  }
  if (state.ammo.rounds <= 0) {
    sfx.dry();
    startReload();
    return;
  }
  if (!canFire(state.heat, state.lastShotAt, now, state.weapon)) {
    if (isOverheated(state.heat)) beep(120, 90, 0.08, 'square', 0.04);
    return;
  }
  if (!consumeAmmo(state.ammo, now)) return;
  state.lastShotAt = now;
  state.heat = applyShot(state.heat, state.weapon);
  sfx.shot();
  if (state.ammo.rounds === 0) {
    window.setTimeout(() => startReload(), 380);
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  // Aim shake: the crosshair blooms more the hotter and wilder the blaster.
  const bloom = state.weapon.shake + state.heat / 14;
  const aimX = state.aimX * w + (Math.random() - 0.5) * bloom * 2;
  const aimY = state.aimY * h + (Math.random() - 0.5) * bloom * 2;

  state.beams.push({
    x1: w * 0.42,
    y1: h - 6,
    x2: aimX,
    y2: aimY,
    color: '#ff9a4d',
    born: now,
    life: 130,
  });

  if (state.mode === 'mp') {
    // Real AR path: raycast the 3D character under the crosshair aim.
    // The relay then validates + applies damage for everyone.
    const rayId = state.arEngine?.ready ? state.arEngine.centerHit(state.aimX, state.aimY) : null;
    const target = rayId ? state.players.get(rayId) : undefined;
    if (target && target.alive && target.team !== state.myTeam) {
      mpSendShot(target.id);
      refreshHud();
      return;
    }
    // Fallback when the 3D layer is unavailable: tracked-marker hit test.
    for (const p of state.players.values()) {
      if (p.id === state.myId || !p.alive || p.team === state.myTeam) continue;
      const tracked = state.tracked.get(p.id);
      if (!tracked) continue;
      if (isHit(aimX, aimY, { x: tracked.point.x, y: tracked.point.y, r: Math.max(playerMarkerRadius(w), tracked.widthPx) })) {
        mpSendShot(p.id);
        break;
      }
    }
    refreshHud();
    return;
  }

  // Topmost (last spawned, unspawned excluded) drone under the crosshair.
  for (let i = state.drones.length - 1; i >= 0; i -= 1) {
    const d = state.drones[i];
    if (now < d.spawnAt) continue;
    const pos = droneScreenPos(d, w, h);
    if (!isHit(aimX, aimY, pos)) continue;
    d.hp -= state.weapon.damage;
    sfx.hit();
    if (d.hp <= 0) {
      state.score += d.spec.score + (d.spec.boss ? 250 : 0);
      sfx.down();
    bumpStat('kills', 1);
      state.beams.push({ x1: pos.x, y1: pos.y, x2: pos.x, y2: pos.y - pos.r * 2.2, color: '#ffffff', born: now, life: 240 });
      state.drones.splice(i, 1);
    }
    break;
  }
  refreshHud();
}

function enemyShoot(d: Drone) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const pos = droneScreenPos(d, w, h);
  const dx = w / 2 - pos.x;
  const dy = h * 0.82 - pos.y;
  const dist = Math.hypot(dx, dy) || 1;
  // Drones are inaccurate: only centre-ish shots land.
  const miss = Math.random() < 0.45;
  const ex = miss ? pos.x + dx * 0.4 + (Math.random() - 0.5) * 120 : w / 2 + (Math.random() - 0.5) * 24;
  const ey = miss ? pos.y + dy * 0.4 + (Math.random() - 0.5) * 120 : h * 0.82 + (Math.random() - 0.5) * 24;
  void dist;
  state.beams.push({ x1: pos.x, y1: pos.y, x2: ex, y2: ey, color: '#e5484d', born: performance.now(), life: 160 });
  if (!miss) {
    state.hp -= d.spec.damageToPlayer;
    state.damageAlpha = 0.55;
    sfx.hurt();
    tagCardName.textContent = d.name;
    tagCard.hidden = false;
    window.setTimeout(() => {
      tagCard.hidden = true;
    }, 1100);
    refreshHud();
  }
}

function update(dt: number) {
  const now = performance.now();
  finishReloadIfDone();
  state.heat = coolDown(state.heat, state.weapon, dt);
  state.smokeLeft = Math.max(0, state.smokeLeft - dt);
  state.flashAlpha = Math.max(0, state.flashAlpha - dt * 3);
  state.damageAlpha = Math.max(0, state.damageAlpha - dt * 1.4);
  fireBtn.disabled =
    isOverheated(state.heat) || state.paused || !state.running || isReloading(state.ammo, now);

  if (state.mode === 'mp') {
    // Stand-still model: my marker drifts gently with my aim sway and is
    // relayed to the room ~8x/sec so friends see me in their arena.
    if (now - state.lastSyncAt > 120) {
      state.lastSyncAt = now;
      const sway = swayAnchor(0.5 + (state.aimX - 0.5) * 0.24, 0.45 + (state.aimY - 0.5) * 0.16, 5, now);
      mpSendState(sway.ax, sway.ay);
    }
    heatBar.style.width = `${state.heat}%`;
    return;
  }

  if (state.spawnQueue.length > 0 && now >= state.nextSpawnAt) {
    const spec = state.spawnQueue.shift()!;
    spawnDrone(spec, state.drones.length + (spec.boss ? 90 : 0));
    state.nextSpawnAt = now + 650;
  }

  const slow = state.smokeLeft > 0 ? 0.45 : 1;
  for (const d of state.drones) {
    if (d.stunLeft > 0) {
      d.stunLeft -= dt;
      continue;
    }
    d.ax += d.vx * slow * dt;
    d.ay += d.vy * slow * dt;
    if (d.ax < 0.06 || d.ax > 0.94) d.vx *= -1;
    if (d.ay < 0.1 || d.ay > 0.78) d.vy *= -1;
    d.ax = Math.min(0.94, Math.max(0.06, d.ax));
    d.ay = Math.min(0.78, Math.max(0.1, d.ay));
    d.fireIn -= dt * slow;
    if (d.fireIn <= 0 && now >= d.spawnAt + 800) {
      d.fireIn = d.spec.fireIntervalSec * (0.8 + Math.random() * 0.5);
      enemyShoot(d);
    }
  }

  if (
    state.spawnQueue.length === 0 &&
    state.drones.length === 0 &&
    !state.betweenWaves &&
    state.hp > 0
  ) {
    state.betweenWaves = true;
    state.score += 150;
    bumpStat('waves', 1);
    showBanner(`WAVE ${state.wave} CLEARED`);
    window.setTimeout(() => {
      if (state.running && !state.paused) startWave(state.wave + 1);
    }, 2400);
  }

  // Prune dead beams in place (no per-frame garbage).
  for (let i = state.beams.length - 1; i >= 0; i -= 1) {
    if (now - state.beams[i].born > state.beams[i].life) state.beams.splice(i, 1);
  }

  heatBar.style.width = `${state.heat}%`;
  if (state.hp <= 0 && state.running) gameOver();
}

function draw(now: number) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);

  if (state.mode === 'mp' && !state.arEngine?.ready) {
    for (const p of state.players.values()) {
      if (p.id === state.myId) continue;
      const sway = swayAnchor(p.ax, p.ay, playerSeed(p.id), now);
      const pos = projectAnchor(sway.ax, sway.ay, w, h, state.tiltX, state.tiltY);
      const r = playerMarkerRadius(w);
      if (pos.x < -r || pos.x > w + r || pos.y < -r || pos.y > h + r) continue;
      ctx.save();
      ctx.globalAlpha = p.alive ? 1 : 0.35;
      ctx.fillStyle = '#241a20';
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = teamColorHex(p.team);
      ctx.lineWidth = 3;
      ctx.stroke();
      // face: two eyes + visor
      ctx.fillStyle = '#f6efe7';
      ctx.beginPath();
      ctx.arc(pos.x - r * 0.32, pos.y - r * 0.08, r * 0.11, 0, Math.PI * 2);
      ctx.arc(pos.x + r * 0.32, pos.y - r * 0.08, r * 0.11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = teamColorHex(p.team);
      ctx.lineWidth = Math.max(2, r * 0.07);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y + r * 0.18, r * 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      // name + live health bar (synced from the relay)
      ctx.fillStyle = '#f6efe7';
      ctx.font = `700 ${Math.max(12, r * 0.42)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(p.name, pos.x, pos.y - r - 22);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(pos.x - r, pos.y - r - 14, r * 2, 7);
      ctx.fillStyle = p.hp > 35 ? '#a8d98a' : '#e5484d';
      ctx.fillRect(pos.x - r, pos.y - r - 14, (r * 2 * Math.max(p.hp, 0)) / 100, 7);
      if (!p.alive) {
        ctx.fillStyle = '#fff7ee';
        ctx.font = `800 ${Math.max(11, r * 0.36)}px system-ui, sans-serif`;
        ctx.fillText('TAGGED OUT', pos.x, pos.y + r + 20);
      }
      ctx.restore();
    }
  }

  // Beams under drones? No — drones first, beams on top.
  for (const d of state.drones) {
    const pos = droneScreenPos(d, w, h);
    const spawning = now - d.spawnAt < 350;
    ctx.save();
    ctx.globalAlpha = spawning ? (now - d.spawnAt) / 350 : 1;
    // body: flat matte shell, colour lives in the ring and eye
    ctx.fillStyle = d.spec.boss ? '#33202b' : '#241a20';
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, pos.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = d.stunLeft > 0 ? '#ffe66d' : d.spec.boss ? '#e5484d' : '#9a7bc8';
    ctx.lineWidth = d.spec.boss ? 4 : 2.5;
    ctx.stroke();
    // eye
    ctx.fillStyle = d.stunLeft > 0 ? '#ffe66d' : '#ff5a4d';
    ctx.beginPath();
    ctx.arc(pos.x, pos.y - pos.r * 0.1, pos.r * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(pos.x, pos.y - pos.r * 0.1, pos.r * 0.08, 0, Math.PI * 2);
    ctx.fill();
    // hp bar
    const frac = Math.max(d.hp, 0) / d.spec.hp;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(pos.x - pos.r, pos.y - pos.r - 14, pos.r * 2, 6);
    ctx.fillStyle = frac > 0.35 ? '#a8d98a' : '#e5484d';
    ctx.fillRect(pos.x - pos.r, pos.y - pos.r - 14, pos.r * 2 * frac, 6);
    if (d.spec.boss) {
      ctx.fillStyle = '#fff7ee';
      ctx.font = `700 ${Math.max(11, pos.r * 0.34)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('BOSS', pos.x, pos.y + pos.r + 20);
    }
    ctx.restore();
  }

  // Beams: a coloured core line with a thin pale centre. No shadow blur —
  // glow filters are the first thing to stutter on a 2 GB phone.
  for (const b of state.beams) {
    const age = (now - b.born) / b.life;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - age);
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(b.x1, b.y1);
    ctx.lineTo(b.x2, b.y2);
    ctx.stroke();
    ctx.globalAlpha = Math.max(0, 1 - age) * 0.85;
    ctx.strokeStyle = '#fff7ee';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(b.x1, b.y1);
    ctx.lineTo(b.x2, b.y2);
    ctx.stroke();
    ctx.restore();
  }

  // Crosshair at the aim point
  const cx = state.aimX * w;
  const cy = state.aimY * h;
  const bloom = 14 + state.heat / 6;
  ctx.save();
  ctx.strokeStyle = isOverheated(state.heat) ? '#e5484d' : '#f6efe7';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, bloom, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  const gap = bloom + 3;
  const len = 10;
  ctx.moveTo(cx - gap - len, cy);
  ctx.lineTo(cx - gap, cy);
  ctx.moveTo(cx + gap, cy);
  ctx.lineTo(cx + gap + len, cy);
  ctx.moveTo(cx, cy - gap - len);
  ctx.lineTo(cx, cy - gap);
  ctx.moveTo(cx, cy + gap);
  ctx.lineTo(cx, cy + gap + len);
  ctx.stroke();
  ctx.fillStyle = '#ff9a4d';
  ctx.fillRect(cx - 1.5, cy - 1.5, 3, 3);
  ctx.restore();

  if (state.smokeLeft > 0) {
    ctx.fillStyle = 'rgba(190, 195, 200, 0.16)';
    ctx.fillRect(0, 0, w, h);
  }
  if (state.flashAlpha > 0) {
    ctx.fillStyle = `rgba(255, 255, 255, ${state.flashAlpha})`;
    ctx.fillRect(0, 0, w, h);
  }
  if (state.damageAlpha > 0) {
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.7);
    g.addColorStop(0, 'rgba(229,72,77,0)');
    g.addColorStop(1, `rgba(229,72,77,${state.damageAlpha})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

function loop(ts: number) {
  if (!state.running) return;
  const dt = Math.min((ts - state.lastTs) / 1000 || 0, 0.05);
  state.lastTs = ts;
  if (!state.paused) update(dt);

  if (state.mode === 'mp') {
    // Marker scan (throttled inside) + 3D character placement/update.
    if (state.scanner && !state.paused) void state.scanner.scan(video, ts);
    if (state.arEngine?.ready) {
      const now = performance.now();
      for (const p of state.players.values()) {
        if (p.id === state.myId) continue;
        const tracked = state.tracked.get(p.id);
        const fresh = tracked && now - tracked.lastSeenAt < 2500;
        if (fresh) {
          state.arEngine.placeFromScreen(p.id, tracked.point.x, tracked.point.y, Math.max(tracked.widthPx, 70));
        } else {
          // last-known ghost from the synced anchor (dimmed by distance of time)
          const sway = swayAnchor(p.ax, p.ay, playerSeed(p.id), now);
          const pos = projectAnchor(sway.ax, sway.ay, window.innerWidth, window.innerHeight, state.tiltX, state.tiltY);
          state.arEngine.placeFromScreen(p.id, pos.x, pos.y, 90);
        }
      }
      state.arEngine.update([...state.players.values()], state.myId, dt, ts / 1000);
    }
    updateTrackStatus();
    const timerEl = document.getElementById('matchTimer');
    if (timerEl) {
      const nowMs = Date.now();
      if (state.endsAt > nowMs) {
        const left = Math.max(0, state.endsAt - nowMs);
        const mm = Math.floor(left / 60000);
        const ss = Math.floor((left % 60000) / 1000);
        timerEl.textContent = `${mm}:${String(ss).padStart(2, '0')}`;
      } else {
        timerEl.textContent = '—:—';
      }
    }
  }

  draw(ts);
  state.raf = window.requestAnimationFrame(loop);
}

const SCORE_KEY = 'lightwars-ar.scores.v1';

interface ScoreEntry {
  name: string;
  score: number;
  wave: number;
  date: string;
}

function loadScores(): ScoreEntry[] {
  try {
    const raw = localStorage.getItem(SCORE_KEY);
    const parsed = raw ? (JSON.parse(raw) as ScoreEntry[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveScore(entry: ScoreEntry) {
  const scores = [...loadScores(), entry].sort((a, b) => b.score - a.score).slice(0, 5);
  try {
    localStorage.setItem(SCORE_KEY, JSON.stringify(scores));
  } catch {
    /* private mode: podium just won't persist */
  }
  return scores;
}

function renderBestScores() {
  const list = $<HTMLOListElement>('bestScores');
  list.innerHTML = loadScores()
    .map((s) => `<li>${escapeHtml(s.name)} — ${s.score} pts · wave ${s.wave}</li>`)
    .join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

async function startCamera() {
  video.removeAttribute('data-live');
  if (!($<HTMLInputElement>('useCamera')).checked) return;
  // Reuse the lobby preview stream when it is already live.
  if (state.lobbyStream?.active) {
    video.srcObject = state.lobbyStream;
    await video.play().catch(() => undefined);
    video.setAttribute('data-live', 'true');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'environment',
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 24, max: 30 },
      },
      audio: false,
    });
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    video.setAttribute('data-live', 'true');
  } catch {
    showBanner('Camera unavailable — practice backdrop active', 2200);
  }
}

function stopCamera() {
  const stream = (video.srcObject as MediaStream | null) ?? state.lobbyStream;
  stream?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  video.removeAttribute('data-live');
  const lobbyCam = document.getElementById('lobbyCam') as HTMLVideoElement | null;
  if (lobbyCam) {
    lobbyCam.srcObject = null;
    lobbyCam.classList.remove('is-live');
  }
  state.lobbyStream = null;
}

/** Blurred live backdrop for the lobby (Deadshot-style menu scene). */
async function startLobbyPreview() {
  if (state.lobbyStream?.active) return;
  if (!($<HTMLInputElement>('useCamera'))?.checked) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } },
      audio: false,
    });
    state.lobbyStream = stream;
    const lobbyCam = $<HTMLVideoElement>('lobbyCam');
    lobbyCam.srcObject = stream;
    await lobbyCam.play().catch(() => undefined);
    lobbyCam.classList.add('is-live');
  } catch {
    /* practice backdrop gradient remains */
  }
}

async function requestOrientationPermission() {
  const DOE = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
    requestPermission?: () => Promise<string>;
  };
  if (typeof DOE?.requestPermission === 'function') {
    try {
      await DOE.requestPermission();
    } catch {
      /* still playable without tilt */
    }
  }
}

function resetMatchState() {
  state.hp = 100;
  state.heat = 0;
  state.score = 0;
  state.wave = 0;
  state.drones = [];
  state.beams = [];
  state.flashCharges = TACTICALS.flashCharges;
  state.smokeCharges = TACTICALS.smokeCharges;
  state.coolCharges = TACTICALS.cooldownCharges;
  state.smokeLeft = 0;
  state.flashAlpha = 0;
  state.damageAlpha = 0;
  state.betweenWaves = false;
  state.lastShotAt = 0;
  state.ammo = createAmmo(state.weapon);
  document.querySelector('.blaster')?.classList.remove('is-reloading');
}

/* ---------- AR layer (Three.js characters over the camera) ---------- */

function onMarkerDetections(hits: MarkerDetection[]) {
  const now = performance.now();
  for (const hit of hits) {
    const payload = decodeMarker(hit.raw, state.roomCode);
    if (!payload || payload.playerId === state.myId) continue;
    if (!state.players.has(prefixToSocketId(payload.playerId))) continue;
    const screen = detectionToScreen(hit.nx, hit.ny, window.innerWidth, window.innerHeight);
    const prev = state.tracked.get(payload.playerId);
    const point = prev ? smoothPoint(prev.point, screen, 0.16) : screen;
    state.tracked.set(payload.playerId, {
      point,
      widthPx: hit.nw * window.innerWidth,
      lastSeenAt: now,
    });
  }
  renderPlayersHud();
}

// Marker payloads carry the socket id issued at room join; keep a direct
// alias so detection looks up by the exact id the server broadcast.
function prefixToSocketId(id: string): string {
  return id;
}

async function initArLayer() {
  const canvas3d = $<HTMLCanvasElement>('ar3d');
  state.arEngine ??= new ArEngine();
  const ok = await state.arEngine.init(canvas3d);
  if (!ok) {
    showBanner('3D layer unavailable on this device — marker targets only', 2200);
    return;
  }
  state.arEngine.resize();
  state.scanner ??= new MarkerScanner(onMarkerDetections);
  updateTrackStatus();
}

function updateTrackStatus() {
  const el = document.getElementById('trackStatus');
  if (!el) return;
  const now = performance.now();
  let lockedName = '';
  for (const [id, t] of state.tracked) {
    if (now - t.lastSeenAt < 2500) lockedName = state.players.get(id)?.name ?? lockedName;
  }
  el.textContent = lockedName ? `Marker locked · ${lockedName}` : 'Searching for markers — aim at a friend’s QR';
  el.classList.toggle('track-status--locked', lockedName !== '');
}

async function showMyMarker() {
  const overlay = $('markerOverlay');
  overlay.hidden = !overlay.hidden;
  if (overlay.hidden || !state.myId) return;
  const canvasEls = $<HTMLCanvasElement>('markerCanvas');
  const payload = encodeMarker({
    room: state.roomCode,
    playerId: state.myId,
    name: state.playerName,
  });
  try {
    const { default: qrcode } = await import('qrcode-generator');
    const qr = qrcode(0, 'M');
    qr.addData(payload);
    qr.make();
    const count = qr.getModuleCount();
    const size = 260;
    const cell = Math.floor(size / count);
    canvasEls.width = cell * count;
    canvasEls.height = cell * count;
    const cctx = canvasEls.getContext('2d');
    if (!cctx) return;
    cctx.fillStyle = '#ffffff';
    cctx.fillRect(0, 0, canvasEls.width, canvasEls.height);
    cctx.fillStyle = '#141012';
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) cctx.fillRect(c * cell, r * cell, cell, cell);
      }
    }
  } catch {
    showBanner('Marker could not be drawn on this device', 1800);
  }
  $<HTMLElement>('markerLabel').textContent =
    `${state.playerName} · ${state.myTeam.toUpperCase()} team · room ${state.roomCode}`;
}

async function beginMatch() {
  const name = $<HTMLInputElement>('playerName').value.trim() || 'AayusX';
  state.playerName = name.slice(0, 16);
  const chosen = document.querySelector<HTMLInputElement>('input[name="weapon"]:checked');
  state.weapon = WEAPONS[(chosen?.value as keyof typeof WEAPONS) ?? 'onyx'];
  const modeInput = document.querySelector<HTMLInputElement>('input[name="mode"]:checked');
  state.mode = modeInput?.value === 'mp' ? 'mp' : 'solo';
  if (state.mode === 'mp' && (!state.session?.connected || !state.myId)) {
    mpStatus('Connect to a room first (Create room or Join), then enter the arena.');
    return;
  }
  resetMatchState();

  lobby.hidden = true;
  endScreen.hidden = true;
  gameScreen.hidden = false;
  document.body.style.overflow = 'hidden';
  resizeCanvas();
  await requestOrientationPermission();
  // Landscape is the intended side-hold grip; lock it where the browser
  // allows (Android Chrome fullscreen contexts). Failure is fine.
  try {
    const orient = screen.orientation as unknown as { lock?: (value: string) => Promise<void> };
    await orient.lock?.('landscape');
  } catch {
    /* unsupported without fullscreen — the CSS landscape layout still applies */
  }
  await startCamera();

  state.running = true;
  state.paused = false;
  pausedOverlay.hidden = true;
  if (state.mode === 'mp') {
    const me = state.players.get(state.myId);
    state.hp = me?.hp ?? 100;
    state.score = me?.score ?? 0;
    waveLabel.textContent = 'VS';
    showBanner(state.evenFooting ? 'Even Footing — equal damage' : 'AR team battle — scan a friend marker to lock on', 2000);
    renderPlayersHud();
    $('markerBtn').hidden = false;
    $('trackStatus').hidden = false;
    $('matchTimer').hidden = false;
    await initArLayer();
  } else {
    startWave(1);
  }
  refreshHud();
  state.lastTs = performance.now();
  cancelAnimationFrame(state.raf);
  state.raf = window.requestAnimationFrame(loop);
}

function endToLobby() {
  state.running = false;
  cancelAnimationFrame(state.raf);
  state.session?.disconnect();
  state.session = null;
  $('markerBtn').hidden = true;
  $('trackStatus').hidden = true;
  $('matchTimer').hidden = true;
  $('markerOverlay').hidden = true;
  stopCamera();
  gameScreen.hidden = true;
  endScreen.hidden = true;
  lobby.hidden = false;
  document.body.style.overflow = '';
  renderBestScores();
}

function gameOver() {
  if (!state.running) return;
  state.running = false;
  cancelAnimationFrame(state.raf);
  stopCamera();
  const scores = saveScore({
    name: state.playerName,
    score: state.score,
    wave: state.wave,
    date: new Date().toISOString(),
  });
  gameScreen.hidden = true;
  $('podium').innerHTML = scores
    .map((s) => `<li>${escapeHtml(s.name)} — ${s.score} pts · wave ${s.wave}</li>`)
    .join('');
  $<HTMLElement>('finalScore').textContent =
    `You scored ${state.score} and reached wave ${state.wave}.`;
  endScreen.hidden = false;
  document.body.style.overflow = '';
  beep(220, 55, 0.4, 'sawtooth', 0.07);
}

function setPaused(paused: boolean) {
  if (!state.running) return;
  state.paused = paused;
  pausedOverlay.hidden = !paused;
  state.lastTs = performance.now();
  refreshHud();
}

/* ---------- input ---------- */

fireBtn.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  shoot();
});

canvas.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse') {
    state.pointerAim = true;
    state.aimX = event.clientX / window.innerWidth;
    state.aimY = event.clientY / window.innerHeight;
  }
});
canvas.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'mouse') shoot();
});

window.addEventListener('keydown', (event) => {
  if (event.code === 'Space') {
    event.preventDefault();
    if (state.running && !state.paused) shoot();
  }
  if (event.key === 'r' || event.key === 'R') startReload();
  if (event.key === '1') useFlash();
  if (event.key === '2') useSmoke();
  if (event.key === '3') useCool();
  if (event.key === 'p' || event.key === 'P' || event.key === 'Escape') {
    if (state.running) setPaused(!state.paused);
  }
});

window.addEventListener(
  'deviceorientation',
  (event) => {
    if (event.gamma === null || event.beta === null) return;
    // Normalize around typical held-phone posture; clamped for stability.
    state.tiltX = Math.max(-1, Math.min(1, event.gamma / 35));
    state.tiltY = Math.max(-1, Math.min(1, (event.beta - 45) / 40));
    if (!state.pointerAim) {
      state.aimX = 0.5 + state.tiltX * 0.22;
      state.aimY = 0.5 + state.tiltY * 0.18;
    }
  },
  { passive: true },
);

// No visibility auto-pause: rAF stops in background tabs anyway, and the
// dt clamp in loop() prevents a jump when returning. Manual pause remains.
window.addEventListener('resize', resizeCanvas);

/* ---------- tacticals ---------- */

function useFlash() {
  if (!state.running || state.paused || state.flashCharges <= 0) return;
  state.flashCharges -= 1;
  state.flashAlpha = 0.95;
  for (const d of state.drones) d.stunLeft = TACTICALS.flashStunSec;
  if (state.mode === 'mp') mpSendTactical('flash');
  beep(1200, 900, 0.2, 'sine', 0.06);
  refreshHud();
}

function useSmoke() {
  if (!state.running || state.paused || state.smokeCharges <= 0) return;
  state.smokeCharges -= 1;
  state.smokeLeft = TACTICALS.smokeSec;
  if (state.mode === 'mp') mpSendTactical('smoke');
  refreshHud();
}

function useCool() {
  if (!state.running || state.paused || state.coolCharges <= 0) return;
  state.coolCharges -= 1;
  state.heat = 0;
  if (state.mode === 'mp') mpSendTactical('cool');
  refreshHud();
}

$('reloadBtn').addEventListener('click', startReload);
$('flashBtn').addEventListener('click', useFlash);
$('smokeBtn').addEventListener('click', useSmoke);
$('coolBtn').addEventListener('click', useCool);
$('startBtn').addEventListener('click', () => void beginMatch());
$('againBtn').addEventListener('click', () => void beginMatch());
$('lobbyBtn').addEventListener('click', endToLobby);
$('quitBtn').addEventListener('click', endToLobby);
$('pauseBtn').addEventListener('click', () => setPaused(true));
$('resumeBtn').addEventListener('click', () => setPaused(false));
$('soundBtn').addEventListener('click', (event) => {
  state.sound = !state.sound;
  const btn = event.currentTarget as HTMLButtonElement;
  btn.textContent = state.sound ? 'Sound on' : 'Sound off';
  btn.setAttribute('aria-pressed', String(state.sound));
});

/* ---------- lobby stats & missions ---------- */

const STATS_KEY = 'lightwars-ar.stats.v1';

interface PlayerStats {
  kills: number;
  waves: number;
  arKills: number;
}

function loadStats(): PlayerStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<PlayerStats>) : {};
    return { kills: parsed.kills ?? 0, waves: parsed.waves ?? 0, arKills: parsed.arKills ?? 0 };
  } catch {
    return { kills: 0, waves: 0, arKills: 0 };
  }
}

function bumpStat(key: keyof PlayerStats, by = 1) {
  const stats = loadStats();
  stats[key] += by;
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    /* private mode */
  }
  renderMissions();
}

function renderMissions() {
  const list = document.getElementById('missionsList');
  if (!list) return;
  const stats = loadStats();
  const missions = [
    { label: 'Down 3 drones', goal: 3, value: Math.min(stats.kills, 3) },
    { label: 'Clear 3 waves', goal: 3, value: Math.min(stats.waves, 3) },
    { label: 'Tag out a friend in AR', goal: 1, value: Math.min(stats.arKills, 1) },
  ];
  list.innerHTML = missions
    .map((m) => {
      const pct = Math.round((m.value / m.goal) * 100);
      const done = m.value >= m.goal;
      return (
        `<li class="mission">` +
        `<span class="mission__label"><span>${m.label}</span><span>${m.value}/${m.goal}</span></span>` +
        `<span class="mission__track"><span class="mission__fill${done ? ' is-done' : ''}" style="width:${pct}%"></span></span>` +
        `</li>`
      );
    })
    .join('');
}

function setRelayPill(mode: 'on' | 'off' | 'wait', text: string) {
  const pill = document.getElementById('relayPill');
  const label = document.getElementById('relayPillText');
  if (!pill || !label) return;
  pill.classList.toggle('is-on', mode === 'on');
  label.textContent = text;
}

function setSlotRoom(code: string, hint: string) {
  const room = document.getElementById('slotRoom');
  const roomHint = document.getElementById('slotRoomHint');
  if (room) room.textContent = code;
  if (roomHint) roomHint.textContent = hint;
}

/* ---------- lobby wiring ---------- */

const mpPanel = $('mpPanel');
const serverInput = $<HTMLInputElement>('serverUrl');
// Same-origin by default: works over localhost, LAN HTTPS, and tunnels
// (the dev server proxies /socket.io to the relay). Players can override
// with a direct relay address like wss://…trycloudflare.com or ws://192.168.1.10:8787.
serverInput.value = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
  radio.addEventListener('change', () => {
    mpPanel.hidden = radio.value !== 'mp' || !radio.checked;
  });
}

$('createRoomBtn').addEventListener('click', () => void connectMultiplayer('create'));
$('joinRoomBtn').addEventListener('click', () => void connectMultiplayer('join'));

/* Tabs: Deadshot-style menu nav — switch the active tab and scroll to its panel. */
for (const tab of document.querySelectorAll<HTMLButtonElement>('.lobby-tab')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('.lobby-tab')) t.classList.remove('is-active');
    tab.classList.add('is-active');
    const target = document.getElementById(tab.dataset.target ?? '');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

/* Loadout slots drive the hidden form radios so one source of truth remains. */
function selectRadio(name: string, value: string) {
  const radio = document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
  if (radio && !radio.checked) {
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function syncSlotGroup(selector: string, activeValue: string) {
  for (const btn of document.querySelectorAll<HTMLElement>(selector)) {
    btn.classList.toggle('is-selected', btn.dataset.mode === activeValue || btn.dataset.weapon === activeValue);
  }
}

const WEAPON_HINTS: Record<string, string> = {
  onyx: 'Heavy pistol · 12 rounds · runs hot',
  viper: 'SMG · 30 rounds · wild aim',
  raptor: 'Rifle · 8 rounds · heavy hits',
};

for (const btn of document.querySelectorAll<HTMLElement>('[data-mode]')) {
  btn.addEventListener('click', () => {
    selectRadio('mode', btn.dataset.mode ?? 'solo');
    syncSlotGroup('[data-mode]', btn.dataset.mode ?? 'solo');
  });
}
for (const btn of document.querySelectorAll<HTMLElement>('[data-weapon]')) {
  btn.addEventListener('click', () => {
    const weapon = btn.dataset.weapon ?? 'onyx';
    selectRadio('weapon', weapon);
    syncSlotGroup('[data-weapon]', weapon);
    const hint = document.getElementById('weaponHint');
    if (hint) hint.textContent = WEAPON_HINTS[weapon] ?? '';
  });
}
// Default landing state: AR team battle selected, matching the slot UI.
selectRadio('mode', 'mp');
syncSlotGroup('[data-mode]', 'mp');
syncSlotGroup('[data-weapon]', 'onyx');

$('quickPrivateBtn').addEventListener('click', () => {
  selectRadio('mode', 'mp');
  syncSlotGroup('[data-mode]', 'mp');
  mpPanel.hidden = false;
  $('mpPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (!state.session?.connected) void connectMultiplayer('create');
});
$('quickSoloBtn').addEventListener('click', () => {
  selectRadio('mode', 'solo');
  syncSlotGroup('[data-mode]', 'solo');
  void beginMatch();
});

// Blurred live camera backdrop: first tap anywhere in the lobby asks for
// the camera (same stream is reused in-game).
window.addEventListener(
  'pointerdown',
  () => {
    if (!lobby.hidden) void startLobbyPreview();
  },
  { once: true },
);

$('markerBtn').addEventListener('click', () => void showMyMarker());
$('markerCloseBtn').addEventListener('click', () => {
  $('markerOverlay').hidden = true;
});

// Small debug/readout hook (used by automated play-tests; harmless in prod).
(window as unknown as { __lightWars?: unknown }).__lightWars = {
  players: () => [...state.players.values()],
  mode: () => state.mode,
  roomCode: () => state.roomCode,
  myHp: () => state.hp,
};

renderBestScores();
renderMissions();
resizeCanvas();
