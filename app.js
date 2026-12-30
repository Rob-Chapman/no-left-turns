import { buildGraph, findRoute, routeToGPX } from './router.js';

const PENALTY_PRESETS = [
  { seconds: 0, label: 'Off (0s)' },
  { seconds: 60, label: 'Mild (+60s)' },
  { seconds: 180, label: 'UPS Standard (+180s)' },
  { seconds: 600, label: 'Aggressive (+600s)' },
  { seconds: 3600, label: 'Strict (Avoid if possible)' },
];

// Pre-warmed static OSM bundles served directly alongside the site (zero Overpass latency)
const DEMO_BUNDLES = [
  {
    id: 'brisbane',
    url: './demos/brisbane.json',
    bbox: { south: -27.5090, west: 152.9788, north: -27.4482, east: 153.0406 },
  },
  {
    id: 'sydney',
    url: './demos/sydney.json',
    bbox: { south: -33.9007, west: 151.1815, north: -33.8415, east: 151.2292 },
  },
  {
    id: 'melbourne',
    url: './demos/melbourne.json',
    bbox: { south: -37.8351, west: 144.9467, north: -37.7912, east: 145.0040 },
  },
  {
    id: 'sf_st_francis',
    url: './demos/sf_st_francis.json',
    bbox: { south: 37.7106, west: -122.5087, north: 37.7620, east: -122.4354 },
  },
  {
    id: 'sf',
    url: './demos/sf.json',
    bbox: { south: 37.7454, west: -122.4388, north: 37.8022, east: -122.3898 },
  },
];

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const REGIONS = {
  au: {
    code: 'AU',
    avoidSide: 'right',
    turnWord: 'right',
    TurnWord: 'Right',
    safeWord: 'Left',
    brandTitle: 'NoRightTurns',
    brandIcon: '↰',
    subtitle: 'UPS-style edge-based router for left-hand traffic',
    demosLabel: 'Instant Australian Demos',
    routeLabel: 'No-Right-Turns',
    defaultCenter: [-27.472, 152.999],
    photonBbox: '112.9,-43.7,153.7,-10.6',
    presets: {
      brisbane: {
        label: 'Brisbane (Milton Rd)',
        bundleId: 'brisbane',
        start: { lat: -27.4596, lon: 153.0007, label: 'Paddington (Latrobe Tce), Brisbane' },
        end: { lat: -27.4852, lon: 152.9928, label: 'Toowong Village, Brisbane' },
      },
      brisbane_cbd: {
        label: 'Brisbane (Roma St)',
        bundleId: 'brisbane',
        start: { lat: -27.4656, lon: 153.0189, label: 'Roma St Station, Brisbane' },
        end: { lat: -27.4852, lon: 152.9928, label: 'Toowong Village, Brisbane' },
      },
      sydney: {
        label: 'Sydney',
        bundleId: 'sydney',
        start: { lat: -33.8842, lon: 151.2116, label: 'Surry Hills, Sydney' },
        end: { lat: -33.8731, lon: 151.1995, label: 'Darling Harbour, Sydney' },
      },
      melbourne: {
        label: 'Melbourne',
        bundleId: 'melbourne',
        start: { lat: -37.8012, lon: 144.9785, label: 'Fitzroy, Melbourne' },
        end: { lat: -37.8226, lon: 144.9648, label: 'Southbank, Melbourne' },
      },
    },
  },
  us: {
    code: 'US',
    avoidSide: 'left',
    turnWord: 'left',
    TurnWord: 'Left',
    safeWord: 'Right',
    brandTitle: 'NoLeftTurns',
    brandIcon: '↱',
    subtitle: 'Classic UPS ORION router for right-hand traffic',
    demosLabel: 'Instant US Demos',
    routeLabel: 'No-Left-Turns',
    defaultCenter: [37.7343, -122.4706],
    photonBbox: '-125.0,24.4,-66.9,49.4',
    presets: {
      sf_st_francis: {
        label: 'SF · St. Francis Circle',
        bundleId: 'sf_st_francis',
        start: { lat: 37.7285, lon: -122.4765, label: 'Stonestown Galleria, SF' },
        end: { lat: 37.7408, lon: -122.4660, label: 'West Portal, SF' },
      },
      sf: {
        label: 'SF · Mission → FiDi',
        bundleId: 'sf',
        start: { lat: 37.7609, lon: -122.4215, label: 'Mission District, SF' },
        end: { lat: 37.7897, lon: -122.4014, label: 'Financial District, SF' },
      },
      sf_castro: {
        label: 'SF · Castro → N. Beach',
        bundleId: 'sf',
        start: { lat: 37.7620, lon: -122.4348, label: 'The Castro, SF' },
        end: { lat: 37.8005, lon: -122.4091, label: 'North Beach, SF' },
      },
      sf_hayes: {
        label: 'SF · Hayes → Embarc.',
        bundleId: 'sf',
        start: { lat: 37.7764, lon: -122.4243, label: 'Hayes Valley, SF' },
        end: { lat: 37.7936, lon: -122.3930, label: 'Embarcadero, SF' },
      },
    },
  },
};

