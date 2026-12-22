import * as THREE from 'three';

/**
 * Cloud lab: the overcast options side by side on a bare scene (flat green
 * ground, sky and sun, a free camera), without the sim's terrain, aircraft or
 * build. Run with `npm run lab:clouds` and open http://localhost:8040/.
 *
 *  A  grey sky and fog: no cloud bodies, only the light and colours of a dull day
 *  B  stratus shell: one textured layer at the cloud base, lit from above
 *  C  volumetric: the ray march (adaptive steps, weather map, surface shading)
 *  D  impostors: cloud clusters of sun-shaded sphere billboards
 *
 * Each option is a compact copy of the idea, not the sim's code: what wins
 * here gets built (or tuned) in the sim.
 */

// ---------------------------------------------------------------- settings

interface LabSettings {
    mode: 'A' | 'B' | 'C' | 'D';
    cover: number;
    weather: boolean;
    wind: boolean;
    gloom: boolean;
    shadows: boolean;
    stipple: boolean;
    scale: number;
    temporal: boolean;
    sunEl: number;
    sunAz: number;
    /** C: how hard the density rises at a cloud's edge. */
    edge: number;
    /** C: how far out the billow detail reaches, km. */
    detailKm: number;
    /** C: how deep the billows carve the shape. */
    detailAmp: number;
    /** D: bump strength on the upper side. */
    bump: number;
    /** D: how far puffs take their cloud's normal: softer seams. */
    soft: number;
    /** D: detail on the lower sides, as a share of the top's. */
    lowDetail: number;
    /** D: fluff around each cloud: how dense, how big (share of the cloud) and how many. */
    fluffDensity: number;
    fluffSize: number;
    fluffCount: number;
    /** D: 0 soft dithered rim, 1 hard cut, for the clouds and the fluff. */
    cloudSharp: number;
    fluffSharp: number;
    /** C: how hard the clouds' rim is cut. */
    vRimSharp: number;
    /** How far out from its cloud the fluff floats, as a share of the cloud. */
    /** C: draw the impostor fluff (D's fluff sliders) over the volumetric clouds. */
    cFluff: boolean;
    /** Cloud layer base and top, metres. */
    cloudBase: number;
    cloudTop: number;
    fluffDist: number;
    /** C: upscale from a reduced march: soft tent or sharper bilinear. */
    upscale: 'tent' | 'bilinear';
}

const DEFAULTS: LabSettings = {
    mode: 'C', cover: 0.6, weather: true, wind: true, gloom: true, shadows: true, stipple: true,
    scale: 0.5, temporal: true, sunEl: 45, sunAz: 200, edge: 10, detailKm: 25, detailAmp: 0.12, bump: 0.7, soft: 0.6, lowDetail: 0.5, fluffDensity: 0.5, fluffSize: 0.25, fluffCount: 12, cloudSharp: 0, fluffSharp: 0,
    vRimSharp: 0.4, fluffDist: 0.3, cFluff: false, cloudBase: 2500, cloudTop: 5000, upscale: 'bilinear',
};
const STORAGE_KEY = 'cloudlab.settings';

function loadSettings(): LabSettings {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') };
    } catch {
        return { ...DEFAULTS };
    }
}

const settings = loadSettings();
const saveSettings = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));

// ---------------------------------------------------------------- noise

/** Lattice cells along each side of the tiling noise volume. */
const NOISE_CELLS = 16;
const TEXELS_PER_CELL = 4;
const NOISE_TEXELS = NOISE_CELLS * TEXELS_PER_CELL;

function latticeValue(x: number, y: number, z: number): number {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ 0x5bd1e995;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
}

/** Smooth value noise, baked with the smoothstep between lattice points. */
function bakeNoise(): Uint8Array {
    const n = NOISE_TEXELS, c = NOISE_CELLS;
    const lattice = new Float32Array(c * c * c);
    const li = (x: number, y: number, z: number) => ((z % c) * c + (y % c)) * c + (x % c);
    for (let z = 0; z < c; z++) {
        for (let y = 0; y < c; y++) {
            for (let x = 0; x < c; x++) {
                lattice[li(x, y, z)] = latticeValue(x, y, z);
            }
        }
    }
    const ease = (f: number) => f * f * (3 - 2 * f);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const data = new Uint8Array(n * n * n);
    for (let z = 0; z < n; z++) {
        const cz = Math.floor(z / TEXELS_PER_CELL), fz = ease((z % TEXELS_PER_CELL) / TEXELS_PER_CELL);
        for (let y = 0; y < n; y++) {
            const cy = Math.floor(y / TEXELS_PER_CELL), fy = ease((y % TEXELS_PER_CELL) / TEXELS_PER_CELL);
            for (let x = 0; x < n; x++) {
                const cx = Math.floor(x / TEXELS_PER_CELL), fx = ease((x % TEXELS_PER_CELL) / TEXELS_PER_CELL);
                const v = (dx: number, dy: number, dz: number) => lattice[li(cx + dx, cy + dy, cz + dz)];
                data[(z * n + y) * n + x] = Math.round(255 * lerp(
                    lerp(lerp(v(0, 0, 0), v(1, 0, 0), fx), lerp(v(0, 1, 0), v(1, 1, 0), fx), fy),
                    lerp(lerp(v(0, 0, 1), v(1, 0, 1), fx), lerp(v(0, 1, 1), v(1, 1, 1), fx), fy), fz));
            }
        }
    }
    return data;
}

const noiseData = bakeNoise();
const noiseTexture = new THREE.Data3DTexture(noiseData, NOISE_TEXELS, NOISE_TEXELS, NOISE_TEXELS);
noiseTexture.format = THREE.RedFormat;
noiseTexture.minFilter = THREE.LinearFilter;
noiseTexture.magFilter = THREE.LinearFilter;
noiseTexture.wrapS = noiseTexture.wrapT = noiseTexture.wrapR = THREE.RepeatWrapping;
noiseTexture.unpackAlignment = 1;
noiseTexture.needsUpdate = true;

/** The GPU's trilinear read of the noise volume, at lattice coordinates (cells). */
function noise3(cx: number, cy: number, cz: number): number {
    const n = NOISE_TEXELS;
    const x = cx * TEXELS_PER_CELL, y = cy * TEXELS_PER_CELL, z = cz * TEXELS_PER_CELL;
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const fx = x - x0, fy = y - y0, fz = z - z0;
    const w = (v: number) => ((v % n) + n) % n;
    const at = (dx: number, dy: number, dz: number) => noiseData[(w(z0 + dz) * n + w(y0 + dy)) * n + w(x0 + dx)] / 255;
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    return lerp(
        lerp(lerp(at(0, 0, 0), at(1, 0, 0), fx), lerp(at(0, 1, 0), at(1, 1, 0), fx), fy),
        lerp(lerp(at(0, 0, 1), at(1, 0, 1), fx), lerp(at(0, 1, 1), at(1, 1, 1), fx), fy), fz);
}

// ---------------------------------------------------------------- cloud field

/** Cloud layer, set live by the height slider (settings.cloudBase / cloudTop). */
let CLOUD_BASE = 2500;
let CLOUD_TOP = 5000;
const WIND_MPS = 12;
const WEATHER_CELL_M = 14000;
const TYPE_CELL_M = 23000;
const WEATHER_SPREAD = 1.6;
const SHAPE_CELL_M = 5200;
const FINE_CELL_M = 1900;
const DETAIL_CELL_M = 600;
const DOME_LIFT = 0.35;
/** Extinction per metre at full density. */
const SIGMA = 0.0035;

/** Local cover and cloud top (fraction of the layer) from the weather map. */
function weatherAt(x: number, z: number, cover: number, on: boolean): [number, number] {
    if (!on) {
        return [cover, 1];
    }
    const wc = noise3(x / WEATHER_CELL_M, 3.7, z / WEATHER_CELL_M);
    const wt = noise3(x / TYPE_CELL_M, 11.3, z / TYPE_CELL_M);
    const smooth = (a: number, b: number, v: number) => {
        const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
        return t * t * (3 - 2 * t);
    };
    const spread = WEATHER_SPREAD * (1 - 0.8 * smooth(0.75, 1, cover));
    return [Math.min(1, Math.max(0, cover + (wc - 0.5) * spread)), 0.5 + 0.5 * smooth(0.3, 0.7, wt)];
}

