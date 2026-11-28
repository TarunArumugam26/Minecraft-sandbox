import fs from 'node:fs/promises';
import path from 'node:path';
import { MongoClient, ServerApiVersion, type Collection } from 'mongodb';
import type { StoredPlayerTransform } from '@voxelcloud/shared/protocol';

export interface WorldDocument {
  _id: string;
  name: string;
  mode: 'singleplayer' | 'multiplayer';
  seed: number;
  player: StoredPlayerTransform;
  createdAt: number;
  lastPlayedAt: number;
}

export interface ChunkDeltaDocument {
  _id: string;
  worldId: string;
  cx: number;
  cz: number;
  blocks: Record<string, number>;
  updatedAt: number;
}

export interface PlayerDocument {
  _id: string;
  worldId: string;
  username: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  lastSeenAt: number;
}

export interface DatabasePersistence {
  readonly backend: 'mongodb' | 'json';
  init(): Promise<void>;

  // World metadata (SP & MP)
  listWorlds(mode: 'singleplayer' | 'multiplayer'): Promise<WorldDocument[]>;
  getWorld(worldId: string): Promise<WorldDocument | null>;
  upsertWorld(doc: WorldDocument): Promise<void>;
  deleteWorld(worldId: string): Promise<void>;

  // Chunk deltas (SP & MP)
  loadAllChunks(worldId: string): Promise<ChunkDeltaDocument[]>;
  getChunksBatch(worldId: string, coords: Array<[number, number]>): Promise<ChunkDeltaDocument[]>;
  saveChunks(worldId: string, entries: ChunkDeltaDocument[]): Promise<void>;

  // Multiplayer player profiles / last transform
  getPlayer(worldId: string, username: string): Promise<PlayerDocument | null>;
  savePlayers(players: PlayerDocument[]): Promise<void>;

  close(): Promise<void>;
}

class MongoPersistence implements DatabasePersistence {
  readonly backend = 'mongodb' as const;
  private client: MongoClient;
  private worlds: Collection<WorldDocument> | null = null;
  private chunks: Collection<ChunkDeltaDocument> | null = null;
  private players: Collection<PlayerDocument> | null = null;

