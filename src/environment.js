import * as THREE from 'three';

// Sky, sun, fog, time of day and weather (rain/snow with reduced grip).

const TIMES = {
  morning: { sun: [0.5, 0.35, 0.6], sky: 0xbcd7ee, fog: 0xc9dcec, sunCol: 0xffe0b0, amb: 0.75, night: false },
  noon: { sun: [0.25, 0.9, 0.2], sky: 0x9ec8ef, fog: 0xc4d7e6, sunCol: 0xffffff, amb: 0.95, night: false },
  sunset: { sun: [-0.8, 0.18, 0.3], sky: 0xe8a06a, fog: 0xd9a37c, sunCol: 0xff9a4d, amb: 0.6, night: false },
  night: { sun: [0.2, 0.4, -0.5], sky: 0x0d1524, fog: 0x0c1320, sunCol: 0x334466, amb: 0.16, night: true },
};

export class Environment {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    this.hemi = new THREE.HemisphereLight(0xcfe5ff, 0x51604f, 1);
    scene.add(this.sun, this.hemi);
    scene.fog = new THREE.Fog(0xc4d7e6, 300, 2200);
    this.gripMul = 1;
    this.night = false;
    this.weather = 'clear';
    this.timeMode = 'noon';
    this._buildPrecip();
    this.apply();
  }

  _buildPrecip() {
    const N = 1600;
    this.precipN = N;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 120;
      pos[i * 3 + 1] = Math.random() * 60;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 120;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.rainMat = new THREE.PointsMaterial({
      color: 0xaac4dd, size: 0.14, transparent: true, opacity: 0.7, sizeAttenuation: true,
    });
    this.snowMat = new THREE.PointsMaterial({
      color: 0xffffff, size: 0.32, transparent: true, opacity: 0.95, sizeAttenuation: true,
    });
    this.precip = new THREE.Points(geo, this.rainMat);
    this.precip.visible = false;
    this.precip.frustumCulled = false;
    this.scene.add(this.precip);
  }

  setTime(mode) { this.timeMode = mode; this.apply(); }
  setWeather(w) { this.weather = w; this.apply(); }

  resolveTime() {
    if (this.timeMode !== 'real') return this.timeMode;
    const h = new Date().getHours();
    if (h >= 6 && h < 10) return 'morning';
    if (h >= 10 && h < 17) return 'noon';
    if (h >= 17 && h < 20) return 'sunset';
    return 'night';
  }

  apply() {
    const t = TIMES[this.resolveTime()];
    this.night = t.night;
    this.sun.color.set(t.sunCol);
    this.sun.position.set(t.sun[0] * 500, t.sun[1] * 500, t.sun[2] * 500);
    this.sun.intensity = t.night ? 0.25 : 2.2;
    this.hemi.intensity = t.amb;

    let sky = new THREE.Color(t.sky), fog = new THREE.Color(t.fog);
    let fogFar = 2200;
    this.gripMul = 1;
    if (this.weather === 'rain') {
      sky.lerp(new THREE.Color(0x4a5560), 0.55);
      fog.lerp(new THREE.Color(0x505962), 0.5);
      fogFar = 1100;
      this.gripMul = 0.8;
      this.sun.intensity *= 0.45;
    } else if (this.weather === 'snow') {
      sky.lerp(new THREE.Color(0xd8dee6), 0.7);
      fog.lerp(new THREE.Color(0xe0e5ec), 0.75);
      fogFar = 850;
      this.gripMul = 0.55;
      this.sun.intensity *= 0.6;
    }
    if (t.night) { sky = new THREE.Color(t.sky); fogFar = Math.min(fogFar, 1400); }
    this.scene.background = sky;
    this.scene.fog.color.copy(fog);
    this.scene.fog.far = fogFar;
    this.scene.fog.near = this.weather === 'clear' ? 400 : 120;

    this.precip.visible = this.weather !== 'clear';
    this.precip.material = this.weather === 'snow' ? this.snowMat : this.rainMat;
  }

  update(dt, playerPos) {
    if (this.timeMode === 'real' && (this._rt = (this._rt || 0) + dt) > 30) {
      this._rt = 0; this.apply();
    }
    if (this.precip.visible) {
      const pos = this.precip.geometry.attributes.position;
      const speed = this.weather === 'snow' ? 7 : 42;
      const drift = this.weather === 'snow' ? 3 : 0.5;
      for (let i = 0; i < this.precipN; i++) {
        let y = pos.getY(i) - speed * dt;
        if (y < 0) {
          y = 50 + Math.random() * 10;
          pos.setX(i, (Math.random() - 0.5) * 120);
          pos.setZ(i, (Math.random() - 0.5) * 120);
        }
        pos.setY(i, y);
        pos.setX(i, pos.getX(i) + Math.sin(y * 0.5 + i) * drift * dt);
      }
      pos.needsUpdate = true;
      this.precip.position.set(playerPos.x, playerPos.y, playerPos.z);
    }
  }
}
