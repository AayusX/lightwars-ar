/**
 * AR scene engine: a transparent Three.js layer over the camera feed.
 * Virtual characters are placed where their QR markers were detected on
 * screen, projectiles are traced as beams of light, impacts burst into
 * particles, and eliminated characters fall + drop an energy cell that
 * bounces and settles on the floor (screen-space floor below the marker).
 *
 * Three.js is imported lazily in init() — solo mode never downloads it.
 * Rendering is deliberately cheap: no post-processing, no shadows, DPR
 * capped, particle pools reused. This is what keeps it smooth on 2 GB
 * phones.
 */

import {
  createCharacter,
  createEnergyCell,
  animateCharacter,
  flashHit,
  beginElimination,
  type CharacterRig,
} from './character';
import { eliminationRotation } from '../game/ar';
import type { RemotePlayer } from '../game/multiplayer';

interface DroppedCellWorld {
  mesh: import('three').Mesh;
  vy: number;
  spinY: number;
  settled: boolean;
  floorY: number;
}

const DIST = 5.2;

export class ArEngine {
  private renderer: import('three').WebGLRenderer | null = null;
  private scene: import('three').Scene | null = null;
  private camera: import('three').PerspectiveCamera | null = null;
  private three: typeof import('three') | null = null;
  private rigs = new Map<string, CharacterRig>();
  private cells: DroppedCellWorld[] = [];
  private bursts = new Map<string, { points: import('three').Points; vel: Float32Array; born: number }>();
  private raycaster: import('three').Raycaster | null = null;
  ready = false;

