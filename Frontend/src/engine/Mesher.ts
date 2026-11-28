import { BlockType, getBlockMeta } from '@voxelcloud/shared/blocks';
import { CHUNK_HEIGHT, CHUNK_SIZE, blockIndex } from '@voxelcloud/shared/constants';

export interface MeshBuffers {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
}

export interface ChunkMeshResult {
  opaque: MeshBuffers;
  transparent: MeshBuffers;
}

export interface ChunkNeighbors {
  nxNeg: Uint8Array | null; // cx - 1, cz
  nxPos: Uint8Array | null; // cx + 1, cz
  nzNeg: Uint8Array | null; // cx, cz - 1
  nzPos: Uint8Array | null; // cx, cz + 1
}

const ATLAS_GRID = 4;
const UV_EPS = 0.0015;

interface FaceDef {
  dir: [number, number, number];
  corners: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  // 4 corners' UV offsets: [uFlag, vFlag] where 0=low, 1=high
  uvOrder: [[number, number], [number, number], [number, number], [number, number]];
  shade: number;
  faceKind: 'top' | 'bottom' | 'side';
}

// Counter-clockwise winding looking from outside each face
const FACES: FaceDef[] = [
  // +Y (top)
  {
    dir: [0, 1, 0],
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 1.0,
    faceKind: 'top',
  },
  // -Y (bottom)
  {
    dir: [0, -1, 0],
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 0.56,
    faceKind: 'bottom',
  },
  // +X (east)
  {
    dir: [1, 0, 0],
    corners: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 0.8,
    faceKind: 'side',
  },
  // -X (west)
  {
    dir: [-1, 0, 0],
    corners: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 0.8,
    faceKind: 'side',
  },
  // +Z (south)
  {
    dir: [0, 0, 1],
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 0.88,
    faceKind: 'side',
  },
  // -Z (north)
  {
    dir: [0, 0, -1],
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    uvOrder: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shade: 0.88,
    faceKind: 'side',
  },
];

const AO_CURVE = [0.46, 0.66, 0.84, 1.0];

class MeshBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private uvs: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private vertexCount = 0;

  pushQuad(
    x: number,
    y: number,
    z: number,
    face: FaceDef,
    tileIndex: number,
    ao: [number, number, number, number],
    waterTopDrop: boolean,
  ): void {
    const col = tileIndex % ATLAS_GRID;
    const row = Math.floor(tileIndex / ATLAS_GRID);
    const u0 = col / ATLAS_GRID + UV_EPS;
    const u1 = (col + 1) / ATLAS_GRID - UV_EPS;
    // CanvasTexture default flipY = true: row 0 is at v=[0.75, 1.0]
    const v1 = 1 - row / ATLAS_GRID - UV_EPS;
    const v0 = 1 - (row + 1) / ATLAS_GRID + UV_EPS;

    const baseVertex = this.vertexCount;
    const [nx, ny, nz] = face.dir;

    for (let i = 0; i < 4; i++) {
      const c = face.corners[i];
      const cy = waterTopDrop && c[1] === 1 ? 0.88 : c[1];
      this.positions.push(x + c[0], y + cy, z + c[2]);
      this.normals.push(nx, ny, nz);

      const [uf, vf] = face.uvOrder[i];
      this.uvs.push(uf === 0 ? u0 : u1, vf === 0 ? v0 : v1);

      const light = face.shade * AO_CURVE[ao[i]];
      this.colors.push(light, light, light);
    }

    // Flip quad diagonal to avoid AO interpolation artifacts
    if (ao[0] + ao[2] > ao[1] + ao[3]) {
      this.indices.push(
        baseVertex,
        baseVertex + 1,
        baseVertex + 2,
        baseVertex,
        baseVertex + 2,
        baseVertex + 3,
      );
    } else {
      this.indices.push(
        baseVertex + 1,
        baseVertex + 2,
        baseVertex + 3,
        baseVertex + 1,
        baseVertex + 3,
        baseVertex,
      );
    }
    this.vertexCount += 4;
  }

  build(): MeshBuffers {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      colors: new Float32Array(this.colors),
      indices: new Uint32Array(this.indices),
    };
  }
}

