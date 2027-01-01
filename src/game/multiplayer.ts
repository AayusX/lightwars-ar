/**
 * Light Wars AR multiplayer protocol (Socket.IO, server-authoritative).
 *
 * The relay (server.mjs) owns teams, health, scores, respawns and the
 * match timer. Clients report shots and their arena anchor; the server
 * validates (rate limit, alive, no friendly fire) and broadcasts results.
 * Clients can never set their own score or health.
 */

export type Team = 'red' | 'blue';

export interface RemotePlayer {
  id: string;
  name: string;
  weapon: string;
  team: Team;
  hp: number;
  alive: boolean;
  score: number;
  ax: number;
  ay: number;
}

export interface ScoreLine {
  id: string;
  name: string;
  team: Team;
  score: number;
}

export type ServerMessage =
  | { t: 'room'; code: string; id: string; evenFooting: boolean; team: Team }
  | { t: 'players'; players: RemotePlayer[]; evenFooting: boolean; endsAt: number }
  | { t: 'pos'; id: string; ax: number; ay: number }
  | { t: 'hit'; targetId: string; shooterId: string; shooterName: string; damage: number; hp: number }
  | { t: 'elim'; victimId: string; victimName: string; killerId: string; killerName: string; team: Team }
  | { t: 'respawn'; id: string }
  | { t: 'tactical'; fromId: string; fromName: string; kind: string }
  | { t: 'matchStart'; endsAt: number; durationMs: number }
  | { t: 'matchEnd'; scores: ScoreLine[] }
  | { t: 'error'; message: string };

export function isServerMessage(value: unknown): value is ServerMessage {
  if (typeof value !== 'object' || value === null) return false;
  const t = (value as { t?: unknown }).t;
  return (
    t === 'room' || t === 'players' || t === 'pos' || t === 'hit' ||
    t === 'elim' || t === 'respawn' || t === 'tactical' ||
    t === 'matchStart' || t === 'matchEnd' || t === 'error'
  );
}

/** Smaller team wins the new player (mirrors the relay rule). */
export function balancedTeam(players: Pick<RemotePlayer, 'team'>[]): Team {
  let red = 0;
  let blue = 0;
  for (const p of players) {
    if (p.team === 'red') red += 1;
    else blue += 1;
  }
  return red <= blue ? 'red' : 'blue';
}

export function teamScore(players: RemotePlayer[], team: Team): number {
  return players.filter((p) => p.team === team).reduce((sum, p) => sum + p.score, 0);
}

/** Marker radius for a remote player, relative to arena width. */
export function playerMarkerRadius(width: number): number {
  return Math.max(26, width * 0.062);
}

/** Stand-still rule drift: a player's marker sways gently, never teleports across the room. */
export function swayAnchor(baseAx: number, baseAy: number, seed: number, nowMs: number): { ax: number; ay: number } {
  const t = nowMs / 1000;
  return {
    ax: baseAx + Math.sin(t * 0.7 + seed * 1.9) * 0.03,
    ay: baseAy + Math.cos(t * 0.55 + seed * 2.7) * 0.025,
  };
}
