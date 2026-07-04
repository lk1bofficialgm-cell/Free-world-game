import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Car mesh: low-poly, built from primitives, dentable body (cosmetic only).
// ---------------------------------------------------------------------------

const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 10);
wheelGeo.rotateZ(Math.PI / 2);
const wheelMat = new THREE.MeshLambertMaterial({ color: 0x14161a });
const glassMat = new THREE.MeshLambertMaterial({ color: 0x9fc7e8 });
const headMat = new THREE.MeshBasicMaterial({ color: 0xfff6c9 });
const tailMat = new THREE.MeshBasicMaterial({ color: 0xff3b30 });

export function buildCarMesh(def, paintHex) {
  const { w, h, l, cabin, pickup, lift = 0 } = def.dims;
  const g = new THREE.Group();
  const bodyH = h * (1 - cabin * 0.45);
  const clearance = 0.28 + lift;

  const bodyGeo = new THREE.BoxGeometry(w, bodyH, l, 3, 2, 5);
  const paint = new THREE.Color(paintHex);
  const colors = [];
  const pos = bodyGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) colors.push(paint.r, paint.g, paint.b);
  bodyGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = clearance + bodyH / 2;
  body.userData.original = pos.array.slice();
  g.add(body);

  const cabL = l * (pickup ? 0.34 : 0.5);
  const cab = new THREE.Mesh(
    new THREE.BoxGeometry(w * 0.86, h * cabin * 0.52, cabL), glassMat);
  cab.position.set(0, clearance + bodyH + (h * cabin * 0.52) / 2 - 0.06,
    pickup ? -l * 0.16 : -l * 0.05);
  g.add(cab);

  if (pickup) {
    const bed = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.92, bodyH * 0.5, l * 0.4),
      new THREE.MeshLambertMaterial({ color: 0x22262b }));
    bed.position.set(0, clearance + bodyH * 0.9, l * 0.27);
    g.add(bed);
  }

  const wheels = [];
  const wy = 0.34 + lift * 0.5;
  const wxo = w / 2 - 0.1, wzo = l / 2 - 0.75;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const wh = new THREE.Mesh(wheelGeo, wheelMat);
    if (lift) wh.scale.setScalar(1.25);
    wh.position.set(sx * wxo, wy, sz * wzo);
    g.add(wh);
    wheels.push(wh);
  }

  for (const sx of [-1, 1]) {
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 0.05), headMat);
    hl.position.set(sx * w * 0.3, clearance + bodyH * 0.72, -l / 2 - 0.01);
    g.add(hl);
    const tl = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.05), tailMat);
    tl.position.set(sx * w * 0.32, clearance + bodyH * 0.72, l / 2 + 0.01);
    g.add(tl);
  }

  g.userData = { body, wheels, def, clearance };
  return g;
}

