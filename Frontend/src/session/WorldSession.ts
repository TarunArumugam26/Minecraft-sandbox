import type { PlayerState } from '@voxelcloud/shared/protocol';

export type GameMode = 'singleplayer' | 'multiplayer';
export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

export interface SessionInit {
  mode: GameMode;
  seed: number;
  spawn: [number, number, number];
  yaw: number;
  pitch: number;
  playerId: string;
  label: string;
  initialPlayers?: PlayerState[];
}

export interface WorldSession {
  readonly mode: GameMode;
  connect(): Promise<SessionInit>;
  requestChunkDeltas(chunks: Array<[number, number]>): void;
  setBlock(x: number, y: number, z: number, blockId: number): void;
  updatePlayerTransform(x: number, y: number, z: number, yaw: number, pitch: number): void;
  sendChat?(text: string): void;
  sendPing?(t: number): void;
  onChunkDeltas(cb: (cx: number, cz: number, deltas: Array<[number, number]>) => void): void;
  onBlockUpdate(cb: (x: number, y: number, z: number, blockId: number) => void): void;
  onConnectionChange?(cb: (status: ConnectionStatus) => void): void;
  onPlayersState?(cb: (players: PlayerState[]) => void): void;
  onPlayerJoin?(cb: (player: PlayerState) => void): void;
  onPlayerLeave?(cb: (playerId: string) => void): void;
  onChat?(cb: (sender: string, text: string, timestamp: number) => void): void;
  onPong?(cb: (t: number) => void): void;
  disconnect(): Promise<void>;
}
