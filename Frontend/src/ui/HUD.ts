import { HOTBAR_BLOCKS, getBlockMeta } from '@voxelcloud/shared/blocks';
import { worldToChunkCoord } from '@voxelcloud/shared/constants';
import type { GameMode } from '../session/WorldSession';
import type { TextureAtlas } from '../engine/TextureAtlas';

export interface DebugMetrics {
  mode: GameMode;
  fps: number;
  x: number;
  y: number;
  z: number;
  meshMs: number;
  loadedChunks: number;
  timeLabel: string;
  pingMs?: number;
  playerCount?: number;
}

export class HUD {
  private readonly root: HTMLDivElement;
  private readonly crosshair: HTMLDivElement;
  private readonly modeBadge: HTMLDivElement;
  private readonly hotbarEl: HTMLDivElement;
  private readonly blockLabel: HTMLDivElement;
  private readonly f3El: HTMLDivElement;
  private readonly slotEls: HTMLDivElement[] = [];

  private selectedIndex = 0;
  private f3Visible = false;

  constructor(parent: HTMLElement, atlas: TextureAtlas) {
    this.root = document.createElement('div');
    this.root.style.cssText = `
      position: fixed; inset: 0; pointer-events: none; z-index: 10;
      display: none; font-family: 'JetBrains Mono', 'Fira Code', monospace;
    `;

    // Crosshair
    this.crosshair = document.createElement('div');
    this.crosshair.style.cssText = `
      position: absolute; left: 50%; top: 50%; width: 18px; height: 18px;
      transform: translate(-50%, -50%);
    `;
    this.crosshair.innerHTML = `
      <div style="position:absolute;left:8px;top:0;width:2px;height:18px;background:rgba(255,255,255,0.85);box-shadow:0 0 2px #000;"></div>
      <div style="position:absolute;left:0;top:8px;width:18px;height:2px;background:rgba(255,255,255,0.85);box-shadow:0 0 2px #000;"></div>
    `;
    this.root.appendChild(this.crosshair);

    // Mode Badge (top-right)
    this.modeBadge = document.createElement('div');
    this.modeBadge.style.cssText = `
      position: absolute; top: 12px; right: 12px; padding: 6px 12px;
      background: rgba(13, 17, 23, 0.72); border: 1px solid rgba(255,255,255,0.16);
      border-radius: 6px; font-size: 12px; font-weight: 600; color: #e6edf3;
      backdrop-filter: blur(4px);
    `;
    this.root.appendChild(this.modeBadge);

    // F3 Debug Overlay (top-left)
    this.f3El = document.createElement('div');
    this.f3El.style.cssText = `
      position: absolute; top: 12px; left: 12px; padding: 10px 12px;
      background: rgba(13, 17, 23, 0.72); border: 1px solid rgba(255,255,255,0.14);
      border-radius: 6px; font-size: 12px; line-height: 1.5; color: #c9d1d9;
      white-space: pre; display: none;
    `;
    this.root.appendChild(this.f3El);

    // Selected Block Name above Hotbar
    this.blockLabel = document.createElement('div');
    this.blockLabel.style.cssText = `
      position: absolute; bottom: 82px; left: 50%; transform: translateX(-50%);
      padding: 3px 10px; border-radius: 4px; background: rgba(13,17,23,0.65);
      color: #f0f6fc; font-size: 12px; letter-spacing: 0.3px;
    `;
    this.root.appendChild(this.blockLabel);

    // 9-Slot Hotbar
    this.hotbarEl = document.createElement('div');
    this.hotbarEl.style.cssText = `
      position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%);
      display: flex; gap: 4px; padding: 6px; border-radius: 8px;
      background: rgba(13, 17, 23, 0.78); border: 1px solid rgba(255,255,255,0.18);
    `;

    HOTBAR_BLOCKS.forEach((blockId, idx) => {
      const meta = getBlockMeta(blockId);
      const slot = document.createElement('div');
      slot.style.cssText = `
        position: relative; width: 46px; height: 46px; border-radius: 5px;
        border: 2px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06);
        display: flex; align-items: center; justify-content: center;
      `;
      const img = document.createElement('img');
      img.src = atlas.getTileDataUrl(meta.textures.side);
      img.alt = meta.name;
      img.style.cssText = 'width: 30px; height: 30px; image-rendering: pixelated;';
      const num = document.createElement('span');
      num.textContent = String(idx + 1);
      num.style.cssText = `
        position: absolute; top: 2px; left: 4px; font-size: 10px;
        color: rgba(255,255,255,0.7);
      `;
      slot.appendChild(img);
      slot.appendChild(num);
      this.hotbarEl.appendChild(slot);
      this.slotEls.push(slot);
    });

    this.root.appendChild(this.hotbarEl);
    parent.appendChild(this.root);
    this.setSelectedSlot(0);
  }

  show(label: string): void {
    this.modeBadge.textContent = label;
    this.root.style.display = 'block';
  }

  hide(): void {
    this.root.style.display = 'none';
  }

  setModeBadge(text: string): void {
    this.modeBadge.textContent = text;
  }

  setSelectedSlot(index: number): void {
    const count = HOTBAR_BLOCKS.length;
    this.selectedIndex = ((index % count) + count) % count;
    this.slotEls.forEach((el, i) => {
      el.style.borderColor = i === this.selectedIndex ? '#58a6ff' : 'rgba(255,255,255,0.18)';
      el.style.background =
        i === this.selectedIndex ? 'rgba(88, 166, 255, 0.22)' : 'rgba(255,255,255,0.06)';
    });
    const meta = getBlockMeta(this.getSelectedBlock());
    this.blockLabel.textContent = meta.name;
  }

  getSelectedSlot(): number {
    return this.selectedIndex;
  }

  getSelectedBlock(): number {
    return HOTBAR_BLOCKS[this.selectedIndex];
  }

  toggleF3(): void {
    this.f3Visible = !this.f3Visible;
    this.f3El.style.display = this.f3Visible ? 'block' : 'none';
  }

  updateDebug(m: DebugMetrics): void {
    if (!this.f3Visible) return;
    const cx = worldToChunkCoord(Math.floor(m.x));
    const cz = worldToChunkCoord(Math.floor(m.z));
    const lines = [
      `VoxelCloud v1.1 | Mode: ${m.mode === 'singleplayer' ? 'Single-Player' : 'Multiplayer'}`,
      `FPS: ${Math.round(m.fps)} | Chunk Mesh: ${m.meshMs.toFixed(1)} ms | Chunks: ${m.loadedChunks}`,
      `XYZ: ${m.x.toFixed(2)} / ${m.y.toFixed(2)} / ${m.z.toFixed(2)}`,
      `Chunk: ${cx}, ${cz} | Time: ${m.timeLabel}`,
    ];
    if (m.mode === 'multiplayer') {
      lines.push(`Ping: ${m.pingMs !== undefined ? `${Math.round(m.pingMs)} ms` : '--'} | Players: ${m.playerCount ?? 1}`);
    }
    this.f3El.textContent = lines.join('\n');
  }

  dispose(): void {
    this.root.remove();
  }
}
