/**
 * Socket.IO multiplayer session. socket.io-client is imported lazily so
 * solo players never download it. The relay (server.mjs) is authoritative
 * for teams, health, score and the match timer.
 */

import type { Team, RemotePlayer, ScoreLine } from '../game/multiplayer';

export interface SessionEvents {
  onRoom(code: string, id: string, team: Team, evenFooting: boolean): void;
  onPlayers(players: RemotePlayer[], evenFooting: boolean, endsAt: number): void;
  onPos(id: string, ax: number, ay: number): void;
  onHit(data: { targetId: string; shooterId: string; shooterName: string; damage: number; hp: number }): void;
  onElim(data: { victimId: string; victimName: string; killerId: string; killerName: string }): void;
  onRespawn(id: string): void;
  onTactical(data: { fromId: string; fromName: string; kind: string }): void;
  onMatchStart(endsAt: number): void;
  onMatchEnd(scores: ScoreLine[]): void;
  onError(message: string): void;
  onDisconnect(): void;
}

interface SocketLike {
  id?: string;
  on(event: string, cb: (...args: never[]) => void): void;
  emit(event: string, payload?: unknown): void;
  disconnect(): void;
  connected: boolean;
}

export class GameSession {
  private socket: SocketLike | null = null;
  myId = '';
  roomCode = '';
  team: Team = 'red';

  get connected(): boolean {
    return this.socket?.connected ?? false;
  }

  async connect(
    url: string,
    kind: 'create' | 'join',
    payload: { name: string; weapon: string; evenFooting?: boolean; code?: string },
    events: SessionEvents,
  ): Promise<void> {
    this.disconnect();
    const { io } = await import('socket.io-client');
    const socket = io(url, {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 3,
      timeout: 8000,
    }) as unknown as SocketLike;
    this.socket = socket;

    socket.on('connect', () => {
      if (kind === 'create') {
        socket.emit('createRoom', {
          name: payload.name,
          weapon: payload.weapon,
          evenFooting: Boolean(payload.evenFooting),
        });
      } else {
        socket.emit('joinRoom', {
          code: payload.code ?? '',
          name: payload.name,
          weapon: payload.weapon,
        });
      }
    });
    socket.on('room', ((data: { code: string; id: string; team: Team; evenFooting: boolean }) => {
      this.myId = data.id;
      this.roomCode = data.code;
      this.team = data.team;
      events.onRoom(data.code, data.id, data.team, data.evenFooting);
    }) as never);
    socket.on('players', ((data: { players: RemotePlayer[]; evenFooting: boolean; endsAt: number }) => {
      events.onPlayers(data.players, data.evenFooting, data.endsAt);
    }) as never);
    socket.on('pos', ((data: { id: string; ax: number; ay: number }) => {
      events.onPos(data.id, data.ax, data.ay);
    }) as never);
    socket.on('hit', ((data: never) => events.onHit(data)) as never);
    socket.on('elim', ((data: never) => events.onElim(data)) as never);
    socket.on('respawn', ((data: { id: string }) => events.onRespawn(data.id)) as never);
    socket.on('tactical', ((data: never) => events.onTactical(data)) as never);
    socket.on('matchStart', ((data: { endsAt: number }) => events.onMatchStart(data.endsAt)) as never);
    socket.on('matchEnd', ((data: { scores: ScoreLine[] }) => events.onMatchEnd(data.scores)) as never);
    socket.on('errorMsg', ((data: { message: string }) => events.onError(data.message)) as never);
    socket.on('disconnect', (() => events.onDisconnect()) as never);
    socket.on('connect_error', (() => {
      events.onError(`Could not reach the relay at ${url}. Is "npm run server" running there?`);
    }) as never);
  }

  shot(targetId: string) {
    this.socket?.emit('shot', { targetId });
  }

  state(ax: number, ay: number) {
    this.socket?.emit('state', { ax, ay });
  }

  tactical(kind: string) {
    this.socket?.emit('tactical', { kind });
  }

  disconnect() {
    this.socket?.disconnect();
    this.socket = null;
    this.myId = '';
    this.roomCode = '';
  }
}
