import { BlockType, getBlockMeta } from '@voxelcloud/shared/blocks';
import { REACH_DISTANCE } from '@voxelcloud/shared/constants';
import type { BlockGetter } from './Physics';

export interface RaycastHit {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  blockId: number;
  distance: number;
}

/**
 * Amanatides & Woo 3D DDA voxel raycast.
 */
export function raycastVoxel(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  getBlock: BlockGetter,
  maxDistance = REACH_DISTANCE,
): RaycastHit | null {
  const len = Math.hypot(dx, dy, dz);
  if (len === 0) return null;
  dx /= len;
  dy /= len;
  dz /= len;

  let vx = Math.floor(ox);
  let vy = Math.floor(oy);
  let vz = Math.floor(oz);

  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const stepZ = dz > 0 ? 1 : -1;

  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;

  let tMaxX = dx !== 0 ? ((dx > 0 ? vx + 1 - ox : ox - vx) * tDeltaX) : Infinity;
  let tMaxY = dy !== 0 ? ((dy > 0 ? vy + 1 - oy : oy - vy) * tDeltaY) : Infinity;
  let tMaxZ = dz !== 0 ? ((dz > 0 ? vz + 1 - oz : oz - vz) * tDeltaZ) : Infinity;

  let nx = 0;
  let ny = 0;
  let nz = 0;
  let dist = 0;

  while (dist <= maxDistance) {
    const blockId = getBlock(vx, vy, vz);
    const meta = getBlockMeta(blockId);
    if (blockId !== BlockType.AIR && !meta.liquid) {
      return { x: vx, y: vy, z: vz, nx, ny, nz, blockId, distance: dist };
    }

    if (tMaxX < tMaxY) {
      if (tMaxX < tMaxZ) {
        dist = tMaxX;
        vx += stepX;
        tMaxX += tDeltaX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else {
        dist = tMaxZ;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    } else {
      if (tMaxY < tMaxZ) {
        dist = tMaxY;
        vy += stepY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        dist = tMaxZ;
        vz += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    }
  }

  return null;
}
