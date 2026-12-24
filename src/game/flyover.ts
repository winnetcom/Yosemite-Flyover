import * as THREE from "three";
import { ValleyAudio } from "@/game/audio";
import {
  FALLS,
  LABELS,
  RIVER,
  ROADS,
  TRAILS,
  TRAILS_WIDE,
  BRIDGES,
  WAYPOINTS,
  WORLD,
  constrainFlight,
  geoUv,
  headingFromYaw,
  loadTerrain,
  lookYawPitch,
  scatterTrees,
  slopeAt,
  terrainHeight,
  type Waypoint,
} from "@/game/terrain";
import type { FlyoverApi, HudSnapshot, TimeOfDay, TouchState } from "@/game/types";

const LIM = (80 * Math.PI) / 180;
const TOD_ORDER: TimeOfDay[] = ["golden", "midday", "dusk"];

const LOOK = {
  golden: {
    label: "Golden hour",
    sun: [0.58, 0.4, 0.55],
    sunColor: "#ffe1b0",
    zenith: "#1d4f86",
    horizon: "#f3c49a",
    ground: "#6a5340",
    fill: "#d7e4f2",
    fog: "#efd0ae",
    density: 0.000042,
    hemiSky: "#f6dcc0",
    hemiGround: "#3d4a30",
    hemi: 0.55,
    sunI: 1.35,
    exposure: 1.05,
  },
  midday: {
    label: "Midday",
    sun: [0.12, 0.96, 0.18],
    sunColor: "#fff7e8",
    zenith: "#2f74c0",
    horizon: "#d5e6f4",
    ground: "#7d8c86",
    fill: "#e7f1f8",
    fog: "#d5e2ea",
    density: 0.00005,
    hemiSky: "#d5e6f5",
    hemiGround: "#4a5a40",
    hemi: 0.7,
    sunI: 1.15,
    exposure: 1.02,
  },
  dusk: {
    label: "Dusk",
    sun: [0.62, 0.14, 0.55],
    sunColor: "#ff8a55",
    zenith: "#12182e",
    horizon: "#c46248",
    ground: "#2a241c",
    fill: "#8aa0c0",
    fog: "#3a4558",
    density: 0.00008,
    hemiSky: "#6a4038",
    hemiGround: "#141810",
    hemi: 0.34,
    sunI: 0.55,
    exposure: 0.92,
  },
} as const;

