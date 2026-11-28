import * as THREE from 'three';
import { BlockType, getBlockMeta } from '@voxelcloud/shared/blocks';
import {
  DEFAULT_RENDER_DISTANCE,
  PLAYER_EYE_HEIGHT,
  TICK_INTERVAL_MS,
} from '@voxelcloud/shared/constants';
import { TextureAtlas } from './engine/TextureAtlas';
import { World } from './engine/World';
import { Sky } from './engine/Sky';
import { aabbIntersectsBlock, stepPhysics, type PlayerBody } from './engine/Physics';
import { raycastVoxel, type RaycastHit } from './engine/Raycaster';
import { LocalStorageDB } from './session/LocalStorageDB';
import { HybridWorldStore } from './session/WorldStore';
import { LocalSession } from './session/LocalSession';
import { MultiplayerSession } from './session/MultiplayerSession';
import type { WorldSession } from './session/WorldSession';
import { RemotePlayers } from './network/RemotePlayers';
import { HUD } from './ui/HUD';
import { Menu } from './ui/Menu';
import { Chat } from './ui/Chat';

type AppState = 'menu' | 'playing' | 'paused';

const appRoot = document.getElementById('app')!;

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
appRoot.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 360);
camera.rotation.order = 'YXZ';

const atlas = new TextureAtlas();
const world = new World(scene, atlas);
const sky = new Sky(scene);
const remotePlayers = new RemotePlayers(scene);
const localDb = new LocalStorageDB();
const db = new HybridWorldStore(localDb);

const hud = new HUD(appRoot, atlas);
const chat = new Chat(appRoot);

// Wireframe target block highlight
const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004));
const boxMat = new THREE.LineBasicMaterial({ color: 0x111111 });
const highlightBox = new THREE.LineSegments(boxGeo, boxMat);
highlightBox.visible = false;
scene.add(highlightBox);

let appState: AppState = 'menu';
let activeSession: WorldSession | null = null;
let activeLabel = '';
let selfPlayerId = '';
let renderDistance = DEFAULT_RENDER_DISTANCE;

const player: PlayerBody = {
  x: 0.5,
  y: 40,
  z: 0.5,
  vx: 0,
  vy: 0,
  vz: 0,
  yaw: 0,
  pitch: 0,
  onGround: false,
  inWater: false,
};

let currentTarget: RaycastHit | null = null;
let pingMs: number | undefined;
let lastTransformSync = 0;
let lastPingSent = 0;
let fpsAccum = 0;
let fpsFrames = 0;
let currentFps = 60;

const keys = new Set<string>();

function requestLock(): void {
  if (document.pointerLockElement !== renderer.domElement) {
    renderer.domElement.requestPointerLock?.();
  }
}

function exitLock(): void {
  if (document.pointerLockElement) {
    document.exitPointerLock?.();
  }
}

async function startSession(session: WorldSession): Promise<void> {
  if (activeSession) {
    await teardownSession();
  }

  const init = await session.connect();
  activeSession = session;
  activeLabel = init.label;
  selfPlayerId = init.playerId;
  pingMs = undefined;

  player.x = init.spawn[0];
  player.y = init.spawn[1];
  player.z = init.spawn[2];
  player.vx = 0;
  player.vy = 0;
  player.vz = 0;
  player.yaw = init.yaw;
  player.pitch = init.pitch;
  player.onGround = false;

  sky.reset();
  world.init(init.seed, session, renderDistance);
  world.update(player.x, player.z);

  session.onChunkDeltas((cx, cz, deltas) => {
    world.applyChunkDeltas(cx, cz, deltas);
  });

  session.onBlockUpdate((x, y, z, blockId) => {
    world.applyBlockUpdate(x, y, z, blockId);
  });

  if (init.mode === 'multiplayer') {
    remotePlayers.setInitialPlayers(init.initialPlayers ?? [], selfPlayerId);
    session.onPlayersState?.((players) => {
      remotePlayers.applyPlayersState(players, selfPlayerId);
    });
    session.onPlayerJoin?.((p) => {
      if (p.id !== selfPlayerId) {
        remotePlayers.upsertSnapshot(p);
        chat.addSystemMessage(`${p.username} joined the world`);
      }
    });
    session.onPlayerLeave?.((id) => {
      remotePlayers.removePlayer(id);
    });
    session.onChat?.((sender, text) => {
      chat.addMessage(sender, text);
    });
    session.onPong?.((t) => {
      pingMs = performance.now() - t;
    });
    session.onConnectionChange?.((status) => {
      if (status === 'reconnecting') {
        hud.setModeBadge(`${activeLabel} (Reconnecting...)`);
      } else if (status === 'connected') {
        hud.setModeBadge(activeLabel);
      }
    });

    chat.configure(
      true,
      (text) => session.sendChat?.(text),
      () => {
        if (appState === 'playing') requestLock();
      },
    );
  } else {
    remotePlayers.clear();
    chat.configure(false);
  }

  appState = 'playing';
  menu.hideAll();
  hud.show(activeLabel);
  requestLock();
}

