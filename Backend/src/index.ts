import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import type {
  HealthResponse,
  StoredPlayerTransform,
  WorldSummary,
} from '@voxelcloud/shared/protocol';
import { findSpawnPosition } from '@voxelcloud/shared/terrain';
import { createPersistence, type ChunkDeltaDocument, type WorldDocument } from './db.js';
import { ChunkStore } from './ChunkStore.js';
import { GameServer } from './GameServer.js';

// Load .env from cwd or workspace root
const envCandidates = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(process.cwd(), '..', '.env'),
];
for (const envPath of envCandidates) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

const PORT = Number(process.env.PORT ?? 3001);
const WORLD_SEED = Number(process.env.WORLD_SEED ?? 133742);
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS ?? 50);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

function toWorldSummary(doc: WorldDocument): WorldSummary {
  return {
    id: doc._id,
    name: doc.name,
    seed: doc.seed,
    player: doc.player,
    createdAt: doc.createdAt,
    lastPlayedAt: doc.lastPlayedAt,
  };
}

function isValidTransform(p: unknown): p is StoredPlayerTransform {
  if (!p || typeof p !== 'object') return false;
  const obj = p as Record<string, unknown>;
  return (
    typeof obj.x === 'number' &&
    typeof obj.y === 'number' &&
    typeof obj.z === 'number' &&
    typeof obj.yaw === 'number' &&
    typeof obj.pitch === 'number' &&
    Number.isFinite(obj.x) &&
    Number.isFinite(obj.y) &&
    Number.isFinite(obj.z) &&
    Number.isFinite(obj.yaw) &&
    Number.isFinite(obj.pitch)
  );
}

async function main(): Promise<void> {
  const persistence = await createPersistence();

  const chunkStore = new ChunkStore(WORLD_SEED, persistence);
  await chunkStore.init();

  const app = express();
  app.use(cors({ origin: CORS_ORIGIN }));
  app.use(express.json({ limit: '4mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const gameServer = new GameServer(wss, chunkStore, persistence, WORLD_SEED, MAX_PLAYERS);

  app.get('/api/health', (_req, res) => {
    const payload: HealthResponse = {
      status: 'ok',
      db: persistence.backend,
      players: gameServer.getPlayerCount(),
      maxPlayers: MAX_PLAYERS,
      seed: WORLD_SEED,
    };
    res.json(payload);
  });

  // Single-Player Worlds & Chunk Deltas REST API (persisted in MongoDB)
  app.get('/api/worlds', async (_req, res) => {
    try {
      const docs = await persistence.listWorlds('singleplayer');
      res.json(docs.map(toWorldSummary));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list worlds' });
    }
  });

  app.post('/api/worlds', async (req, res) => {
    try {
      const body = (req.body ?? {}) as { name?: unknown; seed?: unknown };
      const name = typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 32)
        : 'New World';
      const rawSeed = typeof body.seed === 'number' && Number.isFinite(body.seed)
        ? Math.trunc(body.seed)
        : Math.floor(Math.random() * 9000000) + 100000;

      const now = Date.now();
      const [sx, sy, sz] = findSpawnPosition(rawSeed);
      const doc: WorldDocument = {
        _id: crypto.randomUUID(),
        name,
        mode: 'singleplayer',
        seed: rawSeed,
        player: { x: sx, y: sy, z: sz, yaw: 0, pitch: 0 },
        createdAt: now,
        lastPlayedAt: now,
      };
      await persistence.upsertWorld(doc);
      res.status(201).json(toWorldSummary(doc));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create world' });
    }
  });

  app.get('/api/worlds/:id', async (req, res) => {
    try {
      const doc = await persistence.getWorld(req.params.id);
      if (!doc || doc.mode !== 'singleplayer') {
        res.status(404).json({ error: 'World not found' });
        return;
      }
      res.json(toWorldSummary(doc));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to get world' });
    }
  });

  app.put('/api/worlds/:id/meta', async (req, res) => {
    try {
      const existing = await persistence.getWorld(req.params.id);
      if (!existing || existing.mode !== 'singleplayer') {
        res.status(404).json({ error: 'World not found' });
        return;
      }
      const body = (req.body ?? {}) as { player?: unknown; lastPlayedAt?: unknown };
      const updated: WorldDocument = {
        ...existing,
        player: isValidTransform(body.player) ? body.player : existing.player,
        lastPlayedAt:
          typeof body.lastPlayedAt === 'number' ? body.lastPlayedAt : Date.now(),
      };
      await persistence.upsertWorld(updated);
      res.json(toWorldSummary(updated));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update world' });
    }
  });

  app.delete('/api/worlds/:id', async (req, res) => {
    try {
      const existing = await persistence.getWorld(req.params.id);
      if (!existing || existing.mode !== 'singleplayer') {
        res.status(404).json({ error: 'World not found' });
        return;
      }
      await persistence.deleteWorld(req.params.id);
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete world' });
    }
  });

  app.post('/api/worlds/:id/chunks/query', async (req, res) => {
    try {
      const worldId = req.params.id;
      const body = (req.body ?? {}) as { chunks?: unknown };
      if (!Array.isArray(body.chunks)) {
        res.status(400).json({ error: 'chunks array required' });
        return;
      }
      const coords: Array<[number, number]> = [];
      for (const pair of body.chunks.slice(0, 512)) {
        if (Array.isArray(pair) && pair.length === 2) {
          coords.push([Math.trunc(Number(pair[0])), Math.trunc(Number(pair[1]))]);
        }
      }
      const docs = await persistence.getChunksBatch(worldId, coords);
      res.json({
        chunks: docs.map((d) => ({
          cx: d.cx,
          cz: d.cz,
          blocks: d.blocks,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to query chunks' });
    }
  });

  app.post('/api/worlds/:id/chunks/batch', async (req, res) => {
    try {
      const worldId = req.params.id;
      const existing = await persistence.getWorld(worldId);
      if (!existing || existing.mode !== 'singleplayer') {
        res.status(404).json({ error: 'World not found' });
        return;
      }
      const body = (req.body ?? {}) as {
        player?: unknown;
        chunks?: Array<{ cx: number; cz: number; blocks: Record<string, number> }>;
      };

      if (isValidTransform(body.player)) {
        await persistence.upsertWorld({
          ...existing,
          player: body.player,
          lastPlayedAt: Date.now(),
        });
      }

      if (Array.isArray(body.chunks) && body.chunks.length > 0) {
        const now = Date.now();
        const docs: ChunkDeltaDocument[] = body.chunks.map((c) => ({
          _id: `${worldId}:${Math.trunc(c.cx)}:${Math.trunc(c.cz)}`,
          worldId,
          cx: Math.trunc(c.cx),
          cz: Math.trunc(c.cz),
          blocks: c.blocks ?? {},
          updatedAt: now,
        }));
        await persistence.saveChunks(worldId, docs);
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save chunk batch' });
    }
  });

  gameServer.start();

  server.listen(PORT, () => {
    console.log(
      `[VoxelCloud Server] Listening on port ${PORT} (db=${persistence.backend}, seed=${WORLD_SEED}, maxPlayers=${MAX_PLAYERS})`,
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[VoxelCloud Server] Received ${signal}, flushing to ${persistence.backend}...`);
    await gameServer.stop();
    await chunkStore.shutdown();
    await persistence.close();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[VoxelCloud Server] Fatal startup error:', err);
  process.exit(1);
});
