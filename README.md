# Minecraft-sandbox
Browser-based 3D voxel sandbox supporting Single-Player and Cloud Multiplayer with MongoDB persistence (local MongoDB, Docker MongoDB, or MongoDB Atlas) and automatic offline IndexedDB fallback.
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
## Tech Stack
| Layer | Technology |
| --- | --- |
| Frontend | TypeScript, Vite, Three.js (WebGL2), Web Workers |
| Offline Fallback | IndexedDB (`voxelcloud_sp_v1`) |
| Backend | Node.js, Express, `ws` (WebSocket) |
| Database | MongoDB (local, Docker, or MongoDB Atlas) |
| Deployment | Docker, Docker Compose, Nginx |
---
## Project Structure
```text