async function teardownSession(): Promise<void> {
  exitLock();
  appState = 'menu';
  keys.clear();
  highlightBox.visible = false;
  currentTarget = null;

  if (activeSession) {
    const prev = activeSession;
    activeSession = null;
    await prev.disconnect();
  }

  world.disposeAll();
  remotePlayers.clear();
  chat.configure(false);
  hud.hide();
}

const menu = new Menu(appRoot, db, {
  onPlaySingleplayer: async (worldId) => {
    const session = new LocalSession(db, worldId);
    await startSession(session);
  },
  onPlayMultiplayer: async (serverUrl, username) => {
    const session = new MultiplayerSession(serverUrl, username);
    await startSession(session);
  },
  onResumeGame: () => {
    if (!activeSession) return;
    appState = 'playing';
    menu.hideAll();
    requestLock();
  },
  onRenderDistanceChange: (distance) => {
    renderDistance = distance;
    world.setRenderDistance(distance);
  },
  onSwitchMode: async () => {
    await teardownSession();
    menu.showMainMenu();
  },
});

// Expose memory hygiene diagnostics for verification
(window as unknown as Record<string, unknown>).__VOXELCLOUD_DEBUG__ = {
  getGeometryCount: () => renderer.info.memory.geometries,
  getLoadedChunks: () => world.getLoadedChunkCount(),
  getState: () => appState,
};

// Event Listeners
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  if (!locked && appState === 'playing' && !chat.isOpen() && activeSession) {
    appState = 'paused';
    keys.clear();
    menu.showPauseMenu(activeLabel, renderDistance);
  }
});

document.addEventListener('mousemove', (e) => {
  if (appState !== 'playing' || document.pointerLockElement !== renderer.domElement) return;
  const sensitivity = 0.0022;
  player.yaw -= e.movementX * sensitivity;
  player.pitch = THREE.MathUtils.clamp(
    player.pitch - e.movementY * sensitivity,
    -Math.PI / 2 + 0.01,
    Math.PI / 2 - 0.01,
  );
});

renderer.domElement.addEventListener('mousedown', (e) => {
  if (appState !== 'playing' || !activeSession) return;
  if (chat.isOpen()) return;

  if (document.pointerLockElement !== renderer.domElement) {
    requestLock();
    return;
  }

  if (!currentTarget) return;

  if (e.button === 0) {
    // Left-click: break non-bedrock block
    const meta = getBlockMeta(currentTarget.blockId);
    if (meta.breakable) {
      activeSession.setBlock(currentTarget.x, currentTarget.y, currentTarget.z, BlockType.AIR);
    }
  } else if (e.button === 2) {
    // Right-click: place selected block
    const px = currentTarget.x + currentTarget.nx;
    const py = currentTarget.y + currentTarget.ny;
    const pz = currentTarget.z + currentTarget.nz;
    if (aabbIntersectsBlock(player.x, player.y, player.z, px, py, pz)) {
      return;
    }
    const existing = world.getBlock(px, py, pz);
    if (existing === BlockType.AIR || getBlockMeta(existing).liquid) {
      activeSession.setBlock(px, py, pz, hud.getSelectedBlock());
    }
  }
});

renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('wheel', (e) => {
  if (appState !== 'playing' || chat.isOpen()) return;
  const dir = e.deltaY > 0 ? 1 : -1;
  hud.setSelectedSlot(hud.getSelectedSlot() + dir);
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'F3') {
    e.preventDefault();
    hud.toggleF3();
    return;
  }

  if (appState === 'menu') return;

  if (chat.isOpen()) return;

  if (
    activeSession?.mode === 'multiplayer' &&
    appState === 'playing' &&
    (e.code === 'KeyT' || e.code === 'Enter')
  ) {
    e.preventDefault();
    keys.clear();
    exitLock();
    chat.openInput();
    return;
  }

  if (e.code === 'Escape') {
    if (appState === 'paused') {
      e.preventDefault();
      appState = 'playing';
      menu.hideAll();
      requestLock();
    }
    return;
  }

  if (e.code >= 'Digit1' && e.code <= 'Digit9') {
    hud.setSelectedSlot(Number(e.code.slice(5)) - 1);
  }

  keys.add(e.code);
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
});

let lastTime = performance.now();

function animate(now: number): void {
  requestAnimationFrame(animate);

  const dt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;

  fpsAccum += dt;
  fpsFrames++;
  if (fpsAccum >= 0.4) {
    currentFps = fpsFrames / fpsAccum;
    fpsAccum = 0;
    fpsFrames = 0;
  }

  if (activeSession && appState !== 'menu') {
    const isSingleplayerPaused = activeSession.mode === 'singleplayer' && appState === 'paused';

    // Update sky (pauses in SP pause menu, continues in MP)
    sky.update(dt, isSingleplayerPaused, player.x, player.y, player.z, renderDistance);

    // Stream chunks around player
    world.update(player.x, player.z);

    // Step physics when not paused in Single-Player (and keep running in MP unless chat/paused inputs zeroed)
    if (!isSingleplayerPaused) {
      const canMove = appState === 'playing' && !chat.isOpen();
      const forward = canMove
        ? (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0)
        : 0;
      const strafe = canMove
        ? (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0)
        : 0;
      const jump = canMove && keys.has('Space');
      const sprint = canMove && (keys.has('ShiftLeft') || keys.has('ShiftRight'));

      if (world.isChunkReadyAt(player.x, player.z)) {
        stepPhysics(
          player,
          { forward, strafe, jump, sprint },
          dt,
          (x, y, z) => world.getBlock(x, y, z),
        );
      }
    }

    // Update camera
    camera.position.set(player.x, player.y + PLAYER_EYE_HEIGHT, player.z);
    camera.rotation.y = player.yaw;
    camera.rotation.x = player.pitch;

    // Update target block highlight
    if (appState === 'playing' && !chat.isOpen()) {
      const dir = new THREE.Vector3(0, 0, -1).applyEuler(camera.rotation);
      currentTarget = raycastVoxel(
        camera.position.x,
        camera.position.y,
        camera.position.z,
        dir.x,
        dir.y,
        dir.z,
        (x, y, z) => world.getBlock(x, y, z),
      );
      if (currentTarget) {
        highlightBox.visible = true;
        highlightBox.position.set(
          currentTarget.x + 0.5,
          currentTarget.y + 0.5,
          currentTarget.z + 0.5,
        );
      } else {
        highlightBox.visible = false;
      }
    } else {
      highlightBox.visible = false;
      currentTarget = null;
    }

    // Sync player transform at 20 Hz
    if (now - lastTransformSync >= TICK_INTERVAL_MS) {
      lastTransformSync = now;
      activeSession.updatePlayerTransform(player.x, player.y, player.z, player.yaw, player.pitch);
    }

    // Remote players & ping in Multiplayer
    if (activeSession.mode === 'multiplayer') {
      remotePlayers.update(dt);
      if (now - lastPingSent >= 2000) {
        lastPingSent = now;
        activeSession.sendPing?.(now);
      }
    }

    hud.updateDebug({
      mode: activeSession.mode,
      fps: currentFps,
      x: player.x,
      y: player.y,
      z: player.z,
      meshMs: world.lastMeshMs,
      loadedChunks: world.getLoadedChunkCount(),
      timeLabel: sky.getTimeLabel(),
      pingMs,
      playerCount: remotePlayers.getCount() + 1,
    });
  }

  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
