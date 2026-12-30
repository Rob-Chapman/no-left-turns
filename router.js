/**
 * NoRightTurns AU — Edge-Based OpenStreetMap Routing Engine
 *
 * Designed for Australian (left-hand traffic) roads.
 * Performs edge-based A* search with turn-angle penalties, roundabout handling,
 * OSM turn restriction enforcement, U-turn prevention, and turn-by-turn generation.
 *
 * Pure ES module — runs identically in browser and Node.js.
 */

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// Realistic Australian urban/rural average speeds (km/h) when maxspeed tag is absent
const DEFAULT_SPEEDS_KMH = {
  motorway: 100,
  motorway_link: 60,
  trunk: 80,
  trunk_link: 50,
  primary: 60,
  primary_link: 45,
  secondary: 60,
  secondary_link: 45,
  tertiary: 50,
  tertiary_link: 40,
  unclassified: 50,
  residential: 45,
  living_street: 20,
  service: 15,
};

const MAX_HEURISTIC_SPEED_MPS = 115 / 3.6; // 115 km/h upper bound for admissible A*

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG_TO_RAD) *
      Math.cos(lat2 * DEG_TO_RAD) *
      Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Bearing in degrees [0, 360) clockwise from true North.
 */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360;
}

/**
 * Signed turn angle in degrees (-180, 180].
 * Positive = RIGHT turn (clockwise).
 * Negative = LEFT turn (counter-clockwise).
 * 0 = straight ahead.
 */
export function signedTurnAngle(inBearing, outBearing) {
  let diff = ((outBearing - inBearing + 540) % 360) - 180;
  if (diff === -180) diff = 180;
  return diff;
}

function parseMaxSpeed(tags) {
  const raw = tags.maxspeed;
  if (raw) {
    const match = String(raw).match(/(\d+(?:\.\d+)?)/);
    if (match) {
      let val = parseFloat(match[1]);
      if (String(raw).toLowerCase().includes('mph')) val *= 1.60934;
      if (val >= 5 && val <= 130) return val;
    }
  }
  return DEFAULT_SPEEDS_KMH[tags.highway] || 45;
}

function isDrivableWay(tags) {
  if (!tags || !tags.highway) return false;
  if (!(tags.highway in DEFAULT_SPEEDS_KMH)) return false;
  if (tags.area === 'yes') return false;
  if (tags.access === 'private' || tags.access === 'no') return false;
  if (tags.motor_vehicle === 'no' || tags.motor_vehicle === 'private') return false;
  if (tags.vehicle === 'no' || tags.vehicle === 'private') return false;
  if (tags.motorcar === 'no' || tags.motorcar === 'private') return false;
  // Prevent rat-running through car parks, driveways, and emergency access ways
  if (
    tags.highway === 'service' &&
    ['parking_aisle', 'driveway', 'emergency_access', 'drive-through'].includes(
      tags.service
    )
  ) {
    return false;
  }
  return true;
}

function getOnewayMode(tags) {
  const ow = tags.oneway;
  if (ow === 'yes' || ow === '1' || ow === 'true') return 1;
  if (ow === '-1' || ow === 'reverse') return -1;
  if (ow === 'no' || ow === '0' || ow === 'false') return 0;
  if (tags.junction === 'roundabout' || tags.junction === 'circular') return 1;
  if (tags.highway === 'motorway' || tags.highway === 'motorway_link') return 1;
  return 0; // bidirectional
}

/**
 * Compute bearing along a polyline starting from index 0, looking ~14m ahead
 * to smooth out tiny OSM geometry kinks right at intersections.
 */
function computeStartBearing(coords) {
  const [lat0, lon0] = coords[0];
  let accum = 0;
  for (let i = 1; i < coords.length; i++) {
    const seg = haversineMeters(
      coords[i - 1][0],
      coords[i - 1][1],
      coords[i][0],
      coords[i][1]
    );
    accum += seg;
    if (accum >= 14 || i === coords.length - 1) {
      return bearingDeg(lat0, lon0, coords[i][0], coords[i][1]);
    }
  }
  return bearingDeg(lat0, lon0, coords[coords.length - 1][0], coords[coords.length - 1][1]);
}