const FIELD_GLSL = /* glsl */`
  uniform highp sampler3D uNoise;
  uniform float uCover;
  uniform float uWeatherOn;
  uniform float uDrift;
  uniform float uEdge;
  uniform float uDetailFar;

  float n3(vec3 c) {
    return textureLod(uNoise, c * ${(1 / NOISE_CELLS).toFixed(6)} + ${(0.5 / NOISE_TEXELS).toFixed(6)}, 0.0).r;
  }

  // Local cover and cloud top, as a fraction of the layer.
  vec2 weather(vec2 xz) {
    if (uWeatherOn < 0.5) return vec2(uCover, 1.0);
    float wc = n3(vec3(xz.x / ${WEATHER_CELL_M.toFixed(1)}, 3.7, xz.y / ${WEATHER_CELL_M.toFixed(1)}));
    float wt = n3(vec3(xz.x / ${TYPE_CELL_M.toFixed(1)}, 11.3, xz.y / ${TYPE_CELL_M.toFixed(1)}));
    float spread = ${WEATHER_SPREAD.toFixed(2)} * (1.0 - 0.8 * smoothstep(0.75, 1.0, uCover));
    return vec2(clamp(uCover + (wc - 0.5) * spread, 0.0, 1.0), mix(0.5, 1.0, smoothstep(0.3, 0.7, wt)));
  }

  vec3 cloudSpace(vec3 p) { return vec3(p.x - uDrift, p.y, p.z); }

  // How far inside the large cloud shape a point is (above 0: cloud), and
  // the profile that shapes it (flat base, soft top) as a 0..1 factor.
  float shapeField(vec3 p, float farW, out float hh, out float profile) {
    hh = 0.0;
    profile = 0.0;
    float h = (p.y - uBase) / (uTop - uBase);
    if (h <= 0.0 || h >= 1.0) return 0.0;
    vec3 q = cloudSpace(p);
    vec2 w = weather(q.xz);
    hh = h / w.y;
    if (hh >= 1.0) return 0.0;
    float fine = mix(n3(q / ${FINE_CELL_M.toFixed(1)} + vec3(5.3, 1.7, 9.1)), 0.5, farW);
    float s = n3(q / ${SHAPE_CELL_M.toFixed(1)}) * 0.65 + fine * 0.35;
    // Narrower upwards (domes), a flat base, a soft top.
    float threshold = 1.0 - w.x + ${DOME_LIFT.toFixed(2)} * hh * hh;
    profile = smoothstep(0.0, 0.03, hh) * (1.0 - smoothstep(0.8, 1.0, hh));
    return s - threshold;
  }

  float shapeDensity(vec3 p, float farW, out float hh) {
    float profile;
    float f = shapeField(p, farW, hh, profile);
    return clamp(f * uEdge, 0.0, 1.0) * profile;
  }

  float shapeDensity(vec3 p, float farW) { float hh; return shapeDensity(p, farW, hh); }

  uniform float uDetailAmp;

  // Full density: the shape, eroded by billows (detailW fades them out far away).
  // The billows carve the shape itself, before the edge is sharpened: the
  // outline turns lumpy (cauliflower) instead of only thinning at the rim.
  float density(vec3 p, float farW, float detailW, out float hh) {
    float profile;
    float f = shapeField(p, farW, hh, profile);
    if (profile <= 0.0 || f <= -uDetailAmp) return 0.0;
    if (detailW > 0.0) {
      vec3 q = cloudSpace(p);
      // Puffy, not wavy: folded noise has round lumps and sharp creases.
      float b1 = 1.0 - abs(n3(q / ${DETAIL_CELL_M.toFixed(1)} + vec3(2.9, 7.3, 3.1)) * 2.0 - 1.0);
      float nearW = clamp(detailW * 2.0 - 1.0, 0.0, 1.0);
      float b2 = nearW > 0.0 ? 1.0 - abs(n3(q / 230.0 + vec3(8.1, 0.7, 4.4)) * 2.0 - 1.0) : 0.5;
      float billow = mix(b1, b1 * 0.65 + b2 * 0.35, nearW);
      f += (billow - 0.6) * uDetailAmp * (0.6 + 0.8 * hh) * detailW;
    }
    return clamp(f * uEdge, 0.0, 1.0) * profile;
  }

  // The stratus shell's 2D cover at a point of the layer.
  float shellShape(vec2 xz) {
    vec2 q = vec2(xz.x - uDrift, xz.y);
    return n3(vec3(q.x / 5200.0, 7.7, q.y / 5200.0)) * 0.6
      + n3(vec3(q.x / 1900.0, 2.3, q.y / 1900.0)) * 0.28
      + n3(vec3(q.x / 600.0, 9.1, q.y / 600.0)) * 0.12;
  }
  float shellAlpha(vec2 xz, out float s, out float cov) {
    vec2 w = weather(vec2(xz.x - uDrift, xz.y));
    cov = w.x;
    s = shellShape(xz);
    return smoothstep(1.0 - cov - 0.03, 1.0 - cov + 0.12, s);
  }
`;

const COMMON_GLSL = /* glsl */`
  precision highp float;
  precision highp int;
  uniform float uBase;
  uniform float uTop;
  uniform vec3 uCamPos;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uSkyAmb;
  uniform vec3 uHazeCol;
  uniform float uVis;
  uniform vec2 uRes;

  vec3 applyHaze(vec3 c, float dist) {
    return mix(c, uHazeCol, 1.0 - exp(-dist / uVis));
  }

  float bayer4() {
    ivec2 b = ivec2(mod(gl_FragCoord.xy, 4.0));
    int i = b.x + b.y * 4;
    float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
    return (m[i] + 0.5) / 16.0;
  }
`;

const QUAD_VERTEX = /* glsl */`
  in vec3 position;
  out vec2 vNdc;
  void main() {
    vNdc = position.xy;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const RAY_GLSL = /* glsl */`
  uniform mat4 uInvViewProj;
  in vec2 vNdc;
  vec3 viewRay() {
    vec4 w = uInvViewProj * vec4(vNdc, 1.0, 1.0);
    return normalize(w.xyz / w.w - uCamPos);
  }
`;

// ---------------------------------------------------------------- shaders

const SKY_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${RAY_GLSL}
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform float uGlare;
  out vec4 fragColor;
  void main() {
    vec3 d = viewRay();
    float h = max(d.y, 0.0);
    vec3 c = mix(uHorizon, uZenith, pow(h, 0.45));
    float s = max(dot(d, uSunDir), 0.0);
    c += uSunCol * uGlare * (step(0.99996, s) * 3.0 + pow(s, 600.0) * 1.5 + pow(s, 10.0) * 0.25);
    fragColor = vec4(c, 1.0);
  }
`;

