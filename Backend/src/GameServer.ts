import crypto from 'node:crypto';
import type { WebSocket, WebSocketServer } from 'ws';
import {
  CHUNK_SIZE,
  DEFAULT_RENDER_DISTANCE,
  MP_PERSIST_INTERVAL_MS,
  TICK_INTERVAL_MS,
  worldToChunkCoord,
} from '@voxelcloud/shared/constants';
import type { ClientMessage, PlayerState, ServerMessage } from '@voxelcloud/shared/protocol';
import { findSpawnPosition } from '@voxelcloud/shared/terrain';
import type { ChunkStore } from './ChunkStore.js';
import type { DatabasePersistence, PlayerDocument } from './db.js';
import {
  RateLimiter,
  isValidUsername,
  sanitizeChatText,
  validateBlockEdit,
} from './Validation.js';

interface ConnectedClient {
  ws: WebSocket;
  player: PlayerState | null;
  limiter: RateLimiter;
}

const INTEREST_CHUNK_RADIUS = DEFAULT_RENDER_DISTANCE + 2;

export class GameServer {
  private readonly clients = new Map<WebSocket, ConnectedClient>();
  private tickTimer: NodeJS.Timeout | null = null;
  private playerSaveTimer: NodeJS.Timeout | null = null;
  private readonly spawn: [number, number, number];

  constructor(
    private readonly wss: WebSocketServer,
    private readonly chunkStore: ChunkStore,
    private readonly persistence: DatabasePersistence,
    private readonly seed: number,
    private readonly maxPlayers: number,
  ) {
    this.spawn = findSpawnPosition(seed);
  }

  start(): void {
    this.wss.on('connection', (ws) => {
      const client: ConnectedClient = {
        ws,
        player: null,
        limiter: new RateLimiter(),
      };
      this.clients.set(ws, client);

      ws.on('message', (raw) => {
        void this.handleRawMessage(client, raw.toString());
      });

      ws.on('close', () => {
        this.handleDisconnect(client);
      });

      ws.on('error', () => {
        this.handleDisconnect(client);
      });
    });

    this.tickTimer = setInterval(() => {
      this.broadcastPlayersState();
    }, TICK_INTERVAL_MS);

    this.playerSaveTimer = setInterval(() => {
      void this.flushAllPlayers();
    }, MP_PERSIST_INTERVAL_MS);
  }