function computeEndBearing(coords) {
  const last = coords.length - 1;
  const [latEnd, lonEnd] = coords[last];
  let accum = 0;
  for (let i = last - 1; i >= 0; i--) {
    const seg = haversineMeters(
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1]
    );
    accum += seg;
    if (accum >= 14 || i === 0) {
      return bearingDeg(coords[i][0], coords[i][1], latEnd, lonEnd);
    }
  }
  return bearingDeg(coords[0][0], coords[0][1], latEnd, lonEnd);
}

/**
 * Min-heap priority queue for A* search.
 */
class MinHeap {
  constructor() {
    this.data = [];
  }
  get size() {
    return this.data.length;
  }
  push(item) {
    this.data.push(item);
    let idx = this.data.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.data[parent].f <= this.data[idx].f) break;
      const tmp = this.data[parent];
      this.data[parent] = this.data[idx];
      this.data[idx] = tmp;
      idx = parent;
    }
  }
  pop() {
    const top = this.data[0];
    const last = this.data.pop();
    if (this.data.length > 0) {
      this.data[0] = last;
      let idx = 0;
      const len = this.data.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && this.data[left].f < this.data[smallest].f) smallest = left;
        if (right < len && this.data[right].f < this.data[smallest].f) smallest = right;
        if (smallest === idx) break;
        const tmp = this.data[idx];
        this.data[idx] = this.data[smallest];
        this.data[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  }
}

/**
 * Build a compressed directed road graph from raw Overpass JSON.
 */
