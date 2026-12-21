/**
 * Real Yosemite Valley slice, meters.
 * Public-domain USGS imagery + terrarium elevation, personal prototype.
 * +X south, -X north, +Z west (Tunnel View), -Z east (Half Dome).
 */

export type Waypoint = {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  lookX: number;
  lookY: number;
  lookZ: number;
  hover: number;
};

export type RiverPoint = { x: number; y: number; z: number };
export type FallSpan = {
  name: string;
  top: [number, number, number];
  foot: [number, number, number];
  width: number;
};
export type LabelPoint = { name: string; x: number; y: number; z: number };

type Meta = {
  south: number;
  west: number;
  north: number;
  east: number;
  lat0: number;
  lon0: number;
  mPerLat: number;
  mPerLon: number;
  cols: number;
  rows: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  waypoints: {
    id: string;
    name: string;
    x: number;
    z: number;
    hover: number;
    lookX: number;
    lookZ: number;
    lookY: number;
  }[];
  river: RiverPoint[];
  falls: FallSpan[];
  labels: LabelPoint[];
};

export type PathPoint = { x: number; z: number };
export type BridgeSpan = { id: string; name: string; x: number; z: number; px: number; pz: number };

export const WORLD = { xMin: -4700, xMax: 4700, zMin: -10600, zMax: 10800 };

export let WAYPOINTS: Waypoint[] = [];
export let RIVER: RiverPoint[] = [];
export let FALLS: FallSpan[] = [];
export let LABELS: LabelPoint[] = [];
export let ROADS: PathPoint[][] = [];
export let TRAILS: PathPoint[][] = [];
export let TRAILS_WIDE: PathPoint[][] = [];
export let BRIDGES: BridgeSpan[] = [];

let heights: Float32Array | null = null;
let meta: Meta | null = null;

export async function loadTerrain(): Promise<void> {
  const [metaRes, elevRes, routeRes] = await Promise.all([
    fetch("/terrain/meta.json"),
    fetch("/terrain/elev.bin"),
    fetch("/terrain/routes.json"),
  ]);
  if (!metaRes.ok || !elevRes.ok) throw new Error("terrain");
  meta = (await metaRes.json()) as Meta;
  const buf = await elevRes.arrayBuffer();
  const next = new Float32Array(buf);
  if (next.length !== meta.cols * meta.rows) throw new Error("elev");
  heights = next;
  WORLD.xMin = meta.xMin;
  WORLD.xMax = meta.xMax;
  WORLD.zMin = meta.zMin;
  WORLD.zMax = meta.zMax;
  WAYPOINTS = meta.waypoints.map((w) => ({
    id: w.id,
    name: w.name,
    x: w.x,
    y: 0,
    z: w.z,
    lookX: w.lookX,
    lookY: w.lookY,
    lookZ: w.lookZ,
    hover: w.hover,
  }));
  RIVER = meta.river;
  FALLS = meta.falls;
  LABELS = meta.labels;
  ROADS = [];
  TRAILS = [];
  TRAILS_WIDE = [];
  BRIDGES = [];
  if (routeRes.ok) {
    const routes = (await routeRes.json()) as {
      roads?: PathPoint[][];
      trails?: PathPoint[][];
      trailsWide?: PathPoint[][];
      bridges?: BridgeSpan[];
    };
    ROADS = routes.roads ?? [];
    TRAILS = routes.trails ?? [];
    TRAILS_WIDE = routes.trailsWide ?? [];
    BRIDGES = routes.bridges ?? [];
  }
}

export function geoUv(x: number, z: number): { u: number; v: number } {
  if (!meta) return { u: 0.5, v: 0.5 };
  const lat = meta.lat0 - x / meta.mPerLat;
  const lon = meta.lon0 - z / meta.mPerLon;
  return {
    u: (lon - meta.west) / (meta.east - meta.west),
    v: (lat - meta.south) / (meta.north - meta.south),
  };
}

