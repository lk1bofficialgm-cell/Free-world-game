import { CARS, PAINTS } from './cars.js';
import { state, save, savePreset, loadPreset, bestTime } from './state.js';
import { fmtTime } from './modes.js';

// DOM UI: menus, HUD, settings, garage, mode lists, toast. The game object
// (main.js) passes callbacks; this file owns all element wiring.

const $ = (id) => document.getElementById(id);

export class UI {
  constructor(game) {
    this.game = game;
    this.overlays = ['menu', 'garage', 'modes', 'settings', 'pause', 'bigmap'];
    this._toastTimer = 0;

    // nav: every [data-back] button returns to the previous overlay
    this.stack = [];
    document.querySelectorAll('[data-back]').forEach((b) =>
      b.addEventListener('click', () => this.back()));

    $('btn-drive').onclick = () => { this.hideAll(); game.startFreeDrive(); };
    $('btn-modes').onclick = () => this.show('modes');
    $('btn-garage').onclick = () => this.show('garage');
    $('btn-settings').onclick = () => this.show('settings');
    $('btn-resume').onclick = () => { this.hideAll(); game.setPaused(false); };
    $('pause-modes').onclick = () => this.show('modes');
    $('pause-garage').onclick = () => this.show('garage');
    $('pause-settings').onclick = () => this.show('settings');
    $('btn-quit').onclick = () => { this.hideAll(); game.toMainMenu(); };
    $('btn-photo').onclick = () => { this.hideAll(); game.enterPhotoMode(); };
    $('photo-exit').onclick = () => game.exitPhotoMode();
    $('photo-snap').onclick = () => game.snapPhoto();

    $('btn-pause').onclick = () => game.togglePause();
    $('btn-cam').onclick = () => game.cycleCamera();
    $('btn-reset').onclick = () => game.resetCar();
    $('btn-bigmap').onclick = () => this.toggleBigMap();

    // garage
    this.carIndex = state.carIndex;
    $('car-prev').onclick = () => this.setCar((this.carIndex + CARS.length - 1) % CARS.length);
    $('car-next').onclick = () => this.setCar((this.carIndex + 1) % CARS.length);
    $('garage-drive').onclick = () => { this.hideAll(); game.startFreeDrive(); };
    const sw = $('paint-swatches');
    PAINTS.forEach((hex) => {
      const b = document.createElement('button');
      b.className = 'swatch';
      b.style.background = hex;
      b.onclick = () => {
        state.paint = hex; save();
        sw.querySelectorAll('.swatch').forEach((s) => s.classList.remove('on'));
        b.classList.add('on');
        game.applyGarage();
      };
      sw.appendChild(b);
    });
    for (const k of ['speed', 'accel', 'handling']) {
      const el = $(`tune-${k}`);
      el.value = state.tune[k];
      el.oninput = () => { state.tune[k] = +el.value; save(); game.applyGarage(); };
    }
    this.setCar(this.carIndex);

    // settings segments
    this.bindSeg('set-traffic', 'traffic', (v) => game.setTraffic(+v));
    this.bindSeg('set-time', 'time', (v) => game.env.setTime(v));
    this.bindSeg('set-weather', 'weather', (v) => game.setWeather(v));
    this.bindSeg('set-peds', 'peds', (v) => game.peds.setVisible(+v === 1));
    this.bindSeg('set-sound', 'sound', (v) => game.audio.setEnabled(+v === 1));
    this.bindSeg('set-draw', 'draw', () => {});
    this.bindSeg('set-steer', 'steer', async (v) => {
      if (v === 'tilt') {
        const ok = await game.controls.enableTilt();
        if (!ok) { this.toast('Tilt not available — using buttons'); return; }
        this.toast('Tilt steering on — hold your phone like a wheel');
      } else game.controls.tiltMode = false;
    });
    $('preset-save').onclick = () => { savePreset(); this.toast('Preset saved'); };
    $('preset-load').onclick = () => {
      if (loadPreset()) { this.syncSettings(); this.game.applySettings(); this.toast('Preset loaded'); }
      else this.toast('No preset saved yet');
    };

    // big map interactions (pan / pinch zoom / wheel)
    this.bigView = { x: 0, y: 0, zoom: 1 };
    const bc = $('bigmap-canvas');
    let drag = null, pinch = null;
    bc.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; });
    bc.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.bigView.x -= (e.clientX - drag.x) / this.bigView.zoom;
      this.bigView.y -= (e.clientY - drag.y) / this.bigView.zoom;
      drag = { x: e.clientX, y: e.clientY };
    });
    addEventListener('pointerup', () => { drag = null; });
    bc.addEventListener('wheel', (e) => {
      this.bigView.zoom = Math.max(0.3, Math.min(6, this.bigView.zoom * (e.deltaY < 0 ? 1.15 : 0.87)));
    }, { passive: true });
    bc.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2) {
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY);
        if (pinch) this.bigView.zoom = Math.max(0.3, Math.min(6, this.bigView.zoom * (d / pinch)));
        pinch = d;
        drag = null;
      }
    }, { passive: true });
    bc.addEventListener('touchend', () => { pinch = null; });
  }

  bindSeg(id, key, cb) {
    const seg = $(id);
    seg.querySelectorAll('button[data-v]').forEach((b) => {
      b.classList.toggle('on', String(state[key]) === b.dataset.v);
      b.onclick = () => {
        seg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        state[key] = isNaN(+b.dataset.v) || key === 'time' || key === 'weather' || key === 'steer'
          ? b.dataset.v : +b.dataset.v;
        save();
        cb(b.dataset.v);
      };
    });
  }

  syncSettings() {
    for (const [id, key] of [['set-traffic', 'traffic'], ['set-time', 'time'],
      ['set-weather', 'weather'], ['set-peds', 'peds'], ['set-sound', 'sound'],
      ['set-draw', 'draw'], ['set-steer', 'steer']]) {
      $(id).querySelectorAll('button[data-v]').forEach((b) =>
        b.classList.toggle('on', String(state[key]) === b.dataset.v));
    }
  }

  setCar(i) {
    this.carIndex = i;
    state.carIndex = i; save();
    const c = CARS[i];
    $('car-name').textContent = c.name;
    $('car-class').textContent = c.cls;
    $('stat-speed').style.width = `${c.speed * 100}%`;
    $('stat-accel').style.width = `${c.accel * 100}%`;
    $('stat-grip').style.width = `${c.grip * 100}%`;
    this.game.applyGarage();
  }

  populateModes(spawns, trials, challenges) {
    const sl = $('spawn-list');
    sl.innerHTML = '';
    for (const s of spawns) {
      const b = document.createElement('button');
      b.textContent = s.label;
      b.onclick = () => { this.hideAll(); this.game.startFreeDrive(s); };
      sl.appendChild(b);
    }
    const tl = $('trial-list');
    tl.innerHTML = '';
    for (const t of trials) {
      const b = document.createElement('button');
      const best = bestTime(t.id);
      b.innerHTML = `${t.label}<small>${best ? `Best: ${fmtTime(best)}` : 'No time set'}</small>`;
      b.onclick = () => { this.hideAll(); this.game.startTrial(t); };
      tl.appendChild(b);
    }
    const cl = $('challenge-list');
    cl.innerHTML = '';
    for (const c of challenges) {
      const b = document.createElement('button');
      b.innerHTML = `${c.label}<small>${c.desc}</small>`;
      b.onclick = () => { this.hideAll(); this.game.startChallenge(c); };
      cl.appendChild(b);
    }
  }

  show(id) {
    const cur = this.overlays.find((o) => $(o).classList.contains('show'));
    if (cur && cur !== id) this.stack.push(cur);
    this.hideAll(false);
    $(id).classList.add('show');
  }

  back() {
    this.hideAll(false);
    const prev = this.stack.pop();
    if (prev) $(prev).classList.add('show');
    else if (this.game.driving) this.game.setPaused(false);
    else $('menu').classList.add('show');
  }

  hideAll(clearStack = true) {
    if (clearStack) this.stack.length = 0;
    for (const o of this.overlays) $(o).classList.remove('show');
  }

  toggleBigMap() {
    if ($('bigmap').classList.contains('show')) this.back();
    else {
      const [px, pz] = this.game.minimap.toPx(this.game.vehicle.pos.x, this.game.vehicle.pos.z);
      this.bigView = { x: px, y: pz, zoom: Math.max(1.2, this.bigView.zoom) };
      this.show('bigmap');
      this.resizeBigMap();
    }
  }

  resizeBigMap() {
    const bc = $('bigmap-canvas');
    bc.width = innerWidth * devicePixelRatio;
    bc.height = innerHeight * devicePixelRatio;
  }

  setHud(on) { $('hud').classList.toggle('show', on); }
  setTouch(on) { $('touch').classList.toggle('show', on); }
  setSpeed(mph) { $('speed').textContent = Math.round(Math.abs(mph)); }
  setStreet(s) { $('street').textContent = s; }
  setTimer(t) {
    $('timer').style.display = t ? 'block' : 'none';
    $('timer').textContent = t;
  }
  setObjective(o) {
    $('objective').style.display = o ? 'block' : 'none';
    $('objective').textContent = o;
  }
  setLoad(f, msg) {
    $('loadfill').style.width = `${f * 100}%`;
    if (msg) $('loadmsg').textContent = msg;
  }
  hideLoading() { $('loading').classList.remove('show'); }

  toast(msg, ms = 2600) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
}
