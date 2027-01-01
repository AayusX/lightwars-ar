/**
 * Light Wars AR — pure game rules (no DOM, no camera, no framework).
 *
 * Design rule for this whole project: anything that runs per-frame on the
 * phone must be cheap. These helpers are allocation-light and unit-tested.
 */

export type WeaponId = 'onyx' | 'viper' | 'raptor';

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  /** damage per hit */
  damage: number;
  /** heat added per shot (0-100 scale) */
  heatPerShot: number;
  /** heat shed per second while not firing */
  coolPerSecond: number;
  /** minimum ms between shots */
  fireIntervalMs: number;
  /** crosshair bloom radius in px (aim shake); larger = wilder */
  shake: number;
  /** score per drone downed */
  bounty: number;
  /** rounds per magazine */
  magazine: number;
  /** reload duration in ms */
  reloadMs: number;
}

/** The two starter blasters, mirroring the reference game's garage. */
export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  onyx: {
    id: 'onyx',
    name: 'Onyx',
    damage: 34,
    heatPerShot: 9,
    coolPerSecond: 26,
    fireIntervalMs: 240,
    shake: 5,
    bounty: 100,
    magazine: 12,
    reloadMs: 1500,
  },
  viper: {
    id: 'viper',
    name: 'Viper',
    damage: 22,
    heatPerShot: 5,
    coolPerSecond: 34,
    fireIntervalMs: 130,
    shake: 9,
    bounty: 80,
    magazine: 30,
    reloadMs: 1900,
  },
  raptor: {
    id: 'raptor',
    name: 'Raptor',
    damage: 44,
    heatPerShot: 15,
    coolPerSecond: 20,
    fireIntervalMs: 330,
    shake: 7,
    bounty: 140,
    magazine: 8,
    reloadMs: 2300,
  },
};

export interface DroneSpec {
  hp: number;
  /** normalized radius (fraction of arena width) */
  radius: number;
  speed: number;
  /** seconds between enemy shots at the player */
  fireIntervalSec: number;
  damageToPlayer: number;
  score: number;
  boss: boolean;
}

export function waveComposition(wave: number): DroneSpec[] {
  const drones: DroneSpec[] = [];
  const count = Math.min(3 + wave, 9);
  for (let i = 0; i < count; i += 1) {
    drones.push({
      hp: 60 + wave * 14,
      radius: 0.052 - Math.min(wave * 0.0012, 0.014),
      speed: 0.028 + wave * 0.004,
      fireIntervalSec: Math.max(4.2 - wave * 0.25, 1.8),
      damageToPlayer: 5 + Math.floor(wave / 3),
      score: 100 + wave * 10,
      boss: false,
    });
  }
  // Every fifth wave ends with a boss drone.
  if (wave % 5 === 0) {
    drones.push({
      hp: 340 + wave * 40,
      radius: 0.085,
      speed: 0.02,
      fireIntervalSec: 2.2,
      damageToPlayer: 12,
      score: 750,
      boss: true,
    });
  }
  return drones;
}

export interface TargetHit {
  x: number;
  y: number;
  r: number;
}

/** Is a shot at (shotX, shotY) inside this target's ring? */
export function isHit(shotX: number, shotY: number, target: TargetHit): boolean {
  const dx = shotX - target.x;
  const dy = shotY - target.y;
  return dx * dx + dy * dy <= target.r * target.r;
}

/**
 * Heat model: firing adds heat; at 100 the blaster overheats and cannot
 * fire until it cools below the lockout threshold (the tactical
 * "cooldown device" flushes heat instantly, on a charge).
 */
export function applyShot(heat: number, weapon: WeaponSpec): number {
  return Math.min(100, heat + weapon.heatPerShot);
}

export function coolDown(heat: number, weapon: WeaponSpec, dtSec: number): number {
  return Math.max(0, heat - weapon.coolPerSecond * dtSec);
}

export function isOverheated(heat: number): boolean {
  return heat >= 100;
}

/** Can the player fire right now? */
export function canFire(
  heat: number,
  lastShotAt: number,
  now: number,
  weapon: WeaponSpec,
): boolean {
  if (heat >= 100) return false;
  return now - lastShotAt >= weapon.fireIntervalMs;
}

/** Magazine + reload state machine (pure; the UI drives timers/sound). */
export interface AmmoState {
  rounds: number;
  reloadingUntil: number;
}

export function createAmmo(weapon: WeaponSpec): AmmoState {
  return { rounds: weapon.magazine, reloadingUntil: 0 };
}

export function isReloading(ammo: AmmoState, now: number): boolean {
  return ammo.reloadingUntil > now;
}

/** Try to spend one round. Returns false when empty or mid-reload. */
export function consumeAmmo(ammo: AmmoState, now: number): boolean {
  if (isReloading(ammo, now) || ammo.rounds <= 0) return false;
  ammo.rounds -= 1;
  return true;
}

/** Start a reload. Returns the finish time, or 0 if already full/reloading. */
export function startReload(ammo: AmmoState, weapon: WeaponSpec, now: number): number {
  if (isReloading(ammo, now) || ammo.rounds >= weapon.magazine) return 0;
  ammo.reloadingUntil = now + weapon.reloadMs;
  return ammo.reloadingUntil;
}

/** Complete a reload whose time has come. Returns true when it completed. */
export function finishReload(ammo: AmmoState, weapon: WeaponSpec, now: number): boolean {
  if (!ammo.reloadingUntil || now < ammo.reloadingUntil) return false;
  ammo.rounds = weapon.magazine;
  ammo.reloadingUntil = 0;
  return true;
}

export const TACTICALS = {
  flashCharges: 2,
  smokeCharges: 2,
  cooldownCharges: 1,
  flashStunSec: 3,
  smokeSec: 5,
} as const;

/** World anchor -> screen position, with tilt parallax. */
export function projectAnchor(
  anchorX: number,
  anchorY: number,
  width: number,
  height: number,
  tiltX: number,
  tiltY: number,
): { x: number; y: number } {
  // tiltX/tiltY are normalized -1..1 device-orientation offsets.
  return {
    x: anchorX * width - tiltX * width * 0.22,
    y: anchorY * height - tiltY * height * 0.18,
  };
}

/** Small deterministic PRNG (mulberry32) so spawns are testable. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
