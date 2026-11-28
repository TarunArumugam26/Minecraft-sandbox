import {
  CHUNK_HEIGHT,
  MP_PERSIST_INTERVAL_MS,
  blockIndex,
  chunkKey,
  worldToChunkCoord,
  worldToLocalCoord,
} from '@voxelcloud/shared/constants';
import { findSpawnPosition, getBaseBlockAt } from '@voxelcloud/shared/terrain';
import type { ChunkDeltaDocument, DatabasePersistence } from './db.js';

export class ChunkStore {
  readonly worldId = 'default';
  private readonly chunks = new Map<string, Record<string, number>>();
  private readonly dirty = new Set<string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;

  constructor(
    private readonly seed: number,
    private readonly persistence: DatabasePersistence,
  ) {}

  async init(): Promise<void> {
    const existingWorld = await this.persistence.getWorld(this.worldId);
    const now = Date.now();
    if (!existingWorld) {
      const [sx, sy, sz] = findSpawnPosition(this.seed);
      await this.persistence.upsertWorld({
        _id: this.worldId,
        name: 'Cloud Multiplayer World',
        mode: 'multiplayer',
        seed: this.seed,
        player: { x: sx, y: sy, z: sz, yaw: 0, pitch: 0 },
        createdAt: now,
        lastPlayedAt: now,
      });
    } else {
      await this.persistence.upsertWorld({
        ...existingWorld,
        seed: this.seed,
        lastPlayedAt: now,
      });
    }

    const docs = await this.persistence.loadAllChunks(this.worldId);
    for (const doc of docs) {
      this.chunks.set(chunkKey(doc.cx, doc.cz), { ...doc.blocks });
    }
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, MP_PERSIST_INTERVAL_MS);
  }

  getChunkDeltas(cx: number, cz: number): Array<[number, number]> {
    const key = chunkKey(cx, cz);
    const map = this.chunks.get(key);
    if (!map) return [];
    const result: Array<[number, number]> = [];
    for (const [idxStr, blockId] of Object.entries(map)) {
      result.push([Number(idxStr), blockId]);
    }
    return result;
  }

  getBlock(wx: number, y: number, wz: number): number {
    if (y < 0 || y >= CHUNK_HEIGHT) return 0;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const idx = blockIndex(lx, y, lz);
    const key = chunkKey(cx, cz);
    const map = this.chunks.get(key);
    if (map && Object.prototype.hasOwnProperty.call(map, String(idx))) {
      return map[String(idx)];
    }
    return getBaseBlockAt(this.seed, wx, y, wz);
  }

  setBlock(wx: number, y: number, wz: number, blockId: number): void {
    if (y < 0 || y >= CHUNK_HEIGHT) return;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const idx = blockIndex(lx, y, lz);
    const key = chunkKey(cx, cz);

    let map = this.chunks.get(key);
    if (!map) {
      map = {};
      this.chunks.set(key, map);
    }

    const base = getBaseBlockAt(this.seed, wx, y, wz);
    if (blockId === base) {
      delete map[String(idx)];
    } else {
      map[String(idx)] = blockId;
    }
    this.dirty.add(key);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.dirty.size === 0) return;
    this.flushing = true;
    try {
      const keys = Array.from(this.dirty);
      this.dirty.clear();

      const now = Date.now();
      const docs: ChunkDeltaDocument[] = keys.map((key) => {
        const [cxStr, czStr] = key.split(':');
        const cx = Number(cxStr);
        const cz = Number(czStr);
        return {
          _id: `${this.worldId}:${cx}:${cz}`,
          worldId: this.worldId,
          cx,
          cz,
          blocks: { ...(this.chunks.get(key) ?? {}) },
          updatedAt: now,
        };
      });

      await this.persistence.saveChunks(this.worldId, docs);
    } catch (err) {
      console.error('[ChunkStore] Failed to flush chunk deltas:', err);
    } finally {
      this.flushing = false;
    }
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }
}
