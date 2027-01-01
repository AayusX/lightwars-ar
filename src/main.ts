import './style.css';
import {
  TACTICALS,
  WEAPONS,
  applyShot,
  canFire,
  coolDown,
  isHit,
  isOverheated,
  projectAnchor,
  seededRandom,
  waveComposition,
  type DroneSpec,
  type WeaponSpec,
} from './game/logic';
import {
  isServerMessage,
  playerMarkerRadius,
  swayAnchor,
  type ClientMessage,
  type RemotePlayer,
} from './game/multiplayer';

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
  ws: null as WebSocket | null,
  myId: '',
  roomCode: '',
  players: new Map<string, RemotePlayer>(),
  lastSyncAt: 0,
  evenFooting: false,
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

const sfx = {
  shot: () => beep(880, 140, 0.12, 'square', 0.06),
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
  fireBtn.disabled = isOverheated(state.heat) || state.paused || !state.running;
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

/* ---------- multiplayer (same-WiFi relay) ---------- */

function mpSend(message: ClientMessage) {
  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(message));
  }
}

function mpStatus(text: string) {
  const el = document.getElementById('mpStatus');
  if (el) el.textContent = text;
}

function playerColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  const palette = ['#ff9a4d', '#9a7bc8', '#7dbb6a', '#5ab0d6', '#e5c84d', '#e5789a'];
  return palette[hash % palette.length];
}

function renderPlayersHud() {
  const hud = $('playersHud');
  hud.hidden = state.mode !== 'mp';
  if (hud.hidden) return;
  const chips: string[] = [];
  for (const p of state.players.values()) {
    const me = p.id === state.myId;
    chips.push(
      `<span class="player-chip${p.alive ? '' : ' player-chip--out'}">` +
        `<span class="player-chip__dot" style="background:${playerColor(p.id)}"></span>` +
        `${escapeHtml(p.name)}${me ? ' (you)' : ''} <span class="player-chip__hp">${p.hp}</span></span>`,
    );
  }
  hud.innerHTML = chips.join('');
}

function handleServerMessage(msg: ReturnType<typeof JSON.parse>) {
  if (!isServerMessage(msg)) return;
  switch (msg.t) {
    case 'room': {
      state.myId = msg.id;
      state.roomCode = msg.code;
      state.evenFooting = msg.evenFooting;
      mpStatus(
        `Room ${msg.code} — share this code. ${msg.evenFooting ? 'Even Footing ON: equal damage for everyone.' : ''} Press "Enter the arena" when everyone is in.`,
      );
      break;
    }
    case 'players': {
      state.players = new Map(msg.players.map((p) => [p.id, p]));
      state.evenFooting = msg.evenFooting;
      const me = state.players.get(state.myId);
      if (me) {
        state.hp = me.hp;
        state.score = me.score;
      }
      renderPlayersHud();
      refreshHud();
      break;
    }
    case 'pos': {
      const p = state.players.get(msg.id);
      if (p) {
        p.ax = msg.ax;
        p.ay = msg.ay;
      }
      break;
    }
    case 'hit': {
      if (msg.targetId === state.myId) {
        state.damageAlpha = 0.6;
        sfx.hurt();
        tagCardName.textContent = msg.shooterName;
        tagCard.hidden = false;
        window.setTimeout(() => {
          tagCard.hidden = true;
        }, 1200);
      }
      if (msg.shooterId === state.myId) sfx.hit();
      break;
    }
    case 'elim': {
      showBanner(
        msg.killerId === state.myId
          ? `You tagged out ${msg.victimName}`
          : msg.victimId === state.myId
            ? `Tagged out by ${msg.killerName} — respawning…`
            : `${msg.killerName} tagged out ${msg.victimName}`,
        2000,
      );
      break;
    }
    case 'respawn': {
      if (msg.id === state.myId) showBanner('Back in — good hunting', 1400);
      break;
    }
    case 'tactical': {
      if (msg.fromId !== state.myId && msg.kind === 'flash') state.flashAlpha = 0.35;
      break;
    }
    case 'error': {
      mpStatus(msg.message);
      break;
    }
  }
}