// State
let currentRegion = 'us';
let activePresetKey = null;
let startPoint = null;
let endPoint = null;
let startMarker = null;
let endMarker = null;
let loadedBbox = null;
let cachedGraph = null;
let lastNrtRoute = null;
let lastStdRoute = null;
const bundleGraphCache = new Map();

// DOM refs
const sidebar = document.getElementById('sidebar');
const btnMobileSheet = document.getElementById('btn-mobile-sheet');
const btnMobileRegion = document.getElementById('btn-mobile-region');
const sheetHandleBar = document.getElementById('sheet-handle-bar');
const miniRouteName = document.getElementById('mini-route-name');
const miniBadge = document.getElementById('mini-badge');

const inputStart = document.getElementById('input-start');
const inputEnd = document.getElementById('input-end');
const resultsStart = document.getElementById('results-start');
const resultsEnd = document.getElementById('results-end');
const penaltySlider = document.getElementById('penalty-slider');
const penaltyLabel = document.getElementById('penalty-label');
const chkOneway = document.getElementById('chk-oneway');
const chkSignals = document.getElementById('chk-signals');
const chkCompare = document.getElementById('chk-compare');
const chkMarkers = document.getElementById('chk-markers');
const statusBanner = document.getElementById('status-banner');
const comparisonSection = document.getElementById('comparison-section');
const directionsSection = document.getElementById('directions-section');
const directionsList = document.getElementById('directions-list');
const mapHint = document.getElementById('map-hint');

// Initialize Leaflet map centered on St. Francis Circle, San Francisco
const map = L.map('map', { zoomControl: true }).setView([37.7343, -122.4706], 14);

L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19,
}).addTo(map);

const routeLayer = L.layerGroup().addTo(map);
const markerLayer = L.layerGroup().addTo(map);

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setMobileSheetOpen(open) {
  sidebar.classList.toggle('sheet-open', open);
  btnMobileSheet.setAttribute('aria-expanded', String(open));
  btnMobileSheet.textContent = open ? 'Map' : 'Controls';
}

btnMobileSheet.addEventListener('click', () => {
  setMobileSheetOpen(!sidebar.classList.contains('sheet-open'));
});

sheetHandleBar.addEventListener('click', () => {
  setMobileSheetOpen(!sidebar.classList.contains('sheet-open'));
});

sheetHandleBar.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setMobileSheetOpen(!sidebar.classList.contains('sheet-open'));
  }
});

btnMobileRegion.addEventListener('click', () => {
  const next = currentRegion === 'au' ? 'us' : 'au';
  applyRegion(next, true);
  const firstPreset = Object.keys(REGIONS[next].presets)[0];
  if (firstPreset) loadPreset(next, firstPreset);
});

function createPinIcon(letter, color) {
  return L.divIcon({
    className: 'custom-pin',
    html: `<div style="
      width:28px;height:28px;border-radius:50%;
      background:${color};color:#fff;font-weight:800;font-size:13px;
      display:flex;align-items:center;justify-content:center;
      border:2px solid #fff;box-shadow:0 3px 10px rgba(0,0,0,0.45);
    ">${letter}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

function showStatus(msg, type = 'info') {
  statusBanner.textContent = msg;
  statusBanner.className = `status ${type}`;
  statusBanner.classList.remove('hidden');
}

function hideStatus() {
  statusBanner.classList.add('hidden');
}

function formatDist(meters) {
  const abs = Math.abs(meters);
  const sign = meters < 0 ? '-' : '';
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} km`;
  return `${sign}${Math.round(abs)} m`;
}

function formatTime(seconds) {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return `${Math.max(1, Math.round(seconds))} sec`;
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m}m`;
  }
  return `${mins} min`;
}

function countUncontrolledAvoided(route) {
  if (!route || !route.ok) return 0;
  return route.steps.filter((s) => s.isAvoidedTurn && !s.atSignal).length;
}

function setStart(lat, lon, label = null) {
  startPoint = { lat, lon };
  inputStart.value = label || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  if (startMarker) startMarker.remove();
  startMarker = L.marker([lat, lon], {
    icon: createPinIcon('A', '#10b981'),
    draggable: true,
  })
    .addTo(map)
    .on('dragend', (e) => {
      const pos = e.target.getLatLng();
      activePresetKey = null;
      highlightPresetChip(null);
      startPoint = { lat: pos.lat, lon: pos.lng };
      inputStart.value = `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
      if (endPoint) computeAndRender();
    });
}

