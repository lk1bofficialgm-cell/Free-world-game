// Minimap (rotating, corner circle) + full-screen big map with street names.
// Roads are prerendered once to an offscreen canvas; frames just blit a
// rotated crop, then draw the player arrow, markers and nearby street names.

const ROAD_STYLE = [
  ['#e9a13b', 5], ['#e9a13b', 4.5], ['#f4d06f', 4], ['#dddddd', 3.5],
  ['#c9ccd1', 3], ['#b6bac0', 2.2], ['#8a8f96', 1.2],
];

export class MiniMap {
  constructor(map) {
    this.map = map;
    this.scalePx = 0.28; // px per meter on the base canvas
    let minx = 1e9, minz = 1e9, maxx = -1e9, maxz = -1e9;
    for (const r of map.roads)
      for (let i = 0; i < r.pts.length; i += 2) {
        minx = Math.min(minx, r.pts[i]); maxx = Math.max(maxx, r.pts[i]);
        minz = Math.min(minz, r.pts[i + 1]); maxz = Math.max(maxz, r.pts[i + 1]);
      }
    this.minx = minx - 100; this.minz = minz - 100;
    const W = Math.ceil((maxx - minx + 200) * this.scalePx);
    const H = Math.ceil((maxz - minz + 200) * this.scalePx);
    this.base = document.createElement('canvas');
    this.base.width = W; this.base.height = H;
    this._renderBase();
    this.labelSpots = this._pickLabels();
  }

  toPx(x, z) { return [(x - this.minx) * this.scalePx, (z - this.minz) * this.scalePx]; }

  _renderBase() {
    const g = this.base.getContext('2d');
    g.fillStyle = '#10161e';
    g.fillRect(0, 0, this.base.width, this.base.height);
    // boundary
    g.strokeStyle = '#27435c';
    g.lineWidth = 2;
    g.setLineDash([6, 5]);
    g.beginPath();
    const b = this.map.boundary;
    g.moveTo(...this.toPx(b[0], b[1]));
    for (let i = 2; i < b.length; i += 2) g.lineTo(...this.toPx(b[i], b[i + 1]));
    g.closePath();
    g.stroke();
    g.setLineDash([]);
    // water
    g.strokeStyle = '#1d3f55';
    g.fillStyle = '#1d3f55';
    for (const p of this.map.waterPolys) {
      g.beginPath();
      g.moveTo(...this.toPx(p[0], p[1]));
      for (let i = 2; i < p.length; i += 2) g.lineTo(...this.toPx(p[i], p[i + 1]));
      g.closePath(); g.fill();
    }
    // parks
    g.fillStyle = '#1c2b1e';
    for (const l of this.map.land) {
      if (l.kind !== 0) continue;
      const p = l.pts;
      g.beginPath();
      g.moveTo(...this.toPx(p[0], p[1]));
      for (let i = 2; i < p.length; i += 2) g.lineTo(...this.toPx(p[i], p[i + 1]));
      g.closePath(); g.fill();
    }
    // roads by class, minor first
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (let cls = 6; cls >= 0; cls--) {
      const [color, width] = ROAD_STYLE[cls];
      g.strokeStyle = color;
      g.lineWidth = Math.max(1, width * this.scalePx * 2.4);
      g.beginPath();
      for (const r of this.map.roads) {
        if (r.cls !== cls) continue;
        g.moveTo(...this.toPx(r.pts[0], r.pts[1]));
        for (let i = 2; i < r.pts.length; i += 2) g.lineTo(...this.toPx(r.pts[i], r.pts[i + 1]));
      }
      g.stroke();
    }
  }

  _pickLabels() {
    // one label spot per street name, on its longest edge
    const best = new Map();
    for (const r of this.map.roads) {
      if (!r.name || r.cls === 6) continue;
      const cur = best.get(r.name);
      if (!cur || r.len > cur.len) best.set(r.name, r);
    }
    const spots = [];
    for (const [name, r] of best) {
      const mid = Math.floor(r.pts.length / 4) * 2;
      const dx = r.pts[Math.min(mid + 2, r.pts.length - 2)] - r.pts[Math.max(mid - 2, 0)];
      const dz = r.pts[Math.min(mid + 3, r.pts.length - 1)] - r.pts[Math.max(mid - 1, 1)];
      spots.push({
        name, x: r.pts[mid], z: r.pts[mid + 1],
        angle: Math.atan2(dz, dx), major: r.cls <= 4, len: r.len,
        ref: r.ref,
      });
    }
    return spots;
  }

