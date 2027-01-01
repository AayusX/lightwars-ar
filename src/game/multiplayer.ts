/**
 * Light Wars AR multiplayer protocol (client side types + pure helpers).
 *
 * Transport is a plain WebSocket to the tiny relay in server.mjs (same
 * Wi-Fi). The server is authoritative for health/score: clients report a
 * "shot landed on target X" event, the server applies weapon damage
 * (or the flat Even-Footing damage) and broadcasts the result to the room.
 */

export interface RemotePlayer {
  id: string;
  name: string;
  weapon: string;
  hp: number;
  alive: boolean;
  score: number;
  ax: number;
  ay: number;
}

export type ServerMessage =
  | { t: 'room'; code: string; id: string; evenFooting: boolean }
  | { t: 'players'; players: RemotePlayer[]; evenFooting: boolean }
  | { t: 'pos'; id: string; ax: number; ay: number }
  | { t: 'hit'; targetId: string; shooterId: string; shooterName: string; damage: number; hp: number }
  | { t: 'elim'; victimId: string; victimName: string; killerId: string; killerName: string }
  | { t: 'respawn'; id: string }
  | { t: 'tactical'; fromId: string; fromName: string; kind: string }
  | { t: 'error'; message: string };

export type ClientMessage =
  | { t: 'create'; name: string; weapon: string; evenFooting: boolean }
  | { t: 'join'; code: string; name: string; weapon: string }
  | { t: 'state'; ax: number; ay: number }
  | { t: 'shot'; targetId: string }
  | { t: 'tactical'; kind: string };

export function isServerMessage(value: unknown): value is ServerMessage {
  if (typeof value !== 'object' || value === null) return false;
  const t = (value as { t?: unknown }).t;
  return (
    t === 'room' || t === 'players' || t === 'pos' || t === 'hit' ||
    t === 'elim' || t === 'respawn' || t === 'tactical' || t === 'error'
  );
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
