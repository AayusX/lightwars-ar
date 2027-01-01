import { describe, expect, it } from 'vitest';
import {
  isServerMessage,
  playerMarkerRadius,
  swayAnchor,
} from '../src/game/multiplayer';

describe('multiplayer protocol', () => {
  it('recognizes server messages and rejects junk', () => {
    expect(isServerMessage({ t: 'hit', hp: 40 })).toBe(true);
    expect(isServerMessage({ t: 'players', players: [] })).toBe(true);
    expect(isServerMessage({ nope: true })).toBe(false);
    expect(isServerMessage(null)).toBe(false);
    expect(isServerMessage('hit')).toBe(false);
  });

  it('keeps markers comfortably tappable on small screens', () => {
    expect(playerMarkerRadius(320)).toBeGreaterThanOrEqual(26);
    expect(playerMarkerRadius(1200)).toBeGreaterThan(playerMarkerRadius(320));
  });

  it('sways markers gently without leaving the arena', () => {
    for (let i = 0; i < 50; i += 1) {
      const p = swayAnchor(0.5, 0.45, 3, i * 1000);
      expect(Math.abs(p.ax - 0.5)).toBeLessThanOrEqual(0.031);
      expect(Math.abs(p.ay - 0.45)).toBeLessThanOrEqual(0.026);
    }
  });
});
