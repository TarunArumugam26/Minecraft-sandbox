import { generateChunkTerrain } from '@voxelcloud/shared/terrain';
import { CHUNK_VOLUME } from '@voxelcloud/shared/constants';
import { meshChunk, type ChunkMeshResult } from './Mesher';

export interface GenerateAndMeshRequest {
  type: 'GENERATE_AND_MESH';
  jobId: number;
  seed: number;
  cx: number;
  cz: number;
  deltas: Array<[number, number]>;
  nxNeg: Uint8Array | null;
  nxPos: Uint8Array | null;
  nzNeg: Uint8Array | null;
  nzPos: Uint8Array | null;
}

export interface RemeshRequest {
  type: 'REMESH';
  jobId: number;
  cx: number;
  cz: number;
  blocks: Uint8Array;
  nxNeg: Uint8Array | null;
  nxPos: Uint8Array | null;
  nzNeg: Uint8Array | null;
  nzPos: Uint8Array | null;
}

export type WorkerRequest = GenerateAndMeshRequest | RemeshRequest;

export interface WorkerResponse {
  jobId: number;
  cx: number;
  cz: number;
  blocks: Uint8Array;
  mesh: ChunkMeshResult;
  elapsedMs: number;
}

interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

function collectTransferables(blocks: Uint8Array, mesh: ChunkMeshResult): Transferable[] {
  return [
    blocks.buffer,
    mesh.opaque.positions.buffer,
    mesh.opaque.normals.buffer,
    mesh.opaque.uvs.buffer,
    mesh.opaque.colors.buffer,
    mesh.opaque.indices.buffer,
    mesh.transparent.positions.buffer,
    mesh.transparent.normals.buffer,
    mesh.transparent.uvs.buffer,
    mesh.transparent.colors.buffer,
    mesh.transparent.indices.buffer,
  ];
}

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  const t0 = performance.now();

  let blocks: Uint8Array;
  if (msg.type === 'GENERATE_AND_MESH') {
    blocks = generateChunkTerrain(msg.seed, msg.cx, msg.cz);
    for (let i = 0; i < msg.deltas.length; i++) {
      const [idx, blockId] = msg.deltas[i];
      if (idx >= 0 && idx < CHUNK_VOLUME) {
        blocks[idx] = blockId;
      }
    }
  } else {
    blocks = msg.blocks;
  }

  const mesh = meshChunk(blocks, {
    nxNeg: msg.nxNeg,
    nxPos: msg.nxPos,
    nzNeg: msg.nzNeg,
    nzPos: msg.nzPos,
  });

  const elapsedMs = performance.now() - t0;
  const response: WorkerResponse = {
    jobId: msg.jobId,
    cx: msg.cx,
    cz: msg.cz,
    blocks,
    mesh,
    elapsedMs,
  };

  ctx.postMessage(response, collectTransferables(blocks, mesh));
};
