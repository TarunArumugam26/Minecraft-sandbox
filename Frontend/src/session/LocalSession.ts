import {
  CHUNK_HEIGHT,
  SP_AUTOSAVE_INTERVAL_MS,
  blockIndex,
  chunkKey,
  worldToChunkCoord,
  worldToLocalCoord,
} from '@voxelcloud/shared/constants';
import type { ChunkDeltaRecord, StoredPlayerTransform, WorldRecord } from './LocalStorageDB';
import type { SingleplayerWorldStore } from './WorldStore';
import type { SessionInit, WorldSession } from './WorldSession';

export class LocalSession implements WorldSession {
  readonly mode = 'singleplayer' as const;

  private worldRecord: WorldRecord | null = null;
  private chunkDeltas = new Map<string, Record<string, number>>();
  private dirtyChunks = new Set<string>();
  private playerDirty = false;
  private latestTransform: StoredPlayerTransform | null = null;

  private autosaveTimer: number | null = null;
  private connected = false;
  private flushing = false;

  private chunkDeltaListeners: Array<(cx: number, cz: number, deltas: Array<[number, number]>) => void> = [];
  private blockUpdateListeners: Array<(x: number, y: number, z: number, blockId: number) => void> = [];

  private readonly handleBeforeUnload = (): void => {
    void this.flushDirty(true);
  };

  constructor(
    private readonly db: SingleplayerWorldStore,
    private readonly worldId: string,
  ) {}

  async connect(): Promise<SessionInit> {
    const record = await this.db.getWorld(this.worldId);
    if (!record) {
      throw new Error(`Single-player world "${this.worldId}" was not found`);
    }
    this.worldRecord = { ...record, lastPlayedAt: Date.now() };
    this.latestTransform = { ...record.player };
    await this.db.saveWorldMeta(this.worldRecord);

    this.connected = true;
    this.autosaveTimer = window.setInterval(() => {
      void this.flushDirty();
    }, SP_AUTOSAVE_INTERVAL_MS);
    window.addEventListener('beforeunload', this.handleBeforeUnload);

    return {
      mode: 'singleplayer',
      seed: record.seed,
      spawn: [record.player.x, record.player.y, record.player.z],
      yaw: record.player.yaw,
      pitch: record.player.pitch,
      playerId: 'local-player',
      label: `Single-Player: ${record.name}`,
    };
  }

  requestChunkDeltas(chunks: Array<[number, number]>): void {
    if (!this.connected || chunks.length === 0) return;

    const missing: Array<[number, number]> = [];
    for (const [cx, cz] of chunks) {
      const key = chunkKey(cx, cz);
      const cached = this.chunkDeltas.get(key);
      if (cached) {
        this.emitDeltas(cx, cz, cached);
      } else {
        missing.push([cx, cz]);
      }
    }

    if (missing.length === 0) return;

    void this.db.getChunkDeltasBatch(this.worldId, missing).then((loaded) => {
      if (!this.connected) return;
      for (const [cx, cz] of missing) {
        const key = chunkKey(cx, cz);
        const rec = loaded.get(key);
        const blocks = rec ? { ...rec.blocks } : {};
        if (!this.chunkDeltas.has(key)) {
          this.chunkDeltas.set(key, blocks);
        }
        this.emitDeltas(cx, cz, this.chunkDeltas.get(key)!);
      }
    });
  }

  private emitDeltas(cx: number, cz: number, blocks: Record<string, number>): void {
    const deltas: Array<[number, number]> = [];
    for (const [idxStr, blockId] of Object.entries(blocks)) {
      deltas.push([Number(idxStr), blockId]);
    }
    for (const cb of this.chunkDeltaListeners) {
      cb(cx, cz, deltas);
    }
  }

  setBlock(x: number, y: number, z: number, blockId: number): void {
    if (!this.connected) return;
    if (y < 0 || y >= CHUNK_HEIGHT) return;

    const cx = worldToChunkCoord(x);
    const cz = worldToChunkCoord(z);
    const lx = worldToLocalCoord(x);
    const lz = worldToLocalCoord(z);
    const idx = blockIndex(lx, y, lz);
    const key = chunkKey(cx, cz);

    let map = this.chunkDeltas.get(key);
    if (!map) {
      map = {};
      this.chunkDeltas.set(key, map);
    }
    map[String(idx)] = blockId;
    this.dirtyChunks.add(key);

    for (const cb of this.blockUpdateListeners) {
      cb(x, y, z, blockId);
    }
  }

  updatePlayerTransform(x: number, y: number, z: number, yaw: number, pitch: number): void {
    if (!this.connected) return;
    this.latestTransform = { x, y, z, yaw, pitch };
    this.playerDirty = true;
  }

  onChunkDeltas(cb: (cx: number, cz: number, deltas: Array<[number, number]>) => void): void {
    this.chunkDeltaListeners.push(cb);
  }

  onBlockUpdate(cb: (x: number, y: number, z: number, blockId: number) => void): void {
    this.blockUpdateListeners.push(cb);
  }

  async flushDirty(keepalive = false): Promise<void> {
    if (this.flushing || !this.worldRecord) return;
    if (!this.playerDirty && this.dirtyChunks.size === 0) return;

    this.flushing = true;
    try {
      let worldToSave: WorldRecord | null = null;
      if (this.playerDirty && this.latestTransform) {
        this.worldRecord = {
          ...this.worldRecord,
          player: { ...this.latestTransform },
          lastPlayedAt: Date.now(),
        };
        worldToSave = this.worldRecord;
        this.playerDirty = false;
      }

      const keysToFlush = Array.from(this.dirtyChunks);
      this.dirtyChunks.clear();

      const chunkRecords: ChunkDeltaRecord[] = [];
      for (const key of keysToFlush) {
        const [cxStr, czStr] = key.split(':');
        const cx = Number(cxStr);
        const cz = Number(czStr);
        const blocks = this.chunkDeltas.get(key) ?? {};
        chunkRecords.push({
          key: `${this.worldId}:${cx}:${cz}`,
          worldId: this.worldId,
          cx,
          cz,
          blocks: { ...blocks },
        });
      }

      await this.db.saveBatch(worldToSave, chunkRecords, keepalive);
    } finally {
      this.flushing = false;
    }
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    window.removeEventListener('beforeunload', this.handleBeforeUnload);
    if (this.autosaveTimer !== null) {
      window.clearInterval(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    // Force final flush including lastPlayedAt & player transform
    this.playerDirty = true;
    await this.flushDirty();

    this.connected = false;
    this.chunkDeltas.clear();
    this.dirtyChunks.clear();
    this.chunkDeltaListeners = [];
    this.blockUpdateListeners = [];
  }
}
