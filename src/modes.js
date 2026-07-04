import * as THREE from 'three';
import { bestTime, setBestTime } from './state.js';

// Game modes. Everything is unlocked from the start — pure sandbox.
// Spawn points, time-trial routes and challenges are all resolved from the
// real street data at load time (street names from OSM).

export function fmtTime(ms) {
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000), h = Math.floor((ms % 1000) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${String(h).padStart(2, '0')}`;
}

// ---- resolve a named street to a point (midpoint of its longest edge) -----
function streetPoint(map, name, pick = 'mid') {
  const edges = map.findStreet(name);
  if (!edges.length) return null;
  let best = edges[0];
  for (const e of edges) if (e.len > best.len) best = e;
  const p = best.pts;
  let i = pick === 'start' ? 0 : pick === 'end' ? p.length - 2 : Math.floor(p.length / 4) * 2;
  const dx = p[Math.min(i + 2, p.length - 2)] - p[i];
  const dz = p[Math.min(i + 3, p.length - 1)] - p[i + 1];
  return { x: p[i], z: p[i + 1], heading: Math.atan2(dx, dz) };
}

// southmost / northmost point of a named street — for town-line runs
function streetExtreme(map, name, dir) {
  const edges = map.findStreet(name);
  if (!edges.length) return null;
  let bx = 0, bz = dir > 0 ? -1e9 : 1e9, bh = 0;
  for (const e of edges)
    for (let i = 0; i < e.pts.length; i += 2) {
      const z = e.pts[i + 1];
      if ((dir > 0 && z > bz) || (dir < 0 && z < bz)) {
        bz = z; bx = e.pts[i];
        const j = Math.max(0, Math.min(i, e.pts.length - 4));
        bh = Math.atan2(e.pts[j + 2] - e.pts[j], e.pts[j + 3] - e.pts[j + 1]);
      }
    }
  return { x: bx, z: bz, heading: bh };
}

export function buildSpawns(map) {
  const spawns = [];
  const add = (label, pt) => { if (pt) spawns.push({ label, ...pt }); };
  add('Downtown Green (Church St)', streetPoint(map, 'Church Street'));
  add('Rubber Avenue', streetPoint(map, 'Rubber Avenue'));
  add('Route 8 (highway)', (() => {
    const mot = map.roads.filter((r) => r.cls === 0);
    if (!mot.length) return null;
    const r = mot[Math.floor(mot.length / 2)];
    const p = r.pts;
    return { x: p[0], z: p[1], heading: Math.atan2(p[2] - p[0], p[3] - p[1]) };
  })());
  add('New Haven Road (Rt 63)', streetPoint(map, 'New Haven Road'));
  add('Millville Avenue', streetPoint(map, 'Millville Avenue'));
  add('City Hill Street', streetPoint(map, 'City Hill Street'));
  add('Gunntown Road', streetPoint(map, 'Gunntown Road'));
  return spawns;
}

export function buildTrials(map) {
  const trials = [];
  const add = (id, label, a, b) => {
    if (a && b) trials.push({ id, label, start: a, finish: b });
  };
  add('rt63-townline', 'Green → Town Line (Route 63)',
    streetPoint(map, 'Church Street'),
    streetExtreme(map, 'New Haven Road', +1));
  add('rubber-run', 'Rubber Ave End-to-End',
    streetPointEnd(map, 'Rubber Avenue', 'west'),
    streetPointEnd(map, 'Rubber Avenue', 'east'));
  add('city-hill', 'City Hill Climb',
    streetPoint(map, 'Bridge Street'),
    streetExtreme(map, 'Andrew Mountain Road', +1));
  add('millville-dash', 'Millville Dash',
    streetPoint(map, 'North Main Street'),
    streetExtreme(map, 'Millville Avenue', -1));
  add('gunntown-gp', 'Gunntown Grand Prix',
    streetPoint(map, 'May Street'),
    streetExtreme(map, 'Gunntown Road', -1));
  return trials;
}

function streetPointEnd(map, name, side) {
  const edges = map.findStreet(name);
  if (!edges.length) return null;
  let bx = side === 'west' ? 1e9 : -1e9, bz = 0, bh = 0;
  for (const e of edges)
    for (let i = 0; i < e.pts.length; i += 2) {
      const x = e.pts[i];
      if ((side === 'west' && x < bx) || (side === 'east' && x > bx)) {
        bx = x; bz = e.pts[i + 1];
        const j = Math.max(0, Math.min(i, e.pts.length - 4));
        bh = Math.atan2(e.pts[j + 2] - e.pts[j], e.pts[j + 3] - e.pts[j + 1]);
      }
    }
  return { x: bx, z: bz, heading: bh };
}

export function buildChallenges(map) {
  const out = [];
  const green = streetPoint(map, 'Church Street') || { x: 0, z: 0, heading: 0 };
  out.push({
    id: 'parking', label: 'Downtown Parking', kind: 'park',
    desc: 'Stop fully inside the marked bay',
    spot: { x: green.x + 18, z: green.z + 14, heading: green.heading },
    start: green,
  });
  const rubber = streetPoint(map, 'Rubber Avenue') || green;
  out.push({
    id: 'drift', label: 'Rubber Ave Drift', kind: 'drift',
    desc: 'Score 2,000 drift points in 60 seconds',
    start: rubber, target: 2000, seconds: 60,
  });
  out.push({
    id: 'delivery', label: 'Address Delivery', kind: 'delivery',
    desc: 'Deliver to a real Naugatuck address',
    start: green,
  });
  return out;
}

// ---------------------------------------------------------------------------
export class ModeRunner {
  constructor(scene, map, ui) {
    this.scene = scene;
    this.map = map;
    this.ui = ui;
    this.active = null;
    this.marker = this._makeMarker(0x38b6ff);
    this.parkBox = this._makeParkBox();
  }

  _makeMarker(color) {
    const g = new THREE.Mesh(
      new THREE.CylinderGeometry(3, 3, 60, 12, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
    g.visible = false;
    this.scene.add(g);
    return g;
  }

  _makeParkBox() {
    const g = new THREE.Mesh(
      new THREE.BoxGeometry(3, 0.1, 6),
      new THREE.MeshBasicMaterial({ color: 0xffb938, transparent: true, opacity: 0.4, depthWrite: false }));
    g.visible = false;
    this.scene.add(g);
    return g;
  }

  stop() {
    this.active = null;
    this.marker.visible = false;
    this.parkBox.visible = false;
    this.ui.setObjective('');
    this.ui.setTimer('');
  }

  startTrial(trial, vehicle) {
    vehicle.resetAt(trial.start.x, trial.start.z, trial.start.heading);
    this.active = { kind: 'trial', trial, t: 0, started: false };
    this.marker.visible = true;
    this.marker.position.set(trial.finish.x, this.map.heightAt(trial.finish.x, trial.finish.z), trial.finish.z);
    const best = bestTime(trial.id);
    this.ui.setObjective(`⏱ ${trial.label}${best ? ` — best ${fmtTime(best)}` : ''}`);
    this.ui.toast('Go! Timer starts when you move.');
  }

  startChallenge(ch, vehicle) {
    vehicle.resetAt(ch.start.x, ch.start.z, ch.start.heading);
    if (ch.kind === 'park') {
      this.active = { kind: 'park', ch, settle: 0 };
      this.parkBox.visible = true;
      const y = this.map.heightAt(ch.spot.x, ch.spot.z);
      this.parkBox.position.set(ch.spot.x, y + 0.1, ch.spot.z);
      this.parkBox.rotation.y = ch.spot.heading;
      this.ui.setObjective(`🅿 ${ch.label}: ${ch.desc}`);
    } else if (ch.kind === 'drift') {
      this.active = { kind: 'drift', ch, score: 0, t: ch.seconds };
      this.ui.setObjective(`🌀 ${ch.label}: ${ch.desc}`);
    } else if (ch.kind === 'delivery') {
      const a = this.map.addresses[(Math.random() * this.map.addresses.length) | 0];
      this.active = { kind: 'delivery', ch, addr: a };
      this.marker.visible = true;
      this.marker.position.set(a.x, this.map.heightAt(a.x, a.z), a.z);
      this.ui.setObjective(`📦 Deliver to ${a.num} ${a.street}`);
      this.ui.toast(`Delivery: ${a.num} ${a.street}`);
    }
  }

  markers() {
    if (!this.active) return [];
    if (this.active.kind === 'trial') {
      const f = this.active.trial.finish;
      return [{ x: f.x, z: f.z, color: '#38b6ff', label: 'FINISH' }];
    }
    if (this.active.kind === 'delivery') {
      const a = this.active.addr;
      return [{ x: a.x, z: a.z, color: '#ffb938', label: `${a.num} ${a.street}` }];
    }
    if (this.active.kind === 'park') {
      const s = this.active.ch.spot;
      return [{ x: s.x, z: s.z, color: '#ffb938', label: 'BAY' }];
    }
    return [];
  }

  update(dt, vehicle) {
    const a = this.active;
    if (!a) return;
    if (a.kind === 'trial') {
      if (!a.started && Math.abs(vehicle.speed) > 1) a.started = true;
      if (a.started) a.t += dt * 1000;
      this.ui.setTimer(fmtTime(a.t));
      const f = a.trial.finish;
      if (a.started && Math.hypot(vehicle.pos.x - f.x, vehicle.pos.z - f.z) < 14) {
        const isBest = setBestTime(a.trial.id, Math.round(a.t));
        this.ui.toast(`${a.trial.label}: ${fmtTime(a.t)}${isBest ? ' — NEW BEST!' : ''}`);
        this.stop();
      }
    } else if (a.kind === 'park') {
      const s = a.ch.spot;
      const d = Math.hypot(vehicle.pos.x - s.x, vehicle.pos.z - s.z);
      if (d < 1.6 && Math.abs(vehicle.speed) < 0.3) {
        a.settle += dt;
        if (a.settle > 1) { this.ui.toast('Parked! Challenge complete 🏆'); this.stop(); }
      } else a.settle = 0;
    } else if (a.kind === 'drift') {
      a.t -= dt;
      if (vehicle.drifting) a.score += Math.abs(vehicle.speed) * dt * 12;
      this.ui.setTimer(`${Math.ceil(a.t)}s · ${Math.floor(a.score)} pts`);
      if (a.score >= a.ch.target) { this.ui.toast(`Drift master! ${Math.floor(a.score)} pts 🏆`); this.stop(); }
      else if (a.t <= 0) { this.ui.toast(`Time up — ${Math.floor(a.score)} pts. Try again!`); this.stop(); }
    } else if (a.kind === 'delivery') {
      const d = Math.hypot(vehicle.pos.x - a.addr.x, vehicle.pos.z - a.addr.z);
      if (d < 12 && Math.abs(vehicle.speed) < 1.5) {
        this.ui.toast(`Delivered to ${a.addr.num} ${a.addr.street} 🏆`);
        this.stop();
      }
    }
    if (this.marker.visible) this.marker.rotation.y += dt * 0.8;
  }
}
