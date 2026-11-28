import * as THREE from 'three';
import { CHUNK_SIZE } from '@voxelcloud/shared/constants';

const DAY_DURATION_SEC = 240;

const COLOR_NIGHT = new THREE.Color('#0b1020');
const COLOR_DAWN = new THREE.Color('#e08a58');
const COLOR_DAY = new THREE.Color('#7ec0ee');
const COLOR_DUSK = new THREE.Color('#d46a4e');

export class Sky {
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunMesh: THREE.Mesh;
  private readonly skyColor = new THREE.Color();
  private timeOfDay = 0.28; // Start in bright morning

  constructor(private readonly scene: THREE.Scene) {
    this.hemiLight = new THREE.HemisphereLight('#d9eeff', '#4b4034', 0.85);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff6e5', 1.15);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    const sunGeo = new THREE.BoxGeometry(10, 10, 10);
    const sunMat = new THREE.MeshBasicMaterial({ color: '#fff3b0', fog: false });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.scene.add(this.sunMesh);

    this.scene.background = this.skyColor.copy(COLOR_DAY);
    this.scene.fog = new THREE.Fog(COLOR_DAY.getHex(), 55, 115);
  }

  reset(): void {
    this.timeOfDay = 0.28;
  }

  update(dt: number, paused: boolean, playerX: number, playerY: number, playerZ: number, renderDistance: number): void {
    if (!paused) {
      this.timeOfDay = (this.timeOfDay + dt / DAY_DURATION_SEC) % 1;
    }

    const angle = this.timeOfDay * Math.PI * 2;
    const sunY = Math.sin(angle);
    const sunX = Math.cos(angle);
    const sunZ = 0.25;

    const dist = 160;
    this.sunMesh.position.set(
      playerX + sunX * dist,
      playerY + sunY * dist,
      playerZ + sunZ * dist,
    );
    this.sunMesh.visible = sunY > -0.15;

    this.sunLight.position.set(
      playerX + sunX * 80,
      playerY + Math.max(sunY, 0.15) * 80,
      playerZ + sunZ * 40,
    );
    this.sunLight.target.position.set(playerX, playerY, playerZ);
    this.sunLight.target.updateMatrixWorld();

    // Smooth sky color interpolation
    if (sunY >= 0.2) {
      this.skyColor.copy(COLOR_DAY);
    } else if (sunY > -0.15) {
      const t = (sunY + 0.15) / 0.35;
      const horizon = sunX >= 0 ? COLOR_DAWN : COLOR_DUSK;
      if (t < 0.5) {
        this.skyColor.copy(COLOR_NIGHT).lerp(horizon, t * 2);
      } else {
        this.skyColor.copy(horizon).lerp(COLOR_DAY, (t - 0.5) * 2);
      }
    } else {
      this.skyColor.copy(COLOR_NIGHT);
    }

    const dayFactor = THREE.MathUtils.clamp((sunY + 0.2) / 0.5, 0, 1);
    this.sunLight.intensity = 0.12 + dayFactor * 1.05;
    this.hemiLight.intensity = 0.28 + dayFactor * 0.62;

    this.scene.background = this.skyColor;
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(this.skyColor);
      const maxFog = Math.max(36, renderDistance * CHUNK_SIZE - 4);
      this.scene.fog.near = maxFog * 0.45;
      this.scene.fog.far = maxFog;
    }
  }

  getTimeLabel(): string {
    const hours = Math.floor(((this.timeOfDay + 0.25) % 1) * 24);
    const mins = Math.floor((((this.timeOfDay + 0.25) % 1) * 24 - hours) * 60);
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
  }

  dispose(): void {
    this.sunMesh.geometry.dispose();
    (this.sunMesh.material as THREE.Material).dispose();
    this.scene.remove(this.sunMesh, this.sunLight, this.sunLight.target, this.hemiLight);
  }
}