function setEnd(lat, lon, label = null) {
  endPoint = { lat, lon };
  inputEnd.value = label || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  if (endMarker) endMarker.remove();
  endMarker = L.marker([lat, lon], {
    icon: createPinIcon('B', '#ef4444'),
    draggable: true,
  })
    .addTo(map)
    .on('dragend', (e) => {
      const pos = e.target.getLatLng();
      activePresetKey = null;
      highlightPresetChip(null);
      endPoint = { lat: pos.lat, lon: pos.lng };
      inputEnd.value = `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`;
      if (startPoint) computeAndRender();
    });
}

function bboxContains(bbox, p1, p2, margin = 0.003) {
  if (!bbox) return false;
  const minLat = Math.min(p1.lat, p2.lat) - margin;
  const maxLat = Math.max(p1.lat, p2.lat) + margin;
  const minLon = Math.min(p1.lon, p2.lon) - margin;
  const maxLon = Math.max(p1.lon, p2.lon) + margin;
  return (
    minLat >= bbox.south &&
    maxLat <= bbox.north &&
    minLon >= bbox.west &&
    maxLon <= bbox.east
  );
}

function findMatchingDemoBundle(p1, p2, preferredBundleId = null) {
  if (preferredBundleId) {
    const pref = DEMO_BUNDLES.find((b) => b.id === preferredBundleId);
    if (pref && bboxContains(pref.bbox, p1, p2, 0.002)) return pref;
  }
  return DEMO_BUNDLES.find((b) => bboxContains(b.bbox, p1, p2, 0.003)) || null;
}

