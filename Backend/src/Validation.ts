import { BlockType, isValidBlockType } from '@voxelcloud/shared/blocks';
import {
  CHUNK_HEIGHT,
  MAX_EDITS_PER_SECOND,
  PLAYER_EYE_HEIGHT,
  SERVER_MAX_REACH,
} from '@voxelcloud/shared/constants';
import type { PlayerState } from '@voxelcloud/shared/protocol';

export class RateLimiter {
  private timestamps: number[] = [];

  allow(now = Date.now()): boolean {
    const cutoff = now - 1000;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
    if (this.timestamps.length >= MAX_EDITS_PER_SECOND) {
      return false;
    }
    this.timestamps.push(now);
    return true;
  }
}

export function isValidUsername(username: unknown): username is string {
  return typeof username === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(username.trim());
}

export function sanitizeChatText(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 200);
}

export function validateBlockEdit(
  player: PlayerState,
  x: number,
  y: number,
  z: number,
  blockId: number,
  existingBlock: number,
  limiter: RateLimiter,
): { ok: true } | { ok: false; reason: string } {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) {
    return { ok: false, reason: 'Invalid coordinates' };
  }
  if (y < 0 || y >= CHUNK_HEIGHT) {
    return { ok: false, reason: 'Y out of bounds' };
  }
  if (!isValidBlockType(blockId)) {
    return { ok: false, reason: 'Invalid block ID' };
  }
  if (existingBlock === BlockType.BEDROCK || blockId === BlockType.BEDROCK) {
    return { ok: false, reason: 'Bedrock cannot be modified' };
  }
  if (!limiter.allow()) {
    return { ok: false, reason: 'Rate limit exceeded' };
  }

  const eyeX = player.x;
  const eyeY = player.y + PLAYER_EYE_HEIGHT;
  const eyeZ = player.z;
  const dist = Math.hypot(x + 0.5 - eyeX, y + 0.5 - eyeY, z + 0.5 - eyeZ);
  if (dist > SERVER_MAX_REACH) {
    return { ok: false, reason: 'Target out of reach' };
  }

  return { ok: true };
}