const GROUND_VERTEX = /* glsl */`
  in vec3 position;
  uniform mat4 modelMatrix;
  uniform mat4 viewMatrix;
  uniform mat4 projectionMatrix;
  out vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const GROUND_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${FIELD_GLSL}
  uniform int uShadowMode;
  uniform float uGloom;
  in vec3 vWorld;
  out vec4 fragColor;

  float volumeShadow(vec3 wp) {
    if (uSunDir.y < 0.03) return 1.0;
    float ta = (uBase - wp.y) / uSunDir.y;
    float tb = (uTop - wp.y) / uSunDir.y;
    float len = (tb - ta) / 6.0;
    float od = 0.0;
    for (int i = 0; i < 6; i++) {
      od += shapeDensity(wp + uSunDir * (ta + (float(i) + 0.5) * len), 0.0) * len;
    }
    return exp(-od * ${SIGMA.toFixed(5)} * 0.5);
  }

  float shellShadow(vec3 wp) {
    if (uSunDir.y < 0.03) return 1.0;
    vec3 p = wp + uSunDir * ((uBase - wp.y) / uSunDir.y);
    float s, cov;
    return 1.0 - shellAlpha(p.xz, s, cov) * 0.9;
  }

  void main() {
    vec3 wp = vWorld;
    float v = n3(vec3(wp.x / 3000.0, 1.3, wp.z / 3000.0)) * 0.7 + n3(vec3(wp.x / 700.0, 5.1, wp.z / 700.0)) * 0.3;
    vec3 albedo = mix(vec3(0.13, 0.26, 0.08), vec3(0.30, 0.42, 0.15), v);
    float shadow = 1.0;
    if (uShadowMode == 1) shadow = shellShadow(wp);
    else if (uShadowMode == 2) shadow = volumeShadow(wp);
    float sun = max(uSunDir.y, 0.0) * mix(0.25, 1.0, shadow) * (1.0 - uGloom * 0.8);
    vec3 light = uSunCol * sun * 1.1 + uSkyAmb * 0.45;
    fragColor = vec4(applyHaze(albedo * light, length(wp - uCamPos)), 1.0);
  }
`;

/** C: the volumetric march, into a (possibly reduced) target, premultiplied. */
const MARCH_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${FIELD_GLSL}
  ${RAY_GLSL}
  uniform float uFrame;
  out vec4 fragColor;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float sampleN(vec3 p, float detailW) { float hh; return density(p, 0.0, detailW, hh); }

  // The surface's facing, from the full density nearby (the lumps shade
  // themselves), the large shape far away; the step shrinks with the lumps.
  vec3 surfaceNormal(vec3 p, float detailW, float t) {
    float e = mix(400.0, 120.0, detailW) * clamp(t / 8000.0, 0.5, 1.0);
    vec3 g = vec3(
      sampleN(p + vec3(e, 0, 0), detailW) - sampleN(p - vec3(e, 0, 0), detailW),
      sampleN(p + vec3(0, e, 0), detailW) - sampleN(p - vec3(0, e, 0), detailW),
      sampleN(p + vec3(0, 0, e), detailW) - sampleN(p - vec3(0, 0, e), detailW));
    return dot(g, g) > 1e-8 ? -normalize(g) : vec3(0.0, 1.0, 0.0);
  }

  void main() {
    vec3 dir = viewRay();
    vec3 o = uCamPos;
    float t0, t1;
    if (abs(dir.y) < 1e-5) {
      if (o.y < uBase || o.y > uTop) { fragColor = vec4(0.0); return; }
      t0 = 0.0; t1 = 90000.0;
    } else {
      float ta = (uBase - o.y) / dir.y;
      float tb = (uTop - o.y) / dir.y;
      t0 = max(min(ta, tb), 0.0);
      t1 = max(ta, tb);
    }
    if (dir.y < 0.0) t1 = min(t1, -o.y / dir.y);
    t1 = min(t1, 90000.0);
    if (t1 <= t0) { fragColor = vec4(0.0); return; }

    float jitter = hash(gl_FragCoord.xy + vec2(uFrame * 7.13, uFrame * 3.71));
    float cosSun = dot(dir, uSunDir);
    float phase = 0.8 + 0.7 * pow(max(cosSun, 0.0), 8.0);

    float T = 1.0;
    vec3 col = vec3(0.0);
    float tFirst = -1.0;
    float surf = 1.0;
    float t = t0 + jitter * clamp(t0 * 0.04, 200.0, 2000.0);
    float tWalked = t0;
    bool fine = false;
    int quiet = 0;
    int shaded = 0;
    for (int i = 0; i < 128; i++) {
      if (t > t1 || T < 0.01 || shaded >= 48) break;
      float farW = smoothstep(20000.0, 50000.0, t);
      if (!fine) {
        // Clear air: long steps on the large shape only.
        float stepC = clamp(t * 0.04, 200.0, 2000.0);
        float probeHh, probeProfile;
        if (shapeField(o + dir * t, farW, probeHh, probeProfile) > 0.0 && probeProfile > 0.0) {
          fine = true;
          quiet = 0;
          t = max(t - stepC, tWalked);
          continue;
        }
        t += stepC;
        continue;
      }
      float stepF = clamp(t * 0.008, 50.0, 400.0);
      vec3 p = o + dir * (t + stepF * jitter);
      float hh;
      float detailW = 1.0 - smoothstep(uDetailFar * 0.4, uDetailFar, t);
      float d = density(p, farW, detailW, hh);
      tWalked = t + stepF;
      if (d > 0.0) {
        quiet = 0;
        shaded++;
        if (tFirst < 0.0) {
          tFirst = t;
          surf = mix(0.5, 1.25, clamp(dot(surfaceNormal(p, detailW, t), uSunDir) * 0.5 + 0.5, 0.0, 1.0));
        }
        // Light towards the sun, through the large shape.
        float od = 0.0;
        float ls = 150.0;
        vec3 lp = p;
        for (int k = 0; k < 3; k++) {
          lp += uSunDir * ls;
          od += shapeDensity(lp, farW) * ls;
          ls *= 2.0;
        }
        float sunT = exp(-od * ${SIGMA.toFixed(5)} * 1.2);
        vec3 amb = uSkyAmb * mix(0.55, 0.85, hh);
        vec3 scatter = uSunCol * sunT * phase * surf * 0.75 + amb;
        float a = exp(-d * ${SIGMA.toFixed(5)} * stepF);
        col += T * (1.0 - a) * scatter;
        T *= a;
      } else if (++quiet >= 3) {
        fine = false;
      }
      t += stepF;
    }
    float alpha = 1.0 - T;
    float dist = tFirst >= 0.0 ? tFirst : t1;
    col = mix(col, uHazeCol * alpha, 1.0 - exp(-dist / uVis));
    fragColor = vec4(col, alpha);
  }
`;

/** C: blends this frame's march into the history, re-aimed for the camera's turn. */
const RESOLVE_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${RAY_GLSL}
  uniform sampler2D uCurrent;
  uniform sampler2D uHistory;
  uniform mat4 uPrevViewProjDir;
  uniform float uBlend;
  uniform float uHistoryValid;
  out vec4 fragColor;
  void main() {
    ivec2 px = ivec2(gl_FragCoord.xy);
    ivec2 size = textureSize(uCurrent, 0);
    vec4 cur = texelFetch(uCurrent, px, 0);
    vec4 lo = cur, hi = cur;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec4 s = texelFetch(uCurrent, clamp(px + ivec2(i, j), ivec2(0), size - 1), 0);
        lo = min(lo, s);
        hi = max(hi, s);
      }
    }
    vec4 prev = uPrevViewProjDir * vec4(viewRay(), 0.0);
    vec2 uv = prev.xy / prev.w * 0.5 + 0.5;
    if (uHistoryValid < 0.5 || prev.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
      fragColor = cur;
      return;
    }
    vec4 hist = clamp(texture(uHistory, uv), lo, hi);
    fragColor = mix(hist, cur, uBlend);
  }
`;

/** C: puts the clouds on the frame: tent-filtered when reduced, dithered at the rim. */
const COMPOSITE_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  uniform sampler2D uClouds;
  uniform vec2 uLowSize;
  uniform float uTent;
  uniform float uRimSharp;
  uniform float uStipple;
  out vec4 fragColor;
  void main() {
    vec2 uv = gl_FragCoord.xy / uRes;
    vec4 c;
    if (uTent > 0.5) {
      vec2 lp = uv * uLowSize - 0.5;
      vec2 b = floor(lp);
      vec2 f = lp - b;
      vec4 sum = vec4(0.0);
      float ws = 0.0;
      ivec2 top = ivec2(uLowSize) - 1;
      for (int j = -1; j <= 2; j++) {
        for (int i = -1; i <= 2; i++) {
          vec2 off = vec2(float(i), float(j));
          vec2 dd = abs(off - f);
          float w = max(0.0, 1.0 - dd.x * 0.5) * max(0.0, 1.0 - dd.y * 0.5);
          sum += w * texelFetch(uClouds, clamp(ivec2(b + off), ivec2(0), top), 0);
          ws += w;
        }
      }
      c = sum / ws;
    } else {
      c = texture(uClouds, uv);
    }
    // Rim sharpness narrows the band the alpha fades over, round 0.28, down
    // to a hard cut; with the dither on, that band is the dithered rim.
    float lo = mix(0.06, 0.275, uRimSharp), hi = mix(0.5, 0.285, uRimSharp);
    float a = smoothstep(lo, hi, c.a);
    if (uStipple > 0.5) {
      if (a <= bayer4()) discard;
      c = vec4(min(c.rgb / max(c.a, 1e-3), vec3(1.2)), 1.0);
    } else if (uRimSharp > 0.0) {
      c = vec4(min(c.rgb / max(c.a, 1e-3), vec3(1.2)) * a, a);
    }
    fragColor = c;
  }