async function fetchOverpassDirect(bbox) {
  if (bbox.north - bbox.south > 0.45 || bbox.east - bbox.west > 0.45) {
    throw new Error('Trip area is too large for on-demand Overpass fetching (keep trips within ~35 km).');
  }

  // Fast path: if running locally under node server.mjs, try /api/osm first
  const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  if (isLocal) {
    try {
      const localRes = await fetch(
        `/api/osm?south=${bbox.south}&west=${bbox.west}&north=${bbox.north}&east=${bbox.east}`
      );
      if (localRes.ok) {
        const cacheStatus = localRes.headers.get('X-Cache-Status') || 'local';
        return { osmData: await localRes.json(), cacheInfo: cacheStatus };
      }
    } catch {
      // Fall through to direct browser Overpass fetch
    }
  }

  const bboxStr = `${bbox.south.toFixed(5)},${bbox.west.toFixed(5)},${bbox.north.toFixed(5)},${bbox.east.toFixed(5)}`;
  const query = `[out:json][timeout:25];
(
  way["highway"~"^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street)$"]["area"!="yes"](${bboxStr});
  relation["type"="restriction"](${bboxStr});
)->.net;
.net out body;
.net >;
out skel qt;
node["highway"="traffic_signals"](${bboxStr});
out body;`;

  const controllers = OVERPASS_MIRRORS.map(() => new AbortController());
  const attempts = OVERPASS_MIRRORS.map(async (mirror, idx) => {
    const controller = controllers[idx];
    const timer = setTimeout(() => controller.abort(), 26000);
    try {
      const res = await fetch(mirror, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.trim().startsWith('{')) throw new Error('Non-JSON Overpass reply');
      return { osmData: JSON.parse(text), idx };
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    const winner = await Promise.any(attempts);
    controllers.forEach((c, i) => {
      if (i !== winner.idx) c.abort();
    });
    return { osmData: winner.osmData, cacheInfo: 'live OSM' };
  } catch {
    throw new Error(
      'Public OpenStreetMap Overpass mirrors are busy right now. Try one of the instant pre-warmed city demos or retry in a moment.'
    );
  }
}

async function ensureGraphForTrip(p1, p2, preferredBundleId = null) {
  if (cachedGraph && bboxContains(loadedBbox, p1, p2)) {
    return { graph: cachedGraph, cacheInfo: 'cached in browser' };
  }

  // Prefer instant pre-warmed static demo bundle whenever coordinates fall inside one
  const bundle = findMatchingDemoBundle(p1, p2, preferredBundleId);
  if (bundle) {
    if (bundleGraphCache.has(bundle.id)) {
      const entry = bundleGraphCache.get(bundle.id);
      cachedGraph = entry.graph;
      loadedBbox = entry.bbox;
      return { graph: cachedGraph, cacheInfo: 'pre-warmed demo' };
    }
    showStatus(`Loading pre-warmed ${bundle.id.toUpperCase()} road graph...`, 'info');
    const res = await fetch(bundle.url);
    if (res.ok) {
      const osmData = await res.json();
      showStatus('Building directed road graph...', 'info');
      const graph = buildGraph(osmData);
      const bbox = osmData.bbox || bundle.bbox;
      bundleGraphCache.set(bundle.id, { graph, bbox });
      cachedGraph = graph;
      loadedBbox = bbox;
      return { graph, cacheInfo: 'pre-warmed demo' };
    }
  }

  // Otherwise fetch live Overpass OSM road data directly from the browser
  const spanLat = Math.abs(p1.lat - p2.lat);
  const spanLon = Math.abs(p1.lon - p2.lon);
  const padLat = Math.min(0.025, Math.max(0.008, spanLat * 0.3));
  const padLon = Math.min(0.028, Math.max(0.01, spanLon * 0.3));

  const bbox = {
    south: Math.min(p1.lat, p2.lat) - padLat,
    north: Math.max(p1.lat, p2.lat) + padLat,
    west: Math.min(p1.lon, p2.lon) - padLon,
    east: Math.max(p1.lon, p2.lon) + padLon,
  };

  showStatus('Fetching live OpenStreetMap road network for this area...', 'info');
  const { osmData, cacheInfo } = await fetchOverpassDirect(bbox);

  showStatus('Building directed road graph with turn geometry...', 'info');
  cachedGraph = buildGraph(osmData);
  loadedBbox = bbox;

  return { graph: cachedGraph, cacheInfo };
}

function renderRoutesOnMap() {
  routeLayer.clearLayers();
  markerLayer.clearLayers();

  if (!lastNrtRoute || !lastNrtRoute.ok) return;

  if (chkCompare.checked && lastStdRoute && lastStdRoute.ok) {
    L.polyline(lastStdRoute.coords, {
      color: '#64748b',
      weight: 5,
      opacity: 0.72,
      dashArray: '8, 8',
    })
      .bindTooltip('Standard fastest route')
      .addTo(routeLayer);
  }

  L.polyline(lastNrtRoute.coords, {
    color: '#064e3b',
    weight: 9,
    opacity: 0.45,
  }).addTo(routeLayer);

  const nrtLine = L.polyline(lastNrtRoute.coords, {
    color: '#10b981',
    weight: 5,
    opacity: 0.95,
  })
    .bindTooltip(`${REGIONS[currentRegion].routeLabel} route`)
    .addTo(routeLayer);

  if (chkMarkers.checked) {
    for (const m of lastNrtRoute.turnMarkers) {
      const color =
        m.type === 'avoided' || m.type === 'right'
          ? '#ef4444'
          : m.type === 'roundabout'
            ? '#a78bfa'
            : m.type === 'uturn'
              ? '#f59e0b'
              : '#10b981';
      const radius = m.type === 'avoided' || m.type === 'right' ? 7 : 5;
      L.circleMarker(m.coord, {
        radius,
        color: '#fff',
        weight: 2,
        fillColor: color,
        fillOpacity: 1,
      })
        .bindTooltip(m.label)
        .addTo(markerLayer);
    }
  }

  return nrtLine;
}

function renderComparisonAndSteps(graph, cacheInfo) {
  const reg = REGIONS[currentRegion];
  const std = lastStdRoute.summary;
  const nrt = lastNrtRoute.summary;
  const stdUnctl = countUncontrolledAvoided(lastStdRoute);
  const nrtUnctl = countUncontrolledAvoided(lastNrtRoute);
  const unctlMode = chkSignals.checked;

  document.getElementById('std-rights').textContent = unctlMode ? stdUnctl : std.avoidedTurns;
  document.getElementById('nrt-rights').textContent = unctlMode ? nrtUnctl : nrt.avoidedTurns;

  const turnLbl = unctlMode ? `Uncontrolled ${reg.turnWord}s` : `${reg.TurnWord} turns`;
  document.getElementById('std-turn-lbl').textContent = turnLbl;
  document.getElementById('nrt-turn-lbl').textContent = turnLbl;

  document.getElementById('std-unctl').textContent = unctlMode
    ? `${std.avoidedTurns} total (${std.avoidedTurns - stdUnctl} at lights)`
    : stdUnctl > 0
      ? `${stdUnctl} uncontrolled`
      : std.avoidedTurns > 0
        ? 'All at traffic lights'
        : 'None';

  document.getElementById('nrt-unctl').textContent = unctlMode
    ? `${nrt.avoidedTurns} total (${nrt.avoidedTurns - nrtUnctl} at lights)`
    : nrtUnctl > 0
      ? `${nrtUnctl} uncontrolled`
      : nrt.avoidedTurns > 0
        ? 'All at traffic lights'
        : '0 uncontrolled';

  document.getElementById('std-dist').textContent = formatDist(std.distanceMeters);
  document.getElementById('std-time').textContent = formatTime(std.durationSeconds);
  document.getElementById('nrt-dist').textContent = formatDist(nrt.distanceMeters);
  document.getElementById('nrt-time').textContent = formatTime(nrt.durationSeconds);

  const stdMetric = unctlMode ? stdUnctl : std.avoidedTurns;
  const nrtMetric = unctlMode ? nrtUnctl : nrt.avoidedTurns;
  const eliminated = stdMetric - nrtMetric;
  const extraDist = nrt.distanceMeters - std.distanceMeters;
  const extraSec = nrt.durationSeconds - std.durationSeconds;
  const tw = unctlMode ? `uncontrolled ${reg.turnWord}` : reg.turnWord;
  const distDelta = `${extraDist >= 0 ? '+' : ''}${formatDist(extraDist)}`;
  const timeDelta = `${extraSec >= 0 ? '+' : ''}${Math.round(extraSec)}s`;

  const pill = document.getElementById('savings-pill');
  if (nrtMetric === 0 && stdMetric > 0) {
    pill.className = 'savings-pill';
    pill.textContent = `Eliminated all ${stdMetric} ${tw} turn${stdMetric === 1 ? '' : 's'}! (${distDelta}, ${timeDelta})`;
  } else if (nrtMetric === 0 && stdMetric === 0) {
    pill.className = 'savings-pill';
    pill.textContent = `0 ${tw} turns — the fastest route already has none!`;
  } else if (eliminated > 0) {
    pill.className = 'savings-pill warn';
    pill.textContent = `Eliminated ${eliminated} of ${stdMetric} ${tw} turns (${nrtMetric} remaining). Try raising penalty to Strict.`;
  } else {
    pill.className = 'savings-pill warn';
    pill.textContent = `${nrtMetric} ${tw} turn${nrtMetric === 1 ? '' : 's'} unavoidable at this penalty level.`;
  }

  // Update mobile collapsed bottom-sheet summary bar
  const shortStart = (inputStart.value || 'Start').split(',')[0];
  const shortEnd = (inputEnd.value || 'End').split(',')[0];
  miniRouteName.textContent = `${shortStart} → ${shortEnd}`;
  miniBadge.textContent = `${stdMetric} → ${nrtMetric} ${reg.turnWord}s (${timeDelta})`;

  document.getElementById('graph-meta').textContent =
    `Graph: ${graph.stats.nodeCount.toLocaleString()} intersections, ${graph.stats.edgeCount.toLocaleString()} segments • Routed in ${nrt.computeMs} ms (${cacheInfo})`;

  comparisonSection.classList.remove('hidden');

  // Render turn-by-turn steps
  directionsList.innerHTML = '';
  for (const step of lastNrtRoute.steps) {
    const li = document.createElement('li');
    li.className = `step-item${step.isAvoidedTurn ? ' step-right' : ''}`;

    let icon = '↑';
    let iconCls = '';
    if (step.type === 'left' || step.type === 'slight_left') {
      icon = '↰';
      iconCls = step.isAvoidedTurn ? 'icon-right' : 'icon-left';
    } else if (step.type === 'right' || step.type === 'slight_right') {
      icon = '↱';
      iconCls = step.isAvoidedTurn ? 'icon-right' : 'icon-left';
    } else if (step.type === 'roundabout') {
      icon = '⟳';
      iconCls = 'icon-rb';
    } else if (step.type === 'uturn') {
      icon = '↺';
      iconCls = 'icon-right';
    } else if (step.type === 'depart') {
      icon = 'A';
      iconCls = 'icon-left';
    } else if (step.type === 'arrive') {
      icon = 'B';
      iconCls = 'icon-right';
    }

    const extraTag = step.isAvoidedTurn
      ? ` <span style="color:${step.atSignal ? '#fcd34d' : '#ff7b72'};font-weight:700;">(${step.atSignal ? 'traffic lights' : 'uncontrolled'})</span>`
      : step.isOneWayTurn && (step.type === 'right' || step.type === 'slight_right' || step.type === 'left' || step.type === 'slight_left')
        ? ` <span style="color:#34d399;font-weight:600;">(one-way)</span>`
        : '';

    li.innerHTML = `
      <span class="step-icon ${iconCls}">${icon}</span>
      <div class="step-body">
        <div class="step-text">${escapeHtml(step.instruction)}${extraTag}</div>
        ${step.distance > 0 ? `<div class="step-dist">${formatDist(step.distance)}</div>` : ''}
      </div>
    `;

    li.addEventListener('click', () => {
      if (step.coord) {
        if (window.innerWidth <= 820) setMobileSheetOpen(false);
        map.setView(step.coord, Math.max(map.getZoom(), 16));
      }
    });

    directionsList.appendChild(li);
  }

  directionsSection.classList.remove('hidden');
}

function buildShareHash() {
  const p = parseInt(penaltySlider.value, 10);
  const sig = chkSignals.checked ? 1 : 0;
  if (activePresetKey && p === 2 && sig === 0) {
    return `#${activePresetKey}`;
  }
  const params = new URLSearchParams();
  params.set('r', currentRegion);
  if (activePresetKey) {
    params.set('demo', activePresetKey);
  } else if (startPoint && endPoint) {
    params.set('a', `${startPoint.lat.toFixed(5)},${startPoint.lon.toFixed(5)}`);
    params.set('b', `${endPoint.lat.toFixed(5)},${endPoint.lon.toFixed(5)}`);
  }
  params.set('p', String(p));
  if (sig) params.set('sig', '1');
  return `#${params.toString()}`;
}

async function computeAndRender(fitBounds = false, preferredBundleId = null) {
  if (!startPoint || !endPoint) {
    showStatus('Set both Start (A) and Destination (B) first.', 'error');
    return;
  }

  mapHint.classList.add('hidden');

  try {
    const { graph, cacheInfo } = await ensureGraphForTrip(startPoint, endPoint, preferredBundleId);
    const preset = PENALTY_PRESETS[parseInt(penaltySlider.value, 10)];
    const reg = REGIONS[currentRegion];

    lastStdRoute = findRoute(graph, startPoint, endPoint, {
      avoidSide: reg.avoidSide,
      turnPenalty: 0,
      allowTrafficLightTurns: true,
      allowOneWayTurns: chkOneway.checked,
      avoidUTurns: true,
    });

    lastNrtRoute = findRoute(graph, startPoint, endPoint, {
      avoidSide: reg.avoidSide,
      turnPenalty: preset.seconds,
      allowTrafficLightTurns: chkSignals.checked,
      allowOneWayTurns: chkOneway.checked,
      avoidUTurns: true,
    });

    if (!lastNrtRoute.ok) {
      showStatus(lastNrtRoute.error, 'error');
      return;
    }

    hideStatus();
    const nrtLine = renderRoutesOnMap();
    renderComparisonAndSteps(graph, cacheInfo);

    if (fitBounds && nrtLine) {
      const bounds =
        chkCompare.checked && lastStdRoute?.ok
          ? L.latLngBounds([...lastNrtRoute.coords, ...lastStdRoute.coords])
          : nrtLine.getBounds();
      const pad = window.innerWidth <= 820 ? [60, 110] : [50, 50];
      map.fitBounds(bounds, { paddingTopLeft: [40, 75], paddingBottomRight: pad });
    }
  } catch (err) {
    showStatus(err.message, 'error');
  }
}

function rerouteInstant() {
  const preset = PENALTY_PRESETS[parseInt(penaltySlider.value, 10)];
  penaltyLabel.textContent = preset.label;
  if (cachedGraph && startPoint && endPoint) {
    computeAndRender(false);
  }
}

penaltySlider.addEventListener('input', rerouteInstant);
chkOneway.addEventListener('change', rerouteInstant);
chkSignals.addEventListener('change', rerouteInstant);
chkCompare.addEventListener('change', () => renderRoutesOnMap());
chkMarkers.addEventListener('change', () => renderRoutesOnMap());

// Map click handler
map.on('click', (e) => {
  const { lat, lng } = e.latlng;
  activePresetKey = null;
  highlightPresetChip(null);
  if (!startPoint) {
    setStart(lat, lng);
  } else if (!endPoint) {
    setEnd(lat, lng);
    computeAndRender(true);
  } else {
    setEnd(lat, lng);
    computeAndRender(false);
  }
});

// Buttons
document.getElementById('btn-route').addEventListener('click', () => {
  if (window.innerWidth <= 820) setMobileSheetOpen(false);
  computeAndRender(true);
});

document.getElementById('btn-swap').addEventListener('click', () => {
  if (!startPoint && !endPoint) return;
  activePresetKey = null;
  highlightPresetChip(null);
  const tmpPt = startPoint;
  const tmpVal = inputStart.value;
  startPoint = endPoint;
  endPoint = tmpPt;
  if (startPoint) setStart(startPoint.lat, startPoint.lon, inputEnd.value);
  else if (startMarker) {
    startMarker.remove();
    startMarker = null;
    inputStart.value = '';
  }
  if (endPoint) setEnd(endPoint.lat, endPoint.lon, tmpVal);
  else if (endMarker) {
    endMarker.remove();
    endMarker = null;
    inputEnd.value = '';
  }
  if (startPoint && endPoint) computeAndRender(false);
});

document.getElementById('btn-clear').addEventListener('click', () => {
  activePresetKey = null;
  highlightPresetChip(null);
  startPoint = null;
  endPoint = null;
  if (startMarker) startMarker.remove();
  if (endMarker) endMarker.remove();
  startMarker = null;
  endMarker = null;
  inputStart.value = '';
  inputEnd.value = '';
  routeLayer.clearLayers();
  markerLayer.clearLayers();
  comparisonSection.classList.add('hidden');
  directionsSection.classList.add('hidden');
  miniRouteName.textContent = 'Tap map to pick A & B';
  miniBadge.textContent = '';
  hideStatus();
  mapHint.classList.remove('hidden');
});

document.getElementById('btn-share').addEventListener('click', async () => {
  if (!startPoint || !endPoint) return;
  const hash = buildShareHash();
  history.replaceState(null, '', hash);
  const shareUrl = `${location.origin}${location.pathname}${hash}`;
  const btn = document.getElementById('btn-share');
  try {
    await navigator.clipboard.writeText(shareUrl);
    btn.textContent = '✓ Copied';
    setTimeout(() => {
      btn.textContent = '🔗 Share';
    }, 1800);
  } catch {
    prompt('Copy route link:', shareUrl);
  }
});

document.getElementById('btn-gpx').addEventListener('click', () => {
  if (!lastNrtRoute || !lastNrtRoute.ok) return;
  const reg = REGIONS[currentRegion];
  const gpx = routeToGPX(
    lastNrtRoute,
    `${reg.brandTitle} ${reg.code} (${inputStart.value} to ${inputEnd.value})`
  );
  const blob = new Blob([gpx], { type: 'application/gpx+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${reg.brandTitle.toLowerCase()}-${currentRegion}-route.gpx`;
  a.click();
  URL.revokeObjectURL(a.href);
});

function highlightPresetChip(key) {
  document.querySelectorAll('#preset-row .chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === key);
  });
}

function loadPreset(regionKey, presetKey) {
  const reg = REGIONS[regionKey];
  const preset = reg?.presets?.[presetKey];
  if (!preset) return;
  if (currentRegion !== regionKey) {
    applyRegion(regionKey, false);
  }
  activePresetKey = presetKey;
  highlightPresetChip(presetKey);
  setStart(preset.start.lat, preset.start.lon, preset.start.label);
  setEnd(preset.end.lat, preset.end.lon, preset.end.label);
  if (window.innerWidth <= 820) setMobileSheetOpen(false);
  computeAndRender(true, preset.bundleId);
}

function applyRegion(regionKey, panMap = true) {
  currentRegion = regionKey;
  const reg = REGIONS[regionKey];

  document.querySelectorAll('.region-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.region === regionKey);
  });

  document.getElementById('brand-icon').textContent = reg.brandIcon;
  document.getElementById('brand-title').textContent = reg.brandTitle;
  document.getElementById('region-pill').textContent = reg.code;
  document.getElementById('brand-subtitle').textContent = reg.subtitle;
  document.getElementById('mobile-brand-icon').textContent = reg.brandIcon;
  document.getElementById('mobile-brand-title').textContent = reg.brandTitle;
  document.getElementById('mobile-region-pill').textContent = reg.code;
  btnMobileRegion.textContent = regionKey === 'au' ? '🇦🇺 AU ⇄ US' : '🇺🇸 US ⇄ AU';

  document.getElementById('demos-label').textContent = reg.demosLabel;
  document.getElementById('penalty-title').textContent = `${reg.TurnWord}-Turn Avoidance`;
  document.getElementById('lbl-oneway').textContent = `Allow one-way → one-way ${reg.turnWord} turns`;
  document.getElementById('lbl-signals').textContent = `Allow ${reg.turnWord} turns at traffic lights (uncontrolled only)`;
  document.getElementById('std-turn-lbl').textContent = `${reg.TurnWord} turns`;
  document.getElementById('nrt-turn-lbl').textContent = `${reg.TurnWord} turns`;
  document.getElementById('nrt-col-title').textContent = reg.routeLabel;
  document.getElementById('legend-route').textContent = reg.routeLabel;
  document.getElementById('legend-safe').textContent = reg.safeWord;
  document.getElementById('legend-avoid').textContent = reg.TurnWord;

  const presetRow = document.getElementById('preset-row');
  presetRow.innerHTML = '';
  for (const [key, preset] of Object.entries(reg.presets)) {
    const btn = document.createElement('button');
    btn.className = 'chip';
    btn.dataset.preset = key;
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      loadPreset(regionKey, key);
    });
    presetRow.appendChild(btn);
  }

  if (panMap) {
    document.getElementById('btn-clear').click();
    map.setView(reg.defaultCenter, 13);
  }
}