export function setPaint(mesh, hex) {
  const body = mesh.userData.body;
  const col = new THREE.Color(hex);
  const attr = body.geometry.attributes.color;
  for (let i = 0; i < attr.count; i++) attr.setXYZ(i, col.r, col.g, col.b);
  attr.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Player vehicle: arcade physics on the real terrain + road network.
// ---------------------------------------------------------------------------

export class Vehicle {
  constructor(scene, map, def, paintHex) {
    this.scene = scene;
    this.map = map;
    this.def = def;
    this.tune = { speed: 0.5, accel: 0.5, handling: 0.5 };
    this.mesh = buildCarMesh(def, paintHex || def.color);
    scene.add(this.mesh);

    // headlights (player only)
    this.lights = [];
    for (const sx of [-1, 1]) {
      const sp = new THREE.SpotLight(0xfff2cc, 0, 60, 0.5, 0.5, 1.2);
      sp.position.set(sx * def.dims.w * 0.3, 0.7, -def.dims.l / 2);
      sp.target.position.set(sx * def.dims.w * 0.3, 0.2, -def.dims.l / 2 - 12);
      this.mesh.add(sp, sp.target);
      this.lights.push(sp);
    }

    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.vel = new THREE.Vector2(); // world x,z
    this.yawRate = 0;
    this.steer = 0;
    this.wheelSpin = 0;
    this.onRoad = true;
    this.drifting = false;
    this.speed = 0; // signed forward m/s
    this.damage = 0;
    this.pitch = 0; this.roll = 0;
    this._hitCooldown = 0;
  }

  get params() {
    const d = this.def, t = this.tune;
    const mul = (v) => 0.85 + v * 0.3; // slider 0..1 → ×0.85..×1.15
    return {
      topSpeed: (28 + d.speed * 42) * mul(t.speed),      // 28..70 m/s (63..157 mph)
      accel: (5.5 + d.accel * 9) * mul(t.accel),         // m/s²
      brake: 14 + d.grip * 6,
      grip: (4.5 + d.grip * 5.5) * mul(t.handling),      // lateral decay rate
      turn: (2.1 + d.grip * 1.2) * mul(t.handling),
      wheelbase: d.dims.l * 0.62,
    };
  }

  resetAt(x, z, heading = 0) {
    this.pos.set(x, this.map.heightAt(x, z), z);
    this.heading = heading;
    this.vel.set(0, 0);
    this.yawRate = 0;
    this.speed = 0;
    this.repair();
    this.updateMesh(0);
  }

  // gently put the car back on the nearest road, facing along it
  resetToRoad() {
    const near = this.map.nearestRoad(this.pos.x, this.pos.z, 300);
    if (near) {
      const p = near.road.pts, i = near.seg * 2;
      const dx = p[i + 2] - p[i], dz = p[i + 3] - p[i + 1];
      this.resetAt(p[i] + dx * near.t, p[i + 1] + dz * near.t, Math.atan2(dx, dz) + Math.PI);
    } else {
      this.resetAt(this.pos.x, this.pos.z, this.heading);
    }
  }

  update(dt, input, env) {
    dt = Math.min(dt, 0.05);
    const P = this.params;
    const fwd = new THREE.Vector2(Math.sin(this.heading), Math.cos(this.heading));
    const right = new THREE.Vector2(fwd.y, -fwd.x);
    let vf = this.vel.dot(fwd);
    let vr = this.vel.dot(right);
    const speedAbs = Math.abs(vf);

    // --- surface ---
    const near = this.map.nearestRoad(this.pos.x, this.pos.z, 40);
    this.onRoad = !!near && near.dist < near.road.width / 2 + 1.2;
    this.currentRoad = this.onRoad ? near.road : null;
    let surface = this.onRoad ? 1.0 : (this.def.offroad ? 0.82 : 0.55);
    surface *= env.gripMul; // rain 0.8 / snow 0.55
    if (!this.onRoad && env.gripMul < 0.6) surface = Math.max(0.28, surface);

    // --- longitudinal ---
    const throttle = input.throttle, brake = input.brake;
    if (throttle > 0) {
      const curve = Math.max(0.18, 1 - vf / (P.topSpeed * surface * (this.onRoad ? 1 : 0.6)));
      vf += throttle * P.accel * curve * dt;
    }
    if (brake > 0) {
      if (vf > 0.6) vf -= brake * P.brake * dt;
      else vf = Math.max(vf - brake * P.accel * 0.55 * dt, -9); // reverse
    }
    // rolling resistance + offroad drag
    vf -= vf * (this.onRoad ? 0.025 : 0.12) * dt * 2;

    // --- steering ---
    const steerTarget = input.steer * (1 / (1 + speedAbs * 0.045 / (0.6 + this.def.grip)));
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 9);
    const kin = (vf / P.wheelbase) * Math.tan(this.steer * 0.62) * P.turn * 0.5;
    const handbrake = input.handbrake ? 1 : 0;
    // weight transfer feel: braking sharpens turn-in, handbrake loosens the rear
    const agility = 1 + brake * 0.25 + handbrake * 0.8;
    this.yawRate += (kin * agility - this.yawRate) * Math.min(1, dt * (6 - handbrake * 3.4));
    this.heading += this.yawRate * dt;

    // --- lateral grip / drift ---
    let gripNow = P.grip * surface * (handbrake ? 0.32 : 1);
    const slip = Math.abs(vr);
    if (slip > 4.5) gripNow *= 0.62; // broke loose — keep sliding
    this.drifting = slip > 3.2 && speedAbs > 6;
    vr -= vr * Math.min(1, gripNow * dt);
    vr = THREE.MathUtils.clamp(vr, -22, 22);

    // recompose velocity in (possibly rotated) frame
    const fwd2 = new THREE.Vector2(Math.sin(this.heading), Math.cos(this.heading));
    const right2 = new THREE.Vector2(fwd2.y, -fwd2.x);
    this.vel.copy(fwd2.multiplyScalar(vf)).addScaledVector(right2, vr);
    this.speed = vf;

    // --- integrate ---
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.y * dt;

    // --- building collisions (cosmetic damage only) ---
    this._hitCooldown -= dt;
    this.collideBuildings();

    // --- town boundary: gently turn the player around ---
    if (!this.map.insideBoundary(this.pos.x, this.pos.z)) {
      const cx = -this.pos.x, cz = -this.pos.z;
      const d = Math.hypot(cx, cz) || 1;
      this.vel.x += (cx / d) * 30 * dt;
      this.vel.y += (cz / d) * 30 * dt;
      const want = Math.atan2(cx / d, cz / d);
      let dh = want - this.heading;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      this.heading += THREE.MathUtils.clamp(dh, -1, 1) * dt * 1.5;
      this.leftTown = true;
    } else this.leftTown = false;

    // --- ground follow (bridges: ride the road surface, not the riverbed) ---
    let y = this.map.heightAt(this.pos.x, this.pos.z);
    if (this.onRoad && near.road.hs) {
      const hs = near.road.hs;
      const surf = hs[near.seg] * (1 - near.t) + hs[near.seg + 1] * near.t +
        0.22 + (near.road.bridge ? 0.5 : 0);
      y = Math.max(y, surf);
    }
    this.pos.y += (y - this.pos.y) * Math.min(1, dt * 12);

    const ahead = this.map.heightAt(this.pos.x + fwd2.x * 2.2, this.pos.z + fwd2.y * 2.2);
    const behind = this.map.heightAt(this.pos.x - fwd2.x * 2.2, this.pos.z - fwd2.y * 2.2);
    const lft = this.map.heightAt(this.pos.x - right2.x * 1.1, this.pos.z - right2.y * 1.1);
    const rgt = this.map.heightAt(this.pos.x + right2.x * 1.1, this.pos.z + right2.y * 1.1);
    this.pitch += (Math.atan2(behind - ahead, 4.4) - this.pitch) * Math.min(1, dt * 8);
    this.roll += (Math.atan2(lft - rgt, 2.2) - this.roll) * Math.min(1, dt * 8);

    this.wheelSpin += vf * dt / 0.34;
    this.updateMesh(dt);
  }

  collideBuildings() {
    const map = this.map;
    const r = this.def.dims.w * 0.55;
    for (const bi of map.buildingsNear(this.pos.x, this.pos.z)) {
      const b = map.buildings[bi];
      const [minx, minz, maxx, maxz] = b.bounds;
      if (this.pos.x < minx - r || this.pos.x > maxx + r ||
          this.pos.z < minz - r || this.pos.z > maxz + r) continue;
      const p = b.pts;
      for (let i = 0; i < p.length - 2; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
        const dx = bx - ax, dz = bz - az;
        const L2 = dx * dx + dz * dz;
        if (!L2) continue;
        let t = ((this.pos.x - ax) * dx + (this.pos.z - az) * dz) / L2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t, pz = az + dz * t;
        let nx = this.pos.x - px, nz = this.pos.z - pz;
        const d = Math.hypot(nx, nz);
        if (d < r && d > 1e-6) {
          nx /= d; nz /= d;
          this.pos.x = px + nx * r;
          this.pos.z = pz + nz * r;
          const vn = this.vel.x * nx + this.vel.y * nz;
          if (vn < 0) {
            this.vel.x -= vn * 1.3 * nx;
            this.vel.y -= vn * 1.3 * nz;
            if (-vn > 3 && this._hitCooldown <= 0) {
              this._hitCooldown = 0.25;
              this.applyDamage(nx, nz, Math.min(1, -vn / 22));
            }
          }
        }
      }
    }
  }

  // dent the body near the impact direction — purely cosmetic
  applyDamage(nx, nz, strength) {
    this.damage = Math.min(1, this.damage + strength * 0.25);
    this.hitFlash = 0.2;
    const body = this.mesh.userData.body;
    const geo = body.geometry;
    const pos = geo.attributes.position;
    const col = geo.attributes.color;
    // impact point in body-local space (car faces -Z)
    const s = Math.sin(this.heading), c = Math.cos(this.heading);
    const lx = -(nx * c - nz * s), lz = -(nx * s + nz * c);
    const impact = new THREE.Vector3(
      lx * this.def.dims.w * 0.5, 0, lz * this.def.dims.l * 0.5);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const d = v.distanceTo(impact);
      const R = 0.9;
      if (d < R) {
        const f = (1 - d / R) * strength * 0.16;
        pos.setXYZ(i,
          v.x - lx * f + (Math.random() - 0.5) * f * 0.5,
          v.y + (Math.random() - 0.5) * f * 0.5,
          v.z - lz * f + (Math.random() - 0.5) * f * 0.5);
        col.setXYZ(i, col.getX(i) * 0.82, col.getY(i) * 0.82, col.getZ(i) * 0.82);
      }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }

  repair() {
    this.damage = 0;
    const body = this.mesh.userData.body;
    body.geometry.attributes.position.array.set(body.userData.original);
    body.geometry.attributes.position.needsUpdate = true;
    setPaint(this.mesh, this.paintHex || this.def.color);
  }

  setPaintHex(hex) {
    this.paintHex = hex;
    setPaint(this.mesh, hex);
  }

  setHeadlights(on) {
    for (const l of this.lights) l.intensity = on ? 180 : 0;
  }

  updateMesh(dt) {
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.rotateY(this.heading + Math.PI); // model faces -Z
    this.mesh.rotateX(this.pitch);
    this.mesh.rotateZ(this.roll);
    const wheels = this.mesh.userData.wheels;
    for (let i = 0; i < 4; i++) {
      wheels[i].rotation.set(this.wheelSpin % (Math.PI * 2), 0, 0, 'YXZ');
      if (i < 2) wheels[i].rotation.y = this.steer * 0.55; // front pair
    }
  }
}
