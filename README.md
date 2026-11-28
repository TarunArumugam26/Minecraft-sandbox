# VoxelCloud

A browser-native 3D voxel sandbox built with **TypeScript**, **Three.js (WebGL2)**, **Web Workers**, **Express + WebSockets**, and **MongoDB**. Switch seamlessly between **Single-Player** and **Cloud Multiplayer** from the in-game menu without refreshing the page.

---

## Features

- **Dual-Mode Architecture (`WorldSession`)**: Single-Player (`LocalSession`) and Multiplayer (`MultiplayerSession`) share one unified engine, renderer, physics, and HUD pipeline.
- **Seed + Delta Persistence**: Terrain is generated deterministically from a numeric seed using 2D/3D Simplex noise (rolling hills, caves, beaches, sea-level water, and cross-chunk oak trees). Only modified voxels are persisted.
- **MongoDB + Offline Fallback**:
  - **Single-Player** persists worlds, player transforms, and chunk deltas to **MongoDB** via the backend REST API when online, and automatically falls back to browser **IndexedDB** (`voxelcloud_sp_v1`) when offline.
  - **Multiplayer** persists shared world chunk deltas and returning player positions in **MongoDB**, with an authoritative 20 Hz WebSocket server.
- **Off-Thread Chunk Meshing**: Web Worker pool with transferable typed arrays, cross-chunk face culling, 4-level baked vertex ambient occlusion, and separate opaque/transparent passes (`WATER`, `GLASS`).
- **Procedural Pixel-Art Atlas**: Zero external image assets; 16x16 block textures generated procedurally onto a `THREE.NearestFilter` canvas atlas.
- **Controls & UI**: Pointer Lock FPS look, `0.6 × 1.8 × 0.6` axis-separated AABB collision, 3D DDA voxel raycasting, day/night cycle, adjustable render distance (`4–10` chunks), `F3` debug overlay, and XSS-safe multiplayer chat.

---
│           ├── HUD.ts                 # Crosshair, 9-slot hotbar, F3 overlay


│           └── Chat.ts                # Multiplayer chat overlay


├── server/


│   └── src/


│       ├── index.ts       # Express REST API, WS entrypoint, graceful shutdown


│       ├── GameServer.ts  # 20 Hz tick loop & interest-managed broadcasts


│       ├── ChunkStore.ts  # Hot delta cache + debounced MongoDB flush


│       ├── Validation.ts  # Reach, bounds, bedrock, and rate-limit checks


│       └── db.ts          # MongoDB persistence (worlds, chunk_deltas, players)


├── docker/


│   ├── Dockerfile.client  # Multi-stage Vite build -> Nginx


│   ├── Dockerfile.server  # Multi-stage Node TS build -> slim production image


│   └── nginx.conf         # Static SPA + /api and /ws reverse proxy


├── docker-compose.yml


├── .env.example


└── package.json

---


### 2. Run Locally (Development)



npm install


npm run typecheck



Start the backend and frontend in separate terminals:



# Terminal 1 (Express + WebSocket + MongoDB on port 3001)


npm run dev:server



# Terminal 2 (Vite dev server on port 5173, proxies /api and /ws to :3001)


npm run dev:client



Open **http://localhost:5173**.

### 3. Run with Docker Compose (Production Stack)



docker compose up -d --build



This starts `mongo`, `server`, and `client` (Nginx). Open **http://localhost:8080**.

To stop the stack while keeping MongoDB data:



docker compose down



---



docker compose down


---

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| `Mouse` | Look around (Pointer Lock) |
| `Space` | Jump / Swim up |
| `Shift` | Sprint |
| `Left Click` | Break block (except Bedrock) |
| `Right Click` | Place selected block |
| `1`–`9` / `Scroll` | Select hotbar block |
| `F3` | Toggle debug overlay (FPS, XYZ, Chunk, Ping, Players) |
| `T` or `Enter` | Open chat (Multiplayer only) |
| `Esc` | Pause menu / Adjust render distance / Switch mode |

---

## Scripts & Endpoints

### Root Workspace Scripts

- `npm run typecheck` — Typecheck `shared`, `client`, and `server`
- `npm run build` — Build all workspaces (`shared` -> `client` -> `server`)
- `npm run dev:server` — Run backend in watch mode (`tsx`)
- `npm run dev:client` — Run Vite dev server
- `npm run start:server` — Run compiled production server (`node dist/index.js`)

### Server Endpoints

- `GET /api/health` — Returns `{ status, db, players, maxPlayers, seed }`
- `GET /api/worlds` — List Single-Player worlds stored in MongoDB
- `POST /api/worlds` — Create a new Single-Player world
- `GET /api/worlds/:id` — Fetch world metadata
- `PUT /api/worlds/:id/meta` — Update world player transform & timestamp
- `DELETE /api/worlds/:id` — Delete world and its `chunk_deltas`
- `POST /api/worlds/:id/chunks/query` — Load chunk delta batches
- `POST /api/worlds/:id/chunks/batch` — Save dirty chunk deltas & player transform
- `WS /ws` — Multiplayer WebSocket endpoint (`JOIN`, `MOVE`, `BLOCK_SET`, `REQUEST_CHUNKS`, `CHAT`, `PING`)