function sampleBlock(
  blocks: Uint8Array,
  neighbors: ChunkNeighbors,
  lx: number,
  y: number,
  lz: number,
): number {
  if (y < 0 || y >= CHUNK_HEIGHT) return BlockType.AIR;
  if (lx >= 0 && lx < CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE) {
    return blocks[blockIndex(lx, y, lz)];
  }
  if (lx < 0 && lz >= 0 && lz < CHUNK_SIZE && neighbors.nxNeg) {
    return neighbors.nxNeg[blockIndex(lx + CHUNK_SIZE, y, lz)];
  }
  if (lx >= CHUNK_SIZE && lz >= 0 && lz < CHUNK_SIZE && neighbors.nxPos) {
    return neighbors.nxPos[blockIndex(lx - CHUNK_SIZE, y, lz)];
  }
  if (lz < 0 && lx >= 0 && lx < CHUNK_SIZE && neighbors.nzNeg) {
    return neighbors.nzNeg[blockIndex(lx, y, lz + CHUNK_SIZE)];
  }
  if (lz >= CHUNK_SIZE && lx >= 0 && lx < CHUNK_SIZE && neighbors.nzPos) {
    return neighbors.nzPos[blockIndex(lx, y, lz - CHUNK_SIZE)];
  }
  // Treat missing unloaded neighbor edge as opaque outside world height or air above sea
  return BlockType.AIR;
}

function isOccluding(
  blocks: Uint8Array,
  neighbors: ChunkNeighbors,
  lx: number,
  y: number,
  lz: number,
): number {
  const b = sampleBlock(blocks, neighbors, lx, y, lz);
  return getBlockMeta(b).occludesLight ? 1 : 0;
}

function computeCornerAO(
  blocks: Uint8Array,
  neighbors: ChunkNeighbors,
  bx: number,
  by: number,
  bz: number,
  face: FaceDef,
  corner: [number, number, number],
): number {
  const [nx, ny, nz] = face.dir;
  const px = bx + nx;
  const py = by + ny;
  const pz = bz + nz;

  const sx = corner[0] === 0 ? -1 : 1;
  const sy = corner[1] === 0 ? -1 : 1;
  const sz = corner[2] === 0 ? -1 : 1;

  let side1 = 0;
  let side2 = 0;
  let diag = 0;

  if (ny !== 0) {
    side1 = isOccluding(blocks, neighbors, px + sx, py, pz);
    side2 = isOccluding(blocks, neighbors, px, py, pz + sz);
    diag = isOccluding(blocks, neighbors, px + sx, py, pz + sz);
  } else if (nx !== 0) {
    side1 = isOccluding(blocks, neighbors, px, py + sy, pz);
    side2 = isOccluding(blocks, neighbors, px, py, pz + sz);
    diag = isOccluding(blocks, neighbors, px, py + sy, pz + sz);
  } else {
    side1 = isOccluding(blocks, neighbors, px + sx, py, pz);
    side2 = isOccluding(blocks, neighbors, px, py + sy, pz);
    diag = isOccluding(blocks, neighbors, px + sx, py + sy, pz);
  }

  if (side1 && side2) return 0;
  return 3 - (side1 + side2 + diag);
}

export function meshChunk(blocks: Uint8Array, neighbors: ChunkNeighbors): ChunkMeshResult {
  const opaque = new MeshBuilder();
  const transparent = new MeshBuilder();

  for (let y = 0; y < CHUNK_HEIGHT; y++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const blockId = blocks[blockIndex(lx, y, lz)];
        if (blockId === BlockType.AIR) continue;

        const meta = getBlockMeta(blockId);
        const isWater = blockId === BlockType.WATER;
        const aboveBlock = isWater
          ? sampleBlock(blocks, neighbors, lx, y + 1, lz)
          : BlockType.AIR;
        const waterTopDrop = isWater && aboveBlock !== BlockType.WATER;

        for (let f = 0; f < FACES.length; f++) {
          const face = FACES[f];
          const [dx, dy, dz] = face.dir;
          const neighborId = sampleBlock(blocks, neighbors, lx + dx, y + dy, lz + dz);
          const neighborMeta = getBlockMeta(neighborId);

          if (meta.transparent) {
            // Cull identical transparent neighbors and hidden faces against solid blocks
            if (neighborId === blockId) continue;
            if (!neighborMeta.transparent && neighborId !== BlockType.AIR) continue;
          } else {
            // Opaque block face culled only if neighbor is opaque
            if (!neighborMeta.transparent && neighborId !== BlockType.AIR) continue;
          }

          const tileIndex =
            face.faceKind === 'top'
              ? meta.textures.top
              : face.faceKind === 'bottom'
                ? meta.textures.bottom
                : meta.textures.side;

          const ao: [number, number, number, number] = meta.transparent
            ? [3, 3, 3, 3]
            : [
                computeCornerAO(blocks, neighbors, lx, y, lz, face, face.corners[0]),
                computeCornerAO(blocks, neighbors, lx, y, lz, face, face.corners[1]),
                computeCornerAO(blocks, neighbors, lx, y, lz, face, face.corners[2]),
                computeCornerAO(blocks, neighbors, lx, y, lz, face, face.corners[3]),
              ];

          const target = meta.transparent ? transparent : opaque;
          target.pushQuad(lx, y, lz, face, tileIndex, ao, waterTopDrop);
        }
      }
    }
  }

  return {
    opaque: opaque.build(),
    transparent: transparent.build(),
  };
}
