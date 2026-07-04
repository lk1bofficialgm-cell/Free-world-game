# 🚗 Naugatuck Drive

An open-world 3D driving game set in a **1:1 replica of Naugatuck, Connecticut** — every real
street with its real name, shape and connections, built from OpenStreetMap data. Runs in any
modern browser on **PC (keyboard)** and **phone (touch)**, installs as a **PWA**, and works
offline after the first visit.

| Real street map | Downtown from above | On the phone |
|---|---|---|
| ![Map](docs/screenshot-map.png) | ![Aerial](docs/screenshot-aerial.png) | ![Mobile](docs/screenshot-mobile.png) |

## What's in the game

- **The real Naugatuck** — 500+ named streets (Rubber Ave, Church St, Meadow St, Maple St,
  New Haven Rd/Rt 63, the Route 8 expressway with its river bridges, …), 12,000+ real building
  footprints extruded to 3D, the Naugatuck River, parks and woods, and **real elevation** —
  the town's hills are the actual USGS terrain (36–277 m).
- **6 fictional cars** (no real brands): Sprig 3 hatchback, Harbor LX sedan, Mule 2500 pickup,
  Rumbler V8 muscle, Comet GT-R supercar, Bighorn 4x4 off-roader — with paint colors,
  speed/accel/handling tuning, and cosmetic crash dents + reset.
- **Arcade-realistic driving**: grip, weight-transfer feel, handbrake drifts, loose-surface
  sliding, snow/rain grip loss.
- **Civilians with a strict zero-harm rule**: pedestrians walk downtown sidewalks, dodge cars,
  and can *never* be hit — cars ghost straight through. No injuries, ever.
- **World settings**: traffic density (none→heavy), time of day (morning/noon/sunset/night/
  real-time sync), weather (clear/rain/snow), pedestrians on/off, sound, draw distance,
  save/load preset.
- **Game modes** (all unlocked): free drive with real spawn points, time trials on real
  streets with best times saved locally, parking / drift / deliver-to-a-real-address
  challenges.
- **Polish**: rotating minimap with street names, full-town map (M), street signs at real
  intersections, synthesized engine/skid/wind audio (no assets), pause menu, photo mode,
  dark UI in portrait & landscape.

## Controls

| Action | PC | Phone |
|---|---|---|
| Drive | WASD or arrow keys | ▲ gas / ▼ brake buttons (right) |
| Steer | A/D or ←/→ | ◀ ▶ buttons (left) or **tilt** (Settings) |
| Handbrake | Space | HB button |
| Camera | C | 📷 button |
| Map | M | 🗺 button |
| Reset car | R | ↺ button |
| Pause | Esc / P | ⏸ button |

---

## 1. Run it locally

```bash
npm install
npm run dev        # dev server at http://localhost:5173
```

Production build + preview:

```bash
npm run build      # outputs static site to dist/
npm run preview    # serves dist/ at http://localhost:4173
```

That's it — the real map data is already baked into `public/data/` (see
[The map data pipeline](#the-map-data-pipeline) to regenerate it).

## 2. Push it to GitHub

```bash
git init                                   # skip if already a repo
git add -A
git commit -m "Naugatuck Drive"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

## 3. Deploy free

### Option A — Vercel (recommended: simplest, great compression)

1. Go to [vercel.com](https://vercel.com) and sign in **with your GitHub account** (free Hobby plan).
2. Click **Add New… → Project**, and **Import** your GitHub repo.
3. Vercel auto-detects **Vite**. Leave everything as detected
   (Build command `vite build`, output `dist`). Click **Deploy**.
4. ~1 minute later you get a live URL like `https://your-repo.vercel.app`.
   Every future `git push` redeploys automatically.

### Option B — GitHub Pages (also free, workflow included)

This repo ships `.github/workflows/deploy-pages.yml`, so:

1. On GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main` (or run the workflow from the Actions tab).
3. Your game appears at `https://<your-username>.github.io/<your-repo>/`.
   (The build uses relative paths, so the subdirectory just works.)

## 4. Install it on your phone (PWA)

Open your deployed URL on the phone, then:

- **Android (Chrome)**: tap the **⋮** menu → **Add to Home screen** (or the "Install app"
  prompt) → **Install**.
- **iPhone (Safari)**: tap the **Share** button → **Add to Home Screen** → **Add**.

It launches fullscreen like a native app, and after the first load the service worker caches
everything (~2.5 MB) so it runs offline. Tip: turn on **tilt steering** in Settings.

---

## The map data pipeline

The game never calls a map API at runtime. `tools/fetch_map.py` runs **once at build time** and bakes:

- `public/data/map.json` (~1.3 MB) — roads (name, route ref, class, geometry), building
  footprints + heights, the river, parks, the borough boundary, and 1,700+ real street
  addresses, all delta-quantized to decimeters in local meters.
- `public/data/height.png` (~1.5 MB) — real elevation resampled to a 10 m grid aligned to
  game coordinates (Terrarium encoding).

Sources: **OpenStreetMap** (via the Overture Maps public dataset on AWS S3 — queried with
DuckDB by bounding box, clipped to Naugatuck's real borough boundary) and **Mapzen/AWS
Terrarium terrain tiles**. To regenerate with fresh data:

```bash
pip install duckdb duckdb-extension-httpfs duckdb-extension-spatial pillow numpy
npm run fetch-map
```

## Limits to know about

- **Map detail**: buildings are extruded footprints with estimated heights (OSM rarely has
  real heights in Naugatuck) — downtown blocks are taller, houses ~1–2 stories. Driveways and
  parking lots exist as thin service roads; sidewalks aren't modeled as geometry.
- **Terrain**: real elevation at ~10 m resolution, so very small bumps/retaining walls are
  smoothed; roads are gently seated into hillsides (cut/fill), and Route 8's river crossings
  are simplified flat bridge spans.
- **Performance**: tuned for mid-range phones (merged geometry, chunked distance culling, no
  shadows/post-processing). If a low-end phone struggles, set **Draw distance: Near** and
  **Traffic: Light**. Total download is ~2.9 MB of map data + ~150 KB gzipped code.
- **Physics**: arcade by design — no rollovers or airborne jumps; collisions are cosmetic.
- **Traffic** follows real streets but ignores traffic lights/stop signs (Naugatuck's signal
  data isn't complete in OSM); it yields around the player instead.

## Credits & data licenses

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL),
  via the [Overture Maps Foundation](https://overturemaps.org) distribution.
- Elevation: Mapzen/Amazon [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
  (Terrarium), containing USGS 3DEP / SRTM data.
- Engine: [Three.js](https://threejs.org). Built with [Vite](https://vitejs.dev).
- All cars, names and logos are fictional.
