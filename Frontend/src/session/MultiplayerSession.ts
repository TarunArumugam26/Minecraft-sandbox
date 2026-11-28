import type { PlayerState, ServerMessage } from '@voxelcloud/shared/protocol';
import { SocketClient } from '../network/SocketClient';
import type { ConnectionStatus, SessionInit, WorldSession } from './WorldSession';

export class MultiplayerSession implements WorldSession {
  readonly mode = 'multiplayer' as const;

  private readonly socket: SocketClient;
  private connected = false;

  private chunkDeltaListeners: Array<(cx: number, cz: number, deltas: Array<[number, number]>) => void> = [];
  private blockUpdateListeners: Array<(x: number, y: number, z: number, blockId: number) => void> = [];
  private connectionListeners: Array<(status: ConnectionStatus) => void> = [];
  private playersStateListeners: Array<(players: PlayerState[]) => void> = [];
  private playerJoinListeners: Array<(player: PlayerState) => void> = [];
  private playerLeaveListeners: Array<(playerId: string) => void> = [];
  private chatListeners: Array<(sender: string, text: string, timestamp: number) => void> = [];
  private pongListeners: Array<(t: number) => void> = [];

  constructor(
    private readonly serverUrl: string,
    private readonly username: string,
  ) {
    this.socket = new SocketClient(serverUrl);
  }

  async connect(): Promise<SessionInit> {
    let hostLabel = this.serverUrl;
    try {
      hostLabel = new URL(this.serverUrl).host;
    } catch {
      // Keep raw string
    }

    const welcomePromise = new Promise<SessionInit>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for server WELCOME handshake'));
        }
      }, 8000);

      this.socket.onStatusChange = (status) => {
        for (const cb of this.connectionListeners) cb(status);
      };

      this.socket.onOpen = () => {
        this.socket.send({ type: 'JOIN', username: this.username });
      };

      this.socket.onMessage = (msg: ServerMessage) => {
        if (msg.type === 'WELCOME') {
          this.connected = true;
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve({
              mode: 'multiplayer',
              seed: msg.seed,
              spawn: msg.spawn,
              yaw: 0,
              pitch: 0,
              playerId: msg.playerId,
              label: `Multiplayer: ${hostLabel}`,
              initialPlayers: msg.players,
            });
          }
          return;
        }

        if (msg.type === 'ERROR' && !settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error(msg.message));
          return;
        }

        this.dispatchMessage(msg);
      };
    });

    await this.socket.connect();
    return welcomePromise;
  }

  private dispatchMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case 'CHUNK_DELTAS':
        for (const cb of this.chunkDeltaListeners) cb(msg.cx, msg.cz, msg.deltas);
        break;
      case 'BLOCK_UPDATE':
        for (const cb of this.blockUpdateListeners) cb(msg.x, msg.y, msg.z, msg.blockId);
        break;
      case 'PLAYERS_STATE':
        for (const cb of this.playersStateListeners) cb(msg.players);
        break;
      case 'PLAYER_JOIN':
        for (const cb of this.playerJoinListeners) cb(msg.player);
        break;
      case 'PLAYER_LEAVE':
        for (const cb of this.playerLeaveListeners) cb(msg.playerId);
        break;
      case 'CHAT':
        for (const cb of this.chatListeners) cb(msg.sender, msg.text, msg.timestamp);
        break;
      case 'PONG':
        for (const cb of this.pongListeners) cb(msg.t);
        break;
    }
  }

  requestChunkDeltas(chunks: Array<[number, number]>): void {
    if (!this.connected || chunks.length === 0) return;
    this.socket.send({ type: 'REQUEST_CHUNKS', chunks });
  }

  setBlock(x: number, y: number, z: number, blockId: number): void {
    if (!this.connected) return;
    // Optimistic local update for zero-lag feel; server sends corrective BLOCK_UPDATE if rejected
    for (const cb of this.blockUpdateListeners) {
      cb(x, y, z, blockId);
    }
    this.socket.send({ type: 'BLOCK_SET', x, y, z, blockId });
  }

  updatePlayerTransform(x: number, y: number, z: number, yaw: number, pitch: number): void {
    if (!this.connected) return;
    this.socket.send({ type: 'MOVE', x, y, z, yaw, pitch });
  }

  sendChat(text: string): void {
    if (!this.connected) return;
    this.socket.send({ type: 'CHAT', text });
  }

  sendPing(t: number): void {
    if (!this.connected) return;
    this.socket.send({ type: 'PING', t });
  }

  onChunkDeltas(cb: (cx: number, cz: number, deltas: Array<[number, number]>) => void): void {
    this.chunkDeltaListeners.push(cb);
  }

  onBlockUpdate(cb: (x: number, y: number, z: number, blockId: number) => void): void {
    this.blockUpdateListeners.push(cb);
  }

  onConnectionChange(cb: (status: ConnectionStatus) => void): void {
    this.connectionListeners.push(cb);
  }

  onPlayersState(cb: (players: PlayerState[]) => void): void {
    this.playersStateListeners.push(cb);
  }

  onPlayerJoin(cb: (player: PlayerState) => void): void {
    this.playerJoinListeners.push(cb);
  }

  onPlayerLeave(cb: (playerId: string) => void): void {
    this.playerLeaveListeners.push(cb);
  }

  onChat(cb: (sender: string, text: string, timestamp: number) => void): void {
    this.chatListeners.push(cb);
  }

  onPong(cb: (t: number) => void): void {
    this.pongListeners.push(cb);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.socket.close();
    this.chunkDeltaListeners = [];
    this.blockUpdateListeners = [];
    this.connectionListeners = [];
    this.playersStateListeners = [];
    this.playerJoinListeners = [];
    this.playerLeaveListeners = [];
    this.chatListeners = [];
    this.pongListeners = [];
  }
}