  constructor(
    private readonly uri: string,
    private readonly dbName: string,
  ) {
    const isAtlas = uri.startsWith('mongodb+srv://');
    this.client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 8000,
      ...(isAtlas
        ? {
            serverApi: {
              version: ServerApiVersion.v1,
              strict: true,
              deprecationErrors: true,
            },
          }
        : {}),
    });
  }

  async init(): Promise<void> {
    await this.client.connect();
    const db = this.client.db(this.dbName);
    await db.command({ ping: 1 });

    this.worlds = db.collection<WorldDocument>('worlds');
    this.chunks = db.collection<ChunkDeltaDocument>('chunk_deltas');
    this.players = db.collection<PlayerDocument>('players');

    await Promise.all([
      this.worlds.createIndex({ mode: 1, lastPlayedAt: -1 }),
      this.chunks.createIndex({ worldId: 1, cx: 1, cz: 1 }),
      this.players.createIndex({ worldId: 1, username: 1 }),
    ]);

    const redacted = this.uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
    console.log(`[MongoDB] Connected to ${redacted} (db="${this.dbName}")`);
  }

  async listWorlds(mode: 'singleplayer' | 'multiplayer'): Promise<WorldDocument[]> {
    if (!this.worlds) return [];
    return this.worlds.find({ mode }).sort({ lastPlayedAt: -1 }).toArray();
  }

  async getWorld(worldId: string): Promise<WorldDocument | null> {
    if (!this.worlds) return null;
    return this.worlds.findOne({ _id: worldId });
  }

  async upsertWorld(doc: WorldDocument): Promise<void> {
    if (!this.worlds) return;
    await this.worlds.replaceOne({ _id: doc._id }, doc, { upsert: true });
  }

  async deleteWorld(worldId: string): Promise<void> {
    if (!this.worlds || !this.chunks || !this.players) return;
    await Promise.all([
      this.worlds.deleteOne({ _id: worldId }),
      this.chunks.deleteMany({ worldId }),
      this.players.deleteMany({ worldId }),
    ]);
  }

  async loadAllChunks(worldId: string): Promise<ChunkDeltaDocument[]> {
    if (!this.chunks) return [];
    return this.chunks.find({ worldId }).toArray();
  }

  async getChunksBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<ChunkDeltaDocument[]> {
    if (!this.chunks || coords.length === 0) return [];
    const ids = coords.map(([cx, cz]) => `${worldId}:${cx}:${cz}`);
    return this.chunks.find({ _id: { $in: ids } }).toArray();
  }

  async saveChunks(_worldId: string, entries: ChunkDeltaDocument[]): Promise<void> {
    if (!this.chunks || entries.length === 0) return;
    const ops = entries.map((doc) =>
      Object.keys(doc.blocks).length === 0
        ? { deleteOne: { filter: { _id: doc._id } } }
        : {
            replaceOne: {
              filter: { _id: doc._id },
              replacement: doc,
              upsert: true,
            },
          },
    );
    await this.chunks.bulkWrite(ops, { ordered: false });
  }

  async getPlayer(worldId: string, username: string): Promise<PlayerDocument | null> {
    if (!this.players) return null;
    const id = `${worldId}:${username.toLowerCase()}`;
    return this.players.findOne({ _id: id });
  }

  async savePlayers(docs: PlayerDocument[]): Promise<void> {
    if (!this.players || docs.length === 0) return;
    const ops = docs.map((doc) => ({
      replaceOne: {
        filter: { _id: doc._id },
        replacement: doc,
        upsert: true,
      },
    }));
    await this.players.bulkWrite(ops, { ordered: false });
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

class JsonFilePersistence implements DatabasePersistence {
  readonly backend = 'json' as const;
  private worlds = new Map<string, WorldDocument>();
  private chunks = new Map<string, ChunkDeltaDocument>();
  private players = new Map<string, PlayerDocument>();

  constructor(private readonly dirPath: string) {}

  private file(name: string): string {
    return path.join(this.dirPath, name);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dirPath, { recursive: true });
    await this.loadMap('worlds.json', this.worlds);
    await this.loadMap('world-deltas.json', this.chunks);
    await this.loadMap('players.json', this.players);
    console.log(`[DB] Using JSON fallback in ${this.dirPath}`);
  }

  private async loadMap<T extends { _id: string }>(
    filename: string,
    target: Map<string, T>,
  ): Promise<void> {
    try {
      const raw = await fs.readFile(this.file(filename), 'utf8');
      const arr = JSON.parse(raw) as T[];
      if (Array.isArray(arr)) {
        for (const item of arr) target.set(item._id, item);
      }
    } catch {
      // Fresh store
    }
  }

  private async persistMap<T>(filename: string, map: Map<string, T>): Promise<void> {
    await fs.mkdir(this.dirPath, { recursive: true });
    await fs.writeFile(this.file(filename), JSON.stringify(Array.from(map.values())), 'utf8');
  }

  async listWorlds(mode: 'singleplayer' | 'multiplayer'): Promise<WorldDocument[]> {
    return Array.from(this.worlds.values())
      .filter((w) => w.mode === mode)
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
  }

  async getWorld(worldId: string): Promise<WorldDocument | null> {
    return this.worlds.get(worldId) ?? null;
  }

  async upsertWorld(doc: WorldDocument): Promise<void> {
    this.worlds.set(doc._id, doc);
    await this.persistMap('worlds.json', this.worlds);
  }

  async deleteWorld(worldId: string): Promise<void> {
    this.worlds.delete(worldId);
    for (const [k, v] of this.chunks.entries()) {
      if (v.worldId === worldId) this.chunks.delete(k);
    }
    for (const [k, v] of this.players.entries()) {
      if (v.worldId === worldId) this.players.delete(k);
    }
    await Promise.all([
      this.persistMap('worlds.json', this.worlds),
      this.persistMap('world-deltas.json', this.chunks),
      this.persistMap('players.json', this.players),
    ]);
  }

  async loadAllChunks(worldId: string): Promise<ChunkDeltaDocument[]> {
    return Array.from(this.chunks.values()).filter((d) => d.worldId === worldId);
  }

  async getChunksBatch(
    worldId: string,
    coords: Array<[number, number]>,
  ): Promise<ChunkDeltaDocument[]> {
    const out: ChunkDeltaDocument[] = [];
    for (const [cx, cz] of coords) {
      const doc = this.chunks.get(`${worldId}:${cx}:${cz}`);
      if (doc) out.push(doc);
    }
    return out;
  }

  async saveChunks(_worldId: string, entries: ChunkDeltaDocument[]): Promise<void> {
    if (entries.length === 0) return;
    for (const doc of entries) {
      if (Object.keys(doc.blocks).length === 0) {
        this.chunks.delete(doc._id);
      } else {
        this.chunks.set(doc._id, doc);
      }
    }
    await this.persistMap('world-deltas.json', this.chunks);
  }

  async getPlayer(worldId: string, username: string): Promise<PlayerDocument | null> {
    return this.players.get(`${worldId}:${username.toLowerCase()}`) ?? null;
  }

  async savePlayers(docs: PlayerDocument[]): Promise<void> {
    if (docs.length === 0) return;
    for (const doc of docs) this.players.set(doc._id, doc);
    await this.persistMap('players.json', this.players);
  }

  async close(): Promise<void> {
    // No open handles
  }
}

export async function createPersistence(): Promise<DatabasePersistence> {
  const configuredUri = process.env.MONGODB_URI?.trim();
  const dbName = process.env.MONGODB_DB?.trim() || 'voxelcloud';
  const allowJsonFallback = process.env.ALLOW_JSON_FALLBACK === 'true';

  const uri = configuredUri || 'mongodb://127.0.0.1:27017/voxelcloud';
  const mongo = new MongoPersistence(uri, dbName);

  try {
    await mongo.init();
    return mongo;
  } catch (err) {
    if (!configuredUri && allowJsonFallback) {
      console.warn(
        '[MongoDB] Local MongoDB unavailable and ALLOW_JSON_FALLBACK=true; falling back to JSON files.',
      );
      const jsonStore = new JsonFilePersistence(path.resolve(process.cwd(), 'data'));
      await jsonStore.init();
      return jsonStore;
    }
    throw new Error(
      `Failed to connect to MongoDB (${uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@')}): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