export function buildGraph(osmData) {
  const nodes = new Map();
  const ways = [];
  const rawRestrictions = [];

  for (const el of osmData.elements || []) {
    if (el.type === 'node') {
      const prev = nodes.get(el.id);
      const isSignal = Boolean(
        prev?.isTrafficSignal || el.tags?.highway === 'traffic_signals'
      );
      nodes.set(el.id, {
        id: el.id,
        lat: el.lat,
        lon: el.lon,
        isTrafficSignal: isSignal,
      });
    } else if (el.type === 'way') {
      if (isDrivableWay(el.tags) && el.nodes && el.nodes.length >= 2) {
        ways.push(el);
      }
    } else if (el.type === 'relation' && el.tags?.type === 'restriction') {
      rawRestrictions.push(el);
    }
  }

  // Track which nodes are intersections, endpoints, or restriction 'via' nodes
  const nodeWayCount = new Map();
  const forcedSplitNodes = new Set();

  for (const w of ways) {
    const nds = w.nodes;
    forcedSplitNodes.add(nds[0]);
    forcedSplitNodes.add(nds[nds.length - 1]);
    for (let i = 0; i < nds.length; i++) {
      const nid = nds[i];
      nodeWayCount.set(nid, (nodeWayCount.get(nid) || 0) + 1);
      // If a way loops back on itself, split at repeated nodes
      if (i > 0 && i < nds.length - 1 && (nid === nds[0] || nid === nds[nds.length - 1])) {
        forcedSplitNodes.add(nid);
      }
    }
  }

  // Parse simple node-via turn restrictions
  // Key: `${fromWayId}:${viaNodeId}` -> { forbidden: Set<toWayId>, only: Set<toWayId> }
  const restrictions = new Map();
  for (const rel of rawRestrictions) {
    const rType = rel.tags.restriction || rel.tags['restriction:motorcar'];
    if (!rType) continue;
    let fromWay = null;
    let toWay = null;
    let viaNode = null;
    for (const m of rel.members || []) {
      if (m.role === 'from' && m.type === 'way') fromWay = m.ref;
      else if (m.role === 'to' && m.type === 'way') toWay = m.ref;
      else if (m.role === 'via' && m.type === 'node') viaNode = m.ref;
    }
    if (!fromWay || !toWay || !viaNode) continue;
    forcedSplitNodes.add(viaNode);
    const key = `${fromWay}:${viaNode}`;
    let entry = restrictions.get(key);
    if (!entry) {
      entry = { forbidden: new Set(), only: new Set() };
      restrictions.set(key, entry);
    }
    if (rType.startsWith('no_')) {
      entry.forbidden.add(toWay);
    } else if (rType.startsWith('only_')) {
      entry.only.add(toWay);
    }
  }

  // Build compressed directed edges between intersection nodes
  const edges = [];
  const adj = new Map(); // nodeId -> edgeId[]
  const graphNodes = new Map(); // intersection nodeId -> node obj

  function addDirectedEdge(fromId, toId, coords, way, speedKmh) {
    let dist = 0;
    for (let i = 1; i < coords.length; i++) {
      dist += haversineMeters(
        coords[i - 1][0],
        coords[i - 1][1],
        coords[i][0],
        coords[i][1]
      );
    }
    if (dist < 0.2) return;

    const tags = way.tags || {};
    const isRoundabout =
      tags.junction === 'roundabout' || tags.junction === 'circular';
    const baseTime = dist / (speedKmh / 3.6);
    // Small discouragement for service roads so router doesn't cut through alleys
    const servicePenalty = tags.highway === 'service' ? 12 : 0;

    const id = edges.length;
    const edge = {
      id,
      wayId: way.id,
      from: fromId,
      to: toId,
      coords,
      distance: dist,
      speedKmh,
      baseTime,
      servicePenalty,
      startBearing: computeStartBearing(coords),
      endBearing: computeEndBearing(coords),
      name: tags.name || tags.ref || '',
      highway: tags.highway,
      isRoundabout,
      oneway: getOnewayMode(tags) !== 0,
    };
    edges.push(edge);

    if (!adj.has(fromId)) adj.set(fromId, []);
    adj.get(fromId).push(id);
    if (!adj.has(toId)) adj.set(toId, []);

    if (!graphNodes.has(fromId)) graphNodes.set(fromId, nodes.get(fromId));
    if (!graphNodes.has(toId)) graphNodes.set(toId, nodes.get(toId));
  }

  for (const way of ways) {
    const nds = way.nodes;
    const oneway = getOnewayMode(way.tags);
    const speedKmh = parseMaxSpeed(way.tags);

    let segStart = 0;
    for (let i = 1; i < nds.length; i++) {
      const nid = nds[i];
      const isSplit =
        i === nds.length - 1 ||
        forcedSplitNodes.has(nid) ||
        (nodeWayCount.get(nid) || 0) > 1 ||
        nodes.get(nid)?.isTrafficSignal;

      if (isSplit) {
        const coords = [];
        let valid = true;
        for (let k = segStart; k <= i; k++) {
          const n = nodes.get(nds[k]);
          if (!n) {
            valid = false;
            break;
          }
          coords.push([n.lat, n.lon]);
        }
        if (valid && coords.length >= 2) {
          const fromId = nds[segStart];
          const toId = nds[i];
          if (oneway === 1) {
            addDirectedEdge(fromId, toId, coords, way, speedKmh);
          } else if (oneway === -1) {
            addDirectedEdge(toId, fromId, [...coords].reverse(), way, speedKmh);
          } else {
            addDirectedEdge(fromId, toId, coords, way, speedKmh);
            addDirectedEdge(toId, fromId, [...coords].reverse(), way, speedKmh);
          }
        }
        segStart = i;
      }
    }
  }

  // Propagate signalized status to intersection nodes within 32m of any traffic_signals node
  // (Australian OSM commonly maps traffic lights on approach stop-lines rather than junction centers).
  const CELL = 0.0004; // ~40-44m
  const signalGrid = new Map();
  for (const n of nodes.values()) {
    if (!n.isTrafficSignal) continue;
    const cx = Math.floor(n.lat / CELL);
    const cy = Math.floor(n.lon / CELL);
    const k = `${cx},${cy}`;
    if (!signalGrid.has(k)) signalGrid.set(k, []);
    signalGrid.get(k).push(n);
  }

  for (const gn of graphNodes.values()) {
    if (gn.isTrafficSignal) {
      gn.nearTrafficSignal = true;
      continue;
    }
    const cx = Math.floor(gn.lat / CELL);
    const cy = Math.floor(gn.lon / CELL);
    let found = false;
    for (let dx = -1; dx <= 1 && !found; dx++) {
      for (let dy = -1; dy <= 1 && !found; dy++) {
        const bucket = signalGrid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (const sig of bucket) {
          if (haversineMeters(gn.lat, gn.lon, sig.lat, sig.lon) <= 32) {
            found = true;
            break;
          }
        }
      }
    }
    gn.nearTrafficSignal = found;
  }

  // Distinguish true one-way streets (e.g. North Quay, Turbot St) from divided dual carriageways
  // (where OSM maps each direction as a separate parallel oneway=yes way with the same name).
  const CW_CELL = 0.0005; // ~50-55m
  const onewayGrid = new Map();
  for (const e of edges) {
    if (!e.oneway || e.isRoundabout) continue;
    const mid = e.coords[Math.floor(e.coords.length / 2)];
    const cx = Math.floor(mid[0] / CW_CELL);
    const cy = Math.floor(mid[1] / CW_CELL);
    const k = `${cx},${cy}`;
    if (!onewayGrid.has(k)) onewayGrid.set(k, []);
    onewayGrid.get(k).push({ e, lat: mid[0], lon: mid[1] });
  }

  for (const e of edges) {
    if (!e.oneway || e.isRoundabout) {
      e.isTrueOneway = false;
      continue;
    }
    const mid = e.coords[Math.floor(e.coords.length / 2)];
    const cx = Math.floor(mid[0] / CW_CELL);
    const cy = Math.floor(mid[1] / CW_CELL);
    let hasOppositeCarriageway = false;

    for (let dx = -1; dx <= 1 && !hasOppositeCarriageway; dx++) {
      for (let dy = -1; dy <= 1 && !hasOppositeCarriageway; dy++) {
        const bucket = onewayGrid.get(`${cx + dx},${cy + dy}`);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other.e.id === e.id) continue;
          // Same named road heading in the opposite direction within 45m -> dual carriageway
          if (e.name && other.e.name && e.name === other.e.name) {
            const angleDiff = Math.abs(signedTurnAngle(e.endBearing, other.e.endBearing));
            if (
              angleDiff >= 145 &&
              haversineMeters(mid[0], mid[1], other.lat, other.lon) <= 45
            ) {
              hasOppositeCarriageway = true;
              break;
            }
          }
        }
      }
    }
    e.isTrueOneway = !hasOppositeCarriageway;
  }

  return {
    nodes: graphNodes,
    allNodes: nodes,
    edges,
    adj,
    restrictions,
    stats: {
      nodeCount: graphNodes.size,
      edgeCount: edges.length,
      wayCount: ways.length,
      restrictionCount: restrictions.size,
    },
  };
}

