/**
 * Pure AR helpers: QR marker payloads, screen-space tracking smoothing,
 * and the dropped-energy-cell physics. Kept framework-free so the rules
 * can be tested without a camera, a GPU, or WebGL.
 */

export interface MarkerPayload {
  /** format version */
  v: 1;
  room: string;
  playerId: string;
  name: string;
}

const MARKER_PREFIX = 'LWAR1';

/** Encode a player's wearable marker (shown as a QR on their phone). */
export function encodeMarker(payload: Omit<MarkerPayload, 'v'>): string {
  return [MARKER_PREFIX, payload.room, payload.playerId, encodeURIComponent(payload.name)].join(':');
}

/** Decode + validate a scanned marker. Returns null for anything foreign. */
export function decodeMarker(raw: string, expectedRoom?: string): MarkerPayload | null {
  const parts = raw.trim().split(':');
  if (parts.length !== 4 || parts[0] !== MARKER_PREFIX) return null;
  const [, room, playerId, name] = parts;
  if (!room || !playerId || !name) return null;
  if (expectedRoom && room !== expectedRoom) return null;
  let decodedName: string;
  try {
    decodedName = decodeURIComponent(name);
  } catch {
    return null;
  }
  return { v: 1, room, playerId, name: decodedName.slice(0, 16) };
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Frame-rate independent exponential smoothing for a tracked marker. */
export function smoothPoint(prev: ScreenPoint, next: ScreenPoint, dtSec: number, halflifeSec = 0.09): ScreenPoint {
  const k = 1 - Math.pow(0.5, dtSec / Math.max(halflifeSec, 0.001));
  return {
    x: prev.x + (next.x - prev.x) * k,
    y: prev.y + (next.y - prev.y) * k,
  };
}

/** Normalized (0..1) detection -> screen pixels for a cover-fit video. */
export function detectionToScreen(
  nx: number,
  ny: number,
  viewW: number,
  viewH: number,
): ScreenPoint {
  return { x: nx * viewW, y: ny * viewH };
}

export interface DroppedCell {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  bounces: number;
  settled: boolean;
}

/**
 * One physics step for a dropped energy cell in screen space.
 * Gravity pulls it down; the floor (screen-space y = floorY) bounces it
 * with restitution; after a couple of bounces it settles and stops.
 */
export function stepDroppedCell(cell: DroppedCell, dtSec: number, floorY: number): DroppedCell {
  if (cell.settled) return cell;
  const gravity = 1900; // px/s^2, screen-space feel
  const restitution = 0.42;
  let { x, y, vx, vy, spin, bounces } = cell;
  vy += gravity * dtSec;
  x += vx * dtSec;
  y += vy * dtSec;
  vx *= 0.995;
  spin += vx * dtSec * 0.02;
  let settled = false;
  if (y >= floorY) {
    y = floorY;
    bounces += 1;
    if (Math.abs(vy) < 160 || bounces >= 3) {
      vy = 0;
      vx = 0;
      settled = true;
    } else {
      vy = -vy * restitution;
    }
  }
  return { x, y, vx, vy, spin, bounces, settled };
}

export function createDroppedCell(x: number, y: number): DroppedCell {
  return { x, y, vx: (Math.random() - 0.5) * 120, vy: 40, spin: 0, bounces: 0, settled: false };
}

/** Elimination fall: rotation goes 0 -> -88deg with ease-out over duration. */
export function eliminationRotation(elapsedSec: number, durationSec = 0.65): number {
  const t = Math.min(1, Math.max(0, elapsedSec / durationSec));
  const eased = 1 - Math.pow(1 - t, 3);
  return eased === 0 ? 0 : (-88 * Math.PI) / 180 * eased;
}