`;

/** B: the stratus shell, one plane at the cloud base. */
const SHELL_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${FIELD_GLSL}
  uniform float uStipple;
  in vec3 vWorld;
  out vec4 fragColor;
  void main() {
    float s, cov;
    float a = shellAlpha(vWorld.xz, s, cov);
    if (a <= 0.0) discard;
    vec3 col;
    if (uCamPos.y > vWorld.y) {
      // Seen from above: sunlit, its lumps shaded by the shape's slope.
      float e = 150.0;
      float c2;
      float sx = shellShape(vWorld.xz + vec2(e, 0.0)) - shellShape(vWorld.xz - vec2(e, 0.0));
      float sz = shellShape(vWorld.xz + vec2(0.0, e)) - shellShape(vWorld.xz - vec2(0.0, e));
      vec3 n = normalize(vec3(-sx * 14.0, 1.0, -sz * 14.0));
      float lambert = clamp(dot(n, uSunDir) * 0.6 + 0.4, 0.0, 1.0);
      col = uSunCol * lambert * 0.75 + uSkyAmb * 0.45;
    } else {
      // From below: grey, darker where the layer is thick.
      float thick = smoothstep(0.0, 0.25, s - (1.0 - cov));
      col = mix(vec3(0.80, 0.82, 0.86), vec3(0.42, 0.44, 0.50), thick) * mix(0.5, 1.0, max(uSunDir.y, 0.0));
    }
    col = applyHaze(col, length(vWorld - uCamPos));
    if (uStipple > 0.5) {
      if (smoothstep(0.2, 0.6, a) <= bayer4()) discard;
      fragColor = vec4(col, 1.0);
    } else {
      fragColor = vec4(col * a, a);
    }
  }
`;

/**
 * D: one sphere per lobe, drawn on a camera-facing quad. The fragment hits the
 * real sphere along its view ray, so overlapping lobes meet in true round
 * seams; below the cloud base the sphere is cut by the base plane, which
 * gives every cluster a flat, darker underside. Upward-facing surface gets
 * bumped by two noise octaves: cauliflower texture on top, smooth below.
 */
const IMPOSTOR_VERTEX = /* glsl */`
  in vec3 position;
  in vec2 corner;
  in float radius;
  in vec4 cluster;
  uniform mat4 modelMatrix;
  uniform mat4 viewMatrix;
  uniform mat4 projectionMatrix;
  out vec3 vQuadWorld;
  out vec3 vCentre;
  out float vRadius;
  out vec4 vCluster;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * world;
    // Big enough for the sphere's outline in perspective, also up close (the
    // fragment writes the real depth, so the quad's own depth does not matter).
    float dist = length(mv.xyz);
    float grow = dist / sqrt(max(dist * dist - radius * radius, radius * radius * 0.0625));
    mv.xy += corner * radius * 1.2 * min(grow, 4.0);
    gl_Position = projectionMatrix * mv;
    vQuadWorld = (inverse(viewMatrix) * mv).xyz;
    vCentre = world.xyz;
    vRadius = radius;
    vCluster = vec4((modelMatrix * vec4(cluster.xyz, 1.0)).xyz, cluster.w);
  }
`;

const IMPOSTOR_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${FIELD_GLSL}
  uniform mat4 viewMatrix;
  uniform mat4 projectionMatrix;
  uniform float uBump;
  uniform float uStipple;
  uniform float uSoft;
  uniform float uLowDetail;
  uniform float uEdgeSharp;
  in vec3 vQuadWorld;
  in vec3 vCentre;
  in float vRadius;
  in vec4 vCluster;
  out vec4 fragColor;

  void main() {
    vec3 d = normalize(vQuadWorld - uCamPos);
    vec3 oc = uCamPos - vCentre;
    float b = dot(oc, d);
    float c = dot(oc, oc) - vRadius * vRadius;
    float h = b * b - c;
    // How near the ray passes the centre (0) or the rim (1), wobbled by noise
    // so the outline is lumpy, not a circle.
    float miss = sqrt(max(dot(oc, oc) - b * b, 0.0)) / vRadius;
    vec3 near = uCamPos + d * max(-b, 0.0);
    float wobble = (n3(near / 160.0 + vec3(1.7, 4.2, 0.3)) - 0.5) * 0.22;
    // Sharpness narrows the dithered band at the rim, down to a hard cut.
    float rim = smoothstep(1.0, 1.0 - mix(0.4, 0.01, uEdgeSharp), miss + wobble);
    if (h < 0.0 && rim <= 0.0) discard;
    if (uStipple > 0.5 ? rim <= bayer4() : rim < 0.5) discard;

    float t = -b - sqrt(max(h, 0.0));
    vec3 hit = uCamPos + d * t;
    vec3 n = normalize(hit - vCentre);
    bool base = false;
    if (hit.y < uBase) {
      // Under the base: only the flat underside is seen, and only from below.
      if (uCamPos.y >= uBase || d.y <= 0.0) discard;
      hit = uCamPos + d * ((uBase - uCamPos.y) / d.y);
      if (length(hit - vCentre) > vRadius) discard;
      n = vec3(0.0, -1.0, 0.0);
      base = true;
    }
    vec4 clip = projectionMatrix * viewMatrix * vec4(hit, 1.0);
    gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;

    // Seams: two puffs meeting have different sphere normals, but share
    // their cloud's. Shading by a blend of both makes the light run on across
    // the seam; the puff keeps some of its own roundness.
    if (!base && uSoft > 0.0) {
      vec3 nc = normalize((hit - vCluster.xyz) * vec3(1.0, 1.5, 1.0));
      n = normalize(mix(n, nc, uSoft));
    }
    float crease = 1.0;
    if (!base && uBump > 0.0) {
      // Cauliflower on top: two octaves of bumps, fading out down the sides.
      // Full on top, uLowDetail of it down the sides towards the base.
      float up = mix(uLowDetail, 1.0, smoothstep(-0.2, 0.6, n.y));
      vec3 q = hit / 220.0;
      vec3 g1 = vec3(n3(q + vec3(3.1, 0.0, 0.0)), n3(q + vec3(0.0, 5.7, 0.0)), n3(q + vec3(0.0, 0.0, 9.3))) - 0.5;
      vec3 q2 = hit / 70.0;
      vec3 g2 = vec3(n3(q2 + vec3(7.1, 0.0, 0.0)), n3(q2 + vec3(0.0, 2.3, 0.0)), n3(q2 + vec3(0.0, 0.0, 4.9))) - 0.5;
      float near = 1.0 - smoothstep(4000.0, 15000.0, t);
      n = normalize(n + (g1 * 1.1 + g2 * 0.6 * near) * uBump * up);
      // Creases between lumps stay a little darker.
      crease = mix(1.0, mix(0.86, 1.0, smoothstep(0.3, 0.65, n3(hit / 140.0 + vec3(2.2, 8.8, 1.1)))), up * min(uBump, 1.0));
    }

    float lambert = clamp(dot(n, uSunDir) * 0.6 + 0.4, 0.0, 1.0);
    // Darker towards the base, so sides run into the flat underside.
    float low = 1.0 - smoothstep(0.0, 700.0, hit.y - uBase);
    float under = base ? 1.0 : max(smoothstep(0.1, -0.7, n.y) * 0.6, low * 0.45);
    vec3 lit = uSunCol * 0.8 + uSkyAmb * 0.3;
    vec3 shade = uSkyAmb * 0.72;
    vec3 col = mix(shade, lit, lambert * (1.0 - under)) * crease;
    // One underside colour, from world-space noise only: the flat base and the
    // sides where they meet it get the very same colour, so no edge shows.
    vec3 baseCol = uSkyAmb * mix(0.62, 0.74, n3(hit / 400.0 + vec3(0.4, 6.6, 2.8)));
    if (base) {
      col = baseCol;
    } else {
      // The sides run into it over their lowest few hundred metres.
      float toBase = 1.0 - smoothstep(0.0, 450.0, hit.y - uBase);
      col = mix(col, baseCol, toBase * toBase * (3.0 - 2.0 * toBase));
    }
    fragColor = vec4(applyHaze(col, t), 1.0);
  }