function connectMultiplayer(kind: 'create' | 'join') {
  const name = $<HTMLInputElement>('playerName').value.trim() || 'AayusX';
  const chosen = document.querySelector<HTMLInputElement>('input[name="weapon"]:checked');
  const weapon = chosen?.value ?? 'onyx';
  const url = $<HTMLInputElement>('serverUrl').value.trim() || `ws://${location.hostname || 'localhost'}:8787`;
  state.ws?.close();
  mpStatus(`Connecting to ${url} …`);
  const ws = new WebSocket(url);
  state.ws = ws;
  ws.addEventListener('open', () => {
    if (kind === 'create') {
      mpSend({
        t: 'create',
        name: name.slice(0, 16),
        weapon,
        evenFooting: $<HTMLInputElement>('evenFooting').checked,
      });
    } else {
      const code = $<HTMLInputElement>('roomCode').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (code.length !== 4) {
        mpStatus('Enter the 4-letter room code first.');
        ws.close();
        return;
      }
      mpSend({ t: 'join', code, name: name.slice(0, 16), weapon });
    }
  });
  ws.addEventListener('message', (event) => {
    try {
      handleServerMessage(JSON.parse(String(event.data)));
    } catch {
      /* ignore malformed frames */
    }
  });
  ws.addEventListener('close', () => {
    if (state.ws === ws) {
      state.ws = null;
      state.myId = '';
      state.roomCode = '';
      state.players.clear();
      mpStatus('Disconnected from relay. Tap Create or Join to reconnect.');
      renderPlayersHud();
    }
  });
  ws.addEventListener('error', () => {
    mpStatus(`Could not reach the relay at ${url}. Is "npm run server" running on that computer?`);
  });
}

function playerSeed(id: string): number {
  let hash = 7;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 33 + id.charCodeAt(i)) >>> 0;
  return hash % 1000;
}

