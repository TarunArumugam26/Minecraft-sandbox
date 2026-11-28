import type { HealthResponse, StoredPlayerTransform, WorldSummary } from '@voxelcloud/shared/protocol';
import type { ChunkDeltaRecord, LocalStorageDB, WorldRecord } from './LocalStorageDB';

export interface SingleplayerWorldStore {
  readonly activeBackend: 'mongodb' | 'indexeddb';
  detectBackend(): Promise<'mongodb' | 'indexeddb'>;
  listWorlds(): Promise<WorldRecord[]>;
  getWorld(id: string): Promise<WorldRecord | null>;
  createWorld(name: string, seed: number): Promise<WorldRecord>;
  saveWorldMeta(record: WorldRecord): Promise<void>;
  deleteWorld(worldId: string): Promise<void>;
  getChunkDeltasBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<Map<string, ChunkDeltaRecord>>;
  saveBatch(
    worldRecord: WorldRecord | null,
    chunks: ChunkDeltaRecord[],
    keepalive?: boolean,
  ): Promise<void>;
}

export class MongoWorldStore implements SingleplayerWorldStore {
  readonly activeBackend = 'mongodb' as const;

  async detectBackend(): Promise<'mongodb' | 'indexeddb'> {
    return 'mongodb';
  }

  async listWorlds(): Promise<WorldRecord[]> {
    const res = await fetch('/api/worlds');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as WorldSummary[];
  }

  async getWorld(id: string): Promise<WorldRecord | null> {
    const res = await fetch(`/api/worlds/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as WorldSummary;
  }

  async createWorld(name: string, seed: number): Promise<WorldRecord> {
    const res = await fetch('/api/worlds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, seed }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as WorldSummary;
  }

  async saveWorldMeta(record: WorldRecord): Promise<void> {
    const res = await fetch(`/api/worlds/${encodeURIComponent(record.id)}/meta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        player: record.player,
        lastPlayedAt: record.lastPlayedAt,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  async deleteWorld(worldId: string): Promise<void> {
    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}`, {
      method: 'DELETE',
    });
    if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
  }

  async getChunkDeltasBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<Map<string, ChunkDeltaRecord>> {
    const map = new Map<string, ChunkDeltaRecord>();
    if (coords.length === 0) return map;

    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/chunks/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunks: coords }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = (await res.json()) as {
      chunks: Array<{ cx: number; cz: number; blocks: Record<string, number> }>;
    };
    for (const c of payload.chunks) {
      map.set(`${c.cx}:${c.cz}`, {
        key: `${worldId}:${c.cx}:${c.cz}`,
        worldId,
        cx: c.cx,
        cz: c.cz,
        blocks: c.blocks,
      });
    }
    return map;
  }

  async saveBatch(
    worldRecord: WorldRecord | null,
    chunks: ChunkDeltaRecord[],
    keepalive = false,
  ): Promise<void> {
    const worldId = worldRecord?.id ?? chunks[0]?.worldId;
    if (!worldId) return;

    const body: {
      player?: StoredPlayerTransform;
      chunks: Array<{ cx: number; cz: number; blocks: Record<string, number> }>;
    } = {
      chunks: chunks.map((c) => ({ cx: c.cx, cz: c.cz, blocks: c.blocks })),
    };
    if (worldRecord) {
      body.player = worldRecord.player;
    }

    const res = await fetch(`/api/worlds/${encodeURIComponent(worldId)}/chunks/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }
}

/**
 * Prefers MongoDB via the backend REST API when reachable,
 * falling back seamlessly to browser IndexedDB if offline.
 */
export class HybridWorldStore implements SingleplayerWorldStore {
  private readonly mongo = new MongoWorldStore();
  private backend: 'mongodb' | 'indexeddb' = 'mongodb';

  constructor(private readonly localDb: LocalStorageDB) {}

  get activeBackend(): 'mongodb' | 'indexeddb' {
    return this.backend;
  }

  async detectBackend(): Promise<'mongodb' | 'indexeddb'> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch('/api/health', { signal: controller.signal });
      if (!res.ok) throw new Error('Health check failed');
      const data = (await res.json()) as HealthResponse;
      if (data.status === 'ok') {
        this.backend = 'mongodb';
        return this.backend;
      }
    } catch {
      // Backend offline
    } finally {
      window.clearTimeout(timer);
    }
    this.backend = 'indexeddb';
    return this.backend;
  }

  private async runWithFallback<T>(
    mongoOp: () => Promise<T>,
    localOp: () => Promise<T>,
  ): Promise<T> {
    if (this.backend === 'mongodb') {
      try {
        return await mongoOp();
      } catch {
        this.backend = 'indexeddb';
      }
    }
    return localOp();
  }

  async listWorlds(): Promise<WorldRecord[]> {
    await this.detectBackend();
    return this.runWithFallback(
      () => this.mongo.listWorlds(),
      () => this.localDb.listWorlds(),
    );
  }

  async getWorld(id: string): Promise<WorldRecord | null> {
    if (this.backend === 'mongodb') {
      try {
        const remote = await this.mongo.getWorld(id);
        if (remote) return remote;
      } catch {
        this.backend = 'indexeddb';
      }
    }
    return this.localDb.getWorld(id);
  }

  async createWorld(name: string, seed: number): Promise<WorldRecord> {
    await this.detectBackend();
    return this.runWithFallback(
      () => this.mongo.createWorld(name, seed),
      () => this.localDb.createWorld(name, seed),
    );
  }

  async saveWorldMeta(record: WorldRecord): Promise<void> {
    return this.runWithFallback(
      () => this.mongo.saveWorldMeta(record),
      () => this.localDb.saveWorldMeta(record),
    );
  }

  async deleteWorld(worldId: string): Promise<void> {
    if (this.backend === 'mongodb') {
      try {
        await this.mongo.deleteWorld(worldId);
        return;
      } catch {
        this.backend = 'indexeddb';
      }
    }
    await this.localDb.deleteWorld(worldId);
  }

  async getChunkDeltasBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<Map<string, ChunkDeltaRecord>> {
    return this.runWithFallback(
      () => this.mongo.getChunkDeltasBatch(worldId, coords),
      () => this.localDb.getChunkDeltasBatch(worldId, coords),
    );
  }

  async saveBatch(
    worldRecord: WorldRecord | null,
    chunks: ChunkDeltaRecord[],
    keepalive = false,
  ): Promise<void> {
    return this.runWithFallback(
      () => this.mongo.saveBatch(worldRecord, chunks, keepalive),
      () => this.localDb.saveBatch(worldRecord, chunks),
    );
  }
}
