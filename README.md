# NoRightTurns / NoLeftTurns (AU & US)

UPS ORION–inspired, edge-based OpenStreetMap router that avoids turns across oncoming traffic — **right turns in Australia** (left-hand traffic) and **left turns in the USA** (right-hand traffic).

Runs **100% client-side** in the browser. Zero backend, zero build step, zero API keys.

## Features

- **Edge-based A\* turn router** (`router.js`) with configurable turn-angle penalties, roundabout exemption, OSM `type=restriction` enforcement, true one-way vs. divided dual-carriageway detection, traffic-signal proximity detection, and U-turn prevention.
- **Uncontrolled-only mode** — toggle *"Allow turns at traffic lights"* to dodge only uncontrolled across-traffic turns (e.g., uncontrolled right turns onto Brisbane's Milton Rd) while keeping signalised turns.
- **Instant pre-warmed demos** (`demos/*.json`) for Brisbane, Sydney, Melbourne, and San Francisco — plus live browser Overpass & Photon/Nominatim geocoding for custom routes anywhere in AU or US.
- **Shareable deep links** (`#brisbane`, `#sydney`, `#sf`, or custom coordinates) + **GPX 1.1 export**.

## Run Locally

Serve this directory with any static HTTP server:

```bash
npx serve .
# or
python -m http.server 8080
```

## Deploy

Push this folder directly to any static host (GitHub Pages, Cloudflare Pages, Netlify) — `.nojekyll` is included and all asset paths are relative.
