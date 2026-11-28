import * as THREE from 'three';

export const ATLAS_GRID_SIZE = 4;
export const TILE_SIZE = 16;
export const ATLAS_PX = ATLAS_GRID_SIZE * TILE_SIZE; // 64x64

function seededVal(x: number, y: number, salt: number): number {
  let h = (x * 374761393 + y * 668265263 + salt * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class TextureAtlas {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  private readonly tileUrls = new Map<number, string>();

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = ATLAS_PX;
    this.canvas.height = ATLAS_PX;
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, ATLAS_PX, ATLAS_PX);

    this.drawAllTiles(ctx);

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;
  }

  private drawTile(
    ctx: CanvasRenderingContext2D,
    tileIndex: number,
    painter: (x: number, y: number) => string,
  ): void {
    const tx = (tileIndex % ATLAS_GRID_SIZE) * TILE_SIZE;
    const ty = Math.floor(tileIndex / ATLAS_GRID_SIZE) * TILE_SIZE;
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        ctx.fillStyle = painter(x, y);
        ctx.fillRect(tx + x, ty + y, 1, 1);
      }
    }
  }

  private drawAllTiles(ctx: CanvasRenderingContext2D): void {
    // 0: grass_top
    this.drawTile(ctx, 0, (x, y) => {
      const r = seededVal(x, y, 1);
      if (r < 0.25) return '#4d8c37';
      if (r < 0.65) return '#5da143';
      if (r < 0.9) return '#6cb54d';
      return '#7bc659';
    });

    // 1: grass_side
    this.drawTile(ctx, 1, (x, y) => {
      const edge = 3 + Math.floor(seededVal(x, 0, 2) * 2);
      if (y < edge) {
        return seededVal(x, y, 3) < 0.45 ? '#5da143' : '#4d8c37';
      }
      const r = seededVal(x, y, 4);
      if (r < 0.2) return '#6d4c34';
      if (r < 0.65) return '#845d3f';
      return '#986d4c';
    });

    // 2: dirt
    this.drawTile(ctx, 2, (x, y) => {
      const r = seededVal(x, y, 5);
      if (r < 0.2) return '#6a4932';
      if (r < 0.65) return '#845d3f';
      if (r < 0.9) return '#956a49';
      return '#5c3f2b';
    });

    // 3: stone
    this.drawTile(ctx, 3, (x, y) => {
      const r = seededVal(x, y, 6);
      if (r < 0.2) return '#6d7278';
      if (r < 0.65) return '#828890';
      if (r < 0.9) return '#969ca4';
      return '#5e6369';
    });

    // 4: cobblestone
    this.drawTile(ctx, 4, (x, y) => {
      const mortar =
        y % 5 === 0 ||
        (x + (Math.floor(y / 5) % 2) * 3) % 6 === 0;
      if (mortar) return '#55595e';
      const r = seededVal(x, y, 7);
      if (r < 0.35) return '#757a82';
      if (r < 0.75) return '#8c929a';
      return '#9fa5ad';
    });

    // 5: log_top
    this.drawTile(ctx, 5, (x, y) => {
      if (x === 0 || y === 0 || x === 15 || y === 15) return '#4f3822';
      const dx = Math.abs(x - 7.5);
      const dy = Math.abs(y - 7.5);
      const ring = Math.floor(Math.max(dx, dy));
      return ring % 2 === 0 ? '#b79060' : '#9b7447';
    });

    // 6: log_side
    this.drawTile(ctx, 6, (x, y) => {
      const stripe = (x + Math.floor(seededVal(x, y, 8) * 2)) % 4 === 0;
      if (stripe) return '#4a331f';
      return seededVal(x, y, 9) < 0.5 ? '#66482c' : '#735334';
    });

    // 7: wood_plank
    this.drawTile(ctx, 7, (x, y) => {
      if (y % 4 === 0 || (x === 0 && Math.floor(y / 4) % 2 === 0) || (x === 8 && Math.floor(y / 4) % 2 === 1)) {
        return '#856035';
      }
      const r = seededVal(x, y, 10);
      if (r < 0.3) return '#a47a46';
      if (r < 0.75) return '#b98d55';
      return '#c69a62';
    });

    // 8: leaves
    this.drawTile(ctx, 8, (x, y) => {
      const r = seededVal(x, y, 11);
      if (r < 0.25) return '#275722';
      if (r < 0.65) return '#37752f';
      if (r < 0.9) return '#498f3e';
      return '#1f441b';
    });

    // 9: sand
    this.drawTile(ctx, 9, (x, y) => {
      const r = seededVal(x, y, 12);
      if (r < 0.25) return '#d0be86';
      if (r < 0.7) return '#e0cf98';
      return '#ece0ae';
    });

    // 10: water
    this.drawTile(ctx, 10, (x, y) => {
      const wave = (x + y * 2) % 6 === 0;
      if (wave) return 'rgba(116, 198, 248, 0.78)';
      return seededVal(x, y, 13) < 0.5 ? 'rgba(54, 132, 214, 0.76)' : 'rgba(67, 150, 228, 0.76)';
    });

    // 11: glass
    this.drawTile(ctx, 11, (x, y) => {
      if (x === 0 || y === 0 || x === 15 || y === 15) return 'rgba(195, 232, 248, 0.92)';
      if (
        (x === 3 && y >= 2 && y <= 5) ||
        (x === 4 && y >= 3 && y <= 4) ||
        (x === 11 && y >= 10 && y <= 13)
      ) {
        return 'rgba(235, 250, 255, 0.75)';
      }
      return 'rgba(175, 225, 245, 0.16)';
    });

    // 12: brick
    this.drawTile(ctx, 12, (x, y) => {
      const row = Math.floor(y / 4);
      const mortarY = y % 4 === 0;
      const mortarX = (x + (row % 2) * 4) % 8 === 0;
      if (mortarY || mortarX) return '#c2beb8';
      const r = seededVal(x, y, 14);
      if (r < 0.3) return '#8d3b2e';
      if (r < 0.75) return '#a44738';
      return '#b65443';
    });

    // 13: bedrock
    this.drawTile(ctx, 13, (x, y) => {
      const r = seededVal(x, y, 15);
      if (r < 0.35) return '#1c1d21';
      if (r < 0.75) return '#2f3238';
      return '#484c54';
    });
  }

  getTileDataUrl(tileIndex: number): string {
    const cached = this.tileUrls.get(tileIndex);
    if (cached) return cached;

    const c = document.createElement('canvas');
    c.width = TILE_SIZE;
    c.height = TILE_SIZE;
    const ctx = c.getContext('2d')!;
    const tx = (tileIndex % ATLAS_GRID_SIZE) * TILE_SIZE;
    const ty = Math.floor(tileIndex / ATLAS_GRID_SIZE) * TILE_SIZE;
    ctx.drawImage(this.canvas, tx, ty, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    const url = c.toDataURL();
    this.tileUrls.set(tileIndex, url);
    return url;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
