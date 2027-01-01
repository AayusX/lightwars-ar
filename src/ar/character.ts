/**
 * Virtual opponent characters, projected over the camera feed (Three.js).
 *
 * Characters are built from primitives (no model downloads — important on
 * slow connections and 2 GB phones) and animated procedurally: idle bob,
 * arm/leg swing, hit knockback, and a physics-feel elimination fall.
 * Three.js is imported lazily by the caller so the lobby stays tiny.
 */

import type * as THREE from 'three';
import { eliminationRotation, type DroppedCell } from '../game/ar';

export interface CharacterRig {
  group: THREE.Group;
  hitFlashUntil: number;
  elimStartedAt: number | null;
  eliminated: boolean;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  visorMat: THREE.Material;
  bodyMat: THREE.MeshStandardMaterial;
}

const TEAM_COLORS: Record<string, number> = {
  red: 0xd2483f,
  blue: 0x5a86c9,
};

export function createCharacter(
  three: typeof THREE,
  team: string,
  seed: number,
): CharacterRig {
  const group = new three.Group();
  const teamColor = TEAM_COLORS[team] ?? 0x9a7bc8;
  const bodyMat = new three.MeshStandardMaterial({ color: teamColor, roughness: 0.55, metalness: 0.15 });
  const darkMat = new three.MeshStandardMaterial({ color: 0x241a20, roughness: 0.7, metalness: 0.1 });
  const visorMat = new three.MeshStandardMaterial({
    color: 0xffb36b,
    emissive: 0xff7a29,
    emissiveIntensity: 0.9,
    roughness: 0.3,
  });

  // torso
  const torso = new three.Mesh(new three.CapsuleGeometry(0.34, 0.55, 6, 12), bodyMat);
  torso.position.y = 1.25;
  group.add(torso);
  // head + visor
  const head = new three.Mesh(new three.SphereGeometry(0.3, 20, 16), darkMat);
  head.position.y = 2.05;
  group.add(head);
  const visor = new three.Mesh(new three.BoxGeometry(0.42, 0.13, 0.1), visorMat);
  visor.position.set(0, 2.08, 0.26);
  group.add(visor);
  // blaster in right hand
  const gun = new three.Mesh(new three.BoxGeometry(0.14, 0.18, 0.62), darkMat);
  gun.position.set(0.04, -0.58, 0.2);
  gun.rotation.x = 1.25; // counter the arm raise so the barrel points forward
  // arms (pivot at shoulder) and legs (pivot at hip)
  const mkLimb = (mat: THREE.Material, len: number) => {
    const pivot = new three.Group();
    const mesh = new three.Mesh(new three.CapsuleGeometry(0.11, len, 4, 10), mat);
    mesh.position.y = -len / 2 - 0.08;
    pivot.add(mesh);
    return pivot;
  };
  const armL = mkLimb(bodyMat, 0.5);
  armL.position.set(-0.46, 1.62, 0);
  const armR = mkLimb(bodyMat, 0.5);
  armR.position.set(0.46, 1.62, 0);
  armR.add(gun);
  armR.rotation.x = -1.25; // gun raised toward the viewer
  const legL = mkLimb(darkMat, 0.52);
  legL.position.set(-0.2, 0.92, 0);
  const legR = mkLimb(darkMat, 0.52);
  legR.position.set(0.2, 0.92, 0);
  group.add(armL, armR, legL, legR);
  void seed;
  return {
    group,
    hitFlashUntil: 0,
    elimStartedAt: null,
    eliminated: false,
    armL,
    armR,
    legL,
    legR,
    visorMat,
    bodyMat,
  };
}

export function flashHit(rig: CharacterRig, nowSec: number) {
  rig.hitFlashUntil = nowSec + 0.18;
}

export function beginElimination(rig: CharacterRig, nowSec: number) {
  if (rig.elimStartedAt === null) rig.elimStartedAt = nowSec;
}

/** Procedural animation: idle sway, walk swing, hit knockback, elim fall. */
export function animateCharacter(rig: CharacterRig, nowSec: number, dtSec: number) {
  const { group, armL, armR, legL, legR } = rig;
  const phase = nowSec * 2.1;

  if (rig.eliminated || rig.elimStartedAt !== null) {
    const elapsed = rig.elimStartedAt === null ? 1 : nowSec - rig.elimStartedAt;
    group.rotation.x = eliminationRotation(elapsed);
    group.position.y = Math.max(0, group.position.y - dtSec * 0.15);
    if (elapsed > 0.65) {
      rig.eliminated = true;
      group.visible = false;
    }
    return;
  }

  // idle/walk cycle — gentle, weighted, never perfectly periodic
  const swing = Math.sin(phase) * 0.35;
  const bob = Math.abs(Math.sin(phase)) * 0.06;
  armL.rotation.x = swing;
  legL.rotation.x = swing * 0.8;
  legR.rotation.x = -swing * 0.8;
  if (typeof group.userData.baseY !== 'number') group.userData.baseY = group.position.y;
  group.position.y = group.userData.baseY + bob;
  group.rotation.y = Math.sin(nowSec * 0.6) * 0.08;

  // hit reaction: quick knockback tilt + visor flash
  const hitLeft = rig.hitFlashUntil - nowSec;
  if (hitLeft > 0) {
    const k = Math.max(0, hitLeft / 0.18);
    group.rotation.x = -0.28 * k;
    (rig.visorMat as THREE.MeshStandardMaterial).emissiveIntensity = 0.9 + 2.4 * k;
    (rig.visorMat as THREE.MeshStandardMaterial).emissive.setHex(0xffffff);
  } else {
    group.rotation.x = 0;
    (rig.visorMat as THREE.MeshStandardMaterial).emissiveIntensity = 0.9;
    (rig.visorMat as THREE.MeshStandardMaterial).emissive.setHex(0xff7a29);
  }
  void armR;
}

export function createEnergyCell(three: typeof THREE): THREE.Mesh {
  const mat = new three.MeshStandardMaterial({
    color: 0xffb36b,
    emissive: 0xff7a29,
    emissiveIntensity: 0.7,
    roughness: 0.35,
  });
  const mesh = new three.Mesh(new three.OctahedronGeometry(0.16), mat);
  return mesh;
}

export function syncDroppedCell(mesh: THREE.Object3D, cell: DroppedCell) {
  mesh.position.set(cell.x, cell.y, mesh.position.z);
  mesh.rotation.y = cell.spin;
  mesh.rotation.x = cell.spin * 0.6;
}