`;

/**
 * D: fluff, loose dithered wisps around a cloud. Each is a billboard read as a
 * soft ball of noise: denser in the middle, broken up by the noise, and cut to
 * pixels by the Bayer dither rather than blended, so it needs no sorting.
 */
const FLUFF_FRAGMENT = /* glsl */`
  ${COMMON_GLSL}
  ${FIELD_GLSL}
  uniform mat4 viewMatrix;
  uniform mat4 projectionMatrix;
  uniform float uFluffDensity;
  uniform float uFluffSharp;
  uniform sampler2D uCloudMask;
  uniform float uMaskOn;
  in vec3 vQuadWorld;
  in vec3 vCentre;
  in float vRadius;
  in vec4 vCluster;
  out vec4 fragColor;
  void main() {
    vec3 d = normalize(vQuadWorld - uCamPos);
    vec3 oc = uCamPos - vCentre;
    float b = dot(oc, d);
    float q2 = max(dot(oc, oc) - b * b, 0.0) / (vRadius * vRadius);
    if (q2 >= 1.0 || -b <= 0.0) discard;
    vec3 p = uCamPos + d * (-b);
    float soft = (1.0 - q2) * (1.0 - q2);
    float breakup = smoothstep(0.3, 0.75, n3(p / max(vRadius * 0.7, 40.0) + vec3(6.1, 2.4, 8.8)));
    float alpha = clamp(uFluffDensity * soft * breakup * 1.8, 0.0, 1.0);
    // Sharpness squeezes the soft fade into a hard edge round each wisp.
    float w = mix(0.5, 0.01, uFluffSharp);
    alpha = smoothstep(0.5 - w, 0.5 + w, alpha);
    // Over volumetric clouds there is no depth to test against: hide wisps
    // where a cloud body already fills the pixel, keep them round its edges.
    if (uMaskOn > 0.5) alpha *= 1.0 - smoothstep(0.55, 0.9, texture(uCloudMask, gl_FragCoord.xy / uRes).a);
    if (alpha <= bayer4()) discard;
    vec4 clip = projectionMatrix * viewMatrix * vec4(p, 1.0);
    gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
    // Lit as part of its cloud, so a wisp matches the side it floats by.
    vec3 nc = normalize((p - vCluster.xyz) * vec3(1.0, 1.5, 1.0));
    float lambert = clamp(dot(nc, uSunDir) * 0.6 + 0.4, 0.0, 1.0);
    vec3 col = mix(uSkyAmb * 0.72, uSunCol * 0.8 + uSkyAmb * 0.3, lambert);
    vec3 baseCol = uSkyAmb * mix(0.62, 0.74, n3(p / 400.0 + vec3(0.4, 6.6, 2.8)));
    float toBase = 1.0 - smoothstep(0.0, 450.0, p.y - uBase);
    col = mix(col, baseCol, toBase);
    fragColor = vec4(applyHaze(col, -b), 1.0);
  }
`;

const OVERLAY_FRAGMENT = /* glsl */`
  precision highp float;
  uniform vec4 uColour;
  out vec4 fragColor;
  void main() { fragColor = uColour; }