export function terrainHeight(x: number, z: number): number {
  if (!heights || !meta) return 1200;
  const { u, v } = geoUv(x, z);
  if (u < 0 || v < 0 || u > 1 || v > 1) return 2600;
  const cols = meta.cols;
  const rows = meta.rows;
  const fx = u * (cols - 1);
  const fy = (1 - v) * (rows - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const x1 = Math.min(cols - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const h00 = heights[y0 * cols + x0]!;
  const h10 = heights[y0 * cols + x1]!;
  const h01 = heights[y1 * cols + x0]!;
  const h11 = heights[y1 * cols + x1]!;
  return h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
}

export function slopeAt(x: number, z: number): number {
  const e = 22;
  const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

function distToRiver(x: number, z: number): number {
  let best = 1e9;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i]!;
    const b = RIVER[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const den = dx * dx + dz * dz + 1e-4;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

function nearLine(x: number, z: number, lines: PathPoint[][], pad: number): boolean {
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const a = line[i]!;
      const b = line[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const den = dx * dx + dz * dz + 1e-4;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / den));
      if (Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)) < pad) return true;
    }
  }
  return false;
}

export type Scatter = { x: number; y: number; z: number; s: number; rot: number; hue: number };

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function scatterTrees(count: number): Scatter[] {
  const rand = mulberry32(0x70e51e);
  const out: Scatter[] = [];
  const pads = WAYPOINTS.map((w) => ({ x: w.x, z: w.z }));
  let tries = 0;
  while (out.length < count && tries < count * 16) {
    tries++;
    const x = WORLD.xMin + 280 + rand() * (WORLD.xMax - WORLD.xMin - 560);
    const z = WORLD.zMin + 280 + rand() * (WORLD.zMax - WORLD.zMin - 560);
    const h = terrainHeight(x, z);
    if (h < 1160 || h > 1680) continue;
    if (slopeAt(x, z) > 0.22) continue;
    if (distToRiver(x, z) < 42) continue;
    if (nearLine(x, z, ROADS, 22) || nearLine(x, z, TRAILS, 12) || nearLine(x, z, TRAILS_WIDE, 16)) continue;
    if (pads.some((p) => Math.hypot(p.x - x, p.z - z) < 70)) continue;
    if (Math.hypot(x + 946, z + 2106) < 100) continue;
    if (Math.hypot(x + 520, z + 2560) < 140) continue;
    if (Math.hypot(x + 325, z + 2816) < 120) continue;
    if (Math.hypot((x + 1520) / 82, (z + 4470) / 155) < 1) continue;
    out.push({
      x,
      y: h,
      z,
      s: 14 + rand() * 18,
      rot: rand() * Math.PI,
      hue: rand(),
    });
  }
  return out;
}

export function constrainFlight(x: number, y: number, z: number): { x: number; y: number; z: number } {
  const ground = terrainHeight(x, z) + 8;
  if (y < ground) y = ground;
  const insetX = 90;
  const insetZ = 120;
  if (x < WORLD.xMin + insetX) x = WORLD.xMin + insetX;
  if (x > WORLD.xMax - insetX) x = WORLD.xMax - insetX;
  if (z > WORLD.zMax - insetZ) z = WORLD.zMax - insetZ;
  if (z < WORLD.zMin + insetZ) z = WORLD.zMin + insetZ;
  return { x, y, z };
}

export function headingFromYaw(yaw: number): { deg: number; text: string } {
  let deg = 90 - (yaw * 180) / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const text = dirs[Math.round(deg / 45) % 8] ?? "N";
  return { deg, text };
}

export function lookYawPitch(
  fromX: number,
  fromY: number,
  fromZ: number,
  toX: number,
  toY: number,
  toZ: number,
): { yaw: number; pitch: number } {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dz = toZ - fromZ;
  const yaw = Math.atan2(-dx, -dz);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz));
  return { yaw, pitch };
}
