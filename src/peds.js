import * as THREE from 'three';

// Pedestrians walk the sidewalks downtown. STRICT ZERO-HARM RULE:
// they can never be hit or hurt — they dodge approaching cars, and if a car
// still reaches them it passes straight through (ghost collision).
// No contact response of any kind is ever applied to them.

const COLORS = [0xc94f4f, 0x4f7dc9, 0x58a06a, 0xc9a44f, 0x9a6fc9, 0x777f88,
  0xd98b66, 0x66b8c9];

export class Pedestrians {
  constructor(scene, map, count = 48) {
    this.map = map;
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.peds = [];

    // Downtown anchor: the green by Church Street (falls back to map origin)
    const church = map.findStreet('Church Street');
    let ax = 0, az = 0;
    if (church.length) {
      const r = church[0];
      ax = r.pts[0]; az = r.pts[1];
    }
    this.anchor = { x: ax, z: az };

    // Candidate sidewalk edges: named, walkable-class roads near downtown
    this.walkEdges = map.roads.filter((r) => {
      if (r.cls < 2 || r.cls > 5 || !r.name) return false;
      const dx = r.pts[0] - ax, dz = r.pts[1] - az;
      return dx * dx + dz * dz < 900 * 900;
    });
    if (!this.walkEdges.length) this.walkEdges = map.roads.filter((r) => r.cls >= 2 && r.cls <= 5).slice(0, 60);

    const bodyGeo = new THREE.CapsuleGeometry(0.24, 0.85, 2, 6);
    const headGeo = new THREE.SphereGeometry(0.16, 6, 5);
    const headMat = new THREE.MeshLambertMaterial({ color: 0xd9b38c });
    for (let i = 0; i < count && this.walkEdges.length; i++) {
      const mat = new THREE.MeshLambertMaterial({ color: COLORS[i % COLORS.length] });
      const g = new THREE.Group();
      const body = new THREE.Mesh(bodyGeo, mat);
      body.position.y = 0.75;
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.y = 1.45;
      g.add(body, head);
      this.group.add(g);
      const ped = this._spawn(g, i);
      this.peds.push(ped);
    }
  }

  _spawn(mesh, i) {
    const edge = this.walkEdges[(Math.random() * this.walkEdges.length) | 0];
    return {
      mesh, edge,
      seg: 0, t: Math.random(),
      dir: Math.random() < 0.5 ? 1 : -1,
      side: Math.random() < 0.5 ? 1 : -1, // which sidewalk
      speed: 0.9 + Math.random() * 0.7,
      dodge: 0, dodgeX: 0, dodgeZ: 0,
      phase: Math.random() * 10,
    };
  }

  setVisible(v) { this.group.visible = v; }

  update(dt, car) {
    if (!this.group.visible) return;
    for (const p of this.peds) {
      const pts = p.edge.pts;
      const i = p.seg * 2;
      const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
      const segLen = Math.hypot(bx - ax, bz - az) || 1;
      p.t += (p.dir * p.speed * dt) / segLen;
      if (p.t > 1 || p.t < 0) {
        // next segment, or turn around / hop to another street at the end
        p.seg += p.dir;
        if (p.seg < 0 || p.seg >= pts.length / 2 - 1) {
          if (Math.random() < 0.3) {
            Object.assign(p, this._spawn(p.mesh, 0));
            continue;
          }
          p.dir *= -1;
          p.seg = Math.max(0, Math.min(pts.length / 2 - 2, p.seg));
        }
        p.t = p.dir > 0 ? 0 : 1;
      }
      const j = p.seg * 2;
      const x0 = pts[j], z0 = pts[j + 1], x1 = pts[j + 2], z1 = pts[j + 3];
      const dx = x1 - x0, dz = z1 - z0;
      const L = Math.hypot(dx, dz) || 1;
      // sidewalk offset just outside the curb
      const off = (p.edge.width / 2 + 1.3) * p.side;
      let x = x0 + dx * p.t + (-dz / L) * off;
      let z = z0 + dz * p.t + (dx / L) * off;

      // --- dodge an approaching car (never collide, ever) ---
      if (car) {
        const cx = x - car.pos.x, cz = z - car.pos.z;
        const d2 = cx * cx + cz * cz;
        const carSpeed = Math.hypot(car.vel.x, car.vel.y);
        if (d2 < 144 && carSpeed > 2) {
          const closing = (car.vel.x * cx + car.vel.y * cz) / Math.sqrt(d2 || 1);
          if (closing > 1) {
            const d = Math.sqrt(d2) || 1;
            p.dodge = 0.9;
            p.dodgeX = (cx / d) * 3.2;
            p.dodgeZ = (cz / d) * 3.2;
          }
        }
      }
      if (p.dodge > 0) {
        p.dodge -= dt;
        x += p.dodgeX * Math.min(1, p.dodge * 2.2);
        z += p.dodgeZ * Math.min(1, p.dodge * 2.2);
      }
      // NOTE: no push-back on the car, no health, no ragdoll — if the car
      // still overlaps a pedestrian, it simply ghosts through.

      p.phase += dt * p.speed * 4;
      p.mesh.position.set(x, this.map.heightAt(x, z) + Math.abs(Math.sin(p.phase)) * 0.05, z);
      p.mesh.rotation.y = Math.atan2(dx * p.dir, dz * p.dir);
    }
  }
}
