import { describe, expect, it } from 'vitest';
import {
  applyShot,
  canFire,
  consumeAmmo,
  coolDown,
  createAmmo,
  finishReload,
  isHit,
  isOverheated,
  isReloading,
  projectAnchor,
  seededRandom,
  startReload,
  waveComposition,
  WEAPONS,
} from '../src/game/logic';

describe('weapons & heat', () => {
  it('ships the two starter blasters', () => {
    expect(WEAPONS.onyx.name).toBe('Onyx');
    expect(WEAPONS.viper.name).toBe('Viper');
    expect(WEAPONS.viper.fireIntervalMs).toBeLessThan(WEAPONS.onyx.fireIntervalMs);
  });

  it('heats up per shot and locks out at 100', () => {
    let heat = 0;
    for (let i = 0; i < 30; i += 1) heat = applyShot(heat, WEAPONS.onyx);
    expect(heat).toBe(100);
    expect(isOverheated(heat)).toBe(true);
    expect(canFire(heat, 0, 99999, WEAPONS.onyx)).toBe(false);
  });

  it('cools down over time and respects the fire interval', () => {
    expect(coolDown(100, WEAPONS.onyx, 2)).toBeLessThan(100);
    expect(coolDown(10, WEAPONS.onyx, 5)).toBe(0);
    expect(canFire(0, 1000, 1100, WEAPONS.onyx)).toBe(false);
    expect(canFire(0, 1000, 1300, WEAPONS.onyx)).toBe(true);
  });
});

describe('ammo & reloads', () => {
  it('ships three guns with distinct magazines', () => {
    expect(WEAPONS.onyx.magazine).toBe(12);
    expect(WEAPONS.viper.magazine).toBe(30);
    expect(WEAPONS.raptor.magazine).toBe(8);
    expect(WEAPONS.raptor.damage).toBeGreaterThan(WEAPONS.onyx.damage);
  });

  it('spends rounds, blocks fire at zero, and reloads over time', () => {
    const weapon = WEAPONS.raptor;
    const ammo = createAmmo(weapon);
    expect(ammo.rounds).toBe(8);
    for (let i = 0; i < 8; i += 1) expect(consumeAmmo(ammo, i * 400)).toBe(true);
    expect(consumeAmmo(ammo, 9999)).toBe(false);
    const end = startReload(ammo, weapon, 10000);
    expect(end).toBe(10000 + weapon.reloadMs);
    expect(isReloading(ammo, 11000)).toBe(true);
    expect(finishReload(ammo, weapon, 11000)).toBe(false);
    expect(finishReload(ammo, weapon, end)).toBe(true);
    expect(ammo.rounds).toBe(weapon.magazine);
  });

  it('refuses to reload a full magazine', () => {
    const ammo = createAmmo(WEAPONS.onyx);
    expect(startReload(ammo, WEAPONS.onyx, 0)).toBe(0);
  });
});

describe('waves', () => {
  it('scales drone count and hp with the wave number', () => {
    const w1 = waveComposition(1);
    const w4 = waveComposition(4);
    expect(w4.length).toBeGreaterThan(w1.length);
    expect(w4[0].hp).toBeGreaterThan(w1[0].hp);
    expect(w4[0].fireIntervalSec).toBeLessThan(w1[0].fireIntervalSec);
  });

  it('adds a boss drone every fifth wave', () => {
    expect(waveComposition(5).some((d) => d.boss)).toBe(true);
    expect(waveComposition(10).some((d) => d.boss)).toBe(true);
    expect(waveComposition(4).some((d) => d.boss)).toBe(false);
  });
});

describe('aiming', () => {
  it('hits inside the target ring and misses outside', () => {
    const target = { x: 100, y: 100, r: 20 };
    expect(isHit(100, 100, target)).toBe(true);
    expect(isHit(118, 100, target)).toBe(true);
    expect(isHit(121, 100, target)).toBe(false);
    expect(isHit(100, 100, { x: 0, y: 0, r: 10 })).toBe(false);
  });

  it('parallax-shifts anchors opposite the device tilt', () => {
    const centered = projectAnchor(0.5, 0.5, 800, 600, 0, 0);
    const tilted = projectAnchor(0.5, 0.5, 800, 600, 1, 0);
    expect(centered.x).toBe(400);
    expect(tilted.x).toBeLessThan(centered.x);
  });

  it('seeded spawns are reproducible', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