  getPlayerCount(): number {
    let count = 0;
    for (const c of this.clients.values()) {
      if (c.player) count++;
    }
    return count;
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private toPlayerDoc(p: PlayerState): PlayerDocument {
    return {
      _id: `${this.chunkStore.worldId}:${p.username.toLowerCase()}`,
      worldId: this.chunkStore.worldId,
      username: p.username,
      x: p.x,
      y: p.y,
      z: p.z,
      yaw: p.yaw,
      pitch: p.pitch,
      lastSeenAt: Date.now(),
    };
  }

  private async handleRawMessage(client: ConnectedClient, raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'JOIN') {
      if (client.player) return;
      if (this.getPlayerCount() >= this.maxPlayers) {
        this.send(client.ws, { type: 'ERROR', message: 'Server is full' });
        client.ws.close(1013, 'Server full');
        return;
      }
      if (!isValidUsername(msg.username)) {
        this.send(client.ws, {
          type: 'ERROR',
          message: 'Username must be 3-16 alphanumeric or underscore characters',
        });
        client.ws.close(1008, 'Invalid username');
        return;
      }

      const username = msg.username.trim();
      let savedPlayer: PlayerDocument | null = null;
      try {
        savedPlayer = await this.persistence.getPlayer(this.chunkStore.worldId, username);
      } catch (err) {
        console.error('[GameServer] Failed to lookup saved player:', err);
      }

      if (!this.clients.has(client.ws) || client.ws.readyState !== client.ws.OPEN) {
        return;
      }

      const spawnPos: [number, number, number] = savedPlayer
        ? [savedPlayer.x, savedPlayer.y, savedPlayer.z]
        : this.spawn;

      const player: PlayerState = {
        id: crypto.randomUUID(),
        username,
        x: spawnPos[0],
        y: spawnPos[1],
        z: spawnPos[2],
        yaw: savedPlayer?.yaw ?? 0,
        pitch: savedPlayer?.pitch ?? 0,
      };
      client.player = player;

      const existingPlayers: PlayerState[] = [];
      for (const other of this.clients.values()) {
        if (other.player) existingPlayers.push(other.player);
      }

      this.send(client.ws, {
        type: 'WELCOME',
        playerId: player.id,
        seed: this.seed,
        spawn: spawnPos,
        players: existingPlayers,
      });

      this.broadcastAllExcept(client.ws, {
        type: 'PLAYER_JOIN',
        player,
      });
      return;
    }

    if (!client.player) return;

    switch (msg.type) {
      case 'MOVE': {
        if (
          Number.isFinite(msg.x) &&
          Number.isFinite(msg.y) &&
          Number.isFinite(msg.z) &&
          Number.isFinite(msg.yaw) &&
          Number.isFinite(msg.pitch)
        ) {
          client.player.x = msg.x;
          client.player.y = Math.max(0, Math.min(256, msg.y));
          client.player.z = msg.z;
          client.player.yaw = msg.yaw;
          client.player.pitch = msg.pitch;
        }
        break;
      }

      case 'REQUEST_CHUNKS': {
        if (!Array.isArray(msg.chunks)) break;
        const limited = msg.chunks.slice(0, 256);
        for (const pair of limited) {
          if (!Array.isArray(pair) || pair.length !== 2) continue;
          const cx = Math.trunc(pair[0]);
          const cz = Math.trunc(pair[1]);
          if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
          const deltas = this.chunkStore.getChunkDeltas(cx, cz);
          this.send(client.ws, { type: 'CHUNK_DELTAS', cx, cz, deltas });
        }
        break;
      }

      case 'BLOCK_SET': {
        const existing = this.chunkStore.getBlock(msg.x, msg.y, msg.z);
        const check = validateBlockEdit(
          client.player,
          msg.x,
          msg.y,
          msg.z,
          msg.blockId,
          existing,
          client.limiter,
        );
        if (!check.ok) {
          this.send(client.ws, {
            type: 'BLOCK_UPDATE',
            x: msg.x,
            y: msg.y,
            z: msg.z,
            blockId: existing,
          });
          break;
        }

        this.chunkStore.setBlock(msg.x, msg.y, msg.z, msg.blockId);
        const bcx = worldToChunkCoord(msg.x);
        const bcz = worldToChunkCoord(msg.z);

        const updateMsg: ServerMessage = {
          type: 'BLOCK_UPDATE',
          x: msg.x,
          y: msg.y,
          z: msg.z,
          blockId: msg.blockId,
        };

        for (const other of this.clients.values()) {
          if (!other.player) continue;
          const pcx = worldToChunkCoord(Math.floor(other.player.x));
          const pcz = worldToChunkCoord(Math.floor(other.player.z));
          if (
            Math.abs(pcx - bcx) <= INTEREST_CHUNK_RADIUS &&
            Math.abs(pcz - bcz) <= INTEREST_CHUNK_RADIUS
          ) {
            this.send(other.ws, updateMsg);
          }
        }
        break;
      }

      case 'CHAT': {
        const clean = sanitizeChatText(msg.text);
        if (!clean) break;
        const chatMsg: ServerMessage = {
          type: 'CHAT',
          sender: client.player.username,
          text: clean,
          timestamp: Date.now(),
        };
        for (const other of this.clients.values()) {
          if (other.player) this.send(other.ws, chatMsg);
        }
        break;
      }

      case 'PING': {
        if (typeof msg.t === 'number') {
          this.send(client.ws, { type: 'PONG', t: msg.t });
        }
        break;
      }
    }
  }

  private broadcastPlayersState(): void {
    const active: ConnectedClient[] = [];
    for (const c of this.clients.values()) {
      if (c.player) active.push(c);
    }
    if (active.length === 0) return;

    const maxRangeBlocks = INTEREST_CHUNK_RADIUS * CHUNK_SIZE;
    for (const recipient of active) {
      const rp = recipient.player!;
      const nearby: PlayerState[] = [];
      for (const other of active) {
        const op = other.player!;
        if (
          Math.abs(op.x - rp.x) <= maxRangeBlocks &&
          Math.abs(op.z - rp.z) <= maxRangeBlocks
        ) {
          nearby.push(op);
        }
      }
      this.send(recipient.ws, { type: 'PLAYERS_STATE', players: nearby });
    }
  }

  private broadcastAllExcept(excluded: WebSocket, msg: ServerMessage): void {
    for (const other of this.clients.values()) {
      if (other.ws !== excluded && other.player) {
        this.send(other.ws, msg);
      }
    }
  }

  private handleDisconnect(client: ConnectedClient): void {
    if (!this.clients.delete(client.ws)) return;
    if (client.player) {
      const doc = this.toPlayerDoc(client.player);
      void this.persistence.savePlayers([doc]).catch((err) => {
        console.error('[GameServer] Failed to save player on disconnect:', err);
      });
      this.broadcastAllExcept(client.ws, {
        type: 'PLAYER_LEAVE',
        playerId: client.player.id,
      });
    }
  }

  private async flushAllPlayers(): Promise<void> {
    const docs: PlayerDocument[] = [];
    for (const c of this.clients.values()) {
      if (c.player) docs.push(this.toPlayerDoc(c.player));
    }
    if (docs.length === 0) return;
    try {
      await this.persistence.savePlayers(docs);
    } catch (err) {
      console.error('[GameServer] Failed to flush players:', err);
    }
  }

  async stop(): Promise<void> {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.playerSaveTimer) {
      clearInterval(this.playerSaveTimer);
      this.playerSaveTimer = null;
    }
    await this.flushAllPlayers();
    for (const c of this.clients.values()) {
      c.ws.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}