document.querySelectorAll('.region-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.region !== currentRegion) {
      applyRegion(btn.dataset.region, true);
    }
  });
});

// Direct client-side geocoding: Photon (fast, CORS *) with Nominatim fallback
async function geocodeQuery(q, regionKey) {
  const reg = REGIONS[regionKey];
  // 1. Komoot Photon (CORS-enabled OSM autocomplete)
  try {
    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&bbox=${reg.photonBbox}`;
    const res = await fetch(photonUrl);
    if (res.ok) {
      const data = await res.json();
      if (data.features && data.features.length > 0) {
        return data.features.map((f) => {
          const p = f.properties || {};
          const parts = [p.name, p.street, p.district || p.city || p.locality, p.state].filter(Boolean);
          return {
            name: [...new Set(parts)].join(', ') || q,
            lat: f.geometry.coordinates[1],
            lon: f.geometry.coordinates[0],
          };
        });
      }
    }
  } catch {
    // Fall through to Nominatim
  }

  // 2. Nominatim fallback
  const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=${regionKey}&limit=5&q=${encodeURIComponent(q)}`;
  const res = await fetch(nomUrl, { headers: { Accept: 'application/json' } });
  if (!res.ok) return [];
  const data = await res.json();
  return data.map((item) => ({
    name: item.display_name,
    lat: parseFloat(item.lat),
    lon: parseFloat(item.lon),
  }));
}

function setupAutocomplete(inputEl, dropdownEl, onSelect) {
  let timer = null;
  inputEl.addEventListener('input', () => {
    clearTimeout(timer);
    const q = inputEl.value.trim();
    if (q.length < 3) {
      dropdownEl.classList.add('hidden');
      return;
    }
    timer = setTimeout(async () => {
      try {
        const results = await geocodeQuery(q, currentRegion);
        dropdownEl.innerHTML = '';
        if (!results || results.length === 0) {
          dropdownEl.classList.add('hidden');
          return;
        }
        for (const item of results) {
          const div = document.createElement('div');
          div.className = 'dropdown-item';
          div.textContent = item.name;
          div.addEventListener('click', () => {
            dropdownEl.classList.add('hidden');
            activePresetKey = null;
            highlightPresetChip(null);
            onSelect(item.lat, item.lon, item.name);
            if (startPoint && endPoint) computeAndRender(true);
          });
          dropdownEl.appendChild(div);
        }
        dropdownEl.classList.remove('hidden');
      } catch {
        dropdownEl.classList.add('hidden');
      }
    }, 320);
  });

  document.addEventListener('click', (e) => {
    if (!inputEl.contains(e.target) && !dropdownEl.contains(e.target)) {
      dropdownEl.classList.add('hidden');
    }
  });
}

setupAutocomplete(inputStart, resultsStart, setStart);
setupAutocomplete(inputEnd, resultsEnd, setEnd);

// Parse URL hash deep-link or auto-load Brisbane (Milton Rd) hero demo
function initFromUrlOrDefault() {
  const rawHash = location.hash.replace(/^#/, '').trim();

  // Simple preset hash like #brisbane, #sydney, #sf, #sf_castro
  if (rawHash && !rawHash.includes('=')) {
    for (const [rKey, reg] of Object.entries(REGIONS)) {
      if (reg.presets[rawHash]) {
        applyRegion(rKey, false);
        loadPreset(rKey, rawHash);
        return;
      }
    }
  }

  // Parameterized hash like #r=au&a=-27.4596,153.0007&b=-27.4852,152.9928&p=2&sig=1
  if (rawHash && rawHash.includes('=')) {
    const params = new URLSearchParams(rawHash);
    const rKey = params.get('r') === 'us' ? 'us' : 'au';
    const p = parseInt(params.get('p') ?? '2', 10);
    if (!Number.isNaN(p) && p >= 0 && p <= 4) {
      penaltySlider.value = String(p);
      penaltyLabel.textContent = PENALTY_PRESETS[p].label;
    }
    if (params.get('sig') === '1') {
      chkSignals.checked = true;
    }
    applyRegion(rKey, false);

    const demoKey = params.get('demo');
    if (demoKey && REGIONS[rKey].presets[demoKey]) {
      loadPreset(rKey, demoKey);
      return;
    }

    const aStr = params.get('a');
    const bStr = params.get('b');
    if (aStr && bStr) {
      const [aLat, aLon] = aStr.split(',').map(Number);
      const [bLat, bLon] = bStr.split(',').map(Number);
      if (![aLat, aLon, bLat, bLon].some(Number.isNaN)) {
        setStart(aLat, aLon);
        setEnd(bLat, bLon);
        computeAndRender(true);
        return;
      }
    }
  }

  // Default: auto-load SF St. Francis Circle demo immediately
  applyRegion('us', false);
  loadPreset('us', 'sf_st_francis');
}

initFromUrlOrDefault();