  // ---- corner minimap ----
  draw(canvas, player, markers = []) {
    const g = canvas.getContext('2d');
    const S = canvas.width;
    const zoom = 1.6; // screen px per base px
    g.clearRect(0, 0, S, S);
    g.save();
    g.beginPath();
    g.arc(S / 2, S / 2, S / 2 - 2, 0, 7);
    g.clip();
    g.fillStyle = '#10161e';
    g.fillRect(0, 0, S, S);
    const [px, pz] = this.toPx(player.pos.x, player.pos.z);
    g.translate(S / 2, S / 2);
    g.rotate(player.heading + Math.PI);
    g.scale(zoom, zoom);
    g.translate(-px, -pz);
    g.drawImage(this.base, 0, 0);
    // markers
    for (const m of markers) {
      const [mx, mz] = this.toPx(m.x, m.z);
      g.fillStyle = m.color || '#38b6ff';
      g.beginPath();
      g.arc(mx, mz, 5 / zoom + 2, 0, 7);
      g.fill();
    }
    g.restore();
    // nearby street names (drawn unrotated for readability)
    g.save();
    g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 2, 0, 7); g.clip();
    g.font = '11px system-ui, sans-serif';
    g.textAlign = 'center';
    const cosH = Math.cos(player.heading + Math.PI), sinH = Math.sin(player.heading + Math.PI);
    let drawn = 0;
    for (const s of this.labelSpots) {
      if (drawn >= 4) break;
      const d2 = (s.x - player.pos.x) ** 2 + (s.z - player.pos.z) ** 2;
      if (d2 > 220 * 220 || !s.major) continue;
      const [sx, sz] = this.toPx(s.x, s.z);
      const rx = (sx - px) * zoom, rz = (sz - pz) * zoom;
      const ex = S / 2 + rx * cosH - rz * sinH;
      const ey = S / 2 + rx * sinH + rz * cosH;
      if (ex < 14 || ex > S - 14 || ey < 14 || ey > S - 14) continue;
      g.strokeStyle = 'rgba(0,0,0,0.8)'; g.lineWidth = 3;
      g.strokeText(s.name, ex, ey);
      g.fillStyle = '#dfe8f0';
      g.fillText(s.name, ex, ey);
      drawn++;
    }
    g.restore();
    // player arrow
    g.fillStyle = '#38b6ff';
    g.save();
    g.translate(S / 2, S / 2);
    g.beginPath();
    g.moveTo(0, -9); g.lineTo(6, 7); g.lineTo(0, 3.5); g.lineTo(-6, 7);
    g.closePath(); g.fill();
    g.restore();
  }

  // ---- big map ----
  drawBig(canvas, player, markers = [], view) {
    const g = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    g.fillStyle = '#0b0f14';
    g.fillRect(0, 0, W, H);
    const scale = view.zoom;
    g.save();
    g.translate(W / 2 - view.x * scale, H / 2 - view.y * scale);
    g.scale(scale, scale);
    g.drawImage(this.base, 0, 0);
    g.restore();

    const project = (x, z) => {
      const [bx, bz] = this.toPx(x, z);
      return [W / 2 + (bx - view.x) * scale, H / 2 + (bz - view.y) * scale];
    };
    // street labels
    g.textAlign = 'center';
    for (const s of this.labelSpots) {
      if (!s.major && scale < 2.4) continue;
      if (s.len < (scale < 1.2 ? 500 : scale < 2.4 ? 200 : 0)) continue;
      const [ex, ey] = project(s.x, s.z);
      if (ex < -40 || ex > W + 40 || ey < -20 || ey > H + 20) continue;
      g.save();
      g.translate(ex, ey);
      let a = s.angle;
      if (a > Math.PI / 2) a -= Math.PI;
      if (a < -Math.PI / 2) a += Math.PI;
      g.rotate(a);
      g.font = `${s.major ? 12 : 10.5}px system-ui, sans-serif`;
      g.strokeStyle = 'rgba(0,0,0,0.85)'; g.lineWidth = 3;
      const label = s.ref ? `${s.name} (Rt ${s.ref})` : s.name;
      g.strokeText(label, 0, -4);
      g.fillStyle = '#e8eef5';
      g.fillText(label, 0, -4);
      g.restore();
    }
    for (const m of markers) {
      const [ex, ey] = project(m.x, m.z);
      g.fillStyle = m.color || '#38b6ff';
      g.beginPath(); g.arc(ex, ey, 7, 0, 7); g.fill();
      if (m.label) {
        g.font = 'bold 12px system-ui, sans-serif';
        g.fillStyle = '#fff';
        g.fillText(m.label, ex, ey - 12);
      }
    }
    // player
    const [ex, ey] = project(player.pos.x, player.pos.z);
    g.save();
    g.translate(ex, ey);
    g.rotate(-(player.heading + Math.PI));
    g.fillStyle = '#38b6ff';
    g.beginPath();
    g.moveTo(0, -11); g.lineTo(7, 9); g.lineTo(0, 4.5); g.lineTo(-7, 9);
    g.closePath(); g.fill();
    g.restore();
  }
}
