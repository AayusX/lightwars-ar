import { describe, expect, it } from 'vitest';
import {
  createDroppedCell,
  decodeMarker,
  eliminationRotation,
  encodeMarker,
  smoothPoint,
  stepDroppedCell,
} from '../src/game/ar';
import { balancedTeam, teamScore, type RemotePlayer } from '../src/game/multiplayer';

describe('marker payloads', () => {
  it('round-trips room, player id and name', () => {
    const encoded = encodeMarker({ room: 'YGFU', playerId: 'abc123', name: 'Aayush B' });
    const decoded = decodeMarker(encoded, 'YGFU');
    expect(decoded).toEqual({ v: 1, room: 'YGFU', playerId: 'abc123', name: 'Aayush B' });
  });

  it('rejects foreign QR codes and wrong rooms', () => {
    expect(decodeMarker('https://example.com')).toBeNull();
    expect(decodeMarker('LWAR1:AAAA:p1:Bob', 'YGFU')).toBeNull();
    expect(decodeMarker('LWAR1::p1:Bob')).toBeNull();
  });
});

describe('tracking smoothing', () => {
  it('moves partway toward the detection each frame', () => {
    const next = smoothPoint({ x: 0, y: 0 }, { x: 100, y: 50 }, 0.09);
    expect(next.x).toBeGreaterThan(40);
    expect(next.x).toBeLessThan(60);
    expect(next.y).toBeGreaterThan(20);
  });
});

describe('dropped cell physics', () => {
  it('falls, bounces on the floor and settles', () => {
    let cell = createDroppedCell(100, 100);
    cell.vy = 0;
    for (let i = 0; i < 120; i += 1) cell = stepDroppedCell(cell, 1 / 60, 300);
    expect(cell.y).toBeLessThanOrEqual(300);
    expect(cell.settled).toBe(true);
    expect(cell.vy).toBe(0);
  });
});

describe('elimination animation', () => {
  it('eases from upright to flat', () => {
    expect(eliminationRotation(0)).toBe(0);
    const mid = eliminationRotation(0.3);
    expect(mid).toBeLessThan(0);
    expect(mid).toBeGreaterThan(-1.54);
    expect(Math.abs(eliminationRotation(1) + (88 * Math.PI) / 180)).toBeLessThan(0.001);
  });
});

describe('teams', () => {
  const mk = (team: 'red' | 'blue', score: number): RemotePlayer =>
    ({ id: team + score, name: 'P', weapon: 'onyx', team, hp: 100, alive: true, score, ax: 0.5, ay: 0.5 }) as RemotePlayer;

  it('balances new players onto the smaller team', () => {
    expect(balancedTeam([])).toBe('red');
    expect(balancedTeam([mk('red', 0)])).toBe('blue');
    expect(balancedTeam([mk('red', 0), mk('blue', 0)])).toBe('red');
  });

  it('sums team scores for the match scoreboard', () => {
    const players = [mk('red', 150), mk('red', 300), mk('blue', 150)];
    expect(teamScore(players, 'red')).toBe(450);
    expect(teamScore(players, 'blue')).toBe(150);
  });
});
