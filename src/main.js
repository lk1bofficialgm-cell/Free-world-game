import * as THREE from 'three';
import './style.css';
import { loadMap } from './mapdata.js';
import { buildWorld } from './world.js';
import { Vehicle } from './vehicle.js';
import { CARS } from './cars.js';
import { Controls, isTouchDevice } from './controls.js';
import { Environment } from './environment.js';
import { Pedestrians } from './peds.js';
import { Traffic } from './traffic.js';
import { MiniMap } from './minimap.js';
import { UI } from './ui.js';
import { GameAudio } from './audio.js';
import { ModeRunner, buildSpawns, buildTrials, buildChallenges } from './modes.js';
import { state } from './state.js';

const DRAW_DIST = [700, isTouchDevice ? 900 : 1400, 1800];

class Game {
  constructor() {
    this.driving = false;
    this.paused = false;
    this.photoMode = false;
    this.camMode = 0; // 0 chase, 1 near, 2 hood
    this.renderer = new THREE.WebGLRenderer({
      antialias: !isTouchDevice, powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, isTouchDevice ? 2 : 2));
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    document.getElementById('app').appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.5, 4000);
    this.camera.position.set(0, 60, 60);
    this.clock = new THREE.Clock();

    this.controls = new Controls();
    this.controls.onAction = (a) => this.onAction(a);
    this.audio = new GameAudio();
    this.ui = new UI(this);

    addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(innerWidth, innerHeight);
      if (document.getElementById('bigmap').classList.contains('show')) this.ui.resizeBigMap();
    });

    // start audio on first interaction (browser autoplay policy)
    const startAudio = () => {
      this.audio.start();
      this.audio.setEnabled(state.sound === 1);
      removeEventListener('pointerdown', startAudio);
      removeEventListener('keydown', startAudio);
    };
    addEventListener('pointerdown', startAudio);
    addEventListener('keydown', startAudio);
  }

  async init() {
    this.map = await loadMap((f, m) => this.ui.setLoad(f, m));
    this.ui.setLoad(0.78, 'Building Naugatuck in 3D…');
    await new Promise((r) => setTimeout(r, 30)); // let the loading bar paint
    this.env = new Environment(this.scene, this.camera);
    this.world = buildWorld(this.scene, this.map);
    this.minimap = new MiniMap(this.map);
    this.peds = new Pedestrians(this.scene, this.map, 48);
    this.traffic = new Traffic(this.scene, this.map);
    this.modeRunner = new ModeRunner(this.scene, this.map, this.ui);

    this.spawns = buildSpawns(this.map);
    this.trials = buildTrials(this.map);
    this.challenges = buildChallenges(this.map);
    this.ui.populateModes(this.spawns, this.trials, this.challenges);

    this.vehicle = new Vehicle(this.scene, this.map, CARS[state.carIndex], state.paint);
    this.applyGarage();
    const s0 = this.spawns[0] || { x: 0, z: 0, heading: 0 };
    this.vehicle.resetAt(s0.x, s0.z, s0.heading);
    this.applySettings();

    this.ui.setLoad(1, 'Ready');
    this.ui.hideLoading();
    document.getElementById('menu').classList.add('show');
    this.renderer.setAnimationLoop(() => this.tick());
  }

  applySettings() {
    this.env.setTime(state.time);
    this.setWeather(state.weather);
    this.setTraffic(state.traffic);
    this.peds.setVisible(state.peds === 1);
    this.audio.setEnabled(state.sound === 1);
    this.controls.tiltMode = state.steer === 'tilt';
    this.ui.syncSettings();
  }

  applyGarage() {
    if (!this.vehicle) return;
    const def = CARS[state.carIndex];
    if (this.vehicle.def !== def) {
      // swap the car in place
      const { pos, heading } = this.vehicle;
      this.scene.remove(this.vehicle.mesh);
      this.vehicle = new Vehicle(this.scene, this.map, def, state.paint || def.color);
      this.vehicle.resetAt(pos.x, pos.z, heading);
    } else if (state.paint) this.vehicle.setPaintHex(state.paint);
    this.vehicle.tune = {
      speed: state.tune.speed / 100,
      accel: state.tune.accel / 100,
      handling: state.tune.handling / 100,
    };
  }

  setTraffic(d) { this.traffic.setDensity(d); }
  setWeather(w) { this.env.setWeather(w); }

  // ---- flow ----
  startFreeDrive(spawn) {
    this.modeRunner.stop();
    if (spawn) this.vehicle.resetAt(spawn.x, spawn.z, spawn.heading);
    this.beginDriving();
  }

  startTrial(t) { this.beginDriving(); this.modeRunner.startTrial(t, this.vehicle); }
  startChallenge(c) { this.beginDriving(); this.modeRunner.startChallenge(c, this.vehicle); }

  beginDriving() {
    this.driving = true;
    this.paused = false;
    this.ui.setHud(true);
    this.ui.setTouch(isTouchDevice);
  }

  toMainMenu() {
    this.driving = false;
    this.modeRunner.stop();
    this.ui.setHud(false);
    this.ui.setTouch(false);
    this.ui.show('menu');
  }

  setPaused(p) {
    this.paused = p;
    if (p) this.ui.show('pause');
  }

  togglePause() {
    if (!this.driving) return;
    if (this.paused) { this.ui.hideAll(); this.setPaused(false); }
    else this.setPaused(true);
  }

  cycleCamera() { this.camMode = (this.camMode + 1) % 3; }

  resetCar() {
    this.vehicle.resetToRoad();
    this.ui.toast('Car reset');
  }

  onAction(a) {
    if (a === 'pause') {
      if (this.photoMode) this.exitPhotoMode();
      else this.togglePause();
    }
    if (!this.driving || this.paused || this.photoMode) return;
    if (a === 'camera') this.cycleCamera();
    if (a === 'reset') this.resetCar();
    if (a === 'map') this.ui.toggleBigMap();
  }

  // ---- photo mode ----
  enterPhotoMode() {
    this.photoMode = true;
    this.paused = true;
    this.photo = { yaw: this.vehicle.heading + 2.6, pitch: 0.35, dist: 9 };
    document.getElementById('photobar').classList.add('show');
    this.ui.setHud(false);
    this.ui.setTouch(false);
    const el = this.renderer.domElement;
    this._photoDrag = null;
    this._pmDown = (e) => { this._photoDrag = { x: e.clientX, y: e.clientY }; };
    this._pmMove = (e) => {
      if (!this._photoDrag) return;
      this.photo.yaw -= (e.clientX - this._photoDrag.x) * 0.008;
      this.photo.pitch = Math.max(0.05, Math.min(1.3, this.photo.pitch + (e.clientY - this._photoDrag.y) * 0.005));
      this._photoDrag = { x: e.clientX, y: e.clientY };
    };
    this._pmUp = () => { this._photoDrag = null; };
    this._pmWheel = (e) => {
      this.photo.dist = Math.max(4, Math.min(40, this.photo.dist * (e.deltaY > 0 ? 1.1 : 0.9)));
    };
    el.addEventListener('pointerdown', this._pmDown);
    el.addEventListener('pointermove', this._pmMove);
    addEventListener('pointerup', this._pmUp);
    el.addEventListener('wheel', this._pmWheel, { passive: true });
  }

  exitPhotoMode() {
    this.photoMode = false;
    this.paused = false;
    document.getElementById('photobar').classList.remove('show');
    this.ui.setHud(true);
    this.ui.setTouch(isTouchDevice);
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this._pmDown);
    el.removeEventListener('pointermove', this._pmMove);
    removeEventListener('pointerup', this._pmUp);
    el.removeEventListener('wheel', this._pmWheel);
  }

  snapPhoto() {
    this.renderer.render(this.scene, this.camera);
    this.renderer.domElement.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `naugatuck-drive-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      this.ui.toast('Photo saved 📸');
    });
  }

  // ---- camera ----
  updateCamera(dt) {
    const v = this.vehicle;
    if (this.photoMode) {
      const p = this.photo;
      const cx = v.pos.x + Math.sin(p.yaw) * Math.cos(p.pitch) * p.dist;
      const cz = v.pos.z + Math.cos(p.yaw) * Math.cos(p.pitch) * p.dist;
      const cy = v.pos.y + Math.sin(p.pitch) * p.dist + 0.8;
      this.camera.position.set(cx, Math.max(cy, this.map.heightAt(cx, cz) + 0.5), cz);
      this.camera.lookAt(v.pos.x, v.pos.y + 1, v.pos.z);
      return;
    }
    const speed = Math.abs(v.speed);
    const cfg = [
      { back: 7.5 + speed * 0.09, up: 3.1 + speed * 0.02, look: 1.2 },
      { back: 5, up: 1.9, look: 1.0 },
      { back: -0.4, up: 1.25, look: 1.1 }, // hood
    ][this.camMode];
    const sin = Math.sin(v.heading), cos = Math.cos(v.heading);
    const tx = v.pos.x - sin * cfg.back;
    const tz = v.pos.z - cos * cfg.back;
    let ty = v.pos.y + cfg.up;
    if (this.camMode !== 2) ty = Math.max(ty, this.map.heightAt(tx, tz) + 1.2);
    const k = this.camMode === 2 ? 1 : Math.min(1, dt * 5);
    this.camera.position.lerp(new THREE.Vector3(tx, ty, tz), k);
    this.camera.lookAt(v.pos.x + sin * 6, v.pos.y + cfg.look, v.pos.z + cos * 6);
  }

  // ---- main loop ----
  tick() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const input = this.controls.read();

    if (this.driving && !this.paused) {
      this.vehicle.update(dt, input, this.env);
      const hit = this.traffic.collidePlayer(this.vehicle);
      if (hit && hit.force > 3) this.vehicle.applyDamage(hit.nx, hit.nz, Math.min(1, hit.force / 22));
      this.traffic.update(dt, this.vehicle);
      this.peds.update(dt, this.vehicle);
      this.modeRunner.update(dt, this.vehicle);
      this.audio.update(this.vehicle, input);

      if (this.vehicle.leftTown && !this._leftToastAt) {
        this._leftToastAt = performance.now();
        this.ui.toast("🛑 You're leaving Naugatuck — turning you around!");
      }
      if (!this.vehicle.leftTown && this._leftToastAt &&
          performance.now() - this._leftToastAt > 4000) this._leftToastAt = 0;

      // HUD
      this.ui.setSpeed(this.vehicle.speed * 2.237);
      const road = this.vehicle.currentRoad;
      this.ui.setStreet(road
        ? (road.ref ? `${road.name || 'Route ' + road.ref}${road.name ? ` · Rt ${road.ref}` : ''}` : road.name || 'Unnamed road')
        : 'Off road · Naugatuck');
      this.minimap.draw(document.getElementById('minimap'), this.vehicle, this.modeRunner.markers());
      const big = document.getElementById('bigmap');
      if (big.classList.contains('show')) {
        this.minimap.drawBig(document.getElementById('bigmap-canvas'),
          this.vehicle, this.modeRunner.markers(), this.ui.bigView);
      }
    } else if (this.driving && this.photoMode) {
      // photo mode: world stays still, camera orbits
    }

    this.vehicle?.setHeadlights(this.env?.night || this.env?.weather !== 'clear');
    this.env?.update(dt, this.vehicle ? this.vehicle.pos : this.camera.position);
    this.world?.update(this.vehicle ? this.vehicle.pos : this.camera.position, DRAW_DIST[state.draw]);
    if (this.vehicle) this.updateCamera(dt);
    this.renderer.render(this.scene, this.camera);
  }
}

// ---- boot ----
const game = new Game();
window.game = game; // handy for debugging / console tinkering
game.init().catch((e) => {
  document.getElementById('loadmsg').textContent = `Failed to load: ${e.message}`;
  console.error(e);
});

// PWA service worker (production only, so dev stays cache-free)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
