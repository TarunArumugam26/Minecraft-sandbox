import { getBlockMeta } from '@voxelcloud/shared/blocks';
import {
  GRAVITY,
  JUMP_VELOCITY,
  PLAYER_HEIGHT,
  PLAYER_WIDTH,
  SPRINT_SPEED,
  WALK_SPEED,
} from '@voxelcloud/shared/constants';

export interface PlayerBody {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  onGround: boolean;
  inWater: boolean;
}

export interface MoveInput {
  forward: number; // -1..1
  strafe: number; // -1..1
  jump: boolean;
  sprint: boolean;
}

export type BlockGetter = (x: number, y: number, z: number) => number;

const HALF_W = PLAYER_WIDTH / 2;
const EPS = 1e-4;

export function aabbIntersectsBlock(
  px: number,
  py: number,
  pz: number,
  bx: number,
  by: number,
  bz: number,
): boolean {
  return (
    px + HALF_W > bx &&
    px - HALF_W < bx + 1 &&
    py + PLAYER_HEIGHT > by &&
    py < by + 1 &&
    pz + HALF_W > bz &&
    pz - HALF_W < bz + 1
  );
}

function collidesWithSolid(px: number, py: number, pz: number, getBlock: BlockGetter): boolean {
  const minX = Math.floor(px - HALF_W);
  const maxX = Math.floor(px + HALF_W - EPS);
  const minY = Math.floor(py);
  const maxY = Math.floor(py + PLAYER_HEIGHT - EPS);
  const minZ = Math.floor(pz - HALF_W);
  const maxZ = Math.floor(pz + HALF_W - EPS);

  for (let y = minY; y <= maxY; y++) {
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        if (getBlockMeta(getBlock(x, y, z)).solid) {
          return true;
        }
      }
    }
  }
  return false;
}

function isInLiquid(px: number, py: number, pz: number, getBlock: BlockGetter): boolean {
  const minX = Math.floor(px - HALF_W * 0.6);
  const maxX = Math.floor(px + HALF_W * 0.6);
  const minY = Math.floor(py + 0.15);
  const maxY = Math.floor(py + PLAYER_HEIGHT * 0.75);
  const minZ = Math.floor(pz - HALF_W * 0.6);
  const maxZ = Math.floor(pz + HALF_W * 0.6);

  for (let y = minY; y <= maxY; y++) {
    for (let z = minZ; z <= maxZ; z++) {
      for (let x = minX; x <= maxX; x++) {
        if (getBlockMeta(getBlock(x, y, z)).liquid) {
          return true;
        }
      }
    }
  }
  return false;
}

export function stepPhysics(
  body: PlayerBody,
  input: MoveInput,
  dt: number,
  getBlock: BlockGetter,
): void {
  const clampedDt = Math.min(dt, 0.05);
  body.inWater = isInLiquid(body.x, body.y, body.z, getBlock);

  // Horizontal direction from yaw (yaw=0 looks toward -Z)
  const sinY = Math.sin(body.yaw);
  const cosY = Math.cos(body.yaw);

  let moveX = input.strafe * cosY - input.forward * sinY;
  let moveZ = -input.strafe * sinY - input.forward * cosY;
  const len = Math.hypot(moveX, moveZ);
  if (len > 0) {
    moveX /= len;
    moveZ /= len;
  }

  const speed = (input.sprint ? SPRINT_SPEED : WALK_SPEED) * (body.inWater ? 0.58 : 1);
  body.vx = moveX * speed;
  body.vz = moveZ * speed;

  if (body.inWater) {
    body.vy -= GRAVITY * 0.32 * clampedDt;
    if (input.jump) {
      body.vy = Math.min(body.vy + 18 * clampedDt, 4.4);
    } else {
      body.vy = Math.max(body.vy, -3.5);
    }
  } else {
    body.vy -= GRAVITY * clampedDt;
    if (input.jump && body.onGround) {
      body.vy = JUMP_VELOCITY;
      body.onGround = false;
    }
  }

  // Axis-separated resolution: X, then Z, then Y
  const dx = body.vx * clampedDt;
  if (dx !== 0) {
    if (!collidesWithSolid(body.x + dx, body.y, body.z, getBlock)) {
      body.x += dx;
    } else {
      if (dx > 0) {
        const hitX = Math.floor(body.x + dx + HALF_W);
        body.x = hitX - HALF_W - EPS;
      } else {
        const hitX = Math.floor(body.x + dx - HALF_W);
        body.x = hitX + 1 + HALF_W + EPS;
      }
      body.vx = 0;
    }
  }

  const dz = body.vz * clampedDt;
  if (dz !== 0) {
    if (!collidesWithSolid(body.x, body.y, body.z + dz, getBlock)) {
      body.z += dz;
    } else {
      if (dz > 0) {
        const hitZ = Math.floor(body.z + dz + HALF_W);
        body.z = hitZ - HALF_W - EPS;
      } else {
        const hitZ = Math.floor(body.z + dz - HALF_W);
        body.z = hitZ + 1 + HALF_W + EPS;
      }
      body.vz = 0;
    }
  }

  const dy = body.vy * clampedDt;
  body.onGround = false;
  if (dy !== 0) {
    if (!collidesWithSolid(body.x, body.y + dy, body.z, getBlock)) {
      body.y += dy;
    } else {
      if (dy < 0) {
        const floorY = Math.floor(body.y + dy);
        body.y = floorY + 1 + EPS;
        body.onGround = true;
      } else {
        const ceilY = Math.floor(body.y + dy + PLAYER_HEIGHT);
        body.y = ceilY - PLAYER_HEIGHT - EPS;
      }
      body.vy = 0;
    }
  }

  // Safety floor guard
  if (body.y < 1) {
    body.y = 1;
    body.vy = 0;
    body.onGround = true;
  }
}
