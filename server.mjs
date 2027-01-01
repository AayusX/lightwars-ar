// Light Wars AR — tiny same-WiFi relay server (no internet needed).
//
// Run it on any computer/phone on the same network:
//   npm run server
// Players open the game page, pick Multiplayer, and either create a room
// (shares a 4-letter code) or join with that code. The server is the score
// and health authority: shots are validated and damage is broadcast to the
// whole room, so every phone sees the same health bars drop.
//
// This file intentionally uses no framework — just `ws`.

import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8787);
const WEAPON_DAMAGE = { onyx: 34, viper: 22 };
const EVEN_FOOTING_DAMAGE = 25;
const MAX_PLAYERS = 6;
const RESPAWN_MS = 5000;
const MIN_SHOT_INTERVAL_MS = 90;

const rooms = new Map(); // code -> room
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function makeCode() {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    weapon: p.weapon,
    hp: p.hp,
    alive: p.alive,
    score: p.score,
    ax: p.ax,
    ay: p.ay,
  };
}

function broadcast(room, message) {
  const raw = JSON.stringify(message);
  for (const client of room.clients.values()) {
    if (client.ws.readyState === 1) client.ws.send(raw);
  }
}

function broadcastPlayers(room) {
  broadcast(room, {
    t: 'players',
    players: [...room.clients.values()].map(publicPlayer),
    evenFooting: room.evenFooting,
  });
}

function findPlayer(room, id) {
  return room.clients.get(id);
}

const wss = new WebSocketServer({ port: PORT });
console.log(`Light Wars AR relay listening on ws://0.0.0.0:${PORT}`);

wss.on('connection', (ws) => {
  let me = null; // { room, id }
  let lastShotAt = 0;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (msg.t === 'create' || msg.t === 'join') {
      let room;
      if (msg.t === 'create') {
        let code = makeCode();
        while (rooms.has(code)) code = makeCode();
        room = { code, clients: new Map(), evenFooting: Boolean(msg.evenFooting) };
        rooms.set(code, room);
      } else {
        const code = String(msg.code || '').toUpperCase().trim();
        room = rooms.get(code);
        if (!room) return ws.send(JSON.stringify({ t: 'error', message: 'Room not found. Check the code.' }));
        if (room.clients.size >= MAX_PLAYERS) {
          return ws.send(JSON.stringify({ t: 'error', message: 'Room is full (max 6 players).' }));
        }
      }
      const id = `p${Math.random().toString(36).slice(2, 9)}`;
      const player = {
        id,
        ws,
        name: String(msg.name || 'Player').slice(0, 16),
        weapon: msg.weapon === 'viper' ? 'viper' : 'onyx',
        hp: 100,
        alive: true,
        score: 0,
        ax: 0.5,
        ay: 0.45,
        respawnAt: 0,
      };
      room.clients.set(id, player);
      me = { room, id };
      ws.send(JSON.stringify({ t: 'room', code: room.code, id, evenFooting: room.evenFooting }));
      broadcastPlayers(room);
      return;
    }

    if (!me) return;
    const { room, id } = me;
    const self = findPlayer(room, id);
    if (!self) return;

    if (msg.t === 'state') {
      // Synced arena anchor (stand-still turning model: position drifts
      // only slightly; the marker is projected with each viewer's tilt).
      if (typeof msg.ax === 'number') self.ax = clamp01(msg.ax);
      if (typeof msg.ay === 'number') self.ay = clamp01(msg.ay);
      broadcast(room, { t: 'pos', id, ax: self.ax, ay: self.ay });
    }

    if (msg.t === 'shot') {
      const now = Date.now();
      if (now - lastShotAt < MIN_SHOT_INTERVAL_MS) return;
      lastShotAt = now;
      const target = findPlayer(room, String(msg.targetId || ''));
      if (!target || target.id === id || !target.alive || !self.alive) return;
      const damage = room.evenFooting
        ? EVEN_FOOTING_DAMAGE
        : (WEAPON_DAMAGE[self.weapon] ?? EVEN_FOOTING_DAMAGE);
      target.hp = Math.max(0, target.hp - damage);
      broadcast(room, {
        t: 'hit',
        targetId: target.id,
        shooterId: id,
        shooterName: self.name,
        damage,
        hp: target.hp,
      });
      if (target.hp <= 0) {
        target.alive = false;
        target.respawnAt = Date.now() + RESPAWN_MS;
        self.score += 150;
        broadcast(room, { t: 'elim', victimId: target.id, victimName: target.name, killerId: id, killerName: self.name });
      }
      broadcastPlayers(room);
    }

    if (msg.t === 'tactical') {
      broadcast(room, { t: 'tactical', fromId: id, fromName: self.name, kind: String(msg.kind || '') });
    }
  });

  ws.on('close', () => {
    if (!me) return;
    const { room, id } = me;
    room.clients.delete(id);
    if (room.clients.size === 0) rooms.delete(room.code);
    else broadcastPlayers(room);
  });
});

function clamp01(v) {
  return Math.min(0.95, Math.max(0.05, v));
}

// Respawn loop.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    let changed = false;
    for (const player of room.clients.values()) {
      if (!player.alive && player.respawnAt > 0 && now >= player.respawnAt) {
        player.alive = true;
        player.hp = 100;
        player.respawnAt = 0;
        changed = true;
        broadcast(room, { t: 'respawn', id: player.id });
      }
    }
    if (changed) broadcastPlayers(room);
  }
}, 500);
