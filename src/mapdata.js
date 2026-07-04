// Loads the baked Naugatuck map (public/data/map.json + height.png),
// decodes the delta-encoded decimeter coordinates into meter Float32Arrays,
// builds the road graph and spatial indexes used by physics, traffic and UI.

const ROAD_WIDTH = [11, 10, 9, 8, 7.5, 6.2, 3.6]; // by class code
const ROAD_SPEED = [25, 20, 16, 14, 12.5, 11, 6]; // m/s targets for AI

function decodeLine(arr, scale) {
  const n = arr.length / 2;
  const out = new Float32Array(n * 2);
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) {
    x += arr[i * 2];
    z += arr[i * 2 + 1];
    out[i * 2] = x / scale;
    out[i * 2 + 1] = z / scale;
  }
  return out;
}

function polyLength(p) {
  let l = 0;
  for (let i = 2; i < p.length; i += 2) l += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return l;
}

// Insert vertices so no segment exceeds `maxStep` meters — required so road
// ribbons and height profiles follow the hilly terrain instead of cutting
// straight through it.
function resample(p, maxStep = 12) {
  const out = [p[0], p[1]];
  for (let i = 2; i < p.length; i += 2) {
    const ax = p[i - 2], az = p[i - 1], bx = p[i], bz = p[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const steps = Math.max(1, Math.ceil(len / maxStep));
    for (let s = 1; s <= steps; s++) out.push(ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps);
  }
  return new Float32Array(out);
}

export async function loadMap(onProgress) {
  onProgress?.(0.05, 'Downloading Naugatuck map data…');
  const data = await (await fetch('./data/map.json')).json();
  const S = data.meta.scale;

  onProgress?.(0.35, 'Decoding streets & buildings…');
  const roads = data.roads.map((r, i) => {
    const pts = resample(decodeLine(r.p, S));
    return {
      id: i, name: r.n || null, ref: r.r || null, cls: r.c,
      width: ROAD_WIDTH[r.c], speed: ROAD_SPEED[r.c],
      pts, len: polyLength(pts),
    };
  });

  const buildings = data.buildings.map((b) => ({ pts: decodeLine(b.p, S), h: b.h / 10 }));
  const waterPolys = data.water.polys.map((p) => decodeLine(p, S));
  const waterLines = data.water.lines.map((p) => decodeLine(p, S));
  const land = data.land.map((l) => ({ kind: l.k, pts: decodeLine(l.p, S) }));
  const boundary = decodeLine(data.boundary, S);
  const addresses = data.addr.map((a) => ({ num: a.n, street: a.s, x: a.x / S, z: a.z / S }));

  // ---- road graph (nodes at shared endpoints) ----
  onProgress?.(0.5, 'Building road graph…');
  const nodes = new Map(); // key -> {x, z, edges: [{road, end}]}
  const nodeKey = (x, z) => `${Math.round(x * 2)},${Math.round(z * 2)}`;
  for (const r of roads) {
    const ends = [[r.pts[0], r.pts[1], 0], [r.pts[r.pts.length - 2], r.pts[r.pts.length - 1], 1]];
    r.nodes = [];
    for (const [x, z, end] of ends) {
      const k = nodeKey(x, z);
      let node = nodes.get(k);
      if (!node) { node = { x, z, edges: [] }; nodes.set(k, node); }
      node.edges.push({ road: r, end });
      r.nodes.push(node);
    }
  }

  // ---- spatial grid for roads (cell 50 m) ----
  const CELL = 50;
  const roadGrid = new Map();
  const cellKey = (cx, cz) => cx * 100000 + cz;
  for (const r of roads) {
    const seen = new Set();
    for (let i = 0; i < r.pts.length - 2; i += 2) {
      const steps = Math.max(1, Math.ceil(Math.hypot(r.pts[i + 2] - r.pts[i], r.pts[i + 3] - r.pts[i + 1]) / CELL));
      for (let s = 0; s <= steps; s++) {
        const x = r.pts[i] + (r.pts[i + 2] - r.pts[i]) * (s / steps);
        const z = r.pts[i + 1] + (r.pts[i + 3] - r.pts[i + 1]) * (s / steps);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          const k = cellKey(Math.floor(x / CELL) + dx, Math.floor(z / CELL) + dz);
          if (!seen.has(k * 131 + r.id)) {
            seen.add(k * 131 + r.id);
            if (!roadGrid.has(k)) roadGrid.set(k, []);
            roadGrid.get(k).push(r);
          }
        }
      }
    }
  }

  // ---- spatial grid for building collision (cell 40 m) ----
  const BCELL = 40;
  const bldGrid = new Map();
  buildings.forEach((b, bi) => {
    let minx = 1e9, minz = 1e9, maxx = -1e9, maxz = -1e9;
    for (let i = 0; i < b.pts.length; i += 2) {
      minx = Math.min(minx, b.pts[i]); maxx = Math.max(maxx, b.pts[i]);
      minz = Math.min(minz, b.pts[i + 1]); maxz = Math.max(maxz, b.pts[i + 1]);
    }
    b.bounds = [minx, minz, maxx, maxz];
    for (let cx = Math.floor(minx / BCELL); cx <= Math.floor(maxx / BCELL); cx++)
      for (let cz = Math.floor(minz / BCELL); cz <= Math.floor(maxz / BCELL); cz++) {
        const k = cellKey(cx, cz);
        if (!bldGrid.has(k)) bldGrid.set(k, []);
        bldGrid.get(k).push(bi);
      }
  });

  // ---- heightmap ----
  onProgress?.(0.62, 'Loading real elevation…');
  const hmeta = data.meta.height;
  const img = new Image();
  img.src = './data/height.png';
  await img.decode();
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const cx2 = cv.getContext('2d', { willReadFrequently: true });
  cx2.drawImage(img, 0, 0);
  const px = cx2.getImageData(0, 0, cv.width, cv.height).data;
  // Decimate to a ~20 m grid; physics + visual terrain share this exact grid
  // so the car never sinks below the visible ground.
  const DEC = 2;
  const gw = Math.floor(hmeta.w / DEC), gh = Math.floor(hmeta.h / DEC);
  const grid = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      const si = i * DEC, sj = j * DEC;
      const o = (sj * hmeta.w + si) * 4;
      grid[j * gw + i] = px[o] * 256 + px[o + 1] + px[o + 2] / 256 - 32768;
    }
  const hx0 = hmeta.x0, hz0 = hmeta.z0, hstep = hmeta.step * DEC;

  function heightAt(x, z) {
    const fx = (x - hx0) / hstep, fz = (z - hz0) / hstep;
    const i = Math.max(0, Math.min(gw - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(gh - 2, Math.floor(fz)));
    const tx = Math.max(0, Math.min(1, fx - i)), tz = Math.max(0, Math.min(1, fz - j));
    const a = grid[j * gw + i], b = grid[j * gw + i + 1];
    const c = grid[(j + 1) * gw + i], d = grid[(j + 1) * gw + i + 1];
    return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
  }

  // ---- boundary point-in-polygon ----
  function insideBoundary(x, z) {
    let inside = false;
    const p = boundary;
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  }

  // ---- queries ----
  function roadsNear(x, z) {
    return roadGrid.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL))) || [];
  }

  function nearestRoad(x, z, maxDist = 60) {
    let best = null, bestD = maxDist;
    for (const r of roadsNear(x, z)) {
      const p = r.pts;
      for (let i = 0; i < p.length - 2; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
        const dx = bx - ax, dz = bz - az;
        const L2 = dx * dx + dz * dz;
        let t = L2 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
        if (d < bestD) { bestD = d; best = { road: r, dist: d, seg: i / 2, t }; }
      }
    }
    return best;
  }

  function buildingsNear(x, z) {
    const out = [];
    const cx = Math.floor(x / BCELL), cz = Math.floor(z / BCELL);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const l = bldGrid.get(cellKey(cx + dx, cz + dz));
      if (l) for (const bi of l) if (!out.includes(bi)) out.push(bi);
    }
    return out;
  }

  // Find a named road (longest total edge wins) — used for spawns & trials.
  const byName = new Map();
  for (const r of roads) {
    if (!r.name) continue;
    const key = r.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(r);
  }
  function findStreet(name) { return byName.get(name.toLowerCase()) || []; }

  onProgress?.(0.72, 'Map ready');
  return {
    meta: data.meta, roads, buildings, waterPolys, waterLines, land, boundary,
    addresses, nodes, heightAt, insideBoundary, roadsNear, nearestRoad,
    buildingsNear, findStreet, ROAD_WIDTH,
    heightGrid: { data: grid, w: gw, h: gh, x0: hx0, z0: hz0, step: hstep },
  };
}