  async init(canvas: HTMLCanvasElement): Promise<boolean> {
    if (this.ready) return true;
    try {
      const three = await import('three');
      this.three = three;
      this.renderer = new three.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: false,
        powerPreference: 'low-power',
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      this.renderer.setSize(window.innerWidth, window.innerHeight, false);
      this.scene = new three.Scene();
      this.camera = new three.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 40);
      this.camera.position.set(0, 1.45, 0);
      this.camera.lookAt(0, 1.3, -DIST);
      const ambient = new three.AmbientLight(0xfff2e0, 1.15);
      const key = new three.DirectionalLight(0xffffff, 1.6);
      key.position.set(1.5, 3, 2);
      this.scene.add(ambient, key);
      this.raycaster = new three.Raycaster();
      this.ready = true;
      return true;
    } catch {
      return false;
    }
  }

  resize() {
    if (!this.renderer || !this.camera) return;
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  }

  private rigFor(player: RemotePlayer): CharacterRig | null {
    if (!this.three || !this.scene) return null;
    let rig = this.rigs.get(player.id);
    if (!rig) {
      rig = createCharacter(this.three, player.team, player.id.length * 31);
      rig.group.traverse((obj) => {
        obj.userData.playerId = player.id;
      });
      this.rigs.set(player.id, rig);
      this.scene.add(rig.group);
    }
    return rig;
  }

  /** Place a character from its tracked marker position (screen px). */
  placeFromScreen(playerId: string, xPx: number, yPx: number, markerWidthPx: number) {
    const rig = this.rigs.get(playerId);
    if (!rig || !this.camera || !this.scene) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const ndc = new (this.three!.Vector2)((xPx / w) * 2 - 1, -(yPx / h) * 2 + 1);
    const vec = new this.three!.Vector3(ndc.x, ndc.y, 0.5).unproject(this.camera);
    const dir = vec.sub(this.camera.position).normalize();
    const pos = this.camera.position.clone().add(dir.multiplyScalar(DIST));
    // feet near the marker's vertical centre band
    rig.group.position.set(pos.x, 0, pos.z);
    if (typeof rig.group.userData.baseY !== 'number') rig.group.userData.baseY = 0;
    const s = Math.min(1.35, Math.max(0.5, markerWidthPx / 130));
    rig.group.scale.setScalar(s);
    rig.group.visible = true;
    void h;
  }

  playerHit(playerId: string) {
    const rig = this.rigs.get(playerId);
    if (rig) flashHit(rig, performance.now() / 1000);
  }

  playerEliminated(playerId: string, floorYWorld = 0) {
    const rig = this.rigs.get(playerId);
    if (!rig || !this.three || !this.scene) return;
    beginElimination(rig, performance.now() / 1000);
    // drop an energy cell that bounces and settles at the feet
    const cellMesh = createEnergyCell(this.three);
    cellMesh.position.copy(rig.group.position);
    cellMesh.position.y = rig.group.scale.y * 1.6;
    this.scene.add(cellMesh);
    this.cells.push({
      mesh: cellMesh,
      vy: 0.5,
      spinY: 0,
      settled: false,
      floorY: floorYWorld + 0.16 * rig.group.scale.y,
    });
    this.burst(rig.group.position.clone().add(new this.three.Vector3(0, 1.2 * rig.group.scale.y, 0)), 0xffb36b);
  }

  playerRespawned(playerId: string) {
    const rig = this.rigs.get(playerId);
    if (!rig) return;
    rig.eliminated = false;
    rig.elimStartedAt = null;
    rig.group.rotation.x = 0;
    rig.group.visible = true;
  }

  burst(origin: import('three').Vector3, color: number) {
    if (!this.three || !this.scene) return;
    const COUNT = 26;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i += 1) {
      positions[i * 3] = origin.x;
      positions[i * 3 + 1] = origin.y;
      positions[i * 3 + 2] = origin.z;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI - Math.PI / 2;
      const speed = 0.8 + Math.random() * 1.6;
      vel[i * 3] = Math.cos(theta) * Math.cos(phi) * speed;
      vel[i * 3 + 1] = Math.sin(phi) * speed + 0.8;
      vel[i * 3 + 2] = Math.sin(theta) * Math.cos(phi) * speed;
    }
    const geo = new this.three.BufferGeometry();
    geo.setAttribute('position', new this.three.BufferAttribute(positions, 3));
    const mat = new this.three.PointsMaterial({
      color,
      size: 0.045,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const points = new this.three.Points(geo, mat);
    this.scene.add(points);
    this.bursts.set(`${performance.now()}-${Math.random()}`, { points, vel, born: performance.now() / 1000 });
  }

  /** Raycast from a normalized aim point (0.5, 0.5 = screen centre). */
  centerHit(nx = 0.5, ny = 0.5): string | null {
    if (!this.raycaster || !this.camera) return null;
    this.raycaster.setFromCamera(
      new (this.three!.Vector2)(nx * 2 - 1, -(ny * 2 - 1)),
      this.camera,
    );
    const groups = [...this.rigs.values()].filter((r) => r.group.visible && !r.eliminated).map((r) => r.group);
    const hits = this.raycaster.intersectObjects(groups, true);
    if (!hits.length) return null;
    let obj: import('three').Object3D | null = hits[0].object;
    while (obj && !obj.userData.playerId) obj = obj.parent;
    return (obj?.userData.playerId as string) ?? null;
  }

  update(players: RemotePlayer[], myId: string, dtSec: number, nowSec: number) {
    if (!this.ready || !this.scene || !this.renderer || !this.camera) return;
    for (const p of players) {
      if (p.id === myId) continue;
      const rig = this.rigFor(p);
      if (!rig) continue;
      if (!p.alive) {
        // server says eliminated but our anim may not have run (missed event)
        if (!rig.eliminated && rig.elimStartedAt === null) beginElimination(rig, nowSec);
      } else if (rig.eliminated) {
        this.playerRespawned(p.id);
      }
      animateCharacter(rig, nowSec, dtSec);
    }

    // dropped cells: gravity, bounce, settle
    for (let i = this.cells.length - 1; i >= 0; i -= 1) {
      const c = this.cells[i];
      if (!c.settled) {
        c.vy -= 6.5 * dtSec;
        c.mesh.position.y += c.vy * dtSec;
        c.spinY += dtSec * 5;
        c.mesh.rotation.y = c.spinY;
        if (c.mesh.position.y <= c.floorY) {
          c.mesh.position.y = c.floorY;
          if (Math.abs(c.vy) < 0.9) {
            c.settled = true;
            c.mesh.rotation.set(0.4, c.spinY, 0.2);
          } else {
            c.vy = -c.vy * 0.42;
          }
        }
      }
    }

    // impact bursts: expand + fade + remove
    for (const [keyId, b] of this.bursts) {
      const age = nowSec - b.born;
      const attr = b.points.geometry.getAttribute('position') as import('three').BufferAttribute;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < arr.length; i += 3) {
        b.vel[i + 1] -= 2.2 * dtSec;
        arr[i] += b.vel[i] * dtSec;
        arr[i + 1] += b.vel[i + 1] * dtSec;
        arr[i + 2] += b.vel[i + 2] * dtSec;
      }
      attr.needsUpdate = true;
      const mat = b.points.material as import('three').PointsMaterial;
      mat.opacity = Math.max(0, 1 - age / 0.55);
      if (age > 0.6) {
        this.scene.remove(b.points);
        b.points.geometry.dispose();
        mat.dispose();
        this.bursts.delete(keyId);
      }
    }

    this.renderer.render(this.scene, this.camera);
    void eliminationRotation;
  }

  dispose() {
    this.rigs.clear();
    this.cells = [];
    this.bursts.clear();
    this.renderer?.dispose();
    this.ready = false;
  }
}