function shoot() {
  const now = performance.now();
  if (!state.running || state.paused) return;
  if (!canFire(state.heat, state.lastShotAt, now, state.weapon)) {
    if (isOverheated(state.heat)) beep(120, 90, 0.08, 'square', 0.04);
    return;
  }
  state.lastShotAt = now;
  state.heat = applyShot(state.heat, state.weapon);
  sfx.shot();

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
    // The relay applies damage authoritatively; we just report the hit.
    for (const p of state.players.values()) {
      if (p.id === state.myId || !p.alive) continue;
      const sway = swayAnchor(p.ax, p.ay, playerSeed(p.id), now);
      const pos = projectAnchor(sway.ax, sway.ay, w, h, state.tiltX, state.tiltY);
      if (isHit(aimX, aimY, { x: pos.x, y: pos.y, r: playerMarkerRadius(w) })) {
        mpSend({ t: 'shot', targetId: p.id });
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
  state.heat = coolDown(state.heat, state.weapon, dt);
  state.smokeLeft = Math.max(0, state.smokeLeft - dt);
  state.flashAlpha = Math.max(0, state.flashAlpha - dt * 3);
  state.damageAlpha = Math.max(0, state.damageAlpha - dt * 1.4);
  fireBtn.disabled = isOverheated(state.heat);

  if (state.mode === 'mp') {
    // Stand-still model: my marker drifts gently with my aim sway and is
    // relayed to the room ~8x/sec so friends see me in their arena.
    if (now - state.lastSyncAt > 120) {
      state.lastSyncAt = now;
      const sway = swayAnchor(0.5 + (state.aimX - 0.5) * 0.24, 0.45 + (state.aimY - 0.5) * 0.16, 5, now);
      mpSend({ t: 'state', ax: sway.ax, ay: sway.ay });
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

  if (state.mode === 'mp') {
    for (const p of state.players.values()) {
      if (p.id === state.myId) continue;
      const sway = swayAnchor(p.ax, p.ay, playerSeed(p.id), now);
      const pos = projectAnchor(sway.ax, sway.ay, w, h, state.tiltX, state.tiltY);
      const r = playerMarkerRadius(w);
      if (pos.x < -r || pos.x > w + r || pos.y < -r || pos.y > h + r) continue;
      ctx.save();
      ctx.globalAlpha = p.alive ? 1 : 0.35;
      const grad = ctx.createRadialGradient(pos.x - r * 0.3, pos.y - r * 0.3, r * 0.2, pos.x, pos.y, r);
      grad.addColorStop(0, '#4a3a44');
      grad.addColorStop(1, '#171113');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = playerColor(p.id);
      ctx.lineWidth = 3;
      ctx.stroke();
      // face: two eyes + visor
      ctx.fillStyle = '#f6efe7';
      ctx.beginPath();
      ctx.arc(pos.x - r * 0.32, pos.y - r * 0.08, r * 0.11, 0, Math.PI * 2);
      ctx.arc(pos.x + r * 0.32, pos.y - r * 0.08, r * 0.11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = playerColor(p.id);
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
    // body
    const grad = ctx.createRadialGradient(pos.x - pos.r * 0.3, pos.y - pos.r * 0.3, pos.r * 0.2, pos.x, pos.y, pos.r);
    grad.addColorStop(0, d.spec.boss ? '#8a4a56' : '#4a3a44');
    grad.addColorStop(1, '#171113');
    ctx.fillStyle = grad;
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

  // Beams
  for (const b of state.beams) {
    const age = (now - b.born) / b.life;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - age);
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 3;
    ctx.shadowColor = b.color;
    ctx.shadowBlur = 12;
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
  const stream = video.srcObject as MediaStream | null;
  stream?.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
  video.removeAttribute('data-live');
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
}

async function beginMatch() {
  const name = $<HTMLInputElement>('playerName').value.trim() || 'AayusX';
  state.playerName = name.slice(0, 16);
  const chosen = document.querySelector<HTMLInputElement>('input[name="weapon"]:checked');
  state.weapon = WEAPONS[(chosen?.value as keyof typeof WEAPONS) ?? 'onyx'];
  const modeInput = document.querySelector<HTMLInputElement>('input[name="mode"]:checked');
  state.mode = modeInput?.value === 'mp' ? 'mp' : 'solo';
  if (state.mode === 'mp' && (!state.ws || state.ws.readyState !== WebSocket.OPEN || !state.myId)) {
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
  await startCamera();

  state.running = true;
  state.paused = false;
  pausedOverlay.hidden = true;
  if (state.mode === 'mp') {
    const me = state.players.get(state.myId);
    state.hp = me?.hp ?? 100;
    state.score = me?.score ?? 0;
    waveLabel.textContent = 'VS';
    showBanner(state.evenFooting ? 'EVEN FOOTING — EQUAL DAMAGE' : 'FRIENDLY FIRE ON', 1800);
    renderPlayersHud();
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
  state.ws?.close();
  state.ws = null;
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
  if (state.mode === 'mp') mpSend({ t: 'tactical', kind: 'flash' });
  beep(1200, 900, 0.2, 'sine', 0.06);
  refreshHud();
}

function useSmoke() {
  if (!state.running || state.paused || state.smokeCharges <= 0) return;
  state.smokeCharges -= 1;
  state.smokeLeft = TACTICALS.smokeSec;
  if (state.mode === 'mp') mpSend({ t: 'tactical', kind: 'smoke' });
  refreshHud();
}

function useCool() {
  if (!state.running || state.paused || state.coolCharges <= 0) return;
  state.coolCharges -= 1;
  state.heat = 0;
  if (state.mode === 'mp') mpSend({ t: 'tactical', kind: 'cool' });
  refreshHud();
}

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

/* ---------- lobby wiring ---------- */

const mpPanel = $('mpPanel');
const serverInput = $<HTMLInputElement>('serverUrl');
serverInput.value = `ws://${location.hostname || 'localhost'}:8787`;

for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="mode"]')) {
  radio.addEventListener('change', () => {
    mpPanel.hidden = radio.value !== 'mp' || !radio.checked;
  });
}

$('createRoomBtn').addEventListener('click', () => connectMultiplayer('create'));
$('joinRoomBtn').addEventListener('click', () => connectMultiplayer('join'));

// Small debug/readout hook (used by automated play-tests; harmless in prod).
(window as unknown as { __lightWars?: unknown }).__lightWars = {
  players: () => [...state.players.values()],
  mode: () => state.mode,
  roomCode: () => state.roomCode,
  myHp: () => state.hp,
};

renderBestScores();
resizeCanvas();
