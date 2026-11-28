import * as THREE from 'three';
import { REMOTE_INTERP_DELAY_MS } from '@voxelcloud/shared/constants';
import type { PlayerState } from '@voxelcloud/shared/protocol';

interface Snapshot {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

interface RemoteAvatar {
  id: string;
  username: string;
  root: THREE.Group;
  head: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  nameSprite: THREE.Sprite;
  snapshots: Snapshot[];
  walkPhase: number;
}

function makeNameSprite(username: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(13, 17, 23, 0.72)';
  ctx.fillRect(16, 6, 224, 36);
  ctx.font = 'bold 22px Inter, sans-serif';
  ctx.fillStyle = '#f0f6fc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(username, 128, 24);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.6, 0.3, 1);
  sprite.position.set(0, 2.25, 0);
  return sprite;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class RemotePlayers {
  private readonly avatars = new Map<string, RemoteAvatar>();
  private readonly sharedGeos: THREE.BufferGeometry[] = [];
  private readonly sharedMats: THREE.Material[] = [];

  private readonly headGeo = new THREE.BoxGeometry(0.45, 0.45, 0.45);
  private readonly bodyGeo = new THREE.BoxGeometry(0.48, 0.68, 0.26);
  private readonly limbGeo = new THREE.BoxGeometry(0.2, 0.66, 0.2);

  private readonly skinMat = new THREE.MeshLambertMaterial({ color: '#e2b48d' });
  private readonly shirtMat = new THREE.MeshLambertMaterial({ color: '#2ea043' });
  private readonly pantsMat = new THREE.MeshLambertMaterial({ color: '#386796' });

  constructor(private readonly scene: THREE.Scene) {
    this.sharedGeos.push(this.headGeo, this.bodyGeo, this.limbGeo);
    this.sharedMats.push(this.skinMat, this.shirtMat, this.pantsMat);
  }

  setInitialPlayers(players: PlayerState[], selfId: string): void {
    this.clear();
    for (const p of players) {
      if (p.id !== selfId) this.upsertSnapshot(p);
    }
  }

  applyPlayersState(players: PlayerState[], selfId: string): void {
    const activeIds = new Set<string>();
    for (const p of players) {
      if (p.id === selfId) continue;
      activeIds.add(p.id);
      this.upsertSnapshot(p);
    }
    for (const id of Array.from(this.avatars.keys())) {
      if (!activeIds.has(id)) {
        this.removePlayer(id);
      }
    }
  }

  upsertSnapshot(p: PlayerState): void {
    let avatar = this.avatars.get(p.id);
    if (!avatar) {
      avatar = this.createAvatar(p);
      this.avatars.set(p.id, avatar);
      this.scene.add(avatar.root);
    }
    avatar.snapshots.push({
      t: performance.now(),
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
    });
    if (avatar.snapshots.length > 20) {
      avatar.snapshots.shift();
    }
  }

  private createAvatar(p: PlayerState): RemoteAvatar {
    const root = new THREE.Group();
    root.position.set(p.x, p.y, p.z);

    const head = new THREE.Mesh(this.headGeo, this.skinMat);
    head.position.set(0, 1.56, 0);

    const torso = new THREE.Mesh(this.bodyGeo, this.shirtMat);
    torso.position.set(0, 1.0, 0);

    const leftArm = new THREE.Mesh(this.limbGeo, this.shirtMat);
    leftArm.position.set(-0.35, 1.0, 0);

    const rightArm = new THREE.Mesh(this.limbGeo, this.shirtMat);
    rightArm.position.set(0.35, 1.0, 0);

    const leftLeg = new THREE.Mesh(this.limbGeo, this.pantsMat);
    leftLeg.position.set(-0.13, 0.33, 0);

    const rightLeg = new THREE.Mesh(this.limbGeo, this.pantsMat);
    rightLeg.position.set(0.13, 0.33, 0);

    const nameSprite = makeNameSprite(p.username);

    root.add(head, torso, leftArm, rightArm, leftLeg, rightLeg, nameSprite);

    return {
      id: p.id,
      username: p.username,
      root,
      head,
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
      nameSprite,
      snapshots: [],
      walkPhase: 0,
    };
  }

  removePlayer(playerId: string): void {
    const avatar = this.avatars.get(playerId);
    if (!avatar) return;
    this.scene.remove(avatar.root);
    const mat = avatar.nameSprite.material;
    mat.map?.dispose();
    mat.dispose();
    this.avatars.delete(playerId);
  }

  update(dt: number): void {
    const renderTime = performance.now() - REMOTE_INTERP_DELAY_MS;
    for (const avatar of this.avatars.values()) {
      const snaps = avatar.snapshots;
      if (snaps.length === 0) continue;

      let prev = snaps[0];
      let next = snaps[snaps.length - 1];
      for (let i = 0; i < snaps.length - 1; i++) {
        if (snaps[i].t <= renderTime && snaps[i + 1].t >= renderTime) {
          prev = snaps[i];
          next = snaps[i + 1];
          break;
        }
      }
      if (renderTime >= next.t) {
        prev = next;
      }

      const span = next.t - prev.t;
      const alpha = span > 0 ? THREE.MathUtils.clamp((renderTime - prev.t) / span, 0, 1) : 1;

      const oldX = avatar.root.position.x;
      const oldZ = avatar.root.position.z;
      const nx = THREE.MathUtils.lerp(prev.x, next.x, alpha);
      const ny = THREE.MathUtils.lerp(prev.y, next.y, alpha);
      const nz = THREE.MathUtils.lerp(prev.z, next.z, alpha);

      avatar.root.position.set(nx, ny, nz);
      avatar.root.rotation.y = lerpAngle(prev.yaw, next.yaw, alpha);
      avatar.head.rotation.x = THREE.MathUtils.lerp(prev.pitch, next.pitch, alpha);

      const moveDist = Math.hypot(nx - oldX, nz - oldZ);
      const speed = dt > 0 ? moveDist / dt : 0;
      if (speed > 0.25) {
        avatar.walkPhase += dt * 10;
        const swing = Math.sin(avatar.walkPhase) * 0.55;
        avatar.leftArm.rotation.x = swing;
        avatar.rightArm.rotation.x = -swing;
        avatar.leftLeg.rotation.x = -swing;
        avatar.rightLeg.rotation.x = swing;
      } else {
        avatar.leftArm.rotation.x *= 0.8;
        avatar.rightArm.rotation.x *= 0.8;
        avatar.leftLeg.rotation.x *= 0.8;
        avatar.rightLeg.rotation.x *= 0.8;
      }
    }
  }

  getCount(): number {
    return this.avatars.size;
  }

  clear(): void {
    for (const id of Array.from(this.avatars.keys())) {
      this.removePlayer(id);
    }
  }

  dispose(): void {
    this.clear();
    for (const g of this.sharedGeos) g.dispose();
    for (const m of this.sharedMats) m.dispose();
  }
}