/**
 * Snap a lat/lon coordinate to the nearest intersection nodes in the graph.
 * Returns up to `k` nearest nodes within `maxDistMeters`.
 */
export function snapToNodes(graph, lat, lon, maxDistMeters = 600, k = 3) {
  const candidates = [];
  for (const [id, n] of graph.nodes) {
    const outEdges = graph.adj.get(id);
    if (!outEdges || outEdges.length === 0) continue;
    const d = haversineMeters(lat, lon, n.lat, n.lon);
    if (d <= maxDistMeters) {
      candidates.push({ id, node: n, dist: d });
    }
  }
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates.slice(0, k);
}

/**
 * Classify a transition from edge `e1` to edge `e2` at node `e1.to`.
 * Returns { type, angle, isRightTurn, isUTurn, isRoundabout, atSignal }
 *
 * Types: 'roundabout' | 'uturn' | 'right' | 'slight_right' | 'left' | 'slight_left' | 'straight'
 */
export function classifyTurn(graph, e1, e2, avoidSide = 'right') {
  const viaNode = graph.nodes.get(e1.to);
  const fromNode = graph.nodes.get(e1.from);
  const atSignal = Boolean(
    viaNode?.isTrafficSignal ||
      viaNode?.nearTrafficSignal ||
      (fromNode?.isTrafficSignal && e1.distance <= 55)
  );
  const isOneWayTurn = Boolean(e1.isTrueOneway && e2.isTrueOneway);

  const make = (type, angle, { isRightTurn = false, isLeftTurn = false, isUTurn = false, isRoundabout = false } = {}) => ({
    type,
    angle,
    isRightTurn,
    isLeftTurn,
    isAvoidedTurn: avoidSide === 'left' ? isLeftTurn : isRightTurn,
    isUTurn,
    isRoundabout,
    atSignal,
    isOneWayTurn,
  });

  // Roundabout transitions: entering & exiting don't cross oncoming traffic
  // (clockwise in AU, counter-clockwise in US).
  if (e1.isRoundabout || e2.isRoundabout) {
    return make('roundabout', signedTurnAngle(e1.endBearing, e2.startBearing), {
      isRoundabout: true,
    });
  }

  const angle = signedTurnAngle(e1.endBearing, e2.startBearing);
  const absAngle = Math.abs(angle);

  // Exact reverse onto the same road segment or sharp >155° reversal
  if (e2.to === e1.from || absAngle >= 155) {
    return make('uturn', angle, { isUTurn: true });
  }

  // Count non-U-turn outgoing edges at this node to distinguish forced bends from intersections
  const outgoing = graph.adj.get(e1.to) || [];
  let nonUTurnChoices = 0;
  for (const oid of outgoing) {
    const oe = graph.edges[oid];
    if (oe.to !== e1.from) nonUTurnChoices++;
  }

  // Forced continuation (only 1 way forward) — road simply curves, no oncoming traffic crossed
  if (nonUTurnChoices <= 1) {
    return make('straight', angle);
  }

  const sameRoad = Boolean(e1.name && e2.name && e1.name === e2.name);

  // Right turns (positive angle)
  if (angle >= 45 && angle < 155) {
    if (sameRoad && angle < 52) return make('straight', angle);
    return make('right', angle, { isRightTurn: true });
  }

  if (angle >= 28 && angle < 45) {
    if (!sameRoad) return make('slight_right', angle, { isRightTurn: true });
    return make('straight', angle);
  }

  // Left turns (negative angle)
  if (angle <= -45 && angle > -155) {
    if (sameRoad && angle > -52) return make('straight', angle);
    return make('left', angle, { isLeftTurn: true });
  }

  if (angle <= -28 && angle > -45) {
    if (!sameRoad) return make('slight_left', angle, { isLeftTurn: true });
    return make('straight', angle);
  }

  return make('straight', angle);
}

