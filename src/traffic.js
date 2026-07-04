import * as THREE from 'three';
import { buildCarMesh } from './vehicle.js';
import { CARS, PAINTS } from './cars.js';

// AI traffic: kinematic cars that follow the real road graph, keep to the
// right, slow down behind the player, and pick a connected street at each
// intersection. Density: 0 none / 1 light / 2 medium / 3 heavy.

const DENSITY_COUNT = [0, 8, 16, 28];

export class Traffic {
  constructor(scene, map) {
    this.scene = scene;
    this.map = map;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.cars = [];
    this.driveEdges = map.roads.filter((r) => r.cls <= 5 && r.len > 30);
    this.density = 1;
  }

  setDensity(d) {
    this.density = d;
    const want = DENSITY_COUNT[d] ?? 8;
    while (this.cars.length > want) {
      const c = this.cars.pop();
      this.group.remove(c.mesh);
    }
    while (this.cars.length < want) this.cars.push(this._spawn());
  }

  _spawn() {
    const def = CARS[(Math.random() * CARS.length) | 0];
    const mesh = buildCarMesh(def, PAINTS[(Math.random() * PAINTS.length) | 0]);
    this.group.add(mesh);
    const car = { mesh, speed: 0, heading: 0, x: 0, z: 0 };
    this._placeOnRandomEdge(car);
    return car;
  }

  _placeOnRandomEdge(car) {
    const edge = this.driveEdges[(Math.random() * this.driveEdges.length) | 0];
    car.edge = edge;
    car.dir = Math.random() < 0.5 ? 1 : -1;
    car.seg = car.dir > 0 ? 0 : edge.pts.length / 2 - 2;
    car.t = Math.random();
  }

  _nextEdge(car) {
    // pick a connected edge at the node we just reached
    const node = car.edge.nodes[car.dir > 0 ? 1 : 0];
    const options = node.edges.filter((e) => e.road.cls <= 5);
    if (!options.length) { this._placeOnRandomEdge(car); return; }
    const pick = options[(Math.random() * options.length) | 0];
    car.edge = pick.road;
    car.dir = pick.end === 0 ? 1 : -1;
    car.seg = car.dir > 0 ? 0 : car.edge.pts.length / 2 - 2;
    car.t = car.dir > 0 ? 0 : 1;
  }

  update(dt, player) {
    for (const car of this.cars) {
      const edge = car.edge, pts = edge.pts;
      // target speed by road class; slow near the player's car
      let target = edge.speed * 0.85;
      if (player) {
        const dx = car.x - player.pos.x, dz = car.z - player.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 400) {
          // if the player is roughly ahead of us, brake
          const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
          if (-(dx * fx + dz * fz) > 0) target = Math.min(target, Math.sqrt(d2) * 0.28);
        }
      }
      car.speed += (target - car.speed) * Math.min(1, dt * 1.6);

      const i = car.seg * 2;
      const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
      const segLen = Math.hypot(bx - ax, bz - az) || 1;
      car.t += (car.dir * car.speed * dt) / segLen;
      if (car.t > 1 || car.t < 0) {
        car.seg += car.dir;
        if (car.seg < 0 || car.seg >= pts.length / 2 - 1) this._nextEdge(car);
        else car.t = car.dir > 0 ? 0 : 1;
        continue;
      }
      const dxs = (bx - ax) * car.dir, dzs = (bz - az) * car.dir;
      const L = Math.hypot(dxs, dzs) || 1;
      // keep right of the centerline (right normal of travel = (dz, -dx))
      const lane = Math.min(edge.width * 0.25, 2.2);
      const x = ax + (bx - ax) * car.t + (dzs / L) * lane;
      const z = az + (bz - az) * car.t + (-dxs / L) * lane;
      car.x = x; car.z = z;
      car.heading = Math.atan2(dxs, dzs);
      let y = this.map.heightAt(x, z);
      if (edge.hs) {
        const surf = edge.hs[car.seg] * (1 - car.t) + edge.hs[car.seg + 1] * car.t +
          0.22 + (edge.bridge ? 0.5 : 0);
        y = Math.max(y, surf);
      }
      car.mesh.position.set(x, y, z);
      car.mesh.rotation.set(0, car.heading + Math.PI, 0);
    }
  }

  // player-vs-traffic contact: soft elastic push (cosmetic damage handled by caller)
  collidePlayer(player) {
    let hit = null;
    for (const car of this.cars) {
      const dx = player.pos.x - car.x, dz = player.pos.z - car.z;
      const d = Math.hypot(dx, dz);
      const minD = 2.3;
      if (d < minD && d > 1e-4) {
        const nx = dx / d, nz = dz / d;
        player.pos.x = car.x + nx * minD;
        player.pos.z = car.z + nz * minD;
        const vn = player.vel.x * nx + player.vel.y * nz;
        if (vn < 0) {
          player.vel.x -= vn * 1.5 * nx;
          player.vel.y -= vn * 1.5 * nz;
          hit = { nx, nz, force: -vn };
        }
      }
    }
    return hit;
  }
}
