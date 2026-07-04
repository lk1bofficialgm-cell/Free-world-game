import * as THREE from 'three';

// Builds the visible town: terrain from real elevation, road ribbons that
// follow the ground (and span the river as bridges), extruded OSM building
// footprints merged into culled chunks, the Naugatuck River, parks and trees,
// plus real street-name signs at intersections near the player.

const CHUNK = 500;

function pointInPoly(pts, x, z) {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

// ---------------------------------------------------------------------------
// ground texture: grass base + parks/woods/water painted from real polygons
// ---------------------------------------------------------------------------
function bakeGroundTexture(map, ext) {
  const SZ = 2048;
  const cv = document.createElement('canvas');
  cv.width = cv.height = SZ;
  const g = cv.getContext('2d');
  const sx = SZ / (ext.maxx - ext.minx), sz = SZ / (ext.maxz - ext.minz);
  const X = (x) => (x - ext.minx) * sx, Z = (z) => (z - ext.minz) * sz;

  g.fillStyle = '#5d7c4b';
  g.fillRect(0, 0, SZ, SZ);
  // mottled grass
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(${70 + Math.random() * 40 | 0},${100 + Math.random() * 40 | 0},${55 + Math.random() * 30 | 0},0.25)`;
    const r = 6 + Math.random() * 30;
    g.beginPath();
    g.arc(Math.random() * SZ, Math.random() * SZ, r, 0, 7);
    g.fill();
  }
  const drawPoly = (pts, style) => {
    g.fillStyle = style;
    g.beginPath();
    g.moveTo(X(pts[0]), Z(pts[1]));
    for (let i = 2; i < pts.length; i += 2) g.lineTo(X(pts[i]), Z(pts[i + 1]));
    g.closePath();
    g.fill();
  };
  for (const l of map.land) {
    drawPoly(l.pts, l.kind === 0 ? '#6d9754' : l.kind === 1 ? '#7c9469' : '#42603c');
  }
  for (const p of map.waterPolys) drawPoly(p, '#2e4d5e');

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

// ---------------------------------------------------------------------------
function buildTerrain(map, scene) {
  const hg = map.heightGrid;
  const ext = {
    minx: hg.x0, minz: hg.z0,
    maxx: hg.x0 + (hg.w - 1) * hg.step, maxz: hg.z0 + (hg.h - 1) * hg.step,
  };
  const tex = bakeGroundTexture(map, ext);
  const geo = new THREE.PlaneGeometry(
    ext.maxx - ext.minx, ext.maxz - ext.minz, hg.w - 1, hg.h - 1);
  geo.rotateX(-Math.PI / 2); // plane XY -> XZ, +y up
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + (ext.minx + ext.maxx) / 2;
    const z = pos.getZ(i) + (ext.minz + ext.maxz) / 2;
    pos.setX(i, x); pos.setZ(i, z);
    pos.setY(i, map.heightAt(x, z));
    uv.setXY(i, (x - ext.minx) / (ext.maxx - ext.minx), (z - ext.minz) / (ext.maxz - ext.minz));
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  return ext;
}

// ---------------------------------------------------------------------------
// roads: height profiles (smoothed; bridges span water), merged ribbon mesh
// ---------------------------------------------------------------------------
function computeRoadHeights(map) {
  const waterB = map.waterPolys.map((p) => {
    let minx = 1e9, minz = 1e9, maxx = -1e9, maxz = -1e9;
    for (let i = 0; i < p.length; i += 2) {
      minx = Math.min(minx, p[i]); maxx = Math.max(maxx, p[i]);
      minz = Math.min(minz, p[i + 1]); maxz = Math.max(maxz, p[i + 1]);
    }
    return { p, minx, minz, maxx, maxz };
  });
  const overWater = (x, z) => waterB.some((w) =>
    x > w.minx && x < w.maxx && z > w.minz && z < w.maxz && pointInPoly(w.p, x, z));

  for (const r of map.roads) {
    const n = r.pts.length / 2;
    const hs = new Float32Array(n);
    let wet = false;
    for (let i = 0; i < n; i++) {
      hs[i] = map.heightAt(r.pts[i * 2], r.pts[i * 2 + 1]);
      if (!wet && overWater(r.pts[i * 2], r.pts[i * 2 + 1])) wet = true;
    }
    if (wet && n >= 2) {
      // bridge: span between endpoint heights, never dipping into the river
      for (let i = 1; i < n - 1; i++) {
        const t = i / (n - 1);
        hs[i] = Math.max(hs[i], hs[0] * (1 - t) + hs[n - 1] * t);
      }
      r.bridge = true;
    }
    // smooth the profile so streets don't jitter over terrain noise, but
    // never let the road sink below the visible ground
    for (let pass = 0; pass < 2; pass++)
      for (let i = 1; i < n - 1; i++) hs[i] = (hs[i - 1] + hs[i] * 2 + hs[i + 1]) / 4;
    if (!r.bridge) {
      for (let i = 0; i < n; i++) {
        const ter = map.heightAt(r.pts[i * 2], r.pts[i * 2 + 1]);
        hs[i] = Math.max(hs[i], ter - 0.05);
      }
    }
    r.hs = hs;
  }
}

function roadTexture() {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = '#3a3d42';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#4a4d52';
  for (let i = 0; i < 300; i++) g.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
  g.fillStyle = '#cfd2d6'; // edge lines
  g.fillRect(4, 0, 3, 128);
  g.fillRect(121, 0, 3, 128);
  g.fillStyle = '#e8c860'; // dashed center line
  for (let y = 0; y < 128; y += 32) g.fillRect(62, y, 4, 18);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildRoads(map, scene) {
  const verts = [], uvs = [], idx = [], cols = [];
  const c = new THREE.Color();
  for (const r of map.roads) {
    const p = r.pts, n = p.length / 2, w = r.width / 2;
    c.set(r.cls === 6 ? 0x9a9da2 : r.cls <= 1 ? 0xd8dade : 0xffffff);
    let dist = 0;
    const base = verts.length / 3;
    for (let i = 0; i < n; i++) {
      const x = p[i * 2], z = p[i * 2 + 1];
      let dx, dz;
      if (i === 0) { dx = p[2] - x; dz = p[3] - z; }
      else if (i === n - 1) { dx = x - p[i * 2 - 2]; dz = z - p[i * 2 - 1]; }
      else { dx = p[i * 2 + 2] - p[i * 2 - 2]; dz = p[i * 2 + 3] - p[i * 2 - 1]; }
      const L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L;
      if (i > 0) dist += Math.hypot(x - p[i * 2 - 2], z - p[i * 2 - 1]);
      const y = r.hs[i] + 0.22 + (r.id % 7) * 0.012 + (r.bridge ? 0.5 : 0);
      verts.push(x + nx * w, y, z + nz * w, x - nx * w, y, z - nz * w);
      uvs.push(0, dist / 12, 1, dist / 12);
      cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const normals = new Float32Array(verts.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1; // all point up
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(idx);
  const mat = new THREE.MeshLambertMaterial({ map: roadTexture(), vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
}

// ---------------------------------------------------------------------------
// buildings: extruded footprints merged into 500 m chunks with distance culling
// ---------------------------------------------------------------------------
const WALL_PALETTE = [0xb9a48c, 0xc4b6a4, 0x9c8f81, 0xb0826d, 0x8f9aa4,
  0xcfc3ae, 0xa9977f, 0x8d7b6a, 0xbfb0b0, 0x99a58f];

function buildBuildings(map, scene) {
  const chunks = new Map();
  const key = (x, z) => `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
  for (const b of map.buildings) {
    const k = key((b.bounds[0] + b.bounds[2]) / 2, (b.bounds[1] + b.bounds[3]) / 2);
    if (!chunks.has(k)) chunks.set(k, []);
    chunks.get(k).push(b);
  }

  const group = new THREE.Group();
  // footprint rings from OSM have mixed winding — render both faces
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const chunkMeshes = [];
  const wall = new THREE.Color(), roofC = new THREE.Color();

  for (const [k, list] of chunks) {
    const verts = [], cols = [], idx = [];
    for (const b of list) {
      const p = b.pts, n = p.length / 2;
      let base = 1e9;
      for (let i = 0; i < n; i++) base = Math.min(base, map.heightAt(p[i * 2], p[i * 2 + 1]));
      base -= 0.6;
      const top = base + 0.6 + b.h;
      const hsh = (b.bounds[0] * 13 + b.bounds[1] * 7) | 0;
      wall.set(WALL_PALETTE[Math.abs(hsh) % WALL_PALETTE.length]);
      roofC.set(0x4c4a48).offsetHSL(0, 0, ((Math.abs(hsh) >> 3) % 10) / 90);
      // walls (flat-shaded quads, per-face brightness for cheap lighting depth)
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = p[i * 2], az = p[i * 2 + 1], bx = p[j * 2], bz = p[j * 2 + 1];
        if (ax === bx && az === bz) continue;
        const vb = verts.length / 3;
        verts.push(ax, base, az, bx, base, bz, bx, top, bz, ax, top, az);
        const lum = 0.75 + 0.25 * Math.abs(Math.sin(Math.atan2(bz - az, bx - ax)));
        for (let q = 0; q < 4; q++) cols.push(wall.r * lum, wall.g * lum, wall.b * lum);
        idx.push(vb, vb + 1, vb + 2, vb, vb + 2, vb + 3);
      }
      // roof
      const ring = [];
      for (let i = 0; i < n; i++) ring.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
      let tris;
      try { tris = THREE.ShapeUtils.triangulateShape(ring, []); } catch { tris = []; }
      const vb = verts.length / 3;
      for (let i = 0; i < n; i++) {
        verts.push(p[i * 2], top, p[i * 2 + 1]);
        cols.push(roofC.r, roofC.g, roofC.b);
      }
      for (const t of tris) idx.push(vb + t[0], vb + t[2], vb + t[1]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    const [cx, cz] = k.split(',').map(Number);
    mesh.userData.center = new THREE.Vector2((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK);
    group.add(mesh);
    chunkMeshes.push(mesh);
  }
  scene.add(group);
  return chunkMeshes;
}

// ---------------------------------------------------------------------------
function buildWater(map, scene) {
  const verts = [], idx = [];
  for (const p of map.waterPolys) {
    const n = p.length / 2;
    const ring = [];
    for (let i = 0; i < n; i++) ring.push(new THREE.Vector2(p[i * 2], p[i * 2 + 1]));
    let tris;
    try { tris = THREE.ShapeUtils.triangulateShape(ring, []); } catch { continue; }
    const vb = verts.length / 3;
    for (let i = 0; i < n; i++)
      verts.push(p[i * 2], map.heightAt(p[i * 2], p[i * 2 + 1]) - 0.25, p[i * 2 + 1]);
    for (const t of tris) idx.push(vb + t[0], vb + t[2], vb + t[1]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({
    color: 0x3a6f8f, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  return mat;
}

// ---------------------------------------------------------------------------
function buildTrees(map, scene) {
  const forests = map.land.filter((l) => l.kind === 2);
  const spots = [];
  for (const f of forests) {
    let minx = 1e9, minz = 1e9, maxx = -1e9, maxz = -1e9;
    const p = f.pts;
    for (let i = 0; i < p.length; i += 2) {
      minx = Math.min(minx, p[i]); maxx = Math.max(maxx, p[i]);
      minz = Math.min(minz, p[i + 1]); maxz = Math.max(maxz, p[i + 1]);
    }
    const area = (maxx - minx) * (maxz - minz);
    const want = Math.min(160, Math.max(6, area / 2600));
    for (let t = 0, tries = 0; t < want && tries < want * 6; tries++) {
      const x = minx + Math.random() * (maxx - minx);
      const z = minz + Math.random() * (maxz - minz);
      if (pointInPoly(p, x, z)) { spots.push(x, z); t++; }
    }
    if (spots.length > 3600) break;
  }
  const n = spots.length / 2;
  if (!n) return;
  const cone = new THREE.ConeGeometry(2.4, 6.5, 6);
  cone.translate(0, 6, 0);
  const mesh = new THREE.InstancedMesh(cone,
    new THREE.MeshLambertMaterial({ color: 0x2e4d2e }), n);
  const m = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    const x = spots[i * 2], z = spots[i * 2 + 1];
    const s = 0.7 + Math.random() * 0.9;
    m.makeScale(s, s * (0.8 + Math.random() * 0.5), s);
    m.setPosition(x, map.heightAt(x, z) - 0.4, z);
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  scene.add(mesh);
}

// ---------------------------------------------------------------------------
// street-name signs: pooled, placed at real intersections near the player
// ---------------------------------------------------------------------------
const signTexCache = new Map();
function signTexture(name) {
  if (signTexCache.has(name)) return signTexCache.get(name);
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 40;
  const g = cv.getContext('2d');
  g.fillStyle = '#0e5c2f';
  g.fillRect(0, 0, 256, 40);
  g.strokeStyle = '#fff';
  g.strokeRect(2, 2, 252, 36);
  g.fillStyle = '#fff';
  g.font = 'bold 22px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let label = name.toUpperCase();
  if (g.measureText(label).width > 240) g.font = 'bold 16px system-ui, sans-serif';
  g.fillText(label, 128, 21, 244);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (signTexCache.size > 220) signTexCache.clear();
  signTexCache.set(name, tex);
  return tex;
}

class SignPool {
  constructor(scene, map) {
    this.map = map;
    this.pool = [];
    this.last = new THREE.Vector2(1e9, 1e9);
    const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 3, 5);
    const poleMat = new THREE.MeshLambertMaterial({ color: 0x5a6068 });
    for (let i = 0; i < 14; i++) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 1.5;
      g.add(pole);
      const boards = [];
      for (let b = 0; b < 2; b++) {
        const board = new THREE.Mesh(
          new THREE.PlaneGeometry(2.2, 0.36),
          new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
        board.position.y = 2.85 - b * 0.42;
        g.add(board);
        boards.push(board);
      }
      g.visible = false;
      scene.add(g);
      this.pool.push({ g, boards });
    }
    // intersection nodes with at least two distinct street names
    this.spots = [];
    for (const node of map.nodes.values()) {
      const names = new Set();
      for (const e of node.edges) if (e.road.name) names.add(e.road.name);
      if (names.size >= 2) this.spots.push({ x: node.x, z: node.z, names: [...names].slice(0, 2) });
    }
  }

  update(px, pz) {
    if (this.last.distanceTo(new THREE.Vector2(px, pz)) < 40) return;
    this.last.set(px, pz);
    const near = [];
    for (const s of this.spots) {
      const d = (s.x - px) ** 2 + (s.z - pz) ** 2;
      if (d < 300 * 300) near.push([d, s]);
    }
    near.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < this.pool.length; i++) {
      const item = this.pool[i];
      if (i < near.length) {
        const s = near[i][1];
        const y = this.map.heightAt(s.x + 5, s.z + 5);
        item.g.position.set(s.x + 5, y, s.z + 5);
        for (let b = 0; b < 2; b++) {
          const board = item.boards[b];
          if (s.names[b]) {
            board.visible = true;
            board.material.map = signTexture(s.names[b]);
            board.material.needsUpdate = true;
            board.rotation.y = b * Math.PI / 2;
          } else board.visible = false;
        }
        item.g.visible = true;
      } else item.g.visible = false;
    }
  }
}

// Carve the shared height grid so the ground sits just under each road.
// Physics heightAt() reads the same grid, so visuals and driving stay in sync.
function seatRoadsIntoTerrain(map) {
  const hg = map.heightGrid;
  const g = hg.data;
  for (const r of map.roads) {
    if (r.bridge) continue;
    const reach = Math.ceil((r.width / 2 + 8) / hg.step);
    for (let i = 0; i < r.pts.length / 2; i++) {
      const x = r.pts[i * 2], z = r.pts[i * 2 + 1], road = r.hs[i];
      const ci = Math.round((x - hg.x0) / hg.step);
      const cj = Math.round((z - hg.z0) / hg.step);
      for (let dj = -reach; dj <= reach; dj++)
        for (let di = -reach; di <= reach; di++) {
          const ii = ci + di, jj = cj + dj;
          if (ii < 0 || jj < 0 || ii >= hg.w || jj >= hg.h) continue;
          const gx = hg.x0 + ii * hg.step, gz = hg.z0 + jj * hg.step;
          const d = Math.hypot(gx - x, gz - z);
          const R = r.width / 2 + 8;
          if (d > R) continue;
          const w = d < r.width / 2 + 2 ? 1 : 1 - (d - r.width / 2 - 2) / (R - r.width / 2 - 2);
          const idx = jj * hg.w + ii;
          const target = road + 0.02;
          g[idx] = g[idx] * (1 - w) + Math.min(g[idx], target) * w;
        }
    }
  }
}

// ---------------------------------------------------------------------------
export function buildWorld(scene, map) {
  computeRoadHeights(map);
  seatRoadsIntoTerrain(map);
  const ext = buildTerrain(map, scene);
  buildRoads(map, scene);
  const buildingChunks = buildBuildings(map, scene);
  const waterMat = buildWater(map, scene);
  buildTrees(map, scene);
  const signs = new SignPool(scene, map);

  const v2 = new THREE.Vector2();
  return {
    ext, waterMat,
    update(playerPos, drawDist) {
      v2.set(playerPos.x, playerPos.z);
      for (const m of buildingChunks) {
        m.visible = m.userData.center.distanceToSquared(v2) < (drawDist + CHUNK) ** 2;
      }
      signs.update(playerPos.x, playerPos.z);
    },
  };
}