/**
 * Compute artificial + realistic turn cost in seconds for A*.
 */
function computeTurnCost(turn, options) {
  const {
    rightTurnPenalty = 0,
    turnPenalty = rightTurnPenalty,
    allowTrafficLightRightTurns = false,
    allowTrafficLightTurns = allowTrafficLightRightTurns,
    allowOneWayRightTurns = true,
    allowOneWayTurns = allowOneWayRightTurns,
    avoidUTurns = true,
  } = options;

  if (turn.isRoundabout) {
    return 3; // small realistic yield delay
  }

  if (turn.isUTurn) {
    // Prevent router from dodging an avoided turn by doing a U-turn
    const uPenalty = avoidUTurns
      ? Math.max(90, turnPenalty * 1.5)
      : 45;
    return uPenalty;
  }

  if (turn.isAvoidedTurn) {
    // Turning from a true one-way street onto another true one-way street
    // crosses zero oncoming traffic.
    if (allowOneWayTurns && turn.isOneWayTurn) {
      return 3;
    }
    // Base realistic wait when crossing oncoming traffic
    const baseWait = turn.atSignal ? 12 : 8;
    if (allowTrafficLightTurns && turn.atSignal) {
      return baseWait;
    }
    const isSlight = turn.type === 'slight_right' || turn.type === 'slight_left';
    const factor = isSlight ? 0.65 : 1.0;
    return baseWait + turnPenalty * factor;
  }

  if (turn.isRightTurn || turn.isLeftTurn) {
    return 2; // quick uncontested turn
  }

  return 0;
}

/**
 * Check if transition e1 -> e2 violates an OSM turn restriction.
 */
function isRestricted(graph, e1, e2) {
  const entry = graph.restrictions.get(`${e1.wayId}:${e1.to}`);
  if (!entry) return false;
  if (entry.only.size > 0 && !entry.only.has(e2.wayId)) return true;
  if (entry.forbidden.has(e2.wayId)) return true;
  return false;
}

