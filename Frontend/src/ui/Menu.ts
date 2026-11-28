import {
  DEFAULT_RENDER_DISTANCE,
  MAX_RENDER_DISTANCE,
  MIN_RENDER_DISTANCE,
} from '@voxelcloud/shared/constants';
import type { HealthResponse } from '@voxelcloud/shared/protocol';
import type { WorldRecord } from '../session/LocalStorageDB';
import type { SingleplayerWorldStore } from '../session/WorldStore';

export interface MenuCallbacks {
  onPlaySingleplayer: (worldId: string) => Promise<void>;
  onPlayMultiplayer: (serverUrl: string, username: string) => Promise<void>;
  onResumeGame: () => void;
  onRenderDistanceChange: (distance: number) => void;
  onSwitchMode: () => Promise<void>;
}

function defaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

function healthUrlFromWs(wsUrl: string): string {
  try {
    const parsed = new URL(wsUrl);
    const httpProto = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    return `${httpProto}//${parsed.host}/api/health`;
  } catch {
    return '/api/health';
  }
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

export class Menu {
  private readonly overlay: HTMLDivElement;
  private readonly mainPanel: HTMLDivElement;
  private readonly pausePanel: HTMLDivElement;

  private activeTab: 'singleplayer' | 'multiplayer' = 'singleplayer';
  private spTabBtn!: HTMLButtonElement;
  private mpTabBtn!: HTMLButtonElement;
  private spBody!: HTMLDivElement;
  private mpBody!: HTMLDivElement;

  private worldListEl!: HTMLDivElement;
  private worldListTitleEl!: HTMLDivElement;
  private worldNameInput!: HTMLInputElement;
  private worldSeedInput!: HTMLInputElement;
  private spErrorEl!: HTMLDivElement;

  private mpUsernameInput!: HTMLInputElement;
  private mpUrlInput!: HTMLInputElement;
  private mpStatusEl!: HTMLDivElement;
  private mpFallbackBtn!: HTMLButtonElement;
  private mpJoinBtn!: HTMLButtonElement;
  private mpErrorEl!: HTMLDivElement;

  private pauseModeBadge!: HTMLDivElement;
  private pauseRdValue!: HTMLSpanElement;
  private pauseRdSlider!: HTMLInputElement;

  private healthPollTimer: number | null = null;
  private busy = false;

  constructor(
    parent: HTMLElement,
    private readonly db: SingleplayerWorldStore,
    private readonly callbacks: MenuCallbacks,
  ) {
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = `
      position: fixed; inset: 0; z-index: 30;
      display: flex; align-items: center; justify-content: center;
      background: radial-gradient(circle at top, rgba(30, 58, 95, 0.88), rgba(13, 17, 23, 0.94));
      backdrop-filter: blur(8px); padding: 20px;
    `;

    this.mainPanel = this.buildMainMenu();
    this.pausePanel = this.buildPauseMenu();
    this.pausePanel.style.display = 'none';

    this.overlay.appendChild(this.mainPanel);
    this.overlay.appendChild(this.pausePanel);
    parent.appendChild(this.overlay);

    this.switchTab('singleplayer');
  }

  private buildMainMenu(): HTMLDivElement {
    const card = document.createElement('div');
    card.style.cssText = `
      width: 100%; max-width: 620px; max-height: 90vh; overflow-y: auto;
      background: rgba(22, 27, 34, 0.96); border: 1px solid rgba(255,255,255,0.14);
      border-radius: 14px; padding: 26px; box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    `;

    const header = document.createElement('div');
    header.style.cssText = 'text-align: center; margin-bottom: 20px;';
    header.innerHTML = `
      <h1 style="font-size:28px;font-weight:800;letter-spacing:0.6px;color:#f0f6fc;margin-bottom:4px;">VoxelCloud</h1>
      <p style="font-size:13px;color:#8b949e;">Browser Voxel Sandbox &mdash; Single-Player &amp; Cloud Multiplayer</p>
    `;
    card.appendChild(header);

    // Tabs
    const tabs = document.createElement('div');
    tabs.style.cssText = `
      display: grid; grid-template-columns: 1fr 1fr; gap: 8px;
      margin-bottom: 18px; background: rgba(13,17,23,0.65); padding: 4px; border-radius: 9px;
    `;
    this.spTabBtn = this.makeTabButton('Single-Player', () => this.switchTab('singleplayer'));
    this.mpTabBtn = this.makeTabButton('Cloud Multiplayer', () => this.switchTab('multiplayer'));
    tabs.appendChild(this.spTabBtn);
    tabs.appendChild(this.mpTabBtn);
    card.appendChild(tabs);

    // Single-Player Body
    this.spBody = document.createElement('div');
    this.buildSingleplayerTab(this.spBody);
    card.appendChild(this.spBody);

    // Multiplayer Body
    this.mpBody = document.createElement('div');
    this.buildMultiplayerTab(this.mpBody);
    card.appendChild(this.mpBody);

    return card;
  }

  private makeTabButton(text: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.textContent = text;
    btn.type = 'button';
    btn.style.cssText = `
      padding: 10px 14px; border: none; border-radius: 7px; cursor: pointer;
      font-size: 13px; font-weight: 600; transition: background 0.15s, color 0.15s;
    `;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private buildSingleplayerTab(container: HTMLDivElement): void {
    const createBox = document.createElement('form');
    createBox.style.cssText = `
      display: grid; grid-template-columns: 1fr 140px auto; gap: 8px;
      margin-bottom: 16px;
    `;

    this.worldNameInput = document.createElement('input');
    this.worldNameInput.type = 'text';
    this.worldNameInput.placeholder = 'New World Name';
    this.worldNameInput.maxLength = 32;
    this.worldNameInput.value = 'My Survival World';
    this.worldNameInput.style.cssText = this.inputStyle();

    this.worldSeedInput = document.createElement('input');
    this.worldSeedInput.type = 'number';
    this.worldSeedInput.placeholder = 'Seed (optional)';
    this.worldSeedInput.style.cssText = this.inputStyle();

    const createBtn = document.createElement('button');
    createBtn.type = 'submit';
    createBtn.textContent = 'Create & Play';
    createBtn.style.cssText = this.primaryBtnStyle('#238636');

    createBox.appendChild(this.worldNameInput);
    createBox.appendChild(this.worldSeedInput);
    createBox.appendChild(createBtn);
    createBox.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleCreateWorld();
    });

    this.spErrorEl = document.createElement('div');
    this.spErrorEl.style.cssText = 'color:#f85149;font-size:12px;margin-bottom:10px;display:none;';

    this.worldListTitleEl = document.createElement('div');
    this.worldListTitleEl.textContent = 'Saved Worlds (MongoDB / Offline Cache)';
    this.worldListTitleEl.style.cssText = 'font-size:12px;font-weight:600;color:#8b949e;margin-bottom:8px;text-transform:uppercase;letter-spacing:0.6px;';

    this.worldListEl = document.createElement('div');
    this.worldListEl.style.cssText = 'display:flex;flex-direction:column;gap:8px;max-height:290px;overflow-y:auto;';

    container.appendChild(createBox);
    container.appendChild(this.spErrorEl);
    container.appendChild(this.worldListTitleEl);
    container.appendChild(this.worldListEl);
  }

  private buildMultiplayerTab(container: HTMLDivElement): void {
    const form = document.createElement('form');
    form.style.cssText = 'display:flex;flex-direction:column;gap:12px;';

    const userLabel = document.createElement('label');
    userLabel.style.cssText = 'display:flex;flex-direction:column;gap:5px;font-size:12px;color:#8b949e;';
    userLabel.textContent = 'Username (3-16 alphanumeric or _ characters)';
    this.mpUsernameInput = document.createElement('input');
    this.mpUsernameInput.type = 'text';
    this.mpUsernameInput.maxLength = 16;
    this.mpUsernameInput.value = localStorage.getItem('voxelcloud_username') || `Player${Math.floor(100 + Math.random() * 899)}`;
    this.mpUsernameInput.style.cssText = this.inputStyle();
    userLabel.appendChild(this.mpUsernameInput);

    const urlLabel = document.createElement('label');
    urlLabel.style.cssText = 'display:flex;flex-direction:column;gap:5px;font-size:12px;color:#8b949e;';
    urlLabel.textContent = 'Server WebSocket URL';
    this.mpUrlInput = document.createElement('input');
    this.mpUrlInput.type = 'text';
    this.mpUrlInput.value = localStorage.getItem('voxelcloud_ws_url') || defaultWsUrl();
    this.mpUrlInput.style.cssText = this.inputStyle();
    this.mpUrlInput.addEventListener('change', () => {
      void this.checkServerHealth();
    });
    urlLabel.appendChild(this.mpUrlInput);

    this.mpStatusEl = document.createElement('div');
    this.mpStatusEl.style.cssText = `
      padding: 10px 12px; border-radius: 8px; font-size: 13px;
      background: rgba(13,17,23,0.75); border: 1px solid rgba(255,255,255,0.12);
      color: #8b949e;
    `;
    this.mpStatusEl.textContent = 'Checking server status...';

    this.mpFallbackBtn = document.createElement('button');
    this.mpFallbackBtn.type = 'button';
    this.mpFallbackBtn.textContent = 'Play Single-Player Instead';
    this.mpFallbackBtn.style.cssText = `${this.primaryBtnStyle('#1f6feb')} display: none;`;
    this.mpFallbackBtn.addEventListener('click', () => this.switchTab('singleplayer'));

    this.mpErrorEl = document.createElement('div');
    this.mpErrorEl.style.cssText = 'color:#f85149;font-size:12px;display:none;';

    this.mpJoinBtn = document.createElement('button');
    this.mpJoinBtn.type = 'submit';
    this.mpJoinBtn.textContent = 'Join Cloud Server';
    this.mpJoinBtn.style.cssText = this.primaryBtnStyle('#1f6feb');

    form.appendChild(userLabel);
    form.appendChild(urlLabel);
    form.appendChild(this.mpStatusEl);
    form.appendChild(this.mpFallbackBtn);
    form.appendChild(this.mpErrorEl);
    form.appendChild(this.mpJoinBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleJoinMultiplayer();
    });

    container.appendChild(form);
  }

  private buildPauseMenu(): HTMLDivElement {
    const card = document.createElement('div');
    card.style.cssText = `
      width: 100%; max-width: 400px; background: rgba(22, 27, 34, 0.96);
      border: 1px solid rgba(255,255,255,0.14); border-radius: 14px;
      padding: 24px; display: flex; flex-direction: column; gap: 14px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    `;

    const title = document.createElement('h2');
    title.textContent = 'Game Paused';
    title.style.cssText = 'font-size:20px;font-weight:700;text-align:center;color:#f0f6fc;';
    card.appendChild(title);

    this.pauseModeBadge = document.createElement('div');
    this.pauseModeBadge.style.cssText = `
      text-align:center;font-size:12px;padding:6px 10px;border-radius:6px;
      background:rgba(88,166,255,0.14);color:#79c0ff;border:1px solid rgba(88,166,255,0.3);
    `;
    card.appendChild(this.pauseModeBadge);

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.textContent = 'Resume Game';
    resumeBtn.style.cssText = this.primaryBtnStyle('#238636');
    resumeBtn.addEventListener('click', () => this.callbacks.onResumeGame());
    card.appendChild(resumeBtn);

    const rdBox = document.createElement('div');
    rdBox.style.cssText = `
      padding: 12px; border-radius: 8px; background: rgba(13,17,23,0.6);
      border: 1px solid rgba(255,255,255,0.1);
    `;
    const rdHeader = document.createElement('div');
    rdHeader.style.cssText = 'display:flex;justify-content:space-between;font-size:13px;margin-bottom:8px;color:#c9d1d9;';
    const rdLabel = document.createElement('span');
    rdLabel.textContent = 'Render Distance';
    this.pauseRdValue = document.createElement('span');
    this.pauseRdValue.textContent = `${DEFAULT_RENDER_DISTANCE} chunks`;
    rdHeader.appendChild(rdLabel);
    rdHeader.appendChild(this.pauseRdValue);

    this.pauseRdSlider = document.createElement('input');
    this.pauseRdSlider.type = 'range';
    this.pauseRdSlider.min = String(MIN_RENDER_DISTANCE);
    this.pauseRdSlider.max = String(MAX_RENDER_DISTANCE);
    this.pauseRdSlider.value = String(DEFAULT_RENDER_DISTANCE);
    this.pauseRdSlider.style.cssText = 'width:100%;cursor:pointer;';
    this.pauseRdSlider.addEventListener('input', () => {
      const val = Number(this.pauseRdSlider.value);
      this.pauseRdValue.textContent = `${val} chunks`;
      this.callbacks.onRenderDistanceChange(val);
    });
    rdBox.appendChild(rdHeader);
    rdBox.appendChild(this.pauseRdSlider);
    card.appendChild(rdBox);

    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.textContent = 'Save & Switch Mode / Main Menu';
    switchBtn.style.cssText = this.primaryBtnStyle('#30363d');
    switchBtn.addEventListener('click', () => {
      void this.callbacks.onSwitchMode();
    });
    card.appendChild(switchBtn);

    const controls = document.createElement('div');
    controls.style.cssText = 'font-size:11px;color:#8b949e;line-height:1.5;text-align:center;';
    controls.textContent = 'WASD Move · Space Jump · Shift Sprint · LMB Break · RMB Place · 1-9/Scroll Block · F3 Debug · T Chat (MP)';
    card.appendChild(controls);

    return card;
  }

  private inputStyle(): string {
    return `
      padding: 9px 11px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16);
      background: #0d1117; color: #f0f6fc; font-size: 13px; outline: none;
    `;
  }

  private primaryBtnStyle(bg: string): string {
    return `
      padding: 10px 14px; border: 1px solid rgba(255,255,255,0.14); border-radius: 7px;
      background: ${bg}; color: #ffffff; font-size: 13px; font-weight: 600; cursor: pointer;
    `;
  }

  private switchTab(tab: 'singleplayer' | 'multiplayer'): void {
    this.activeTab = tab;
    const isSp = tab === 'singleplayer';
    this.spBody.style.display = isSp ? 'block' : 'none';
    this.mpBody.style.display = isSp ? 'none' : 'block';

    this.spTabBtn.style.background = isSp ? '#238636' : 'transparent';
    this.spTabBtn.style.color = isSp ? '#fff' : '#8b949e';
    this.mpTabBtn.style.background = !isSp ? '#1f6feb' : 'transparent';
    this.mpTabBtn.style.color = !isSp ? '#fff' : '#8b949e';

    if (isSp) {
      this.stopHealthPoll();
      void this.refreshWorldList();
    } else {
      void this.checkServerHealth();
      this.startHealthPoll();
    }
  }

  private startHealthPoll(): void {
    this.stopHealthPoll();
    this.healthPollTimer = window.setInterval(() => {
      void this.checkServerHealth();
    }, 5000);
  }

  private stopHealthPoll(): void {
    if (this.healthPollTimer !== null) {
      window.clearInterval(this.healthPollTimer);
      this.healthPollTimer = null;
    }
  }

  async checkServerHealth(): Promise<void> {
    const endpoint = healthUrlFromWs(this.mpUrlInput.value.trim());
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(endpoint, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as HealthResponse;
      if (data.status !== 'ok') throw new Error('Bad health payload');
      this.mpStatusEl.style.borderColor = 'rgba(63, 185, 80, 0.45)';
      this.mpStatusEl.style.color = '#7ee787';
      this.mpStatusEl.textContent = `Server Online (${data.db.toUpperCase()}) — ${data.players} / ${data.maxPlayers} players (Seed: ${data.seed})`;
      this.mpFallbackBtn.style.display = 'none';
      this.mpJoinBtn.disabled = false;
      this.mpJoinBtn.style.opacity = '1';
    } catch {
      this.mpStatusEl.style.borderColor = 'rgba(248, 81, 73, 0.45)';
      this.mpStatusEl.style.color = '#ff7b72';
      this.mpStatusEl.textContent = 'Server Offline — Unable to reach multiplayer server';
      this.mpFallbackBtn.style.display = 'block';
    } finally {
      window.clearTimeout(timer);
    }
  }

  async refreshWorldList(): Promise<void> {
    this.worldListEl.innerHTML = '';
    try {
      const worlds = await this.db.listWorlds();
      this.worldListTitleEl.textContent =
        this.db.activeBackend === 'mongodb'
          ? 'Saved Worlds (Storage: MongoDB)'
          : 'Saved Worlds (Storage: Offline IndexedDB)';
      if (worlds.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:18px;text-align:center;color:#8b949e;font-size:13px;border:1px dashed rgba(255,255,255,0.12);border-radius:8px;';
        empty.textContent = 'No worlds yet. Create one above!';
        this.worldListEl.appendChild(empty);
        return;
      }

      for (const w of worlds) {
        this.worldListEl.appendChild(this.renderWorldRow(w));
      }
    } catch (err) {
      this.showSpError(err instanceof Error ? err.message : 'Failed to load saved worlds');
    }
  }

  private renderWorldRow(w: WorldRecord): HTMLDivElement {
    const row = document.createElement('div');
    row.style.cssText = `
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 12px; border-radius: 8px; background: rgba(13,17,23,0.75);
      border: 1px solid rgba(255,255,255,0.1);
    `;

    const info = document.createElement('div');
    info.style.cssText = 'min-width:0;';
    const title = document.createElement('div');
    title.textContent = w.name;
    title.style.cssText = 'font-size:14px;font-weight:600;color:#f0f6fc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const meta = document.createElement('div');
    meta.textContent = `Seed: ${w.seed} · Played: ${formatDate(w.lastPlayedAt)}`;
    meta.style.cssText = 'font-size:11px;color:#8b949e;';
    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;flex-shrink:0;';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.textContent = 'Play';
    playBtn.style.cssText = this.primaryBtnStyle('#238636');
    playBtn.addEventListener('click', () => {
      void this.launchSingleplayer(w.id);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.textContent = 'Delete';
    delBtn.style.cssText = this.primaryBtnStyle('#8b2222');
    delBtn.addEventListener('click', () => {
      void this.db.deleteWorld(w.id).then(() => this.refreshWorldList());
    });

    actions.appendChild(playBtn);
    actions.appendChild(delBtn);
    row.appendChild(info);
    row.appendChild(actions);
    return row;
  }

  private async handleCreateWorld(): Promise<void> {
    if (this.busy) return;
    this.spErrorEl.style.display = 'none';

    const name = this.worldNameInput.value.trim() || 'My World';
    const rawSeed = this.worldSeedInput.value.trim();
    const seed = rawSeed !== '' ? Number.parseInt(rawSeed, 10) : Math.floor(Math.random() * 9000000) + 100000;
    if (!Number.isFinite(seed)) {
      this.showSpError('Seed must be a valid number.');
      return;
    }

    this.busy = true;
    try {
      const world = await this.db.createWorld(name, seed);
      await this.callbacks.onPlaySingleplayer(world.id);
    } catch (err) {
      this.showSpError(err instanceof Error ? err.message : 'Failed to create world');
    } finally {
      this.busy = false;
    }
  }

  private async launchSingleplayer(worldId: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.spErrorEl.style.display = 'none';
    try {
      await this.callbacks.onPlaySingleplayer(worldId);
    } catch (err) {
      this.showSpError(err instanceof Error ? err.message : 'Failed to load world');
    } finally {
      this.busy = false;
    }
  }

  private async handleJoinMultiplayer(): Promise<void> {
    if (this.busy) return;
    this.mpErrorEl.style.display = 'none';

    const username = this.mpUsernameInput.value.trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) {
      this.showMpError('Username must be 3-16 alphanumeric or underscore characters.');
      return;
    }
    const url = this.mpUrlInput.value.trim();
    if (!url.startsWith('ws://') && !url.startsWith('wss://')) {
      this.showMpError('Server URL must start with ws:// or wss://');
      return;
    }

    localStorage.setItem('voxelcloud_username', username);
    localStorage.setItem('voxelcloud_ws_url', url);

    this.busy = true;
    this.mpJoinBtn.textContent = 'Connecting...';
    try {
      await this.callbacks.onPlayMultiplayer(url, username);
    } catch (err) {
      this.showMpError(err instanceof Error ? err.message : 'Unable to connect to server');
      void this.checkServerHealth();
    } finally {
      this.mpJoinBtn.textContent = 'Join Cloud Server';
      this.busy = false;
    }
  }

  private showSpError(msg: string): void {
    this.spErrorEl.textContent = msg;
    this.spErrorEl.style.display = 'block';
  }

  private showMpError(msg: string): void {
    this.mpErrorEl.textContent = msg;
    this.mpErrorEl.style.display = 'block';
  }

  showMainMenu(): void {
    this.overlay.style.display = 'flex';
    this.mainPanel.style.display = 'block';
    this.pausePanel.style.display = 'none';
    this.switchTab(this.activeTab);
  }

  showPauseMenu(modeLabel: string, renderDistance: number): void {
    this.stopHealthPoll();
    this.pauseModeBadge.textContent = modeLabel;
    this.pauseRdSlider.value = String(renderDistance);
    this.pauseRdValue.textContent = `${renderDistance} chunks`;
    this.overlay.style.display = 'flex';
    this.mainPanel.style.display = 'none';
    this.pausePanel.style.display = 'flex';
  }

  hideAll(): void {
    this.stopHealthPoll();
    this.overlay.style.display = 'none';
  }

  dispose(): void {
    this.stopHealthPoll();
    this.overlay.remove();
  }
}
