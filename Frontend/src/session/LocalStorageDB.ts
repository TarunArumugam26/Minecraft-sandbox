import { findSpawnPosition } from '@voxelcloud/shared/terrain';

const DB_NAME = 'voxelcloud_sp_v1';
const DB_VERSION = 1;
const STORE_WORLDS = 'worlds';
const STORE_CHUNK_DELTAS = 'chunk_deltas';

export interface StoredPlayerTransform {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

export interface WorldRecord {
  id: string;
  name: string;
  seed: number;
  player: StoredPlayerTransform;
  createdAt: number;
  lastPlayedAt: number;
}

export interface ChunkDeltaRecord {
  key: string;
  worldId: string;
  cx: number;
  cz: number;
  blocks: Record<string, number>;
}

function generateUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export class LocalStorageDB {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_WORLDS)) {
          db.createObjectStore(STORE_WORLDS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CHUNK_DELTAS)) {
          const store = db.createObjectStore(STORE_CHUNK_DELTAS, { keyPath: 'key' });
          store.createIndex('by_worldId', 'worldId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
    return this.dbPromise;
  }

  async listWorlds(): Promise<WorldRecord[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_WORLDS, 'readonly');
      const store = tx.objectStore(STORE_WORLDS);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as WorldRecord[]) ?? [];
        list.sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getWorld(id: string): Promise<WorldRecord | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_WORLDS, 'readonly');
      const req = tx.objectStore(STORE_WORLDS).get(id);
      req.onsuccess = () => resolve((req.result as WorldRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  async createWorld(name: string, seed: number): Promise<WorldRecord> {
    const db = await this.open();
    const now = Date.now();
    const [x, y, z] = findSpawnPosition(seed);
    const record: WorldRecord = {
      id: generateUuidV4(),
      name: name.trim() || 'New World',
      seed,
      player: { x, y, z, yaw: 0, pitch: 0 },
      createdAt: now,
      lastPlayedAt: now,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_WORLDS, 'readwrite');
      tx.objectStore(STORE_WORLDS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    return record;
  }

  async saveWorldMeta(record: WorldRecord): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_WORLDS, 'readwrite');
      tx.objectStore(STORE_WORLDS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async deleteWorld(worldId: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_WORLDS, STORE_CHUNK_DELTAS], 'readwrite');
      tx.objectStore(STORE_WORLDS).delete(worldId);

      const deltaStore = tx.objectStore(STORE_CHUNK_DELTAS);
      const index = deltaStore.index('by_worldId');
      const cursorReq = index.openKeyCursor(IDBKeyRange.only(worldId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          deltaStore.delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getChunkDeltas(worldId: string, cx: number, cz: number): Promise<ChunkDeltaRecord | null> {
    const db = await this.open();
    const key = `${worldId}:${cx}:${cz}`;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CHUNK_DELTAS, 'readonly');
      const req = tx.objectStore(STORE_CHUNK_DELTAS).get(key);
      req.onsuccess = () => resolve((req.result as ChunkDeltaRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  async getChunkDeltasBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<Map<string, ChunkDeltaRecord>> {
    const db = await this.open();
    const result = new Map<string, ChunkDeltaRecord>();
    if (coords.length === 0) return result;

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CHUNK_DELTAS, 'readonly');
      const store = tx.objectStore(STORE_CHUNK_DELTAS);
      for (const [cx, cz] of coords) {
        const key = `${worldId}:${cx}:${cz}`;
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as ChunkDeltaRecord | undefined;
          if (rec) result.set(`${cx}:${cz}`, rec);
        };
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
    });
  }

  async saveBatch(
    worldRecord: WorldRecord | null,
    chunks: ChunkDeltaRecord[],
  ): Promise<void> {
    if (!worldRecord && chunks.length === 0) return;
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const stores = worldRecord
        ? chunks.length > 0
          ? [STORE_WORLDS, STORE_CHUNK_DELTAS]
          : [STORE_WORLDS]
        : [STORE_CHUNK_DELTAS];

      const tx = db.transaction(stores, 'readwrite');
      if (worldRecord) {
        tx.objectStore(STORE_WORLDS).put(worldRecord);
      }
      if (chunks.length > 0) {
        const deltaStore = tx.objectStore(STORE_CHUNK_DELTAS);
        for (const chunk of chunks) {
          if (Object.keys(chunk.blocks).length === 0) {
            deltaStore.delete(chunk.key);
          } else {
            deltaStore.put(chunk);
          }
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