/**
 * Run edge-based A* from startLat/Lon to endLat/Lon.
 */
export function findRoute(graph, start, end, options = {}) {
  const t0 = performance.now();

  const startSnaps = snapToNodes(graph, start.lat, start.lon, 800, 3);
  const endSnaps = snapToNodes(graph, end.lat, end.lon, 800, 3);

  if (startSnaps.length === 0) {
    return { ok: false, error: 'Start point is too far from any drivable road.' };
  }
  if (endSnaps.length === 0) {
    return { ok: false, error: 'Destination is too far from any drivable road.' };
  }

  const goalIds = new Set(endSnaps.map((s) => s.id));
  const primaryGoal = endSnaps[0].node;

  const numEdges = graph.edges.length;
  const gScore = new Float64Array(numEdges);
  gScore.fill(Infinity);
  const parent = new Int32Array(numEdges);
  parent.fill(-1);
  const visited = new Uint8Array(numEdges);

  const heap = new MinHeap();

  // Seed priority queue with all outgoing edges from snapped start nodes
  for (const snap of startSnaps) {
    const outEdges = graph.adj.get(snap.id) || [];
    const snapPenalty = snap.dist * 0.25; // slight preference for closer snap node
    for (const eid of outEdges) {
      const e = graph.edges[eid];
      const g = snapPenalty + e.baseTime + e.servicePenalty;
      if (g < gScore[eid]) {
        gScore[eid] = g;
        const toNode = graph.nodes.get(e.to);
        const h =
          haversineMeters(toNode.lat, toNode.lon, primaryGoal.lat, primaryGoal.lon) /
          MAX_HEURISTIC_SPEED_MPS;
        heap.push({ eid, f: g + h, g });
      }
    }
  }

  let bestEndEdge = -1;
  let bestEndCost = Infinity;
  let expanded = 0;

  while (heap.size > 0) {
    const curr = heap.pop();
    if (curr.f >= bestEndCost) break;
    const e1Id = curr.eid;

    if (visited[e1Id]) continue;
    visited[e1Id] = 1;
    expanded++;

    const e1 = graph.edges[e1Id];

    // Reached destination node
    if (goalIds.has(e1.to)) {
      const endSnap = endSnaps.find((s) => s.id === e1.to);
      const total = curr.g + (endSnap ? endSnap.dist * 0.25 : 0);
      if (total < bestEndCost) {
        bestEndCost = total;
        bestEndEdge = e1Id;
      }
      continue;
    }

    const outgoing = graph.adj.get(e1.to);
    if (!outgoing) continue;

    for (let i = 0; i < outgoing.length; i++) {
      const e2Id = outgoing[i];
      if (visited[e2Id]) continue;

      const e2 = graph.edges[e2Id];
      if (isRestricted(graph, e1, e2)) continue;

      const turn = classifyTurn(graph, e1, e2, options.avoidSide || 'right');
      const turnCost = computeTurnCost(turn, options);
      const tentativeG = curr.g + e2.baseTime + e2.servicePenalty + turnCost;

      if (tentativeG < gScore[e2Id]) {
        gScore[e2Id] = tentativeG;
        parent[e2Id] = e1Id;
        const toNode = graph.nodes.get(e2.to);
        const h =
          haversineMeters(toNode.lat, toNode.lon, primaryGoal.lat, primaryGoal.lon) /
          MAX_HEURISTIC_SPEED_MPS;
        heap.push({ eid: e2Id, f: tentativeG + h, g: tentativeG });
      }
    }
  }

  if (bestEndEdge === -1) {
    return {
      ok: false,
      error: 'No drivable route found between these points within the loaded area.',
    };
  }

  // Reconstruct edge path
  const pathEdges = [];
  let cur = bestEndEdge;
  while (cur !== -1) {
    pathEdges.push(graph.edges[cur]);
    cur = parent[cur];
  }
  pathEdges.reverse();

  return buildRouteResult(graph, pathEdges, performance.now() - t0, expanded, options);
}

function compassDirection(bearing) {
  const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return dirs[Math.round(bearing / 45) % 8];
}