const GROUND_VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
varying float vDist;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vUv = uv;
  vDist = length(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const GROUND_FRAG = /* glsl */ `
varying vec3 vWorld;
varying vec3 vNormal;
varying vec2 vUv;
varying float vDist;
uniform sampler2D uSat;
uniform sampler2D uRock;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uExposure;
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash13(i + vec3(0.0, 1.0, 0.0)), hash13(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0.0, 0.0, 1.0)), hash13(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash13(i + vec3(0.0, 1.0, 1.0)), hash13(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float fbm(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    s += a * vnoise(p);
    p = p * 2.02 + vec3(1.7, 9.2, 3.4);
    a *= 0.5;
  }
  return s;
}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec2 uv = clamp(vUv, 0.001, 0.999);
  vec3 sat = texture2D(uSat, uv, -1.0).rgb;
  float luma = dot(sat, vec3(0.3, 0.5, 0.2));
  sat = mix(vec3(luma), sat, 1.16);
  sat = pow(max(sat, vec3(0.0)), vec3(0.94));
  float slope = clamp(1.0 - n.y, 0.0, 1.0);
  float cliff = smoothstep(0.34, 0.66, slope);
  float talus = smoothstep(0.08, 0.3, slope);
  vec3 bn = pow(abs(n), vec3(5.0));
  bn /= (bn.x + bn.y + bn.z + 1e-4);
  vec3 p = vWorld;
  vec3 rockFar = texture2D(uRock, p.zy / 110.0).rgb * bn.x
    + texture2D(uRock, p.xz / 160.0).rgb * bn.y
    + texture2D(uRock, p.xy / 110.0).rgb * bn.z;
  vec3 rockNear = texture2D(uRock, p.zy / 22.0 + 3.1).rgb * bn.x
    + texture2D(uRock, p.xz / 28.0 + 1.7).rgb * bn.y
    + texture2D(uRock, p.xy / 22.0 + 2.2).rgb * bn.z;
  vec3 rock = mix(rockFar, rockNear, 0.55);
  float macro = dot(sat, vec3(0.25, 0.55, 0.2));
  rock = mix(rock, rock * (0.55 + macro), 0.65);
  float bands = fbm(vec3(vWorld.x * 0.004, vWorld.y * 0.008, vWorld.z * 0.004));
  rock *= 0.82 + 0.32 * bands;
  vec3 albedo = mix(sat, mix(sat * 0.72, rock, 0.62), talus * (1.0 - cliff));
  albedo = mix(albedo, rock, cliff);
  float close = 1.0 - smoothstep(40.0, 220.0, vDist);
  vec3 grit = texture2D(uRock, vWorld.xz / 12.0).rgb;
  albedo = mix(albedo, albedo * mix(vec3(1.0), grit, 0.5), close * (1.0 - cliff) * 0.18);
  vec3 sun = normalize(uSunDir);
  float ndl = clamp(dot(n, sun) * 0.82 + 0.28, 0.0, 1.0);
  float ao = mix(1.0, 0.62, cliff) * mix(1.0, 0.84, talus * (1.0 - cliff));
  vec3 amb = mix(uGround, uSky, n.y * 0.55 + 0.45);
  vec3 lit = albedo * (amb * 0.28 + uSunColor * ndl) * ao;
  vec3 view = normalize(cameraPosition - vWorld);
  float spec = pow(max(dot(reflect(-sun, n), view), 0.0), 36.0);
  lit += uSunColor * spec * cliff * 0.28;
  lit = mix(lit, vec3(0.62, 0.7, 0.78), smoothstep(8000.0, 22000.0, vDist) * 0.35);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
  vec3 outc = mix(lit, uFogColor, clamp(fog, 0.0, 0.82));
  gl_FragColor = vec4(outc * uExposure, 1.0);
}
`;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDir = world.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const SKY_FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGround;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  vec3 col = mix(uHorizon, uZenith, smoothstep(-0.02, 0.7, h));
  col = mix(uGround, col, smoothstep(-0.42, 0.1, h));
  float d = max(dot(dir, normalize(uSunDir)), 0.0);
  col += uSunColor * pow(d, 1600.0) * 1.55;
  col += uSunColor * pow(d, 12.0) * 0.42;
  col += uSunColor * pow(d, 3.0) * 0.07;
  gl_FragColor = vec4(col, 1.0);
}
`;

const WATER_VERT = /* glsl */ `
varying vec3 vWorld;
varying float vDist;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vDist = length(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const WATER_FRAG = /* glsl */ `
varying vec3 vWorld;
varying float vDist;
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
void main() {
  float rip = sin(vWorld.x * 0.04) * sin(vWorld.z * 0.033);
  vec3 n = normalize(vec3(-rip * 0.05, 1.0, rip * 0.04));
  vec3 view = normalize(cameraPosition - vWorld);
  float fres = pow(1.0 - max(dot(view, n), 0.0), 3.0);
  vec3 col = mix(vec3(0.02, 0.24, 0.58), vec3(0.16, 0.52, 0.86), 0.58 + rip * 0.1);
  col = mix(col, vec3(0.72, 0.88, 0.98), fres * 0.38);
  float along = vWorld.z * 0.02 + vWorld.x * 0.011;
  float foamPatch = sin(along) * sin(vWorld.x * 0.07 + 1.7) * sin(vWorld.z * 0.031 + 0.4);
  float streak = smoothstep(0.2, 0.95, sin(vWorld.z * 0.55 + vWorld.x * 0.21));
  float foam = smoothstep(0.48, 0.86, foamPatch) * streak;
  col = mix(col, vec3(0.96, 0.98, 1.0), foam);
  float spec = pow(max(dot(reflect(-normalize(uSunDir), n), view), 0.0), 64.0);
  col += spec * 0.42;
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 0.9);
}
`;

const FALL_VERT = /* glsl */ `
varying vec2 vUv;
varying float vDist;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDist = length(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FALL_FRAG = /* glsl */ `
varying vec2 vUv;
varying float vDist;
uniform vec3 uFogColor;
uniform float uFogDensity;
void main() {
  float x = vUv.x;
  float y = vUv.y;
  float edge = smoothstep(0.0, 0.22, x) * smoothstep(1.0, 0.78, x);
  float core = smoothstep(0.0, 0.7, 1.0 - abs(x - 0.5) * 2.0);
  float streak = 0.72 + 0.28 * sin(x * 90.0 + y * 4.0);
  float veil = smoothstep(0.45, 0.05, abs(fract(y * 7.0) - 0.5));
  float alpha = edge * (0.5 + 0.45 * core) * streak;
  vec3 col = mix(vec3(0.86, 0.93, 0.97), vec3(1.0), core);
  col = mix(col, vec3(0.95, 0.98, 1.0), veil * core * 0.35);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * vDist * vDist);
  col = mix(col, uFogColor, clamp(fog, 0.0, 0.85));
  gl_FragColor = vec4(col, alpha);
}
`;

type Hooks = {
  onHud: (h: HudSnapshot) => void;
  onEngage: () => void;
  onFail: (message: string) => void;
  onPlaces: (places: { id: string; name: string; saved?: boolean }[]) => void;
};

type Blend = {
  t: number;
  dur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  yaw0: number;
  pitch0: number;
  yaw1: number;
  pitch1: number;
};

const noop: FlyoverApi = {
  dispose() {},
  engage() {},
  next() {},
  cycleLight() {},
  toggleMute() {},
  nudgeCruise() {},
  halt() {},
  goTo() {},
  savePlace() {},
  removePlace() {},
};

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

function smooth01(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerpAngle(a: number, b: number, t: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

function loadTex(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(url, resolve, undefined, () => reject(new Error(url)));
  });
}

function buildGround(segX: number, segZ: number): THREE.BufferGeometry {
  const x0 = WORLD.xMin;
  const x1 = WORLD.xMax;
  const z0 = WORLD.zMin;
  const z1 = WORLD.zMax;
  const nx = segX + 1;
  const nz = segZ + 1;
  const pos = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  const idx = new Uint32Array(segX * segZ * 6);
  let k = 0;
  for (let iz = 0; iz < nz; iz++) {
    const z = z0 + ((z1 - z0) * iz) / segZ;
    for (let ix = 0; ix < nx; ix++) {
      const x = x0 + ((x1 - x0) * ix) / segX;
      const y = terrainHeight(x, z);
      const i = iz * nx + ix;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      const g = geoUv(x, z);
      uv[i * 2] = g.u;
      uv[i * 2 + 1] = g.v;
      if (ix < segX && iz < segZ) {
        const a = i;
        const b = i + 1;
        const c = i + nx;
        const d = c + 1;
        idx[k++] = a;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = d;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const n = geo.getAttribute("normal");
  let ny = 0;
  for (let i = 0; i < n.count; i += 40) ny += n.getY(i);
  if (ny < 0) {
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i + 1]!;
      idx[i + 1] = idx[i + 2]!;
      idx[i + 2] = t;
    }
    geo.computeVertexNormals();
  }
  geo.computeBoundingSphere();
  return geo;
}

function densify(pts: { x: number; z: number }[], step: number): { x: number; z: number }[] {
  if (pts.length < 2) return pts;
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  const last = pts[pts.length - 1]!;
  out.push({ x: last.x, z: last.z });
  return out;
}

function buildRiver(): THREE.BufferGeometry {
  const groups: { x: number; y: number; z: number }[][] = [];
  let cur: { x: number; y: number; z: number }[] = [];
  for (const p of RIVER) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const d = Math.hypot(p.x - prev.x, p.z - prev.z);
      const climb = Math.abs(terrainHeight(p.x, p.z) - terrainHeight(prev.x, prev.z));
      if (d > 100 && climb > 80) {
        if (cur.length > 1) groups.push(cur);
        cur = [];
      }
    }
    cur.push(p);
  }
  if (cur.length > 1) groups.push(cur);
  const pos: number[] = [];
  const idx: number[] = [];
  const half = 20;
  for (const group of groups) {
    const pts = densify(group, 45);
    const base = pos.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)]!;
      const next = pts[Math.min(pts.length - 1, i + 1)]!;
      let dx = next.x - prev.x;
      let dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const p = pts[i]!;
      const y = terrainHeight(p.x, p.z) + 0.9;
      pos.push(p.x - dz * half, y, p.z + dx * half, p.x + dz * half, y, p.z - dx * half);
      if (i < pts.length - 1) {
        const a = base + i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

function buildPath(pts: { x: number; z: number }[], half: number, lift: number): THREE.BufferGeometry {
  const built = gradePath(pts, half, lift, { step: 28, smooth: 1, cross: 0.5, grade: 0.9, skirt: false, deck: false, clear: false, center: false });
  return built.surface;
}

function bridgeFrame(b: (typeof BRIDGES)[number]): {
  span: number;
  halfW: number;
  alongX: number;
  alongZ: number;
  sideX: number;
  sideZ: number;
  yA: number;
  yB: number;
} {
  const span = b.id === "vernalbridge" ? 22 : 58;
  const halfW = b.id === "vernalbridge" ? 3.6 : 12;
  const alongX = b.px;
  const alongZ = b.pz;
  const yc = terrainHeight(b.x, b.z);
  const endY = (s: number) => {
    const bank = terrainHeight(b.x + alongX * s, b.z + alongZ * s);
    return Math.min(bank, yc + 7) + 1.7;
  };
  return {
    span,
    halfW,
    alongX,
    alongZ,
    sideX: -b.pz,
    sideZ: b.px,
    yA: endY(span),
    yB: endY(-span),
  };
}

function deckHeight(x: number, z: number, base: number): number {
  let y = base;
  for (const bridge of BRIDGES) {
    const f = bridgeFrame(bridge);
    const dx = x - bridge.x;
    const dz = z - bridge.z;
    const along = dx * f.alongX + dz * f.alongZ;
    const across = dx * f.sideX + dz * f.sideZ;
    if (Math.abs(across) > f.halfW + 8) continue;
    if (Math.abs(along) > f.span + 46) continue;
    const onDeck = clamp((along + f.span) / (2 * f.span), 0, 1);
    const deck = f.yB + (f.yA - f.yB) * onDeck;
    const held = along > f.span ? f.yA : along < -f.span ? f.yB : deck;
    const alongFade = 1 - clamp((Math.abs(along) - f.span) / 46, 0, 1);
    const sideFade = 1 - clamp((Math.abs(across) - 4) / (f.halfW + 2), 0, 1);
    const w = alongFade * sideFade;
    y = y * (1 - w) + (held - 1.35) * w;
  }
  return y;
}

function gradePath(
  pts: { x: number; z: number }[],
  half: number,
  lift: number,
  opts: { step: number; smooth: number; cross: number; grade: number; skirt: boolean; deck: boolean; clear: boolean; center: boolean },
): { surface: THREE.BufferGeometry; skirt: THREE.BufferGeometry | null } {
  const line = densify(pts, opts.step);
  const n = line.length;
  const raw = new Array<number>(n);
  for (let i = 0; i < n; i++) raw[i] = terrainHeight(line[i]!.x, line[i]!.z);
  let h = raw.slice();
  for (let pass = 0; pass < opts.smooth; pass++) {
    const next = h.slice();
    for (let i = 1; i < n - 1; i++) next[i] = h[i]! * 0.5 + (h[i - 1]! + h[i + 1]!) * 0.25;
    h = next;
  }
  if (opts.grade < 2) {
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.z - line[i - 1]!.z) || 1;
      const cap = opts.grade * d;
      h[i] = clamp(h[i]!, h[i - 1]! - cap, h[i - 1]! + cap);
    }
    for (let i = n - 2; i >= 0; i--) {
      const d = Math.hypot(line[i]!.x - line[i + 1]!.x, line[i]!.z - line[i + 1]!.z) || 1;
      const cap = opts.grade * d;
      h[i] = clamp(h[i]!, h[i + 1]! - cap, h[i + 1]! + cap);
    }
  }
  if (opts.clear) {
    for (let i = 0; i < n; i++) h[i] = Math.max(h[i]!, raw[i]!);
  }
  if (opts.deck) {
    for (let i = 0; i < n; i++) h[i] = deckHeight(line[i]!.x, line[i]!.z, h[i]!);
  }
  const pos = new Float32Array(n * 2 * 3);
  const skirtPos: number[] = [];
  const skirtIdx: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = line[Math.max(0, i - 1)]!;
    const next = line[Math.min(n - 1, i + 1)]!;
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const p = line[i]!;
    const cy = h[i]! + lift;
    const lx = p.x - dz * half;
    const lz = p.z + dx * half;
    const rx = p.x + dz * half;
    const rz = p.z - dx * half;
    const cap = opts.cross * half;
    let ly = cy + clamp(terrainHeight(lx, lz) + lift - cy, -cap, cap);
    let ry = cy + clamp(terrainHeight(rx, rz) + lift - cy, -cap, cap);
    if (opts.clear) {
      ly = Math.max(ly, terrainHeight(lx, lz) + 0.85);
      ry = Math.max(ry, terrainHeight(rx, rz) + 0.85);
    }
    pos[i * 6] = lx;
    pos[i * 6 + 1] = ly;
    pos[i * 6 + 2] = lz;
    pos[i * 6 + 3] = rx;
    pos[i * 6 + 4] = ry;
    pos[i * 6 + 5] = rz;
    if (i < n - 1) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  if (opts.skirt) {
    // Rebuild skirts as a strip per side so the fill is continuous.
    skirtPos.length = 0;
    for (const sign of [-1, 1]) {
      const strip: { x: number; y: number; z: number; gx: number; gy: number; gz: number }[] = [];
      for (let i = 0; i < n; i++) {
        const prev = line[Math.max(0, i - 1)]!;
        const next = line[Math.min(n - 1, i + 1)]!;
        let dx = next.x - prev.x;
        let dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        const y = (sign < 0 ? pos[i * 6 + 1] : pos[i * 6 + 4])!;
        const x = sign < 0 ? pos[i * 6]! : pos[i * 6 + 3]!;
        const z = sign < 0 ? pos[i * 6 + 2]! : pos[i * 6 + 5]!;
        const ox = x + (sign < 0 ? -dz : dz) * 7;
        const oz = z + (sign < 0 ? dx : -dx) * 7;
        const gy = Math.min(y - 0.2, terrainHeight(ox, oz) + 0.3);
        if (y - gy < 0.7) continue;
        strip.push({ x, y: y - 0.1, z, gx: ox, gy: Math.max(gy, y - 9), gz: oz });
      }
      for (let i = 0; i < strip.length - 1; i++) {
        const a = strip[i]!;
        const b = strip[i + 1]!;
        if (Math.hypot(b.x - a.x, b.z - a.z) > 40) continue;
        const base = skirtPos.length / 3;
        skirtPos.push(a.x, a.y, a.z, a.gx, a.gy, a.gz, b.x, b.y, b.z, b.gx, b.gy, b.gz);
        skirtIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  let skirt: THREE.BufferGeometry | null = null;
  if (skirtPos.length > 0) {
    skirt = new THREE.BufferGeometry();
    skirt.setAttribute("position", new THREE.BufferAttribute(new Float32Array(skirtPos), 3));
    skirt.setIndex(skirtIdx);
    skirt.computeBoundingSphere();
  }
  return { surface: geo, skirt };
}

function layRibbon(
  scene: THREE.Scene,
  lines: { x: number; z: number }[][],
  core: number,
  edge: number,
  half: number,
  lift: number,
  opts: { step: number; smooth: number; cross: number; grade: number; skirt: boolean; deck: boolean; clear: boolean; center: boolean },
): void {
  const edgeMat = new THREE.MeshBasicMaterial({
    color: edge,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const coreMat = new THREE.MeshBasicMaterial({
    color: core,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const skirtMat = new THREE.MeshBasicMaterial({
    color: 0x5c564e,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  for (const line of lines) {
    if (line.length < 2) continue;
    const under = gradePath(line, half * 1.28, lift, opts);
    const over = gradePath(line, half, lift + 0.22, { ...opts, skirt: false });
    const underMesh = new THREE.Mesh(under.surface, edgeMat);
    const overMesh = new THREE.Mesh(over.surface, coreMat);
    underMesh.frustumCulled = false;
    overMesh.frustumCulled = false;
    underMesh.renderOrder = 2;
    overMesh.renderOrder = 3;
    scene.add(underMesh, overMesh);
    if (under.skirt) {
      const skirtMesh = new THREE.Mesh(under.skirt, skirtMat);
      skirtMesh.frustumCulled = false;
      skirtMesh.renderOrder = 2;
      scene.add(skirtMesh);
    }
    if (opts.center) {
      const stripe = gradePath(line, Math.max(0.9, half * 0.1), lift + 0.28, { ...opts, skirt: false, center: false });
      const stripeMat = new THREE.MeshBasicMaterial({
        color: 0x141414,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -8,
        polygonOffsetUnits: -8,
      });
      const stripeMesh = new THREE.Mesh(stripe.surface, stripeMat);
      stripeMesh.frustumCulled = false;
      stripeMesh.renderOrder = 5;
      scene.add(stripeMesh);
    }
  }
}

function addBox(
  scene: THREE.Scene,
  mat: THREE.Material,
  corners: [number, number, number][],
  order: number,
): void {
  const pos = new Float32Array(corners.flat());
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setIndex([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 6, 5, 7, 0, 1, 4, 4, 1, 5, 1, 3, 5, 5, 3, 7, 3, 2, 7, 7, 2, 6, 2, 0,
    6, 6, 0, 4,
  ]);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  scene.add(mesh);
}

function layBridges(scene: THREE.Scene): void {
  const deckMat = new THREE.MeshBasicMaterial({
    color: 0xb7b1a6,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const stoneMat = new THREE.MeshBasicMaterial({ color: 0x7d756c, side: THREE.DoubleSide });
  const railMat = new THREE.MeshBasicMaterial({ color: 0x6a5340, side: THREE.DoubleSide });
  for (const bridge of BRIDGES) {
    const f = bridgeFrame(bridge);
    const yAt = (along: number) => {
      const t = clamp((along + f.span) / (2 * f.span), 0, 1);
      return f.yB + (f.yA - f.yB) * t;
    };
    const corner = (along: number, side: number, y: number): [number, number, number] => [
      bridge.x + f.alongX * along + f.sideX * side,
      y,
      bridge.z + f.alongZ * along + f.sideZ * side,
    ];
    const lip = f.halfW;
    addBox(
      scene,
      deckMat,
      [
        corner(f.span, lip, yAt(f.span)),
        corner(f.span, -lip, yAt(f.span)),
        corner(-f.span, lip, yAt(-f.span)),
        corner(-f.span, -lip, yAt(-f.span)),
        corner(f.span, lip, yAt(f.span) - 1.15),
        corner(f.span, -lip, yAt(f.span) - 1.15),
        corner(-f.span, lip, yAt(-f.span) - 1.15),
        corner(-f.span, -lip, yAt(-f.span) - 1.15),
      ],
      2,
    );
    for (const end of [1, -1] as const) {
      const along0 = f.span * end;
      const along1 = (f.span + 16) * end;
      const top = yAt(along0);
      const x = bridge.x + f.alongX * ((along0 + along1) / 2);
      const z = bridge.z + f.alongZ * ((along0 + along1) / 2);
      const base = Math.min(terrainHeight(x, z) + 0.2, top - 0.4);
      addBox(
        scene,
        stoneMat,
        [
          corner(along0, lip + 1.4, top - 0.15),
          corner(along0, -(lip + 1.4), top - 0.15),
          corner(along1, lip + 1.4, top - 0.15),
          corner(along1, -(lip + 1.4), top - 0.15),
          corner(along0, lip + 1.4, base),
          corner(along0, -(lip + 1.4), base),
          corner(along1, lip + 1.4, base),
          corner(along1, -(lip + 1.4), base),
        ],
        2,
      );
    }
    for (const side of [1, -1]) {
      const rail = lip - 0.7;
      const top = 0.95;
      addBox(
        scene,
        railMat,
        [
          corner(f.span, side * rail, yAt(f.span) + top),
          corner(f.span, side * (rail - 0.55), yAt(f.span) + top),
          corner(-f.span, side * rail, yAt(-f.span) + top),
          corner(-f.span, side * (rail - 0.55), yAt(-f.span) + top),
          corner(f.span, side * rail, yAt(f.span) + 0.15),
          corner(f.span, side * (rail - 0.55), yAt(f.span) + 0.15),
          corner(-f.span, side * rail, yAt(-f.span) + 0.15),
          corner(-f.span, side * (rail - 0.55), yAt(-f.span) + 0.15),
        ],
        5,
      );
    }
  }
}

function buildFall(span: (typeof FALLS)[number]): THREE.BufferGeometry {
  const pour = span.name.startsWith("Vernal") || span.name.startsWith("Nevada");
  if (pour) {
    const top = span.top;
    const foot = span.foot;
    const half = Math.max(12, span.width * 0.5);
    let dx = foot[0] - top[0];
    let dz = foot[2] - top[2];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const sx = -dz * half;
    const sz = dx * half;
    const pos = [
      top[0] + sx, top[1], top[2] + sz,
      top[0] - sx, top[1], top[2] - sz,
      foot[0] + sx, foot[1], foot[2] + sz,
      foot[0] - sx, foot[1], foot[2] - sz,
    ];
    const uv = [0, 1, 1, 1, 0, 0, 1, 0];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    geo.computeBoundingSphere();
    return geo;
  }
  const top = span.top;
  const foot = span.foot;
  const steps = 32;
  const samples: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = top[0] + (foot[0] - top[0]) * t;
    const z = top[2] + (foot[2] - top[2]) * t;
    samples.push({ x, y: terrainHeight(x, z), z });
  }
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const yosemite = span.name.startsWith("Yosemite");
  const bridal = span.name.startsWith("Bridalveil");
  const half = yosemite ? 22 : bridal ? 16 : Math.max(18, span.width * 0.62);
  const push = (x: number, y: number, z: number, u: number, v: number) => {
    pos.push(x, y, z);
    uv.push(u, v);
    return pos.length / 3 - 1;
  };
  const row: number[][] = [];
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i]!;
    const prev = samples[Math.max(0, i - 1)]!;
    const next = samples[Math.min(samples.length - 1, i + 1)]!;
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const v = 1 - i / (samples.length - 1);
    row.push([
      push(p.x - dz * half, p.y + 6, p.z + dx * half, 0, v),
      push(p.x + dz * half, p.y + 6, p.z - dx * half, 1, v),
    ]);
  }
  for (let i = 0; i < row.length - 1; i++) {
    const a = row[i]![0]!;
    const b = row[i]![1]!;
    const c = row[i + 1]![0]!;
    const d = row[i + 1]![1]!;
    idx.push(a, c, b, b, c, d);
  }
  for (let i = 0; i < samples.length - 1; i++) {
    if (yosemite || bridal) break;
    const lip = samples[i]!;
    const nxt = samples[i + 1]!;
    const run = Math.hypot(nxt.x - lip.x, nxt.z - lip.z) || 1;
    if (lip.y - nxt.y < 35 || (lip.y - nxt.y) / run < 0.7) continue;
    let j = i + 1;
    while (j < samples.length - 1 && samples[j]!.y - samples[j + 1]!.y > 16) j++;
    const base = samples[j]!;
    let dx = base.x - lip.x;
    let dz = base.z - lip.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const x = lip.x + dx * (span.name.startsWith("Yosemite") ? 95 : 36);
    const z = lip.z + dz * (span.name.startsWith("Yosemite") ? 95 : 36);
    const y1 = lip.y + 8;
    const drop = span.name.startsWith("Yosemite") ? 520 : 40;
    const y0 = Math.min(base.y + 6, y1 - drop);
    const side = half * 0.92;
    const sx = -dz * side;
    const sz = dx * side;
    const i0 = push(x + sx, y1, z + sz, 0.12, 1);
    const i1 = push(x - sx, y1, z - sz, 0.88, 1);
    const i2 = push(x + sx, y0, z + sz, 0.12, 0);
    const i3 = push(x - sx, y0, z - sz, 0.88, 0);
    idx.push(i0, i2, i1, i1, i2, i3);
    i = j;
  }
  if (yosemite) {
    const sheet = (cx: number, cz: number, y1: number, y0: number, halfW: number) => {
      const a = push(cx, y1, cz - halfW, 0.08, 1);
      const b = push(cx, y1, cz + halfW, 0.92, 1);
      const c = push(cx, y0, cz - halfW, 0.08, 0);
      const d = push(cx, y0, cz + halfW, 0.92, 0);
      idx.push(a, c, b, b, c, d);
    };
    sheet(-2260, -240, 2010, 1490, 70);
    sheet(-1640, -320, 1460, 1228, 32);
  }
  if (bridal) {
    const a = push(2000, 1505, 4188 - 62, 0.08, 1);
    const b = push(2000, 1505, 4188 + 62, 0.92, 1);
    const c = push(2000, 1230, 4188 - 62, 0.08, 0);
    const d = push(2000, 1230, 4188 + 62, 0.92, 0);
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

function pineGeometry(): THREE.BufferGeometry {
  const parts = [0, Math.PI / 3, (Math.PI * 2) / 3].map((rot) => {
    const g = new THREE.PlaneGeometry(0.62, 1);
    g.translate(0, 0.5, 0);
    g.rotateY(rot);
    return g;
  });
  let count = 0;
  for (const g of parts) count += g.getAttribute("position").count;
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const norm = new Float32Array(count * 3);
  const idx: number[] = [];
  let base = 0;
  for (const g of parts) {
    const p = g.getAttribute("position");
    const u = g.getAttribute("uv");
    const n = g.getAttribute("normal");
    const index = g.getIndex();
    for (let i = 0; i < p.count; i++) {
      pos[(base + i) * 3] = p.getX(i);
      pos[(base + i) * 3 + 1] = p.getY(i);
      pos[(base + i) * 3 + 2] = p.getZ(i);
      uv[(base + i) * 2] = u.getX(i);
      uv[(base + i) * 2 + 1] = u.getY(i);
      norm[(base + i) * 3] = n.getX(i);
      norm[(base + i) * 3 + 1] = n.getY(i);
      norm[(base + i) * 3 + 2] = n.getZ(i);
    }
    if (index) {
      for (let i = 0; i < index.count; i++) idx.push(index.getX(i) + base);
    }
    base += p.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  geo.setIndex(idx);
  return geo;
}

function addCamps(scene: THREE.Scene): void {
  const dummy = new THREE.Object3D();
  function plant(
    spots: { x: number; z: number; rot: number }[],
    geo: THREE.BufferGeometry,
    color: number,
  ): void {
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color }), spots.length);
    spots.forEach((spot, i) => {
      dummy.position.set(spot.x, terrainHeight(spot.x, spot.z) + 0.35, spot.z);
      dummy.rotation.set(0, spot.rot, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    scene.add(mesh);
  }
  function pad(x: number, z: number, w: number, d: number, color: number): void {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.35, d),
      new THREE.MeshLambertMaterial({ color }),
    );
    mesh.position.set(x, terrainHeight(x, z) + 0.15, z);
    scene.add(mesh);
  }
  const wall = (w: number, h: number, d: number) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    return g;
  };
  const roof = (w: number, h: number, d: number, rise: number) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, rise, 0);
    return g;
  };
  const housekeeping: { x: number; z: number; rot: number }[] = [];
  for (let ix = 0; ix < 4; ix++) {
    for (let iz = 0; iz < 7; iz++) {
      housekeeping.push({ x: -970 + ix * 16, z: -2160 + iz * 18, rot: 0.06 });
    }
  }
  pad(-946, -2106, 78, 140, 0x8a7a58);
  plant(housekeeping, wall(8.4, 2.6, 5.6), 0xd7c4a2);
  plant(housekeeping, roof(9.1, 0.55, 6.2, 2.85), 0xf4f1ea);

  const village: { x: number; z: number; rot: number }[] = [];
  for (let ix = 0; ix < 4; ix++) {
    for (let iz = 0; iz < 3; iz++) {
      village.push({ x: -620 + ix * 20, z: -2688 + iz * 22, rot: 0.1 });
    }
  }
  pad(-520, -2560, 160, 150, 0x7d6a4c);
  plant(village, wall(11, 3.4, 7), 0x7a4e32);
  plant(village, roof(12, 1.1, 8, 3.9), 0x4e2e24);
  const lodge = new THREE.Mesh(wall(28, 6, 15), new THREE.MeshLambertMaterial({ color: 0x6b4030 }));
  lodge.position.set(-500, terrainHeight(-500, -2488) + 0.35, -2488);
  const lodgeRoof = new THREE.Mesh(wall(30, 1.3, 17), new THREE.MeshLambertMaterial({ color: 0x3e261c }));
  lodgeRoof.position.set(-500, terrainHeight(-500, -2488) + 6.6, -2488);
  const hall = new THREE.Mesh(wall(20, 4.6, 18), new THREE.MeshLambertMaterial({ color: 0x8a5a3c }));
  hall.position.set(-430, terrainHeight(-430, -2410) + 0.35, -2410);
  const hallRoof = new THREE.Mesh(wall(22, 1.2, 20), new THREE.MeshLambertMaterial({ color: 0x5a3428 }));
  hallRoof.position.set(-430, terrainHeight(-430, -2410) + 5.2, -2410);
  scene.add(lodge, lodgeRoof, hall, hallRoof);

  const tents: { x: number; z: number; rot: number }[] = [];
  for (let ix = 0; ix < 6; ix++) {
    for (let iz = 0; iz < 8; iz++) {
      tents.push({ x: -360 + ix * 14, z: -2865 + iz * 14, rot: 0.02 });
    }
  }
  pad(-325, -2816, 100, 130, 0x9a8660);
  plant(tents, wall(6.4, 2.4, 4.6), 0xe6d7b8);
  plant(tents, roof(7.2, 0.85, 5.4, 2.8), 0xfbf8f2);
}

function addMirrorLake(scene: THREE.Scene): void {
  const x = -1520;
  const z = -4470;
  const geo = new THREE.CircleGeometry(1, 36);
  geo.rotateX(-Math.PI / 2);
  geo.scale(78, 1, 150);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({ color: 0x2c6e99, transparent: true, opacity: 0.9 }),
  );
  mesh.position.set(x, terrainHeight(x, z) + 0.7, z);
  scene.add(mesh);
}

/** Glacier Point overlook, structures, rim road, and valley approach trails. */
function addGlacierPoint(scene: THREE.Scene): void {
  const wall = (w: number, h: number, d: number) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    return g;
  };
  const seatY = (x: number, z: number) => terrainHeight(x, z);
  const cornerMin = (x: number, z: number, w: number, d: number, yaw: number) => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    let min = seatY(x, z);
    for (const [lx, lz] of [
      [-w * 0.5, -d * 0.5],
      [w * 0.5, -d * 0.5],
      [-w * 0.5, d * 0.5],
      [w * 0.5, d * 0.5],
    ] as const) {
      const wx = x + lx * c - lz * s;
      const wz = z + lx * s + lz * c;
      min = Math.min(min, seatY(wx, wz));
    }
    return min;
  };
  const placeBuilding = (
    x: number,
    z: number,
    yaw: number,
    bodyW: number,
    bodyH: number,
    bodyD: number,
    bodyColor: number,
    roofW: number,
    roofH: number,
    roofD: number,
    roofColor: number,
    stoneColor: number,
  ) => {
    const floor = seatY(x, z) + 0.55;
    const base = cornerMin(x, z, bodyW + 2.4, bodyD + 2.4, yaw);
    // Cap plinth so cliff-edge sites get a short foundation instead of a tower.
    const plinthH = clamp(floor - base + 0.4, 1.2, 4.5);
    const plinth = new THREE.Mesh(
      wall(bodyW + 2.2, plinthH, bodyD + 2.2),
      new THREE.MeshLambertMaterial({ color: stoneColor }),
    );
    plinth.position.set(x, floor - plinthH + 0.05, z);
    plinth.rotation.y = yaw;
    const body = new THREE.Mesh(wall(bodyW, bodyH, bodyD), new THREE.MeshLambertMaterial({ color: bodyColor }));
    body.position.set(x, floor, z);
    body.rotation.y = yaw;
    // Two tilted slabs read as a pitched roof from the air (same low-poly language as camps).
    const roofMat = new THREE.MeshLambertMaterial({ color: roofColor });
    const half = new THREE.BoxGeometry(roofW * 0.52, roofH, roofD);
    half.translate(roofW * 0.22, roofH * 0.5, 0);
    const left = new THREE.Mesh(half, roofMat);
    const right = new THREE.Mesh(half.clone(), roofMat);
    left.position.set(x, floor + bodyH - 0.15, z);
    right.position.set(x, floor + bodyH - 0.15, z);
    left.rotation.set(0, yaw, 0.42);
    right.rotation.set(0, yaw, -0.42);
    scene.add(plinth, body, left, right);
  };

  // Geology Hut (Trailside Museum) on solid ground just behind the rim.
  placeBuilding(528, -2328, 0.18, 12, 5.4, 10, 0xb0a898, 13.4, 1.35, 11.2, 0x4a443c, 0x857e72);
  // Gift shop / snack stand set back toward the plaza.
  placeBuilding(555, -2365, -0.28, 18, 6.6, 12, 0x8a5a38, 19.5, 1.55, 13.2, 0x2a1c14, 0x8f877c);
  // Small stone restroom / utility shed by parking.
  placeBuilding(598, -2400, 0.12, 8.5, 3.8, 6.5, 0x968e82, 9.6, 1.1, 7.4, 0x403a34, 0x756e64);

  // Terrain-hugging plaza / parking fills (flat boxes clip into the rim slope as giant wedges).
  const pave = (cx: number, cz: number, halfW: number, halfD: number, yaw: number, color: number, lift: number) => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const nx = 7;
    const nz = 5;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let iz = 0; iz <= nz; iz++) {
      for (let ix = 0; ix <= nx; ix++) {
        const lx = -halfW + (2 * halfW * ix) / nx;
        const lz = -halfD + (2 * halfD * iz) / nz;
        const x = cx + lx * c - lz * s;
        const z = cz + lx * s + lz * c;
        pos.push(x, seatY(x, z) + lift, z);
        if (ix < nx && iz < nz) {
          const a = iz * (nx + 1) + ix;
          const b = a + 1;
          const d0 = a + (nx + 1);
          const e = d0 + 1;
          idx.push(a, d0, b, b, d0, e);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    scene.add(mesh);
  };
  pave(555, -2358, 24, 16, -0.22, 0xa39888, 1.65);
  pave(605, -2395, 34, 22, -0.28, 0x3f3c38, 1.7);

  // Stone viewing terrace / amphitheater steps on solid plateau, facing the valley (-X).
  const terraceMat = new THREE.MeshLambertMaterial({ color: 0x9a9184 });
  const stepSpecs = [
    { x: 522, z: -2335, w: 34, d: 9, yOff: 0.55 },
    { x: 530, z: -2344, w: 38, d: 10, yOff: 1.05 },
    { x: 538, z: -2352, w: 42, d: 11, yOff: 1.5 },
  ];
  for (const step of stepSpecs) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(step.w, 0.6, step.d), terraceMat);
    mesh.position.set(step.x, seatY(step.x, step.z) + step.yOff, step.z);
    mesh.rotation.y = -0.2;
    scene.add(mesh);
  }

  // Low stone parapet along the rim overlook.
  const railMat = new THREE.MeshLambertMaterial({ color: 0x756e64 });
  const rimWalls: { x: number; z: number; w: number; d: number; yaw: number }[] = [
    { x: 500, z: -2308, w: 16, d: 1.2, yaw: 0.5 },
    { x: 508, z: -2322, w: 15, d: 1.2, yaw: 0.12 },
    { x: 512, z: -2338, w: 18, d: 1.2, yaw: -0.22 },
    { x: 508, z: -2352, w: 15, d: 1.2, yaw: -0.5 },
    { x: 500, z: -2364, w: 13, d: 1.2, yaw: -0.85 },
    { x: 528, z: -2315, w: 13, d: 1.1, yaw: 0.65 },
  ];
  for (const rim of rimWalls) {
    const y = seatY(rim.x, rim.z);
    const mesh = new THREE.Mesh(wall(rim.w, 1.55, rim.d), railMat);
    mesh.position.set(rim.x, y + 0.6, rim.z);
    mesh.rotation.y = rim.yaw;
    scene.add(mesh);
  }

  // Glacier Point Road: south/west rim plateau into the parking turnaround.
  // Waypoints follow the high ridge so gradePath does not bridge canyon dips.
  const glacierPointRoad: { x: number; z: number }[] = [
    { x: 2620, z: 520 },
    { x: 2580, z: 400 },
    { x: 2540, z: 280 },
    { x: 2520, z: 160 },
    { x: 2480, z: 60 },
    { x: 2400, z: -20 },
    { x: 2300, z: -100 },
    { x: 2200, z: -180 },
    { x: 2100, z: -280 },
    { x: 2000, z: -400 },
    { x: 1900, z: -540 },
    { x: 1800, z: -680 },
    { x: 1700, z: -840 },
    { x: 1600, z: -1000 },
    { x: 1500, z: -1160 },
    { x: 1400, z: -1320 },
    { x: 1300, z: -1480 },
    { x: 1200, z: -1640 },
    { x: 1100, z: -1800 },
    { x: 1000, z: -1940 },
    { x: 920, z: -2060 },
    { x: 840, z: -2160 },
    { x: 760, z: -2240 },
    { x: 680, z: -2300 },
    { x: 620, z: -2345 },
    { x: 590, z: -2375 },
    { x: 575, z: -2395 },
  ];
  // Open horseshoe turnaround (closed ribbon loops can twist and fill a giant triangle).
  const busLoop: { x: number; z: number }[] = [];
  for (let i = 0; i <= 20; i++) {
    const t = -Math.PI * 0.15 + (i / 20) * Math.PI * 1.3;
    busLoop.push({ x: 612 + Math.cos(t) * 42, z: -2398 + Math.sin(t) * 30 });
  }
  layRibbon(scene, [glacierPointRoad, busLoop], 0x5c5852, 0x2e2c28, 8.5, 1.45, {
    step: 12,
    smooth: 2,
    cross: 0.08,
    grade: 0.9,
    skirt: true,
    deck: false,
    clear: true,
    center: true,
  });

  // Four Mile Trail: switchbacks from the valley floor (Swinging Bridge / Sentinel) up to Glacier Point.
  const fourMileTrail: { x: number; z: number }[] = [
    { x: 140, z: 220 },
    { x: 200, z: 120 },
    { x: 250, z: 20 },
    { x: 300, z: -80 },
    { x: 340, z: -200 },
    { x: 300, z: -320 },
    { x: 250, z: -420 },
    { x: 300, z: -520 },
    { x: 360, z: -600 },
    { x: 420, z: -680 },
    { x: 380, z: -780 },
    { x: 340, z: -880 },
    { x: 400, z: -980 },
    { x: 460, z: -1080 },
    { x: 420, z: -1180 },
    { x: 480, z: -1280 },
    { x: 540, z: -1360 },
    { x: 500, z: -1460 },
    { x: 460, z: -1560 },
    { x: 520, z: -1660 },
    { x: 580, z: -1740 },
    { x: 540, z: -1840 },
    { x: 500, z: -1940 },
    { x: 480, z: -2040 },
    { x: 500, z: -2140 },
    { x: 520, z: -2240 },
    { x: 505, z: -2320 },
  ];
  // Panorama Trail: Glacier Point east around Illilouette toward Nevada / Vernal / Happy Isles.
  const panoramaTrail: { x: number; z: number }[] = [
    { x: 510, z: -2340 },
    { x: 560, z: -2480 },
    { x: 620, z: -2620 },
    { x: 700, z: -2780 },
    { x: 780, z: -2920 },
    { x: 880, z: -3080 },
    { x: 980, z: -3220 },
    { x: 1050, z: -3380 },
    { x: 1000, z: -3550 },
    { x: 920, z: -3720 },
    { x: 840, z: -3900 },
    { x: 760, z: -4080 },
    { x: 680, z: -4250 },
    { x: 620, z: -4450 },
    { x: 580, z: -4650 },
    { x: 620, z: -4850 },
    { x: 720, z: -5050 },
    { x: 850, z: -5250 },
    { x: 980, z: -5450 },
    { x: 1100, z: -5650 },
    { x: 1180, z: -5800 },
  ];
  layRibbon(scene, [fourMileTrail, panoramaTrail], 0x9a7450, 0x5e4630, 3.8, 1.85, {
    step: 16,
    smooth: 1,
    cross: 0.5,
    grade: 0.85,
    skirt: false,
    deck: false,
    clear: false,
    center: false,
  });
}

function softTex(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, "rgba(255,255,255,0.9)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function labelSprite(text: string): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 512, 128);
  g.font = "600 52px Outfit, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(14, 20, 18, 0.55)";
  const w = Math.min(480, g.measureText(text).width + 48);
  g.beginPath();
  g.roundRect(256 - w / 2, 28, w, 72, 16);
  g.fill();
  g.fillStyle = "#e8f2ec";
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0);
  return s;
}

function buildDrone(): { root: THREE.Group; rotors: THREE.Group[] } {
  const root = new THREE.Group();
  const shell = new THREE.MeshLambertMaterial({ color: 0xd7dbd6 });
  const armMat = new THREE.MeshLambertMaterial({ color: 0x9aa29c });
  const motorMat = new THREE.MeshLambertMaterial({ color: 0x2c3134 });
  const bladeMat = new THREE.MeshBasicMaterial({
    color: 0xf4f7f2,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const gold = new THREE.MeshLambertMaterial({ color: 0xe4b15a });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.07, 0.22), shell);
  root.add(body);
  const deck = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.016, 0.12), gold);
  deck.position.y = 0.044;
  root.add(deck);
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), gold);
  lens.position.set(0, -0.055, 0);
  root.add(lens);

  const rotors: THREE.Group[] = [];
  const mounts: [number, number][] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [-0.5, 0.5],
    [0.5, 0.5],
  ];
  for (const [x, z] of mounts) {
    const len = Math.hypot(x, z);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(len, 0.03, 0.045), armMat);
    arm.position.set(x * 0.5, 0.02, z * 0.5);
    arm.rotation.y = Math.atan2(-z, x);
    root.add(arm);
    const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.065, 0.05, 12), motorMat);
    motor.position.set(x, 0.05, z);
    root.add(motor);
    const hub = new THREE.Group();
    hub.position.set(x, 0.085, z);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.24, 20), new THREE.MeshBasicMaterial({
      color: 0xf7f8f4,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    disc.rotation.x = -Math.PI / 2;
    hub.add(disc);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.012, 0.03), bladeMat);
    hub.add(blade);
    const blade2 = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.012, 0.46), bladeMat);
    hub.add(blade2);
    root.add(hub);
    rotors.push(hub);
  }
  root.scale.setScalar(0.41);
  root.position.set(0, -0.08, 0.02);
  return { root, rotors };
}

export async function createFlyover(
  canvas: HTMLCanvasElement,
  touch: TouchState,
  hooks: Hooks,
): Promise<FlyoverApi> {
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const cores = navigator.hardwareConcurrency ?? 4;
  const low = cores <= 2;
  const phone = coarse || cores <= 4;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !phone && !low,
      alpha: false,
      powerPreference: "high-performance",
    });
  } catch {
    hooks.onFail("This browser couldn't start the valley view.");
    return noop;
  }
  const pixelRatio = low ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pixelRatio);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    hooks.onFail("The valley view ran out of memory. Reload the page to try again.");
  });
  renderer.setClearColor(0x24588f, 1);
  const bootW = canvas.clientWidth || window.innerWidth;
  const bootH = canvas.clientHeight || window.innerHeight;
  if (bootW > 2 && bootH > 2) renderer.setSize(bootW, bootH, false);
  renderer.clear();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  try {
    await loadTerrain();
  } catch {
    hooks.onFail("The valley imagery didn't load.");
    renderer.dispose();
    return noop;
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(64, 1, 0.8, 52000);
  const rig = new THREE.Group();
  const bankPivot = new THREE.Group();
  rig.add(bankPivot);
  bankPivot.add(camera);
  scene.add(rig);

  const { root: drone, rotors } = buildDrone();
  const hudScene = new THREE.Scene();
  hudScene.add(drone);
  hudScene.add(new THREE.HemisphereLight(0xfff4e4, 0x24302c, 1.15));
  const hudSun = new THREE.DirectionalLight(0xffe1b0, 1.35);
  hudSun.position.set(1.4, 2.2, 1.6);
  hudScene.add(hudSun);
  const hudCam = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
  hudCam.position.set(0, 0.92, 2.05);
  hudCam.lookAt(0, 0.02, -0.45);

  const sunDir = new THREE.Vector3(0.58, 0.4, 0.55).normalize();
  const sunColor = new THREE.Color("#ffe1b0");
  const skyCol = new THREE.Color("#f3c49a");
  const fillCol = new THREE.Color("#d7e4f2");
  const groundCol = new THREE.Color("#6a5340");
  const fogCol = new THREE.Color("#efd0ae");
  const zenithCol = new THREE.Color("#1d4f86");
  const hemiSkyCol = new THREE.Color("#f6dcc0");
  const hemiGroundCol = new THREE.Color("#3d4a30");
  let fogDensity = 0.000042;
  let exposure = 1.05;

  const hemi = new THREE.HemisphereLight(hemiSkyCol, hemiGroundCol, 0.55);
  const dir = new THREE.DirectionalLight(sunColor, 1.35);
  dir.position.copy(sunDir).multiplyScalar(8000);
  scene.add(hemi, dir, dir.target);

  let satTex: THREE.Texture;
  let rockTex: THREE.Texture;
  let pineTex: THREE.Texture;
  try {
    [satTex, rockTex, pineTex] = await Promise.all([
      loadTex(phone ? "/terrain/color-mobile.jpg" : "/terrain/color.jpg"),
      loadTex(phone ? "/terrain/rock-mobile.jpg" : "/terrain/rock.jpg"),
      loadTex(phone ? "/terrain/pine-mobile.png" : "/terrain/pine.png"),
    ]);
  } catch {
    hooks.onFail("The valley imagery didn't load.");
    renderer.dispose();
    return noop;
  }
  const aniso = phone ? 4 : renderer.capabilities.getMaxAnisotropy();
  satTex.colorSpace = THREE.NoColorSpace;
  satTex.anisotropy = aniso;
  satTex.wrapS = THREE.ClampToEdgeWrapping;
  satTex.wrapT = THREE.ClampToEdgeWrapping;
  satTex.minFilter = THREE.LinearMipmapLinearFilter;
  satTex.generateMipmaps = true;
  rockTex.colorSpace = THREE.NoColorSpace;
  rockTex.wrapS = THREE.MirroredRepeatWrapping;
  rockTex.wrapT = THREE.MirroredRepeatWrapping;
  rockTex.anisotropy = aniso;
  rockTex.minFilter = THREE.LinearMipmapLinearFilter;
  rockTex.generateMipmaps = true;
  pineTex.colorSpace = THREE.SRGBColorSpace;
  pineTex.anisotropy = aniso;
  pineTex.generateMipmaps = true;
  pineTex.minFilter = THREE.LinearMipmapLinearFilter;

  const groundMat = new THREE.ShaderMaterial({
    uniforms: {
      uSat: { value: satTex },
      uRock: { value: rockTex },
      uSunDir: { value: sunDir },
      uSunColor: { value: sunColor },
      uSky: { value: fillCol },
      uGround: { value: groundCol },
      uFogColor: { value: fogCol },
      uFogDensity: { value: fogDensity },
      uExposure: { value: exposure },
    },
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.DoubleSide,
  });
  const terrain = new THREE.Mesh(
    buildGround(low ? 220 : phone ? 400 : 480, low ? 380 : phone ? 700 : 860),
    groundMat,
  );
  terrain.frustumCulled = false;
  scene.add(terrain);

  const fallMat = new THREE.ShaderMaterial({
    uniforms: {
      uFogColor: { value: fogCol },
      uFogDensity: { value: fogDensity },
    },
    vertexShader: FALL_VERT,
    fragmentShader: FALL_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  for (const span of FALLS) scene.add(new THREE.Mesh(buildFall(span), fallMat));

  const waterMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir },
      uFogColor: { value: fogCol },
      uFogDensity: { value: fogDensity },
    },
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  scene.add(new THREE.Mesh(buildRiver(), waterMat));
  addMirrorLake(scene);
  layRibbon(scene, ROADS, 0x6a645c, 0x3c3834, 9, 1.35, {
    step: 14,
    smooth: 4,
    cross: 0.05,
    grade: 0.14,
    skirt: true,
    deck: true,
    clear: true,
    center: true,
  });
  layRibbon(scene, TRAILS, 0x8a6844, 0x5c4630, 3.6, 1.7, {
    step: 18,
    smooth: 1,
    cross: 0.55,
    grade: 0.9,
    skirt: false,
    deck: false,
    clear: false,
    center: false,
  });
  layRibbon(scene, TRAILS_WIDE.slice(0, 2), 0xd7a15a, 0x4a3014, 7, 1.8, {
    step: 16,
    smooth: 2,
    cross: 0.4,
    grade: 0.75,
    skirt: false,
    deck: false,
    clear: false,
    center: false,
  });
  layRibbon(scene, TRAILS_WIDE.slice(2), 0xf2d48a, 0x5c3d12, 11, 2.6, {
    step: 14,
    smooth: 1,
    cross: 0.35,
    grade: 0.9,
    skirt: false,
    deck: false,
    clear: true,
    center: false,
  });
  layBridges(scene);
  addCamps(scene);
  addGlacierPoint(scene);

  const mistTex = softTex();
  const mistMat = new THREE.PointsMaterial({
    color: 0xe7eef2,
    size: low ? 22 : 16,
    map: mistTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.45,
  });
  const mists: { geo: THREE.BufferGeometry; speeds: Float32Array; y0: number }[] = [];
  function addMist(x: number, y: number, z: number): void {
    const count = low ? 50 : 110;
    const arr = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      arr[i * 3] = x + (Math.random() - 0.5) * 70;
      arr[i * 3 + 1] = y + Math.random() * 40;
      arr[i * 3 + 2] = z + (Math.random() - 0.5) * 50;
      speeds[i] = 8 + Math.random() * 14;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    const pts = new THREE.Points(geo, mistMat);
    pts.frustumCulled = false;
    scene.add(pts);
    mists.push({ geo, speeds, y0: y });
  }
  for (const span of FALLS) addMist(span.foot[0], span.foot[1], span.foot[2]);

  const trees = scatterTrees(low ? 800 : phone ? 2800 : 4200);
  const pineMat = new THREE.MeshLambertMaterial({
    map: pineTex,
    alphaTest: 0.34,
    side: THREE.DoubleSide,
    color: 0xe7f0dc,
  });
  const pine = pineGeometry();
  const treeMesh = new THREE.InstancedMesh(pine, pineMat, Math.max(1, trees.length));
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  trees.forEach((t, i) => {
    dummy.position.set(t.x, t.y, t.z);
    dummy.rotation.set(0, t.rot, 0);
    dummy.scale.set(t.s * 0.92, t.s, t.s * 0.92);
    dummy.updateMatrix();
    treeMesh.setMatrixAt(i, dummy.matrix);
    treeMesh.setColorAt(i, tint.setRGB(0.72 + t.hue * 0.2, 0.82 + t.hue * 0.1, 0.62));
  });
  treeMesh.instanceMatrix.needsUpdate = true;
  if (treeMesh.instanceColor) treeMesh.instanceColor.needsUpdate = true;
  treeMesh.computeBoundingSphere();
  scene.add(treeMesh);

  const cloudTex = softTex();
  const cloudMat = new THREE.MeshBasicMaterial({
    map: cloudTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.38,
    side: THREE.DoubleSide,
  });
  const cloudBases: { mesh: THREE.Mesh; x: number; z: number; phase: number }[] = [];
  if (!low) {
    const spots = [
      [800, 3400, 4000, 1800, 900],
      [-600, 3600, 800, 2200, 1000],
      [200, 3900, -2500, 2400, 1100],
      [-1400, 3500, -5200, 2000, 900],
      [1500, 4100, -1000, 2600, 1200],
    ] as const;
    for (const [x, y, z, w, d] of spots) {
      for (let i = 0; i < 3; i++) {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w * (0.72 + i * 0.18), d * (0.7 + i * 0.16)), cloudMat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.set(x + (i - 1) * w * 0.18, y + i * 40, z + (i - 1) * d * 0.12);
        scene.add(mesh);
        cloudBases.push({ mesh, x: mesh.position.x, z: mesh.position.z, phase: x * 0.001 + i });
      }
    }
  }

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uZenith: { value: zenithCol },
      uHorizon: { value: skyCol },
      uGround: { value: groundCol },
      uSunDir: { value: sunDir },
      uSunColor: { value: sunColor },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(30000, 28, 18), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);
  scene.fog = new THREE.FogExp2(fogCol, fogDensity);

  const labels = LABELS.map((p) => {
    const s = labelSprite(p.name);
    s.position.set(p.x, p.y, p.z);
    scene.add(s);
    return s;
  });

  const markMat: THREE.MeshBasicMaterial[] = [];
  WAYPOINTS.forEach((wp) => {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe4b15a,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    markMat.push(mat);
    const gy = terrainHeight(wp.x, wp.z);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 260, 6), mat);
    beam.position.set(wp.x, gy + 150, wp.z);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(9, 0), mat);
    gem.position.set(wp.x, gy + 290, wp.z);
    scene.add(beam, gem);
  });

  const audio = new ValleyAudio();
  const keys = new Set<string>();
  let qa: Set<string> | null = null;
  const held = (code: string) => (qa ? qa.has(code) : keys.has(code));

  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const wish = new THREE.Vector3();
  let yaw = 0;
  let pitch = -0.04;
  let bank = 0;
  let cruise = 42;
  let wpIndex = 0;
  let tod: TimeOfDay = "golden";
  let blend: Blend | null = null;
  let didEngage = false;
  let hudT = 0;
  let audioT = 0;
  let fov = 64;
  let zoom = 1;
  let pinchDist = 0;
  let pinching = false;
  let stopped = false;
  let smoothF = 0;
  let smoothS = 0;

  function placeAt(wp: Waypoint, snap: boolean): void {
    const y = wp.y === 0 ? terrainHeight(wp.x, wp.z) + wp.hover : Math.max(wp.y, terrainHeight(wp.x, wp.z) + 5);
    const look = lookYawPitch(wp.x, y, wp.z, wp.lookX, wp.lookY, wp.lookZ);
    const dest = new THREE.Vector3(wp.x, y, wp.z);
    const nextPitch = clamp(look.pitch, -LIM, LIM);
    if (snap) {
      pos.copy(dest);
      yaw = look.yaw;
      pitch = nextPitch;
      vel.set(0, 0, 0);
      blend = null;
    } else {
      blend = {
        t: 0,
        dur: 0.55,
        from: pos.clone(),
        to: dest,
        yaw0: yaw,
        pitch0: pitch,
        yaw1: look.yaw,
        pitch1: nextPitch,
      };
      vel.set(0, 0, 0);
    }
  }

  function refreshMarks(): void {
    const nxt = wpIndex < WAYPOINTS.length ? (wpIndex + 1) % WAYPOINTS.length : -1;
    markMat.forEach((m, i) => {
      m.opacity = i === nxt ? 0.55 : 0.12;
    });
  }

  const PLACE_KEY = "yosemite-flyover-places";
  type Spot = Waypoint & { saved?: boolean; zoom?: number };
  const spots: Spot[] = WAYPOINTS.map((w) => ({ ...w }));
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    const list = raw ? (JSON.parse(raw) as Spot[]) : [];
    if (Array.isArray(list)) {
      for (const s of list) {
        if (!s || typeof s.id !== "string" || typeof s.name !== "string") continue;
        if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) continue;
        spots.push({ ...s, saved: true });
      }
    }
  } catch {
    /* keep the built-in places */
  }

  function persistSpots(): void {
    const saved = spots.filter((s) => s.saved).map(({ saved: _saved, ...rest }) => rest);
    localStorage.setItem(PLACE_KEY, JSON.stringify(saved));
  }

  function publishPlaces(): void {
    hooks.onPlaces(spots.map((s) => ({ id: s.id, name: s.name, saved: Boolean(s.saved) })));
  }

  placeAt(WAYPOINTS[0]!, true);
  refreshMarks();
  publishPlaces();

  function applyTod(next: TimeOfDay): void {
    tod = next;
    const L = LOOK[next];
    sunDir.set(L.sun[0], L.sun[1], L.sun[2]).normalize();
    sunColor.set(L.sunColor);
    zenithCol.set(L.zenith);
    skyCol.set(L.horizon);
    fillCol.set(L.fill);
    groundCol.set(L.ground);
    fogCol.set(L.fog);
    hemiSkyCol.set(L.hemiSky);
    hemiGroundCol.set(L.hemiGround);
    fogDensity = L.density;
    exposure = L.exposure;
    hemi.intensity = L.hemi;
    dir.intensity = L.sunI;
    dir.position.copy(sunDir).multiplyScalar(8000);
    dir.color.copy(sunColor);
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(fogCol);
      scene.fog.density = fogDensity;
    }
    groundMat.uniforms.uFogDensity!.value = fogDensity;
    groundMat.uniforms.uExposure!.value = exposure;
    waterMat.uniforms.uFogDensity!.value = fogDensity;
    fallMat.uniforms.uFogDensity!.value = fogDensity;
    renderer.setClearColor(fogCol, 1);
  }
  applyTod("golden");

  function emitHud(): void {
    const h = terrainHeight(pos.x, pos.z);
    const head = headingFromYaw(yaw);
    const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
    const shot: HudSnapshot = {
      alt: Math.round(pos.y),
      agl: Math.max(0, Math.round(pos.y - h)),
      speed: vel.length(),
      cruise,
      zoom,
      heading: head.deg,
      headingText: head.text,
      waypoint: spots[wpIndex]?.name ?? "Valley",
      tod,
      todLabel: LOOK[tod].label,
      muted: audio.muted,
      boosting,
      engaged: didEngage,
    };
    hooks.onHud(shot);
  }

  function engage(): void {
    audio.unlock();
    if (didEngage) return;
    didEngage = true;
    hooks.onEngage();
    emitHud();
  }

  function next(): void {
    wpIndex = (wpIndex + 1) % spots.length;
    placeAt(spots[wpIndex]!, false);
    refreshMarks();
    emitHud();
  }

  function goTo(id: string): void {
    const i = spots.findIndex((w) => w.id === id);
    if (i < 0) return;
    wpIndex = i;
    const spot = spots[wpIndex]!;
    if (spot.zoom && spot.zoom > 0) zoom = spot.zoom;
    placeAt(spot, false);
    refreshMarks();
    emitHud();
  }

  function savePlace(name: string): void {
    const clean = name.trim().slice(0, 40);
    if (!clean) return;
    const dist = 900;
    const horiz = Math.cos(pitch) * dist;
    spots.push({
      id: `saved-${Date.now()}`,
      name: clean,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      hover: Math.max(8, pos.y - terrainHeight(pos.x, pos.z)),
      lookX: pos.x - Math.sin(yaw) * horiz,
      lookY: pos.y + Math.sin(pitch) * dist,
      lookZ: pos.z - Math.cos(yaw) * horiz,
      zoom,
      saved: true,
    });
    wpIndex = spots.length - 1;
    persistSpots();
    publishPlaces();
    emitHud();
  }

  function removePlace(id: string): void {
    const i = spots.findIndex((s) => s.saved && s.id === id);
    if (i < 0) return;
    spots.splice(i, 1);
    if (wpIndex >= spots.length) wpIndex = Math.max(0, spots.length - 1);
    else if (i < wpIndex) wpIndex -= 1;
    persistSpots();
    publishPlaces();
    emitHud();
  }

  function cycleLight(): void {
    const i = TOD_ORDER.indexOf(tod);
    applyTod(TOD_ORDER[(i + 1) % TOD_ORDER.length]!);
    emitHud();
  }

  function toggleMute(): void {
    audio.setMuted(!audio.muted);
    emitHud();
  }

  function nudgeCruise(dirN: number): void {
    cruise = clamp(cruise + dirN * 4, 16, 120);
    emitHud();
  }

  function halt(): void {
    vel.set(0, 0, 0);
    smoothF = 0;
    smoothS = 0;
    touch.ax = 0;
    touch.ay = 0;
    touch.up = 0;
    touch.boost = false;
    blend = null;
    emitHud();
  }

  const looking = new Set<number>();
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === "KeyN") next();
    if (e.code === "KeyL") cycleLight();
    if (e.code === "KeyM") toggleMute();
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
  const onBlur = () => keys.clear();
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey) {
      zoom = clamp(zoom * Math.exp(-e.deltaY * 0.01), 0.5, 6);
      return;
    }
    nudgeCruise(-Math.sign(e.deltaY));
  };
  const onMouseMove = (e: MouseEvent) => {
    if (document.pointerLockElement !== canvas) return;
    touch.lookX += e.movementX;
    touch.lookY += e.movementY;
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    looking.add(e.pointerId);
    engage();
    if (e.pointerType === "mouse") {
      const lock = canvas.requestPointerLock();
      void lock?.catch(() => {});
    }
  };
  const onPointerMove = (e: PointerEvent) => {
    if (pinching) return;
    if (document.pointerLockElement === canvas) return;
    if (!looking.has(e.pointerId)) return;
    touch.lookX += e.movementX;
    touch.lookY += e.movementY;
  };
  const onPointerUp = (e: PointerEvent) => looking.delete(e.pointerId);
  const viewFingers = (list: TouchList) => {
    const out: Touch[] = [];
    for (let i = 0; i < list.length; i++) {
      const finger = list[i];
      if (!finger) continue;
      const el = finger.target as Element | null;
      if (el?.closest("button, .stick, .pad")) continue;
      out.push(finger);
    }
    return out;
  };
  const spanOf = (fingers: Touch[]) => {
    const a = fingers[0];
    const b = fingers[1];
    if (!a || !b) return 0;
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };
  const onTouchStart = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length < 2) return;
    pinching = true;
    pinchDist = spanOf(fingers);
    touch.lookX = 0;
    touch.lookY = 0;
    engage();
  };
  const onTouchMove = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length < 2) return;
    e.preventDefault();
    pinching = true;
    const d = spanOf(fingers);
    if (pinchDist > 12 && d > 12) zoom = clamp(zoom * (d / pinchDist), 0.5, 6);
    pinchDist = d;
    touch.lookX = 0;
    touch.lookY = 0;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const fingers = viewFingers(e.touches);
    if (fingers.length >= 2) {
      pinching = true;
      pinchDist = spanOf(fingers);
      return;
    }
    pinching = false;
    pinchDist = 0;
    touch.lookX = 0;
    touch.lookY = 0;
  };
  const onContext = (e: Event) => e.preventDefault();

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: false });
  window.addEventListener("touchend", onTouchEnd);
  window.addEventListener("touchcancel", onTouchEnd);
  canvas.addEventListener("contextmenu", onContext);

  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    if (w < 2 || h < 2) return;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    hudCam.aspect = w / h;
    hudCam.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  if (import.meta.env.DEV) {
    window.__controlsTest = {
      getYaw: () => yaw,
      getSpeed: () => vel.length(),
      getPosition: () => ({ x: pos.x, y: pos.y, z: pos.z }),
      setKeys: (codes: string[]) => {
        qa = new Set(codes);
      },
    };
  }

  const timer = new THREE.Timer();
  timer.connect(document);
  const tmp = new THREE.Vector3();
  const fallA = FALLS[0];
  const fallB = FALLS[1] ?? FALLS[0];

  renderer.setAnimationLoop(() => {
    if (stopped) return;
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    const elapsed = timer.getElapsed();

    const mx = pinching ? 0 : touch.lookX;
    const my = pinching ? 0 : touch.lookY;
    touch.lookX = 0;
    touch.lookY = 0;

    let strafe = 0;
    if (blend) {
      blend.t += dt;
      const u = smooth01(Math.min(1, blend.t / blend.dur));
      pos.lerpVectors(blend.from, blend.to, u);
      yaw = lerpAngle(blend.yaw0, blend.yaw1, u);
      pitch = blend.pitch0 + (blend.pitch1 - blend.pitch0) * u;
      vel.set(0, 0, 0);
      if (blend.t >= blend.dur) blend = null;
    } else {
      yaw -= mx * 0.0012;
      pitch = clamp(pitch - my * 0.00105, -LIM, LIM);
      forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      let f = 0;
      let s = 0;
      let u = 0;
      if (held("KeyW") || held("ArrowUp")) f += 1;
      if (held("KeyS") || held("ArrowDown")) f -= 1;
      if (held("KeyD") || held("ArrowRight")) s += 1;
      if (held("KeyA") || held("ArrowLeft")) s -= 1;
      if (held("Space") || held("KeyQ")) u += 1;
      if (held("KeyC") || held("KeyE")) u -= 1;
      f = clamp(f + touch.ay, -1, 1);
      s = clamp(s + touch.ax, -1, 1);
      u = clamp(u + touch.up, -1, 1);
      const follow = 1 - Math.exp(-4.5 * dt);
      smoothF += (f - smoothF) * follow;
      smoothS += (s - smoothS) * follow;
      strafe = smoothS;
      const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
      const maxSpeed = cruise * (boosting ? 1.85 : 1);
      wish.copy(forward).multiplyScalar(smoothF).addScaledVector(right, smoothS);
      const hLen = Math.hypot(wish.x, wish.z);
      if (hLen > 1) {
        wish.x /= hLen;
        wish.z /= hLen;
      }
      wish.y = u * 0.85;
      wish.multiplyScalar(maxSpeed);
      vel.lerp(wish, 1 - Math.exp(-2.1 * dt));
      if (u <= 0.05 && slopeAt(pos.x, pos.z) < 0.55) {
        const step = 18;
        const gx = terrainHeight(pos.x + step, pos.z) - terrainHeight(pos.x - step, pos.z);
        const gz = terrainHeight(pos.x, pos.z + step) - terrainHeight(pos.x, pos.z - step);
        const glen = Math.hypot(gx, gz);
        if (glen > 6) {
          const nx = gx / glen;
          const nz = gz / glen;
          const into = vel.x * nx + vel.z * nz;
          if (into > 0) {
            vel.x -= into * nx;
            vel.z -= into * nz;
          }
        }
      }
      pos.addScaledVector(vel, dt);
    }

    const pushed = constrainFlight(pos.x, pos.y, pos.z);
    if (pushed.y > pos.y + 0.01 && vel.y < 0) vel.y = 0;
    if (Math.abs(pushed.x - pos.x) > 0.05) vel.x *= 0.2;
    if (Math.abs(pushed.z - pos.z) > 0.05) vel.z *= 0.2;
    pos.set(pushed.x, pushed.y, pushed.z);

    const yawDelta = blend ? 0 : -mx * 0.0012;
    const targetBank = blend ? 0 : clamp(-strafe * 0.07 + (yawDelta / Math.max(dt, 0.016)) * 0.08, -0.16, 0.16);
    bank += (targetBank - bank) * (1 - Math.exp(-6 * dt));
    rig.position.copy(pos);
    rig.rotation.y = yaw;
    bankPivot.rotation.z = bank;
    bankPivot.position.y = Math.sin(elapsed * 1.4) * 0.02;
    camera.rotation.x = pitch;
    const boosting = held("ShiftLeft") || held("ShiftRight") || touch.boost;
    const targetFov = 64 / zoom + (boosting && !blend ? 6 : 0);
    fov += (targetFov - fov) * (1 - Math.exp(-8 * dt));
    if (Math.abs(camera.fov - fov) > 0.04) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    sky.position.copy(pos);
    const spin = elapsed * (boosting ? 46 : 26);
    for (let i = 0; i < rotors.length; i++) rotors[i]!.rotation.y = i % 2 ? -spin : spin;
    for (const c of cloudBases) {
      c.mesh.position.x = c.x + Math.sin(elapsed * 0.02 + c.phase) * 80;
    }
    for (let i = 0; i < labels.length; i++) {
      const s = labels[i]!;
      const d = tmp.copy(s.position).sub(pos).length();
      const sc = clamp(d * 0.026, 22, 380);
      s.scale.set(sc * 3.1, sc, 1);
      const mat = s.material as THREE.SpriteMaterial;
      const near = clamp((d - 80) / 240, 0, 1);
      const far = clamp(1.05 - d / 14000, 0, 1);
      mat.opacity = near * far * 0.82;
    }

    hudT += dt;
    if (hudT > 0.1) {
      hudT = 0;
      emitHud();
    }
    audioT += dt;
    if (audioT > 0.18 && fallA && fallB) {
      audioT = 0;
      const da = Math.hypot(pos.x - fallA.foot[0], pos.y - fallA.foot[1], pos.z - fallA.foot[2]);
      const db = Math.hypot(pos.x - fallB.foot[0], pos.y - fallB.foot[1], pos.z - fallB.foot[2]);
      audio.update(vel.length(), Math.min(da, db));
    }
    renderer.autoClear = false;
    renderer.clear();
    renderer.render(scene, camera);
    renderer.clearDepth();
    renderer.render(hudScene, hudCam);
  });

  emitHud();
  window.__flyReady = true;

  return {
    dispose() {
      stopped = true;
      renderer.setAnimationLoop(null);
      timer.dispose();
      ro.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("mousemove", onMouseMove);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      canvas.removeEventListener("contextmenu", onContext);
      audio.dispose();
      satTex.dispose();
      rockTex.dispose();
      pineTex.dispose();
      mistTex.dispose();
      cloudTex.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
      if (import.meta.env.DEV && window.__controlsTest) delete window.__controlsTest;
    },
    engage,
    next,
    goTo,
    savePlace,
    removePlace,
    cycleLight,
    toggleMute,
    nudgeCruise,
    halt,
  };
}

declare global {
  interface Window {
    __flyReady?: boolean;
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getPosition: () => { x: number; y: number; z: number };
      setKeys: (codes: string[]) => void;
    };
  }
}