`;

// ---------------------------------------------------------------- scene

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.setPixelRatio(1);
renderer.autoClear = true;

const camera = new THREE.PerspectiveCamera(60, 1, 5, 400000);
camera.rotation.order = 'YXZ';
camera.position.set(0, 1800, 0);
let yaw = THREE.MathUtils.degToRad(200);
let pitch = THREE.MathUtils.degToRad(8);
let speed = 250;

const shared = {
    uNoise: { value: noiseTexture },
    uBase: { value: CLOUD_BASE },
    uTop: { value: CLOUD_TOP },
    uCover: { value: settings.cover },
    uWeatherOn: { value: 1 },
    uDrift: { value: 0 },
    uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3() },
    uSunCol: { value: new THREE.Vector3() },
    uSkyAmb: { value: new THREE.Vector3() },
    uHazeCol: { value: new THREE.Vector3() },
    uVis: { value: 60000 },
    uRes: { value: new THREE.Vector2() },
    uInvViewProj: { value: new THREE.Matrix4() },
    uStipple: { value: 1 },
    uEdge: { value: 10 },
    uDetailAmp: { value: 0.12 },
    uDetailFar: { value: 25000 },
};

function material(vertex: string, fragment: string, uniforms: Record<string, THREE.IUniform>,
    extra: Partial<THREE.ShaderMaterialParameters> = {}): THREE.RawShaderMaterial {
    return new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms: { ...shared, ...uniforms },
        ...extra,
    });
}

function fullScreen(mat: THREE.Material, order: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
}

const scene = new THREE.Scene();

const skyUniforms = { uZenith: { value: new THREE.Vector3() }, uHorizon: { value: new THREE.Vector3() }, uGlare: { value: 1 } };
scene.add(fullScreen(material(QUAD_VERTEX, SKY_FRAGMENT, skyUniforms, { depthTest: false, depthWrite: false }), -10));

const groundUniforms = { uShadowMode: { value: 0 }, uGloom: { value: 0 } };
const ground = new THREE.Mesh(new THREE.PlaneGeometry(800000, 800000).rotateX(-Math.PI / 2),
    material(GROUND_VERTEX, GROUND_FRAGMENT, groundUniforms));
ground.frustumCulled = false;
scene.add(ground);

// B: the shell
const shell = new THREE.Mesh(new THREE.PlaneGeometry(240000, 240000).rotateX(-Math.PI / 2),
    material(GROUND_VERTEX, SHELL_FRAGMENT, {}, {
        side: THREE.DoubleSide, transparent: true, depthWrite: false,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }));
shell.position.y = CLOUD_BASE;
shell.frustumCulled = false;
shell.renderOrder = 5;
scene.add(shell);

// B: in-cloud fog
const overlayUniforms = { uColour: { value: new THREE.Vector4(0.85, 0.87, 0.9, 0) } };
const overlay = fullScreen(new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: QUAD_VERTEX, fragmentShader: OVERLAY_FRAGMENT,
    uniforms: overlayUniforms, transparent: true, depthTest: false, depthWrite: false,
}), 20);
scene.add(overlay);

// C: march, resolve, composite
const marchScene = new THREE.Scene();
const quadCamera = new THREE.Camera();
const marchUniforms = { uFrame: { value: 0 } };
marchScene.add(fullScreen(material(QUAD_VERTEX, MARCH_FRAGMENT, marchUniforms, { depthTest: false, depthWrite: false }), 0));
const resolveScene = new THREE.Scene();
const resolveUniforms = {
    uCurrent: { value: null as THREE.Texture | null },
    uHistory: { value: null as THREE.Texture | null },
    uPrevViewProjDir: { value: new THREE.Matrix4() },
    uBlend: { value: 0.15 },
    uHistoryValid: { value: 0 },
};
resolveScene.add(fullScreen(material(QUAD_VERTEX, RESOLVE_FRAGMENT, resolveUniforms, { depthTest: false, depthWrite: false }), 0));
const compositeUniforms = {
    uRimSharp: { value: 0 },
    uClouds: { value: null as THREE.Texture | null },
    uLowSize: { value: new THREE.Vector2() },
    uTent: { value: 1 },
};
const composite = fullScreen(material(QUAD_VERTEX, COMPOSITE_FRAGMENT, compositeUniforms, {
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
}), 10);
scene.add(composite);

function target(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    });
}
let marchTarget = target(1, 1);
let history = [target(1, 1), target(1, 1)];
let historyIndex = 0;
let historyValid = false;
const prevViewProjDir = new THREE.Matrix4();

// D: impostors
const impostorUniforms = { uBump: { value: 1 }, uSoft: { value: 0.6 }, uLowDetail: { value: 0.5 }, uEdgeSharp: { value: 0 } };
const impostorMaterial = material(IMPOSTOR_VERTEX, IMPOSTOR_FRAGMENT, impostorUniforms);
const impostors = new THREE.Mesh(new THREE.BufferGeometry(), impostorMaterial);
impostors.frustumCulled = false;
scene.add(impostors);
const fluffUniforms = {
    uFluffDensity: { value: 0.5 }, uFluffSharp: { value: 0 },
    uCloudMask: { value: null as THREE.Texture | null }, uMaskOn: { value: 0 },
};
const fluffs = new THREE.Mesh(new THREE.BufferGeometry(), material(IMPOSTOR_VERTEX, FLUFF_FRAGMENT, fluffUniforms));
fluffs.frustumCulled = false;
// Drawn after the volumetric composite (which has no depth), so in C the
// wisps lie on top of the clouds; in D they still depth-test the puffs.
fluffs.material.transparent = true;
fluffs.renderOrder = 15;
scene.add(fluffs);
const IMPOSTOR_CELL_M = 3000;
const IMPOSTOR_RANGE_M = 70000;
let impostorKey = '';

function rand(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        s ^= s >>> 13;
        return ((Math.imul(s, 0x297a2d39) ^ (s >>> 16)) >>> 0) / 4294967296;
    };
}

/** Lays out the impostor clouds around (cx, cz) in cloud space, from the same field as C. */
function scatterImpostors(cx: number, cz: number): void {
    const centres: number[] = [], radii: number[] = [], clusters: number[] = [];
    const fluffCentres: number[] = [], fluffRadii: number[] = [], fluffClusters: number[] = [];
    const cells = Math.ceil(IMPOSTOR_RANGE_M / IMPOSTOR_CELL_M);
    const gx = Math.round(cx / IMPOSTOR_CELL_M), gz = Math.round(cz / IMPOSTOR_CELL_M);
    for (let j = -cells; j <= cells; j++) {
        for (let i = -cells; i <= cells; i++) {
            if (i * i + j * j > cells * cells) {
                continue;
            }
            const ix = gx + i, iz = gz + j;
            const r = rand(Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663));
            const x = (ix + r() - 0.5) * IMPOSTOR_CELL_M, z = (iz + r() - 0.5) * IMPOSTOR_CELL_M;
            const [cov, top] = weatherAt(x, z, settings.cover, settings.weather);
            const y = CLOUD_BASE + 600;
            const s = noise3(x / SHAPE_CELL_M, y / SHAPE_CELL_M, z / SHAPE_CELL_M) * 0.65
                + noise3(x / FINE_CELL_M + 5.3, y / FINE_CELL_M + 1.7, z / FINE_CELL_M + 9.1) * 0.35;
            const margin = s - (1 - cov);
            if (margin <= 0) {
                continue;
            }
            const grow = Math.min(1, margin / 0.12);
            const size = (700 + 1100 * grow) * (0.7 + 0.3 * top);
            const height = (CLOUD_TOP - CLOUD_BASE) * top * (0.35 + 0.65 * grow);
            const lobes = 6 + Math.floor(grow * 10);
            const clusterOf = [x, CLOUD_BASE + height * 0.3, z, size];
            // Fluff: loose wisps on an ellipsoid shell round the cloud.
            const fluffN = Math.round(settings.fluffCount * (0.5 + 0.5 * grow));
            for (let f = 0; f < fluffN; f++) {
                const a = r() * Math.PI * 2, el = -0.1 + 1.0 * r();
                const hd = Math.sqrt(Math.max(0, 1 - el * el));
                const out = (0.85 + 0.5 * r()) * (1 + settings.fluffDist);
                const fy = Math.max(CLOUD_BASE + 60, CLOUD_BASE + height * 0.45 + el * height * 0.6 * out);
                fluffCentres.push(x + Math.cos(a) * hd * size * out, fy, z + Math.sin(a) * hd * size * out);
                fluffRadii.push(size * settings.fluffSize * (0.5 + 0.5 * r()));
                fluffClusters.push(...clusterOf);
            }
            for (let k = 0; k < lobes; k++) {
                const a = r() * Math.PI * 2, d = Math.sqrt(r());
                const up = r();
                // Lobes higher up sit nearer the middle: a dome on a flat base.
                const spread = size * d * (1 - 0.6 * up);
                const lr = size * (0.35 + 0.25 * r()) * (1 - 0.35 * up);
                const lx = x + Math.cos(a) * spread, lz = z + Math.sin(a) * spread;
                // Low lobes sink below the base, which then cuts them flat.
                const ly = CLOUD_BASE + lr * 0.35 + up * Math.max(0, height - lr * 1.2);
                centres.push(lx, ly, lz);
                radii.push(lr);
                clusters.push(...clusterOf);
                // Small puffs sitting on the lobe's upper half: a lumpy top.
                const puffs = 2 + Math.floor(r() * 3);
                // With lower detail, some puffs sit on the lobe's lower half.
                const lowPuffs = Math.round(settings.lowDetail * 3 * r());
                for (let p = 0; p < puffs + lowPuffs; p++) {
                    const pa = r() * Math.PI * 2, py = p < puffs ? 0.35 + 0.6 * r() : -0.45 + 0.7 * r();
                    const ph = Math.sqrt(1 - py * py);
                    const pr = lr * (0.3 + 0.2 * r());
                    centres.push(lx + Math.cos(pa) * ph * lr * 0.8, ly + py * lr * 0.8, lz + Math.sin(pa) * ph * lr * 0.8);
                    radii.push(pr);
                    clusters.push(...clusterOf);
                }
            }
        }
    }
    impostors.geometry.dispose();
    impostors.geometry = quadGeometry(centres, radii, clusters);
    fluffs.geometry.dispose();
    fluffs.geometry = quadGeometry(fluffCentres, fluffRadii, fluffClusters);
    impostorCount = radii.length;
    fluffCount = fluffRadii.length;
}

/** One camera-facing quad per ball: its centre, radius and cloud on all four corners. */
function quadGeometry(centres: number[], radii: number[], clusters: number[]): THREE.BufferGeometry {
    const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const n = radii.length;
    const pos = new Float32Array(n * 12), cor = new Float32Array(n * 8), rad = new Float32Array(n * 4);
    const index = new Uint32Array(n * 6);
    const clu = new Float32Array(n * 16);
    for (let i = 0; i < n; i++) {
        for (let k = 0; k < 4; k++) {
            pos.set(centres.slice(i * 3, i * 3 + 3), (i * 4 + k) * 3);
            cor.set(quad[k], (i * 4 + k) * 2);
            rad[i * 4 + k] = radii[i];
            clu.set(clusters.slice(i * 4, i * 4 + 4), (i * 4 + k) * 4);
        }
        index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('corner', new THREE.BufferAttribute(cor, 2));
    g.setAttribute('radius', new THREE.BufferAttribute(rad, 1));
    g.setAttribute('cluster', new THREE.BufferAttribute(clu, 4));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
}
let fluffCount = 0;
let impostorCount = 0;

// ---------------------------------------------------------------- panel

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bindings: Array<[keyof LabSettings, HTMLInputElement | HTMLSelectElement]> = [
    ['mode', $('mode')], ['cover', $('cover')], ['weather', $('weather')], ['wind', $('wind')], ['gloom', $('gloom')],
    ['shadows', $('shadows')], ['stipple', $('stipple')], ['scale', $('scale')], ['temporal', $('temporal')],
    ['sunEl', $('sunEl')], ['sunAz', $('sunAz')], ['edge', $('edge')], ['detailKm', $('detailKm')], ['detailAmp', $('detailAmp')], ['bump', $('bump')], ['soft', $('soft')], ['lowDetail', $('lowDetail')], ['fluffDensity', $('fluffDensity')], ['fluffSize', $('fluffSize')], ['fluffCount', $('fluffCount')], ['cloudSharp', $('cloudSharp')], ['fluffSharp', $('fluffSharp')],
    ['vRimSharp', $('vRimSharp')], ['cFluff', $('cFluff')], ['cloudBase', $('cloudBase')], ['cloudTop', $('cloudTop')], ['fluffDist', $('fluffDist')], ['upscale', $('upscale')],
];

function refreshPanel(): void {
    for (const [key, el] of bindings) {
        const v = settings[key];
        if (el instanceof HTMLInputElement && el.type === 'checkbox') {
            el.checked = v as boolean;
        } else {
            el.value = String(v);
        }
    }
    $('coverOut').textContent = `${Math.round(settings.cover * 100)} %`;
    $('heightOut').textContent = `${settings.cloudBase}–${settings.cloudTop} m`;
    const lo = (settings.cloudBase - 500) / 9500 * 100, hi = (settings.cloudTop - 500) / 9500 * 100;
    $('heightFill').style.left = `${lo}%`;
    $('heightFill').style.width = `${hi - lo}%`;
    $('sunElOut').textContent = `${settings.sunEl}°`;
    $('sunAzOut').textContent = `${settings.sunAz}°`;
    $('edgeOut').textContent = String(settings.edge);
    $('detailKmOut').textContent = `${settings.detailKm} km`;
    $('detailAmpOut').textContent = settings.detailAmp.toFixed(2);
    $('bumpOut').textContent = settings.bump.toFixed(1);
    $('softOut').textContent = settings.soft.toFixed(1);
    $('lowDetailOut').textContent = settings.lowDetail.toFixed(1);
    $('fluffDensityOut').textContent = settings.fluffDensity.toFixed(2);
    $('fluffSizeOut').textContent = settings.fluffSize.toFixed(2);
    $('fluffCountOut').textContent = String(settings.fluffCount);
    $('cloudSharpOut').textContent = settings.cloudSharp.toFixed(1);
    $('fluffSharpOut').textContent = settings.fluffSharp.toFixed(1);
    $('vRimSharpOut').textContent = settings.vRimSharp.toFixed(1);
    $('fluffDistOut').textContent = settings.fluffDist.toFixed(1);
    document.querySelectorAll<HTMLElement>('.only').forEach(e => {
        e.style.display = (e.dataset.mode ?? '').includes(settings.mode) ? 'block' : 'none';
    });
}

for (const [key, el] of bindings) {
    el.addEventListener('input', () => {
        const s = settings as unknown as Record<string, unknown>;
        if (el instanceof HTMLInputElement && el.type === 'checkbox') {
            s[key] = el.checked;
        } else if (key === 'mode' || key === 'upscale') {
            s[key] = el.value;
        } else {
            s[key] = Number(el.value);
        }
        if (key === 'cloudBase') settings.cloudBase = Math.min(settings.cloudBase, settings.cloudTop - 300);
        if (key === 'cloudTop') settings.cloudTop = Math.max(settings.cloudTop, settings.cloudBase + 300);
        historyValid = false;
        impostorKey = '';
        saveSettings();
        refreshPanel();
    });
}
document.querySelectorAll<HTMLButtonElement>('button[data-alt]').forEach(b => b.addEventListener('click', () => {
    camera.position.y = Number(b.dataset.alt);
    pitch = camera.position.y > CLOUD_TOP ? THREE.MathUtils.degToRad(-12) : THREE.MathUtils.degToRad(8);
    historyValid = false;
}));
refreshPanel();

// ---------------------------------------------------------------- controls

const keys = new Set<string>();
addEventListener('keydown', e => keys.add(e.code));
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
let dragging = false;
canvas.addEventListener('pointerdown', e => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', () => { dragging = false; });
canvas.addEventListener('pointermove', e => {
    if (dragging) {
        yaw -= e.movementX * 0.003;
        pitch = THREE.MathUtils.clamp(pitch - e.movementY * 0.003, -1.5, 1.5);
    }
});
canvas.addEventListener('wheel', e => {
    speed = THREE.MathUtils.clamp(speed * (e.deltaY < 0 ? 1.25 : 0.8), 20, 5000);
}, { passive: true });

// ---------------------------------------------------------------- GPU timing

const gl = renderer.getContext() as WebGL2RenderingContext;
const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
const pendingQueries: WebGLQuery[] = [];
let gpuMs = NaN;

function beginGpu(): WebGLQuery | null {
    if (!timerExt || pendingQueries.length > 4) {
        return null;
    }
    const q = gl.createQuery()!;
    gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    return q;
}

function endGpu(q: WebGLQuery | null): void {
    if (!timerExt) {
        return;
    }
    if (q) {
        gl.endQuery(timerExt.TIME_ELAPSED_EXT);
        pendingQueries.push(q);
    }
    while (pendingQueries.length && gl.getQueryParameter(pendingQueries[0], gl.QUERY_RESULT_AVAILABLE)) {
        const done = pendingQueries.shift()!;
        if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) {
            const ms = gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6;
            gpuMs = Number.isNaN(gpuMs) ? ms : gpuMs * 0.9 + ms * 0.1;
        }
        gl.deleteQuery(done);
    }
}

// ---------------------------------------------------------------- frame

const hud = $('hud');
let last = performance.now();
let fps = 0;
let frame = 0;
const start = performance.now();

function resize(): void {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w || canvas.height !== h) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        historyValid = false;
    }
    shared.uRes.value.set(w, h);
    const lw = Math.max(1, Math.ceil(w * settings.scale)), lh = Math.max(1, Math.ceil(h * settings.scale));
    if (marchTarget.width !== lw || marchTarget.height !== lh) {
        marchTarget.setSize(lw, lh);
        history.forEach(t => t.setSize(lw, lh));
        historyValid = false;
    }
}

const sunColour = new THREE.Color();
const grey = new THREE.Vector3(0.62, 0.64, 0.67);

function updateLighting(): void {
    const el = THREE.MathUtils.degToRad(settings.sunEl), az = THREE.MathUtils.degToRad(settings.sunAz);
    shared.uSunDir.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
    // Warmer and weaker towards the horizon.
    const warm = 1 - THREE.MathUtils.smoothstep(settings.sunEl, -2, 20);
    const day = THREE.MathUtils.smoothstep(settings.sunEl, -5, 8);
    sunColour.setRGB(1.0, 0.96 - 0.3 * warm, 0.9 - 0.55 * warm).multiplyScalar(day);
    shared.uSunCol.value.set(sunColour.r, sunColour.g, sunColour.b);

    // Below a heavy cover the day goes grey and dim; A is only this.
    const below = camera.position.y < CLOUD_BASE + 200;
    const gloom = settings.mode === 'A'
        ? settings.cover
        : settings.gloom ? THREE.MathUtils.smoothstep(settings.cover, 0.55, 1.0) : 0;
    const skyGloom = below ? gloom : gloom * 0.15;
    const zenith = new THREE.Vector3(0.22, 0.42, 0.78).lerp(grey.clone().multiplyScalar(0.92), skyGloom).multiplyScalar(0.25 + 0.75 * day);
    const horizon = new THREE.Vector3(0.70, 0.80, 0.92).lerp(new THREE.Vector3(0.95, 0.72, 0.55), warm * 0.6)
        .lerp(grey, skyGloom).multiplyScalar(0.25 + 0.75 * day);
    skyUniforms.uZenith.value.copy(zenith);
    skyUniforms.uHorizon.value.copy(horizon);
    skyUniforms.uGlare.value = 1 - skyGloom * (settings.mode === 'A' ? 0.97 : 0.6);
    shared.uHazeCol.value.copy(horizon);
    shared.uSkyAmb.value.copy(zenith.clone().lerp(horizon, 0.5)).multiplyScalar(1.1);
    shared.uVis.value = THREE.MathUtils.lerp(60000, 18000, below ? gloom : 0);
    groundUniforms.uGloom.value = below || settings.mode === 'A' ? gloom : 0;
}

function shellAlphaCpu(x: number, z: number): number {
    const q = x - shared.uDrift.value;
    const s = noise3(q / 5200, 7.7, z / 5200) * 0.6 + noise3(q / 1900, 2.3, z / 1900) * 0.28 + noise3(q / 600, 9.1, z / 600) * 0.12;
    const [cov] = weatherAt(q, z, settings.cover, settings.weather);
    const t = Math.min(1, Math.max(0, (s - (1 - cov - 0.03)) / 0.15));
    return t * t * (3 - 2 * t);
}

function render(now: number): void {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fps = fps * 0.95 + (dt > 0 ? 1 / dt : 0) * 0.05;
    frame++;

    // Camera
    const fast = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 5 : 1;
    const v = speed * fast * dt;
    camera.rotation.set(pitch, yaw, 0);
    const fwd = new THREE.Vector3(0, 0, -1).applyEuler(camera.rotation);
    const right = new THREE.Vector3(1, 0, 0).applyEuler(camera.rotation);
    if (keys.has('KeyW')) camera.position.addScaledVector(fwd, v);
    if (keys.has('KeyS')) camera.position.addScaledVector(fwd, -v);
    if (keys.has('KeyD')) camera.position.addScaledVector(right, v);
    if (keys.has('KeyA')) camera.position.addScaledVector(right, -v);
    if (keys.has('KeyR')) camera.position.y += v;
    if (keys.has('KeyF')) camera.position.y -= v;
    camera.position.y = Math.max(20, camera.position.y);
    camera.updateMatrixWorld();

    resize();
    updateLighting();
    shared.uCover.value = settings.cover;
    CLOUD_BASE = settings.cloudBase;
    CLOUD_TOP = settings.cloudTop;
    shared.uBase.value = CLOUD_BASE;
    shared.uTop.value = CLOUD_TOP;
    shell.position.y = CLOUD_BASE;
    shared.uWeatherOn.value = settings.weather ? 1 : 0;
    shared.uStipple.value = settings.stipple ? 1 : 0;
    shared.uEdge.value = settings.edge;
    shared.uDetailAmp.value = settings.detailAmp;
    compositeUniforms.uRimSharp.value = settings.vRimSharp;
    impostorUniforms.uBump.value = settings.bump;
    impostorUniforms.uSoft.value = settings.soft;
    impostorUniforms.uLowDetail.value = settings.lowDetail;
    shared.uDetailFar.value = settings.detailKm * 1000;
    shared.uDrift.value = settings.wind ? (now - start) / 1000 * WIND_MPS : 0;
    shared.uCamPos.value.copy(camera.position);
    shared.uInvViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    ground.position.set(Math.round(camera.position.x / 1000) * 1000, 0, Math.round(camera.position.z / 1000) * 1000);
    shell.position.x = ground.position.x;
    shell.position.z = ground.position.z;

    const mode = settings.mode;
    groundUniforms.uShadowMode.value = !settings.shadows ? 0 : mode === 'B' ? 1 : mode === 'C' || mode === 'D' ? 2 : 0;
    shell.visible = mode === 'B';
    composite.visible = mode === 'C';
    impostors.visible = mode === 'D';
    const fluffOn = mode === 'D' || (mode === 'C' && settings.cFluff);
    fluffs.visible = fluffOn && settings.fluffCount > 0;
    fluffUniforms.uMaskOn.value = mode === 'C' ? 1 : 0;
    fluffUniforms.uFluffDensity.value = settings.fluffDensity;
    fluffUniforms.uFluffSharp.value = settings.fluffSharp;
    impostorUniforms.uEdgeSharp.value = settings.cloudSharp;

    // B: flying through the shell
    let fog = 0;
    if (mode === 'B') {
        const dy = Math.abs(camera.position.y - CLOUD_BASE);
        if (dy < 150) {
            fog = shellAlphaCpu(camera.position.x, camera.position.z) * (1 - dy / 150);
        }
    }
    overlayUniforms.uColour.value.w = fog;
    overlay.visible = fog > 0.01;

    // D: re-lay the clouds when the settings change or the camera moves on
    if (fluffOn) {
        impostors.position.x = shared.uDrift.value;
        fluffs.position.x = shared.uDrift.value;
        const lx = camera.position.x - impostors.position.x, lz = camera.position.z;
        const key = `${settings.cover}|${settings.weather}|${settings.lowDetail}|${settings.fluffCount}|${settings.fluffSize}|${settings.fluffDist}|${settings.cloudBase}|${settings.cloudTop}|${Math.round(lx / 10000)}|${Math.round(lz / 10000)}`;
        if (key !== impostorKey) {
            impostorKey = key;
            scatterImpostors(lx, lz);
        }
    }

    const query = beginGpu();
    if (mode === 'C') {
        marchUniforms.uFrame.value = settings.temporal ? frame % 1024 : 0;
        renderer.setRenderTarget(marchTarget);
        renderer.render(marchScene, quadCamera);
        let clouds: THREE.Texture = marchTarget.texture;
        if (settings.temporal) {
            const write = history[historyIndex], read = history[1 - historyIndex];
            resolveUniforms.uCurrent.value = marchTarget.texture;
            resolveUniforms.uHistory.value = read.texture;
            resolveUniforms.uPrevViewProjDir.value.copy(prevViewProjDir);
            resolveUniforms.uHistoryValid.value = historyValid ? 1 : 0;
            renderer.setRenderTarget(write);
            renderer.render(resolveScene, quadCamera);
            clouds = write.texture;
            historyIndex = 1 - historyIndex;
            historyValid = true;
        }
        compositeUniforms.uClouds.value = clouds;
        fluffUniforms.uCloudMask.value = clouds;
        compositeUniforms.uLowSize.value.set(marchTarget.width, marchTarget.height);
        compositeUniforms.uTent.value = settings.scale < 1 && settings.upscale === 'tent' ? 1 : 0;
    }
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    endGpu(query);

    // Direction-only view of this frame, for next frame's reprojection.
    const rotation = new THREE.Matrix4().makeRotationFromQuaternion(camera.quaternion).invert();
    prevViewProjDir.multiplyMatrices(camera.projectionMatrix, rotation);

    hud.textContent = [
        `${fps.toFixed(0)} FPS   GPU ${Number.isNaN(gpuMs) ? 'n/a' : gpuMs.toFixed(2) + ' ms'}`,
        `alt ${camera.position.y.toFixed(0)} m   speed ${speed.toFixed(0)} m/s`,
        `${canvas.width}×${canvas.height}` + (mode === 'C' ? `   clouds ${marchTarget.width}×${marchTarget.height}` : '')
            + (mode === 'D' ? `   ${impostorCount} puffs, ${fluffCount} fluffs` : ''),
    ].join('\n');
    requestAnimationFrame(render);
}

requestAnimationFrame(render);

// Hooks for scripted checks.
(globalThis as unknown as Record<string, unknown>).__cloudLab = {
    settings,
    camera,
    gpuMs: () => gpuMs,
    set(patch: Partial<LabSettings>) {
        Object.assign(settings, patch);
        historyValid = false;
        impostorKey = '';
        saveSettings();
        refreshPanel();
    },
    look(x: number, y: number, z: number, yawDeg: number, pitchDeg: number) {
        camera.position.set(x, y, z);
        yaw = THREE.MathUtils.degToRad(yawDeg);
        pitch = THREE.MathUtils.degToRad(pitchDeg);
        historyValid = false;
    },
};