function buildRouteResult(graph, pathEdges, computeMs, expanded, options = {}) {
  const avoidSide = options.avoidSide || 'right';
  const allowOneWayTurns =
    options.allowOneWayTurns ?? options.allowOneWayRightTurns ?? true;
  const coords = [];
  let totalDistance = 0;
  let realDuration = 0; // actual driving seconds (excluding artificial turn penalty)
  let avoidedTurns = 0;
  let rightTurns = 0;
  let leftTurns = 0;
  let uTurns = 0;
  let roundabouts = 0;

  const turnMarkers = [];
  const steps = [];

  let inRoundabout = false;

  for (let i = 0; i < pathEdges.length; i++) {
    const e = pathEdges[i];
    totalDistance += e.distance;
    realDuration += e.baseTime;

    // Append polyline geometry without duplicating junction points
    for (let k = i === 0 ? 0 : 1; k < e.coords.length; k++) {
      coords.push(e.coords[k]);
    }

    if (i === 0) {
      const dir = compassDirection(e.startBearing);
      steps.push({
        type: 'depart',
        instruction: `Head ${dir}${e.name ? ` on ${e.name}` : ''}`,
        road: e.name || 'Unnamed road',
        distance: e.distance,
        duration: e.baseTime,
        coord: e.coords[0],
        isRightTurn: false,
        isAvoidedTurn: false,
      });
      continue;
    }

    const prev = pathEdges[i - 1];
    const turn = classifyTurn(graph, prev, e, avoidSide);
    const viaCoord = e.coords[0];

    // Add realistic turn time to realDuration
    if (turn.isAvoidedTurn) realDuration += turn.atSignal ? 12 : 8;
    else if (turn.isRightTurn || turn.isLeftTurn) realDuration += 2;
    else if (turn.isUTurn) realDuration += 15;
    else if (turn.isRoundabout && !inRoundabout) realDuration += 4;

    if (turn.isRoundabout) {
      if (!inRoundabout && e.isRoundabout) {
        inRoundabout = true;
        roundabouts++;
        steps.push({
          type: 'roundabout',
          instruction: 'Enter roundabout',
          road: e.name || 'Roundabout',
          distance: e.distance,
          duration: e.baseTime,
          coord: viaCoord,
          isRightTurn: false,
          isAvoidedTurn: false,
        });
        turnMarkers.push({ type: 'roundabout', coord: viaCoord, label: 'Roundabout' });
      } else if (inRoundabout && !e.isRoundabout) {
        inRoundabout = false;
        const lastStep = steps[steps.length - 1];
        if (lastStep && lastStep.type === 'roundabout') {
          lastStep.instruction = `Take roundabout onto ${e.name || 'next road'}`;
          lastStep.road = e.name || 'Unnamed road';
          lastStep.distance += e.distance;
          lastStep.duration += e.baseTime;
        } else {
          steps.push({
            type: 'roundabout',
            instruction: `Exit roundabout onto ${e.name || 'next road'}`,
            road: e.name || 'Unnamed road',
            distance: e.distance,
            duration: e.baseTime,
            coord: viaCoord,
            isRightTurn: false,
            isAvoidedTurn: false,
          });
        }
      } else {
        // Still inside roundabout ring
        const lastStep = steps[steps.length - 1];
        if (lastStep) {
          lastStep.distance += e.distance;
          lastStep.duration += e.baseTime;
        }
      }
      continue;
    }

    inRoundabout = false;

    if (turn.isAvoidedTurn) {
      const uncontestedOneWay = allowOneWayTurns && turn.isOneWayTurn;
      if (!uncontestedOneWay) {
        avoidedTurns++;
        if (turn.isRightTurn) rightTurns++;
        if (turn.isLeftTurn) leftTurns++;
      }
      const label =
        turn.type === 'slight_right'
          ? 'Keep right'
          : turn.type === 'right'
            ? 'Turn right'
            : turn.type === 'slight_left'
              ? 'Keep left'
              : 'Turn left';
      const detail = uncontestedOneWay
        ? 'one-way'
        : turn.atSignal
          ? 'traffic lights'
          : '';
      steps.push({
        type: turn.type,
        instruction: `${label}${e.name ? ` onto ${e.name}` : ''}`,
        road: e.name || 'Unnamed road',
        distance: e.distance,
        duration: e.baseTime,
        coord: viaCoord,
        angle: Math.round(turn.angle),
        atSignal: turn.atSignal,
        isOneWayTurn: turn.isOneWayTurn,
        isRightTurn: turn.isRightTurn && !uncontestedOneWay,
        isAvoidedTurn: !uncontestedOneWay,
      });
      turnMarkers.push({
        type: uncontestedOneWay ? 'safe' : 'avoided',
        coord: viaCoord,
        label: `${label}${e.name ? ` onto ${e.name}` : ''} (${Math.round(turn.angle)}°${detail ? `, ${detail}` : ''})`,
      });
    } else if (turn.isUTurn) {
      uTurns++;
      steps.push({
        type: 'uturn',
        instruction: `Make a U-turn${e.name ? ` onto ${e.name}` : ''}`,
        road: e.name || 'Unnamed road',
        distance: e.distance,
        duration: e.baseTime,
        coord: viaCoord,
        isRightTurn: false,
        isAvoidedTurn: false,
        isUTurn: true,
      });
      turnMarkers.push({ type: 'uturn', coord: viaCoord, label: 'U-turn' });
    } else if (turn.isLeftTurn || turn.isRightTurn) {
      if (turn.isLeftTurn) leftTurns++;
      if (turn.isRightTurn) rightTurns++;
      const label =
        turn.type === 'slight_left'
          ? 'Keep left'
          : turn.type === 'left'
            ? 'Turn left'
            : turn.type === 'slight_right'
              ? 'Keep right'
              : 'Turn right';
      steps.push({
        type: turn.type,
        instruction: `${label}${e.name ? ` onto ${e.name}` : ''}`,
        road: e.name || 'Unnamed road',
        distance: e.distance,
        duration: e.baseTime,
        coord: viaCoord,
        angle: Math.round(turn.angle),
        isRightTurn: false,
        isAvoidedTurn: false,
      });
      turnMarkers.push({
        type: 'safe',
        coord: viaCoord,
        label: `${label}${e.name ? ` onto ${e.name}` : ''}`,
      });
    } else {
      // Straight continuation — merge into previous step if same road or unnamed
      const lastStep = steps[steps.length - 1];
      if (lastStep && (!e.name || lastStep.road === e.name)) {
        lastStep.distance += e.distance;
        lastStep.duration += e.baseTime;
      } else {
        steps.push({
          type: 'straight',
          instruction: `Continue onto ${e.name}`,
          road: e.name,
          distance: e.distance,
          duration: e.baseTime,
          coord: viaCoord,
          isRightTurn: false,
          isAvoidedTurn: false,
        });
      }
    }
  }

  const lastCoord = coords[coords.length - 1];
  steps.push({
    type: 'arrive',
    instruction: 'Arrive at destination',
    road: '',
    distance: 0,
    duration: 0,
    coord: lastCoord,
    isRightTurn: false,
    isAvoidedTurn: false,
  });

  return {
    ok: true,
    coords,
    steps,
    turnMarkers,
    summary: {
      distanceMeters: Math.round(totalDistance),
      durationSeconds: Math.round(realDuration),
      avoidedTurns,
      rightTurns,
      leftTurns,
      uTurns,
      roundabouts,
      computeMs: Math.round(computeMs * 10) / 10,
      edgesExpanded: expanded,
    },
  };
}

/**
 * Generate a standard GPX 1.1 XML string for GPS / mobile navigation export.
 */
export function routeToGPX(route, name = 'NoRightTurns AU Route') {
  const escapedName = name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const trkpts = route.coords
    .map(([lat, lon]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"></trkpt>`)
    .join('\n');
  const wpts = route.steps
    .filter((s) => s.coord && s.type !== 'straight')
    .map((s) => {
      const desc = s.instruction.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return `  <wpt lat="${s.coord[0].toFixed(6)}" lon="${s.coord[1].toFixed(6)}"><name>${desc}</name></wpt>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="NoRightTurns AU" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapedName}</name></metadata>
${wpts}
  <trk>
    <name>${escapedName}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}
