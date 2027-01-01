// Light Wars AR — Socket.IO relay server (same Wi-Fi or tunneled).
//
//   npm run server        (port 8787)
//
// The server is authoritative: it assigns teams, validates every shot
// (rate, alive, same-room, no friendly fire), applies damage, tracks
// health/score, respawns eliminated players, and runs the match timer.
// Clients can never set their own score or health.

import { createServer } from 'node:http';
import { Server } from 'socket.io';

const PORT = Number(process.env.PORT || 8787);
const WEAPON_DAMAGE = { onyx: 34, viper: 22, raptor: 44 };
const EVEN_FOOTING_DAMAGE = 25;
const MAX_PLAYERS = 6;
const RESPAWN_MS = 5000;
const MATCH_MS = 5 * 60 * 1000;
const MIN_SHOT_INTERVAL_MS = 90;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const httpServer = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('Light Wars AR relay OK');
});
const io = new Server(httpServer, {
  cors: { origin: '*' },
  // Phones on old hardware: polling fallback costs little and saves the
  // few browsers where WebSocket upgrade fails on hotel/cafe networks.
  transports: ['websocket', 'polling'],
});

const rooms = new Map(); // code -> room

function makeCode() {
  let code = '';
  for (let i = 0; i < 4; i += 1) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return code;
}

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    weapon: p.weapon,
    team: p.team,
    hp: p.hp,
    alive: p.alive,
    score: p.score,
    ax: p.ax,
    ay: p.ay,
  };
}

function teamCounts(room) {
  let red = 0;
  let blue = 0;
  for (const p of room.clients.values()) {
    if (p.team === 'red') red += 1;
    else blue += 1;
  }
  return { red, blue };
}

function broadcastPlayers(room) {
  io.to(room.code).emit('players', {
    players: [...room.clients.values()].map(publicPlayer),
    evenFooting: room.evenFooting,
    endsAt: room.endsAt,
  });
}

function maybeStartTimer(room) {
  if (!room.endsAt && room.clients.size >= 2) {
    room.endsAt = Date.now() + MATCH_MS;
    io.to(room.code).emit('matchStart', { endsAt: room.endsAt, durationMs: MATCH_MS });
    broadcastPlayers(room);
  }
}

io.on('connection', (socket) => {
  let me = null; // { room, id }
  let lastShotAt = 0;

  socket.on('createRoom', ({ name, weapon, evenFooting } = {}) => {
    let code = makeCode();
    while (rooms.has(code)) code = makeCode();
    const room = { code, clients: new Map(), evenFooting: Boolean(evenFooting), endsAt: 0 };
    rooms.set(code, room);
    joinRoom(socket, room, name, weapon);
    me = { room, id: socket.id };
    socket.emit('room', { code, id: socket.id, evenFooting: room.evenFooting, team: socket.data.team });
    broadcastPlayers(room);
  });

  socket.on('joinRoom', ({ code, name, weapon } = {}) => {
    const normalized = String(code || '').toUpperCase().trim();
    const room = rooms.get(normalized);
    if (!room) return socket.emit('errorMsg', { message: 'Room not found. Check the code.' });
    if (room.clients.size >= MAX_PLAYERS) return socket.emit('errorMsg', { message: 'Room is full (max 6 players).' });
    joinRoom(socket, room, name, weapon);
    me = { room, id: socket.id };
    socket.emit('room', { code: room.code, id: socket.id, evenFooting: room.evenFooting, team: socket.data.team });
    broadcastPlayers(room);
    maybeStartTimer(room);
  });

  function joinRoom(sock, room, name, weapon) {
    const { red, blue } = teamCounts(room);
    const team = red <= blue ? 'red' : 'blue';
    sock.data.team = team;
    const player = {
      id: sock.id,
      name: String(name || 'Player').slice(0, 16),
      weapon: weapon === 'viper' || weapon === 'raptor' ? weapon : 'onyx',
      team,
      hp: 100,
      alive: true,
      score: 0,
      ax: 0.5,
      ay: 0.45,
    };
    room.clients.set(sock.id, player);
    sock.join(room.code);
  }

  socket.on('state', ({ ax, ay } = {}) => {
    if (!me) return;
    const self = me.room.clients.get(me.id);
    if (!self) return;
    if (typeof ax === 'number') self.ax = clamp01(ax);
    if (typeof ay === 'number') self.ay = clamp01(ay);
    socket.to(me.room.code).emit('pos', { id: me.id, ax: self.ax, ay: self.ay });
  });

  socket.on('shot', ({ targetId } = {}) => {
    if (!me) return;
    const now = Date.now();
    if (now - lastShotAt < MIN_SHOT_INTERVAL_MS) return;
    lastShotAt = now;
    const { room } = me;
    const self = room.clients.get(me.id);
    const target = room.clients.get(String(targetId || ''));
    if (!self || !target || target.id === me.id) return;
    if (!self.alive || !target.alive) return;
    if (self.team === target.team) return; // no friendly fire
    const damage = room.evenFooting
      ? EVEN_FOOTING_DAMAGE
      : (WEAPON_DAMAGE[self.weapon] ?? EVEN_FOOTING_DAMAGE);
    target.hp = Math.max(0, target.hp - damage);
    io.to(room.code).emit('hit', {
      targetId: target.id,
      shooterId: me.id,
      shooterName: self.name,
      damage,
      hp: target.hp,
    });
    if (target.hp <= 0) {
      target.alive = false;
      target.respawnAt = Date.now() + RESPAWN_MS;
      self.score += 150;
      io.to(room.code).emit('elim', {
        victimId: target.id,
        victimName: target.name,
        killerId: me.id,
        killerName: self.name,
        team: target.team,
      });
    }
    broadcastPlayers(room);
  });

  socket.on('tactical', ({ kind } = {}) => {
    if (!me) return;
    const self = me.room.clients.get(me.id);
    if (!self) return;
    socket.to(me.room.code).emit('tactical', { fromId: me.id, fromName: self.name, kind: String(kind || '') });
  });

  socket.on('disconnect', () => {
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
        io.to(room.code).emit('respawn', { id: player.id });
      }
    }
    if (room.endsAt && now >= room.endsAt) {
      const scores = [...room.clients.values()]
        .map((p) => ({ id: p.id, name: p.name, team: p.team, score: p.score }))
        .sort((a, b) => b.score - a.score);
      io.to(room.code).emit('matchEnd', { scores });
      room.endsAt = 0;
      changed = true;
      for (const p of room.clients.values()) { p.hp = 100; p.alive = true; p.respawnAt = 0; }
    }
    if (changed) broadcastPlayers(room);
  }
}, 500);

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Light Wars AR Socket.IO relay on ws://0.0.0.0:${PORT}`);
});
