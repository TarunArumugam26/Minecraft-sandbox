import * as THREE from 'three';
import { BlockType } from '@voxelcloud/shared/blocks';
import {
  CHUNK_HEIGHT,
  CHUNK_SIZE,
  CHUNK_VOLUME,
  DEFAULT_RENDER_DISTANCE,
  blockIndex,
  chunkKey,
  worldToChunkCoord,
  worldToLocalCoord,
} from '@voxelcloud/shared/constants';
import type { WorldSession } from '../session/WorldSession';
import type { MeshBuffers } from './Mesher';
import type { WorkerRequest, WorkerResponse } from './ChunkWorker';
import type { TextureAtlas } from './TextureAtlas';

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  blocks: Uint8Array | null;
  deltas: Array<[number, number]>;
  deltasReceived: boolean;
  opaqueMesh: THREE.Mesh | null;
  transparentMesh: THREE.Mesh | null;
  meshing: boolean;
  needsRemesh: boolean;
  hasNeighborBoundary: boolean;
}

function buildGeometry(buffers: MeshBuffers): THREE.BufferGeometry | null {
  if (buffers.indices.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(buffers.positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(buffers.normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(buffers.uvs, 2));
  geom.setAttribute('color', new THREE.BufferAttribute(buffers.colors, 3));
  geom.setIndex(new THREE.BufferAttribute(buffers.indices, 1));
  geom.computeBoundingSphere();
  return geom;
}

export class World {
  private chunks = new Map<string, ChunkEntry>();
  private workers: Worker[] = [];
  private workerCursor = 0;
  private nextJobId = 1;
  private worldGeneration = 0;

  private seed = 0;
  private session: WorldSession | null = null;
  private renderDistance = DEFAULT_RENDER_DISTANCE;

  private opaqueMaterial: THREE.MeshLambertMaterial | null = null;
  private transparentMaterial: THREE.MeshLambertMaterial | null = null;

  private remeshQueue: string[] = [];
  private remeshSet = new Set<string>();
  private inFlightJobs = 0;
  private readonly maxConcurrentJobs = 6;

  lastMeshMs = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly atlas: TextureAtlas,
  ) {}

  init(seed: number, session: WorldSession, renderDistance: number): void {
    this.disposeAll();
    this.seed = seed;
    this.session = session;
    this.renderDistance = renderDistance;
    this.worldGeneration++;

    this.opaqueMaterial = new THREE.MeshLambertMaterial({
      map: this.atlas.texture,
      vertexColors: true,
    });

    this.transparentMaterial = new THREE.MeshLambertMaterial({
      map: this.atlas.texture,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const poolSize = Math.min(4, Math.max(2, navigator.hardwareConcurrency || 2));
    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker(new URL('./ChunkWorker.ts', import.meta.url), {
        type: 'module',
      });
      const gen = this.worldGeneration;
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        if (gen !== this.worldGeneration) return;
        this.handleWorkerResponse(ev.data);
      };
      this.workers.push(worker);
    }
  }

  setRenderDistance(distance: number): void {
    this.renderDistance = distance;
  }

  getLoadedChunkCount(): number {
    return this.chunks.size;
  }

  getBlock(wx: number, y: number, wz: number): number {
    if (y < 0 || y >= CHUNK_HEIGHT) return BlockType.AIR;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const entry = this.chunks.get(chunkKey(cx, cz));
    if (!entry || !entry.blocks) return BlockType.AIR;
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    return entry.blocks[blockIndex(lx, y, lz)];
  }

  isChunkReadyAt(wx: number, wz: number): boolean {
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const entry = this.chunks.get(chunkKey(cx, cz));
    return Boolean(entry && entry.blocks);
  }

  applyChunkDeltas(cx: number, cz: number, deltas: Array<[number, number]>): void {
    const key = chunkKey(cx, cz);
    const entry = this.chunks.get(key);
    if (!entry) return;

    if (!entry.blocks) {
      entry.deltas = deltas;
      entry.deltasReceived = true;
      this.enqueueRemesh(key);
      return;
    }

    let changed = false;
    for (let i = 0; i < deltas.length; i++) {
      const [idx, blockId] = deltas[i];
      if (idx >= 0 && idx < CHUNK_VOLUME && entry.blocks[idx] !== blockId) {
        entry.blocks[idx] = blockId;
        changed = true;
      }
    }
    if (changed) {
      this.enqueueRemesh(key);
    }
  }

  applyBlockUpdate(wx: number, y: number, wz: number, blockId: number): void {
    if (y < 0 || y >= CHUNK_HEIGHT) return;
    const cx = worldToChunkCoord(wx);
    const cz = worldToChunkCoord(wz);
    const lx = worldToLocalCoord(wx);
    const lz = worldToLocalCoord(wz);
    const idx = blockIndex(lx, y, lz);
    const key = chunkKey(cx, cz);
    const entry = this.chunks.get(key);
    if (!entry) return;

    if (!entry.blocks) {
      entry.deltas.push([idx, blockId]);
      return;
    }

    if (entry.blocks[idx] === blockId) return;
    entry.blocks[idx] = blockId;
    this.enqueueRemesh(key);

    if (lx === 0) this.enqueueRemesh(chunkKey(cx - 1, cz));
    if (lx === CHUNK_SIZE - 1) this.enqueueRemesh(chunkKey(cx + 1, cz));
    if (lz === 0) this.enqueueRemesh(chunkKey(cx, cz - 1));
    if (lz === CHUNK_SIZE - 1) this.enqueueRemesh(chunkKey(cx, cz + 1));
  }

  update(playerX: number, playerZ: number): void {
    if (!this.session) return;

    const pcx = worldToChunkCoord(Math.floor(playerX));
    const pcz = worldToChunkCoord(Math.floor(playerZ));
    const rd = this.renderDistance;
    const unloadRadius = rd + 2;

    // 1. Unload distant chunks
    for (const [key, entry] of this.chunks.entries()) {
      const dx = entry.cx - pcx;
      const dz = entry.cz - pcz;
      if (Math.abs(dx) > unloadRadius || Math.abs(dz) > unloadRadius) {
        this.disposeChunkEntry(entry);
        this.chunks.delete(key);
      }
    }

    // 2. Discover missing chunks within renderDistance, sorted nearest-first
    const needed: Array<{ cx: number; cz: number; dist2: number }> = [];
    for (let dz = -rd; dz <= rd; dz++) {
      for (let dx = -rd; dx <= rd; dx++) {
        const dist2 = dx * dx + dz * dz;
        if (dist2 > (rd + 0.5) * (rd + 0.5)) continue;
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = chunkKey(cx, cz);
        if (!this.chunks.has(key)) {
          needed.push({ cx, cz, dist2 });
        }
      }
    }

    if (needed.length > 0) {
      needed.sort((a, b) => a.dist2 - b.dist2);
      const batch: Array<[number, number]> = [];
      for (const item of needed) {
        const key = chunkKey(item.cx, item.cz);
        this.chunks.set(key, {
          key,
          cx: item.cx,
          cz: item.cz,
          blocks: null,
          deltas: [],
          deltasReceived: false,
          opaqueMesh: null,
          transparentMesh: null,
          meshing: false,
          needsRemesh: false,
          hasNeighborBoundary: false,
        });
        batch.push([item.cx, item.cz]);
      }
      this.session.requestChunkDeltas(batch);
    }

    // 3. Dispatch queued chunk jobs to worker pool
    this.drainQueue();
  }

  private enqueueRemesh(key: string): void {
    const entry = this.chunks.get(key);
    if (!entry || !entry.deltasReceived) return;
    if (entry.meshing) {
      entry.needsRemesh = true;
      return;
    }
    if (!this.remeshSet.has(key)) {
      this.remeshSet.add(key);
      this.remeshQueue.push(key);
    }
  }

  private drainQueue(): void {
    while (this.inFlightJobs < this.maxConcurrentJobs && this.remeshQueue.length > 0) {
      const key = this.remeshQueue.shift()!;
      this.remeshSet.delete(key);
      const entry = this.chunks.get(key);
      if (!entry || !entry.deltasReceived || entry.meshing) continue;
      this.dispatchChunkJob(entry);
    }
  }

  private getNeighborSliceCopy(cx: number, cz: number): Uint8Array | null {
    const neighbor = this.chunks.get(chunkKey(cx, cz));
    if (!neighbor || !neighbor.blocks) return null;
    return neighbor.blocks.slice();
  }

  private dispatchChunkJob(entry: ChunkEntry): void {
    if (this.workers.length === 0) return;
    const worker = this.workers[this.workerCursor % this.workers.length];
    this.workerCursor++;

    entry.meshing = true;
    entry.needsRemesh = false;
    this.inFlightJobs++;

    const nxNeg = this.getNeighborSliceCopy(entry.cx - 1, entry.cz);
    const nxPos = this.getNeighborSliceCopy(entry.cx + 1, entry.cz);
    const nzNeg = this.getNeighborSliceCopy(entry.cx, entry.cz - 1);
    const nzPos = this.getNeighborSliceCopy(entry.cx, entry.cz + 1);
    entry.hasNeighborBoundary = Boolean(nxNeg && nxPos && nzNeg && nzPos);

    const transferables: Transferable[] = [];
    if (nxNeg) transferables.push(nxNeg.buffer);
    if (nxPos) transferables.push(nxPos.buffer);
    if (nzNeg) transferables.push(nzNeg.buffer);
    if (nzPos) transferables.push(nzPos.buffer);

    const jobId = this.nextJobId++;
    let msg: WorkerRequest;
    if (!entry.blocks) {
      msg = {
        type: 'GENERATE_AND_MESH',
        jobId,
        seed: this.seed,
        cx: entry.cx,
        cz: entry.cz,
        deltas: entry.deltas,
        nxNeg,
        nxPos,
        nzNeg,
        nzPos,
      };
    } else {
      const blocksCopy = entry.blocks.slice();
      transferables.push(blocksCopy.buffer);
      msg = {
        type: 'REMESH',
        jobId,
        cx: entry.cx,
        cz: entry.cz,
        blocks: blocksCopy,
        nxNeg,
        nxPos,
        nzNeg,
        nzPos,
      };
    }

    worker.postMessage(msg, transferables);
  }

  private handleWorkerResponse(res: WorkerResponse): void {
    this.inFlightJobs = Math.max(0, this.inFlightJobs - 1);
    this.lastMeshMs = res.elapsedMs;

    const key = chunkKey(res.cx, res.cz);
    const entry = this.chunks.get(key);
    if (!entry) {
      this.drainQueue();
      return;
    }

    const wasInitial = entry.blocks === null;
    entry.meshing = false;
    if (wasInitial) {
      entry.blocks = res.blocks;
    }

    // Swap opaque mesh
    if (entry.opaqueMesh) {
      this.scene.remove(entry.opaqueMesh);
      entry.opaqueMesh.geometry.dispose();
      entry.opaqueMesh = null;
    }
    const opaqueGeom = buildGeometry(res.mesh.opaque);
    if (opaqueGeom && this.opaqueMaterial) {
      const mesh = new THREE.Mesh(opaqueGeom, this.opaqueMaterial);
      mesh.position.set(res.cx * CHUNK_SIZE, 0, res.cz * CHUNK_SIZE);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      entry.opaqueMesh = mesh;
    }

    // Swap transparent mesh
    if (entry.transparentMesh) {
      this.scene.remove(entry.transparentMesh);
      entry.transparentMesh.geometry.dispose();
      entry.transparentMesh = null;
    }
    const transGeom = buildGeometry(res.mesh.transparent);
    if (transGeom && this.transparentMaterial) {
      const mesh = new THREE.Mesh(transGeom, this.transparentMaterial);
      mesh.position.set(res.cx * CHUNK_SIZE, 0, res.cz * CHUNK_SIZE);
      mesh.renderOrder = 2;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      entry.transparentMesh = mesh;
    }

    if (wasInitial) {
      // Re-mesh already loaded orthogonal neighbors so border faces cull cleanly
      const adj: Array<[number, number]> = [
        [res.cx - 1, res.cz],
        [res.cx + 1, res.cz],
        [res.cx, res.cz - 1],
        [res.cx, res.cz + 1],
      ];
      for (const [nx, nz] of adj) {
        const nKey = chunkKey(nx, nz);
        const nEntry = this.chunks.get(nKey);
        if (nEntry && nEntry.blocks && !nEntry.hasNeighborBoundary) {
          this.enqueueRemesh(nKey);
        }
      }
    }

    if (entry.needsRemesh) {
      this.enqueueRemesh(key);
    }

    this.drainQueue();
  }

  private disposeChunkEntry(entry: ChunkEntry): void {
    if (entry.opaqueMesh) {
      this.scene.remove(entry.opaqueMesh);
      entry.opaqueMesh.geometry.dispose();
      entry.opaqueMesh = null;
    }
    if (entry.transparentMesh) {
      this.scene.remove(entry.transparentMesh);
      entry.transparentMesh.geometry.dispose();
      entry.transparentMesh = null;
    }
    entry.blocks = null;
  }

  disposeAll(): void {
    this.worldGeneration++;
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];

    for (const entry of this.chunks.values()) {
      this.disposeChunkEntry(entry);
    }
    this.chunks.clear();
    this.remeshQueue = [];
    this.remeshSet.clear();
    this.inFlightJobs = 0;

    if (this.opaqueMaterial) {
      this.opaqueMaterial.dispose();
      this.opaqueMaterial = null;
    }
    if (this.transparentMaterial) {
      this.transparentMaterial.dispose();
      this.transparentMaterial = null;
    }
    this.session = null;
  }
}
