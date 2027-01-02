import * as THREE from 'three';
import { SCENE_DEPTH_PARS_FRAGMENT, SCENE_DEPTH_SKY_CUT, SCENE_DEPTH_UNIFORMS } from '../../materials/shaders/sceneDepth';
import { EnuBasis, WGS84_A } from '../../../terrain/geodesy';
import { HAZE_PARS_FRAGMENT, HAZE_UNIFORMS } from '../../materials/shaders/haze';
import { Model, ModelLibBuilder } from '../models';
import { updateUniforms } from '../../utils';
import { CLOUD_DISTANCE, makeCloudBlur } from './cloudBlur';

/**
 * A heavy overcast: a volumetric cloud layer ray-marched over the finished
 * scene, the same way the atmosphere shell is (a full-screen quad in the
 * foreground-sky layer that reads the resolved scene depth).
 *
 * Per pixel the view ray is clipped to the slab between the layer's base and
 * top (taken flat for the range, with the earth's drop applied per sample) and
 * to whatever the scene drew there. Along it a procedural 3D noise, thresholded
 * by the coverage, gives the density; each sample is lit by a short march to
 * the sun (Beer-Lambert with a powder term) plus a sky ambient that is darker
 * at the base than at the top, which is what makes the deck's underside grey.
 * Ground under the deck is darkened by its shadow, one march to the sun from
 * the hit point.
 *
 * Output is premultiplied like the shell's: colour is the light the cloud
 * adds, alpha what the scene behind loses.
 *
 * Cost. The march runs into a target at a fraction of the view's resolution
 * (OVERCAST_SCALE, from the player's setting), drawn from the mesh's own
 * onBeforeRender as a nested render, and the mesh itself only upsamples that
 * onto the frame. The upsample weighs the four nearest low-resolution pixels
 * by how close their scene depth is to this pixel's, so a cloud does not bleed
 * over the edge of a ridge or an aircraft in front of it. The noise is a baked
 * tiling 3D texture rather than hashed per sample.
 */

/** Primary samples along the view ray inside the slab. */
const VIEW_STEPS = 28;
/** Samples towards the sun per primary sample. */
const LIGHT_STEPS = 3;
/** Weather map: cell size of the local-cover field and of the cloud-type field (m). */
const WEATHER_CELL_M = 14000;
const TYPE_CELL_M = 23000;
/** Planes (in noise cells) the two weather fields are read at, apart from each other. */
const WEATHER_PLANE = [3.7, 11.3] as const;
/** How far the local cover strays from the slider's value, scaled by the field's spread. */
const WEATHER_SPREAD = 1.6;
/** Lowest cloud top, as a share of the layer, where the type field says stratus. */
export const TYPE_MIN_TOP = 0.5;
/** Column darkening: cloud above a point up to this depth costs it no light... */
export const COLUMN_SHADE_FROM_M = 1200;
/** ...beyond it the light falls by e over this depth... */
export const COLUMN_SHADE_LENGTH_M = 5000;
/** ...down to this share at most. */
export const COLUMN_SHADE_FLOOR = 0.35;
/** Share of this frame's march in the temporal resolve; the rest is history. */
const TEMPORAL_BLEND = 0.15;
/** Clear-air steps: this share of the distance, within these bounds (m). */
const COARSE_STEP_SCALE = '0.04';
const COARSE_STEP_MIN_M = 200;
const COARSE_STEP_MAX_M = 2000;
/** In-cloud steps: this share of the distance, within these bounds (m). */
const FINE_STEP_SCALE = '0.008';
const FINE_STEP_MIN_M = 50;
const FINE_STEP_MAX_M = 400;
/** Loop cap for the view march, coarse and fine steps together; VIEW_STEPS caps the shaded ones. */
const MARCH_ITERATIONS = 128;
/** The finer shape octave fades to its mean between these view distances (m). */
const FAR_SHAPE_NEAR_M = 20000;
const FAR_SHAPE_FAR_M = 50000;
/** Height-dependent rise of the cover threshold: clouds narrow upward into domes. */
const DOME_LIFT = 0.35;
/** Brightness of a cloud surface facing away from the sun, and towards it. */
const SURFACE_DARK = 0.5;
const SURFACE_LIT = 1.25;
/** Sky fill left deep in dense cloud (1 none taken away). */
const AMBIENT_OCCLUSION = 0.5;
/** Direct sunlight on the cloud, below 1 so lit tops do not clip to white. */
const SUN_GAIN = 1.0;
/** Multiplies the optical depth towards the sun, for darker shaded sides. */
const SELF_SHADOW = 2.5;
/** Samples towards the sun from a terrain hit, for the deck's shadow. */
const SHADOW_STEPS = 4;
/** Sunlight left on the ground under the thickest cloud: the sky still lights it. */
const SHADOW_FLOOR = 0.3;
/** Beyond this distance a cloud sample's light comes from fewer, longer steps: a far cloud is a few pixels. */
const FAR_LIGHT_M = 20000;
/** No march past this distance (m); the far deck is faded into the haze colour. */
const MAX_DISTANCE_M = 160_000;
/** Cell (m) holding one impostor cloud at most; the globe's layer draws its clumps on the same cells. */
export const IMPOSTOR_CELL_M = 3000;

/** Noise lattice cells across the tiling texture, per axis. */
const NOISE_CELLS = 16;
/** Texels per cell: the smoothstep between lattice points is baked at this rate. */
const NOISE_TEXELS_PER_CELL = 4;
const NOISE_TEXELS = NOISE_CELLS * NOISE_TEXELS_PER_CELL;
/** Size of one noise cell (m) for the two shape octaves and the edge detail. */
const SHAPE_CELL_M = [5200, 1900] as const;
const DETAIL_CELL_M = 600;
/** The second, finer billow octave near the camera (m). */
const DETAIL_NEAR_CELL_M = 230;
/** Offsets (cells) that keep the octaves, which share one texture, apart. */
const OCTAVE_OFFSETS = [[0, 0, 0], [5.3, 1.7, 9.1], [2.9, 7.3, 3.1]] as const;

const VERTEX_PROGRAM = `
  precision highp float;
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Uniforms and the cloud field itself, shared by the march and the upsample
// (which draws the deck's shadow at full resolution).
const COMMON_PARS = `

  uniform mat3 uCamRot;
  uniform mat4 uProjInv;
  uniform vec4 uViewport;
  /** Camera position, scene axes, metres. Scene y is height above the ellipsoid at the origin. */
  uniform vec3 uCamPos;
  /** Where the noise's origin lies in the scene frame, so a re-base does not move the clouds. */
  // View distance (m) over which the scene's clouds hand over to the globe's
  // layer: that one fades in over the first half, these out over the second,
  // so there is no thin ring between them. Huge: no handover by distance.
  uniform vec2 uHandover;
  // The same for the shadow on the ground.
  uniform vec2 uShadowHandover;
  uniform vec3 uAnchor;
  // Scene to planet (ECEF) frame: the cloud field is tied to the planet, so
  // the clouds round the camera and those seen from orbit are one field.
  uniform vec3 uEcefOrigin;
  uniform mat3 uEcefRot;
  /** Wind drift of the noise, metres. */
  uniform vec3 uDrift;
  uniform vec3 uSun;
  uniform vec3 uSunColour;
  uniform vec3 uAmbientTop;
  uniform vec3 uAmbientBase;
  uniform vec3 uHazeColour;
  uniform float uBase;
  uniform float uTop;
  // Height above the ellipsoid of the scene's origin: scene y = 0 is not sea
  // level but wherever the frame was last based, near the aircraft.
  uniform float uOriginAlt;
  /** 0 = clear, 1 = solid. Heavy overcast is about 0.85 to 0.95. */
  uniform float uCoverage;
  /** Extinction per metre at full density. */
  uniform float uExtinction;
  /** The low-resolution target this is marched into, pixels. */
  uniform vec2 uLowSize;
  /** Frame counter, for the jitter's per-frame offset. */
  uniform float uFrame;
  uniform highp sampler3D uNoise;
  /** Cloud style: 0 A grey sky, 1 B stratus layer, 2 C volumetric, 3 D impostors. */
  uniform float uMode;
  /** How hard the density rises at a cloud's edge. */
  uniform float uEdge;
  /** How deep the billows carve the shape. */
  uniform float uDetailAmp;
  /** The billows fade out towards this distance (m). */
  uniform float uDetailFar;
  uniform float uWeatherOn;
  uniform float uShadowsOn;
  uniform float uGloom;
  uniform float uStipple;
  uniform float uNoiseDither;
  /** How hard the rim is cut, 0 soft to 1 hard. */
  uniform float uRimSharp;
  /** Upscale: 1 soft tent, 0 sharper bilinear. */
  uniform float uTent;
${SCENE_DEPTH_PARS_FRAGMENT}
${HAZE_PARS_FRAGMENT}

  const float A = ${WGS84_A.toFixed(1)};
  const float MAX_T = ${MAX_DISTANCE_M.toFixed(1)};
  const float PI = 3.14159265;

  // Smooth value noise, baked into a tiling 3D texture (see overcastNoise):
  // one filtered fetch where hashing the eight lattice corners cost eight.
  // \`c\` is in noise cells.
  float noise3(vec3 c) {
    return texture(uNoise, c * ${(1 / NOISE_CELLS).toFixed(6)} + ${(0.5 / NOISE_TEXELS).toFixed(6)}).r;
  }

  // Height above the ellipsoid of a scene point: the scene's y less the
  // earth's drop with distance from the origin.
  float heightOf(vec3 p) {
    return p.y + uOriginAlt + dot(p.xz, p.xz) * (0.5 / A);
  }

  // Large, cheap shape: two octaves. Used by the light march too.
  // How far the view march is, 0 near to 1 far: far out the finer shape
  // octave gives way to its mean, so distant clouds are the big shapes only
  // and stay whole, rather than breaking into specks smaller than a pixel.
  float gFar = 0.0;

  // How much of the fine billow octave the current sample gets: the view
  // march sets it by distance, as its steps there are too long to resolve
  // the billows and only fray the cloud into fragments.
  float gDetail = 1.0;

  // The weather map: a field far coarser than any cloud, read from the same
  // noise texture in two dimensions. x is the local cover, the slider's
  // value pushed up in some areas and down in others so clouds gather in
  // fields with clear gaps between; y is how high the clouds there reach, as
  // a share of the layer: flat stratus in some areas, towers in others.
  // A held weather value: the light march and the surface gradient sample
  // within a few hundred metres of one point, where the
  // weather map (cells of 14 km and more) does not change; they read it once
  // there instead of twice per lookup.
  bool gWeatherHold = false;
  vec2 gWeatherHeld = vec2(0.0);

  // Cloud standing above a point dims all its light: the sun and the sky
  // reach it only through that cloud. A thin cloud keeps its base light; a
  // tall tower goes dark underneath.
  float columnShade(float aboveM) {
    return clamp(exp(-max(aboveM - ${COLUMN_SHADE_FROM_M.toFixed(1)}, 0.0) / ${COLUMN_SHADE_LENGTH_M.toFixed(1)}), ${COLUMN_SHADE_FLOOR.toFixed(2)}, 1.0);
  }

  // The cloud field's point for a scene point: planet (ECEF) metres, moved
  // with the wind.
  vec3 fieldPoint(vec3 p) {
    return uEcefOrigin + uEcefRot * (p + uDrift);
  }

  // The weather map is two-dimensional, on the planet's surface: read on the
  // sphere under the point, whatever its height.
  vec2 weather(vec3 q) {
    if (gWeatherHold) return gWeatherHeld;
    if (uWeatherOn < 0.5) return vec2(uCoverage, 1.0);
    vec3 g = normalize(q) * A;
    float wc = noise3(g * ${(1 / WEATHER_CELL_M).toExponential(6)} + vec3(0.0, ${WEATHER_PLANE[0].toFixed(1)}, 0.0));
    float wt = noise3(g * ${(1 / TYPE_CELL_M).toExponential(6)} + vec3(0.0, ${WEATHER_PLANE[1].toFixed(1)}, 0.0));
    // Near full cover the gaps close: heavy overcast stays a deck.
    float spread = ${WEATHER_SPREAD.toFixed(2)} * (1.0 - 0.8 * smoothstep(0.75, 1.0, uCoverage));
    float cov = clamp(uCoverage + (wc - 0.5) * spread, 0.0, 1.0);
    float top = mix(${TYPE_MIN_TOP.toFixed(2)}, 1.0, smoothstep(0.3, 0.7, wt));
    return vec2(cov, top);
  }

  // How far inside the large cloud shape a point is (above 0: cloud), and
  // the profile that shapes it (flat base, soft top) as a 0..1 factor. hh is
  // the height within this area's clouds, which may stop well below the top.
  float shapeField(vec3 p, out float hh, out float profile) {
    hh = 0.0;
    profile = 0.0;
    float h = (heightOf(p) - uBase) / (uTop - uBase);
    if (h <= 0.0 || h >= 1.0) return 0.0;
    vec3 q = fieldPoint(p);
    vec2 w = weather(q);
    hh = h / w.y;
    if (hh >= 1.0) return 0.0;
    float fine = mix(noise3(q * (1.0 / ${SHAPE_CELL_M[1].toFixed(1)}) + vec3(${OCTAVE_OFFSETS[1].join(', ')})), 0.5, gFar);
    float s = noise3(q * (1.0 / ${SHAPE_CELL_M[0].toFixed(1)})) * 0.65 + fine * 0.35;
    // Narrower upwards (domes), a flat base, a soft top.
    float threshold = 1.0 - w.x + ${DOME_LIFT.toFixed(2)} * hh * hh;
    profile = smoothstep(0.0, 0.03, hh) * (1.0 - smoothstep(0.8, 1.0, hh));
    return s - threshold;
  }

  // Density: the large shape, and with detail the billows (gDetail fades
  // them out far away). The billows carve the shape itself, before the edge
  // is sharpened: the outline turns lumpy (cauliflower) instead of only
  // thinning at the rim. Without detail it is the shape only, which never
  // misses cloud the billows would add: the coarse march's probe.
  float density(vec3 p, bool detail) {
    float hh, profile;
    float f = shapeField(p, hh, profile);
    float amp = detail ? uDetailAmp * gDetail : 0.0;
    if (profile <= 0.0 || f <= -amp) return 0.0;
    if (amp > 0.0) {
      vec3 q = fieldPoint(p);
      // Puffy, not wavy: folded noise has round lumps and sharp creases.
      float b1 = 1.0 - abs(noise3(q * (1.0 / ${DETAIL_CELL_M.toFixed(1)}) + vec3(${OCTAVE_OFFSETS[2].join(', ')})) * 2.0 - 1.0);
      float nearW = clamp(gDetail * 2.0 - 1.0, 0.0, 1.0);
      float b2 = nearW > 0.0 ? 1.0 - abs(noise3(q * (1.0 / ${DETAIL_NEAR_CELL_M.toFixed(1)}) + vec3(8.1, 0.7, 4.4)) * 2.0 - 1.0) : 0.5;
      float billow = mix(b1, b1 * 0.65 + b2 * 0.35, nearW);
      f += (billow - 0.6) * amp * (0.6 + 0.8 * hh);
    }
    return clamp(f * uEdge, 0.0, 1.0) * profile;
  }

  // Holds the weather at p for the lookups that follow (see gWeatherHold).
  void holdWeather(vec3 p) {
    gWeatherHold = false;
    gWeatherHeld = weather(fieldPoint(p));
    gWeatherHold = true;
  }

  float henyeyGreenstein(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5));
  }

  // Where the height c + m t + k t^2 over a level reaches 0: the first or the
  // last crossing; -1 for none. Written not to cancel at a tiny k.
  float levelCrossing(float c, float m, float k, bool last) {
    float disc = m * m - 4.0 * k * c;
    if (disc <= 0.0) return -1.0;
    float sq = sqrt(disc);
    if (last) return m > 0.0 ? -2.0 * c / (m + sq) : (-m + sq) / (2.0 * k);
    return m < 0.0 ? 2.0 * c / (-m + sq) : -1.0;
  }

  // The layer's [enter, exit] along o + d t, t >= 0, with the earth's
  // curvature: over the march's reach it drops by two kilometres.
  vec2 slab(vec3 o, vec3 d) {
    float lo = uBase - 50.0;
    float hi = uTop + 50.0;
    float y = heightOf(o);
    float m = d.y + dot(o.xz, d.xz) / A;
    float k = max(dot(d.xz, d.xz) * 0.5 / A, 1e-12);
    if (y < lo) return vec2(levelCrossing(y - lo, m, k, true), levelCrossing(y - hi, m, k, true));
    float enter = y > hi ? levelCrossing(y - hi, m, k, false) : 0.0;
    if (enter < 0.0) return vec2(1.0, 0.0);
    float down = levelCrossing(y - lo, m, k, false);
    return vec2(enter, down > 0.0 ? down : levelCrossing(y - hi, m, k, true));
  }

  float sunOpticalDepth(vec3 p, float stepLen, int steps) {
    float od = 0.0;
    for (int j = 0; j < ${Math.max(LIGHT_STEPS, SHADOW_STEPS)}; j++) {
      if (j >= steps) break;
      p += uSun * stepLen;
      // Shape only: the billows' own light and shade comes from the surface
      // normal (surfaceShade), far cheaper than three noise fetches a step.
      od += density(p, false) * stepLen;
      stepLen *= 1.8;
    }
    return od;
  }

  // The view ray through a pixel at viewport uv (0..1).
  vec3 viewRay(vec2 uv, out vec3 viewDir) {
    vec4 nearPoint = uProjInv * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    viewDir = normalize(nearPoint.xyz / nearPoint.w);
    return uCamRot * viewDir;
  }

  // Sunlight let through by the deck to a ground point: 1 in the open, down
  // to SHADOW_FLOOR under a thick cloud (the sky still lights the ground).
  float deckShadow(vec3 hit) {
    if (uSun.y <= -0.05 || heightOf(hit) >= uTop) {
      return 1.0;
    }
    float toBase = max(0.0, (uBase - heightOf(hit)) / max(uSun.y, 0.05));
    float od = sunOpticalDepth(hit + uSun * toBase, (uTop - uBase) / ${SHADOW_STEPS.toFixed(1)} / max(uSun.y, 0.2) * 0.4, ${SHADOW_STEPS});
    return mix(${SHADOW_FLOOR.toFixed(2)}, 1.0, exp(-od * uExtinction));
  }
`;

const MARCH_FRAGMENT_PROGRAM = `
  precision highp float;
${COMMON_PARS}

  // Distance (km) of the cloud the pixel shows, 0 for none: for the blur.
  layout(location = 1) out highp vec4 cloudDistance;

  void main() {
    cloudDistance = vec4(0.0);
    // One pixel of the low-resolution target stands for a block of the view:
    // its ray and its depth are taken at that block's centre.
    vec2 uv = gl_FragCoord.xy / uLowSize;
    vec2 fullCoord = uViewport.xy + uv * uViewport.zw;
    vec3 viewDir;
    vec3 dir = viewRay(uv, viewDir);

    float sceneW = sceneDistance(fullCoord);
    bool terrain = sceneW < uSceneFar * float(${SCENE_DEPTH_SKY_CUT});
    float sceneT = terrain ? sceneW / max(1e-4, -viewDir.z) : 1e9;

    vec2 range = slab(uCamPos, dir);
    float tStart = range.x;
    float maxT = min(MAX_T, uHandover.y);
    float tEnd = min(min(range.y, sceneT), maxT);

    // A sky ray still under the deck's top where the march gives up reaches the
    // deck beyond it: that far deck is an unbroken grey, not the dome behind.
    // Not with a handover: the globe's layer is there then.
    bool farDeck = uHandover.y > MAX_T * 2.0 && !terrain && heightOf(uCamPos + dir * MAX_T) < uTop;
    float rest = farDeck ? smoothstep(0.4, 1.0, uCoverage) : 0.0;

    if (tEnd <= tStart && farDeck) {
      gl_FragColor = vec4(applyHaze(uHazeColour, dir * MAX_T, 0.0) * rest, rest);
      return;
    }
    if (tEnd <= tStart) {
      gl_FragColor = vec4(0.0);
      return;
    }

    // A per-pixel start offset against banding. White noise, not interleaved
    // gradient noise: that one's diagonal structure came through thin cloud
    // seen edge-on and the stipple turned it into stripes.
    vec3 jp = fract(vec3(gl_FragCoord.xyx) * vec3(0.1031, 0.1030, 0.0973));
    jp += dot(jp, jp.yzx + 33.33);
    // A fresh offset each frame (golden-ratio sequence), which the resolve
    // averages over frames into a clean result.
    float jitter = fract((jp.x + jp.y) * jp.z + uFrame * 0.618034);
    float cosTheta = dot(dir, uSun);
    float phase = mix(henyeyGreenstein(cosTheta, 0.6), henyeyGreenstein(cosTheta, -0.25), 0.3) * 4.0 * PI;
    phase = mix(1.0, phase, 0.6);

    float transmittance = 1.0;
    vec3 light = vec3(0.0);
    // Depth of the cloud this pixel shows, weighted by what each step adds:
    // the haze in front of it is taken to there.
    float tSum = 0.0;
    float wSum = 0.0;
    // Coarse steps through clear air, fine ones inside cloud. A fixed
    // schedule spread over a grazing ray's 90 km took kilometre steps at
    // cloud height and frayed far tops; here a coarse sample that meets
    // cloud steps back and walks it finely. The coarse test leaves out the
    // billow octave, which only ever removes cloud, so it misses none.
    float t = tStart + jitter * clamp(tStart * ${COARSE_STEP_SCALE}, ${COARSE_STEP_MIN_M.toFixed(1)}, ${COARSE_STEP_MAX_M.toFixed(1)});
    bool fine = false;
    // How far fine steps have walked: a back-step never returns behind it.
    // Without this, cloud the coarse test sees but the billows erode away
    // sent the march back and forth over the same stretch until its loop
    // ran out, costing the frame and drawing nothing.
    float tWalked = tStart;
    // Lambert shading of the surface the ray first meets, from the density
    // gradient there: gives each lump a sunlit and a shaded side, which the
    // scattering alone leaves too soft to read from above.
    float surfaceShade = -1.0;
    // Fine steps since the last cloud: past a few, back to coarse.
    int clear = 0;
    int shaded = 0;
    for (int i = 0; i < ${MARCH_ITERATIONS}; i++) {
      if (t >= tEnd || shaded >= ${VIEW_STEPS}) break;
      vec3 p = uCamPos + dir * t;
      gFar = smoothstep(${FAR_SHAPE_NEAR_M.toFixed(1)}, ${FAR_SHAPE_FAR_M.toFixed(1)}, t);
      if (!fine) {
        float dt = clamp(t * ${COARSE_STEP_SCALE}, ${COARSE_STEP_MIN_M.toFixed(1)}, ${COARSE_STEP_MAX_M.toFixed(1)});
        if (density(p, false) > 0.0) {
          fine = true;
          clear = 0;
          t = max(tWalked, t - dt);
        } else {
          t += dt;
        }
        continue;
      }
      float dt = min(clamp(t * ${FINE_STEP_SCALE}, ${FINE_STEP_MIN_M.toFixed(1)}, ${FINE_STEP_MAX_M.toFixed(1)}), tEnd - t);
      gDetail = 1.0 - smoothstep(uDetailFar * 0.4, uDetailFar, t);
      float d = density(p, true);
      t += dt;
      tWalked = t;
      if (d <= 0.0) {
        clear++;
        if (clear >= 4) {
          fine = false;
        }
        continue;
      }
      clear = 0;
      shaded++;
      holdWeather(p);
      if (surfaceShade < 0.0) {
        // The surface's facing from the full density nearby, so the lumps
        // shade themselves; the step shrinks with the lumps near the camera.
        float e = mix(400.0, 120.0, gDetail) * clamp(t / 8000.0, 0.5, 1.0);
        vec3 grad = vec3(
          density(p + vec3(e, 0.0, 0.0), true) - density(p - vec3(e, 0.0, 0.0), true),
          density(p + vec3(0.0, e, 0.0), true) - density(p - vec3(0.0, e, 0.0), true),
          density(p + vec3(0.0, 0.0, e), true) - density(p - vec3(0.0, 0.0, e), true));
        float gl = length(grad);
        // Inside a flat, even cloud there is no surface: no extra shading.
        vec3 n = gl > 1e-4 ? -grad / gl : -dir;
        surfaceShade = clamp(dot(n, uSun) * 0.5 + 0.5, 0.0, 1.0);
      }
      float h = clamp((heightOf(p) - uBase) / (uTop - uBase), 0.0, 1.0);
      // A short first step catches the lump next to the sample.
      // Far away fewer, longer light steps: the cloud is too small to show the difference.
      bool farLight = t > ${FAR_LIGHT_M.toFixed(1)};
      float sunOd = sunOpticalDepth(p, farLight ? 150.0 : 60.0, farLight ? 2 : ${LIGHT_STEPS}) * uExtinction;
      // How much of this area's cloud stands above the sample.
      float columnTop = weather(fieldPoint(p)).y * (uTop - uBase);
      float shadeAbove = columnShade(columnTop - (heightOf(p) - uBase));
      gWeatherHold = false;
      // Steeper than plain Beer: the side away from the sun goes properly dark.
      float beer = exp(-sunOd * ${SELF_SHADOW.toFixed(2)});
      float powder = 1.0 - exp(-sunOd * 2.0);
      // Skylight reaches the tops; the flat base sees only the dark ground.
      vec3 ambient = mix(uAmbientBase, uAmbientTop, smoothstep(0.0, 0.45, h));
      // Sky fill dims inside dense cloud too, so the valleys between lumps,
      // which the sun misses, read as shade rather than flat white.
      ambient *= mix(1.0, ${AMBIENT_OCCLUSION.toFixed(2)}, smoothstep(0.0, 0.8, d));
      // Kept under white: sun and sky together clipped the tops flat.
      vec3 radiance = (uSunColour * beer * mix(1.0, powder, 0.5) * phase * max(uSun.y + 0.1, 0.0) * ${SUN_GAIN.toFixed(2)} + ambient) * shadeAbove;
      float ext = d * uExtinction;
      float stepT = exp(-ext * dt);
      // Energy-conserving: what the step adds, given what it takes away.
      float w = transmittance * (1.0 - stepT);
      light += radiance * w;
      tSum += (t - dt * 0.5) * w;
      wSum += w;
      transmittance *= stepT;
      if (transmittance < 0.01) break;
    }

    // Past the march the deck goes on to the horizon: a grazing ray still in
    // the slab sees an unbroken grey there, not the dome behind it.
    if (farDeck) {
      float w = transmittance * rest;
      light += uHazeColour * w;
      tSum += MAX_T * w;
      wSum += w;
      transmittance *= 1.0 - rest;
    }
    if (surfaceShade >= 0.0) {
      light *= mix(${SURFACE_DARK.toFixed(2)}, ${SURFACE_LIT.toFixed(2)}, surfaceShade);
    }
    float alpha = 1.0 - transmittance;
    // The cloud seen through the same aerial perspective as the terrain, so a
    // far deck fades into the haze with the ground under it.
    if (wSum > 1e-4) {
      vec3 own = light / wSum;
      light = applyHaze(own, dir * (tSum / wSum), 0.0) * wSum;
      float keep = 1.0 - smoothstep(mix(uHandover.x, uHandover.y, 0.5), uHandover.y, tSum / wSum);
      light *= keep;
      alpha *= keep;
    }
    if (wSum > 0.05) cloudDistance.x = tSum / wSum * 0.001;
    gl_FragColor = vec4(light, alpha);
  }
`;

/** Written once per frame by the game; shared by reference with the material. */
export const OVERCAST_UNIFORMS = {
    uCamRot: { value: new THREE.Matrix3() },
    uProjInv: { value: new THREE.Matrix4() },
    uViewport: { value: new THREE.Vector4(0, 0, 1, 1) },
    uCamPos: { value: new THREE.Vector3() },
    uAnchor: { value: new THREE.Vector3() },
    uHandover: { value: new THREE.Vector2(1e9, 2e9) },
    uShadowHandover: { value: new THREE.Vector2(1e9, 2e9) },
    uEcefOrigin: { value: new THREE.Vector3() },
    uEcefRot: { value: new THREE.Matrix3() },
    uDrift: { value: new THREE.Vector3() },
    uSun: { value: new THREE.Vector3(0, 1, 0) },
    uSunColour: { value: new THREE.Vector3(1, 0.97, 0.9) },
    uAmbientTop: { value: new THREE.Vector3(0.75, 0.8, 0.88) },
    uAmbientBase: { value: new THREE.Vector3(0.32, 0.34, 0.37) },
    uHazeColour: { value: new THREE.Vector3(0.62, 0.65, 0.69) },
    uBase: { value: 2500 },
    uOriginAlt: { value: 0 },
    uTop: { value: 5000 },
    uCoverage: { value: 0.9 },
    uExtinction: { value: 0.012 },
    uLowSize: { value: new THREE.Vector2(1, 1) },
    uFrame: { value: 0 },
    uNoise: { value: null as THREE.Data3DTexture | null },
    uMode: { value: 2 },
    uEdge: { value: 10 },
    uDetailAmp: { value: 0.12 },
    uDetailFar: { value: 25000 },
    uWeatherOn: { value: 1 },
    uShadowsOn: { value: 1 },
    uGloom: { value: 1 },
    uStipple: { value: 1 },
    uNoiseDither: { value: 0 },
    uRimSharp: { value: 0.4 },
    uTent: { value: 0 },
};

/** Whether the march is averaged over frames. Written by the game from the player's setting. */
export const OVERCAST_TEMPORAL = { value: true };

/**
 * Fraction of the view's resolution the clouds are marched at, per axis: 1,
 * 0.5 or 0.25. Written by the game from the player's setting.
 */
export const OVERCAST_SCALE = { value: 0.5 };

/** Deterministic lattice value in [0, 1) for integer cell coordinates (mulberry-style mix). */
function latticeValue(x: number, y: number, z: number): number {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ 0x5bd1e995;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
}

let noiseData: Uint8Array | undefined;

/**
 * Smooth value noise on a {@link NOISE_CELLS}^3 lattice that wraps, baked at
 * {@link NOISE_TEXELS_PER_CELL} texels a cell with the smoothstep between
 * lattice points already applied; trilinear filtering of this is close to the
 * old per-sample hashed noise at a fraction of its cost.
 */
export function overcastNoiseData(): Uint8Array {
    if (noiseData) {
        return noiseData;
    }
    const n = NOISE_TEXELS;
    const data = new Uint8Array(n * n * n);
    const lattice = new Float32Array(NOISE_CELLS ** 3);
    const li = (x: number, y: number, z: number) =>
        ((z % NOISE_CELLS) * NOISE_CELLS + (y % NOISE_CELLS)) * NOISE_CELLS + (x % NOISE_CELLS);
    for (let z = 0; z < NOISE_CELLS; z++) {
        for (let y = 0; y < NOISE_CELLS; y++) {
            for (let x = 0; x < NOISE_CELLS; x++) {
                lattice[li(x, y, z)] = latticeValue(x, y, z);
            }
        }
    }
    const ease = (f: number) => f * f * (3 - 2 * f);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    for (let z = 0; z < n; z++) {
        const cz = Math.floor(z / NOISE_TEXELS_PER_CELL), fz = ease((z % NOISE_TEXELS_PER_CELL) / NOISE_TEXELS_PER_CELL);
        for (let y = 0; y < n; y++) {
            const cy = Math.floor(y / NOISE_TEXELS_PER_CELL), fy = ease((y % NOISE_TEXELS_PER_CELL) / NOISE_TEXELS_PER_CELL);
            for (let x = 0; x < n; x++) {
                const cx = Math.floor(x / NOISE_TEXELS_PER_CELL), fx = ease((x % NOISE_TEXELS_PER_CELL) / NOISE_TEXELS_PER_CELL);
                const v = (dx: number, dy: number, dz: number) => lattice[li(cx + dx, cy + dy, cz + dz)];
                const value = lerp(
                    lerp(lerp(v(0, 0, 0), v(1, 0, 0), fx), lerp(v(0, 1, 0), v(1, 1, 0), fx), fy),
                    lerp(lerp(v(0, 0, 1), v(1, 0, 1), fx), lerp(v(0, 1, 1), v(1, 1, 1), fx), fy), fz);
                data[(z * n + y) * n + x] = Math.round(value * 255);
            }
        }
    }
    noiseData = data;
    return data;
}

let noiseTexture: THREE.Data3DTexture | undefined;

function overcastNoiseTexture(): THREE.Data3DTexture {
    if (!noiseTexture) {
        const n = NOISE_TEXELS;
        noiseTexture = new THREE.Data3DTexture(overcastNoiseData(), n, n, n);
        noiseTexture.format = THREE.RedFormat;
        noiseTexture.type = THREE.UnsignedByteType;
        noiseTexture.minFilter = THREE.LinearFilter;
        noiseTexture.magFilter = THREE.LinearFilter;
        noiseTexture.wrapS = noiseTexture.wrapT = noiseTexture.wrapR = THREE.RepeatWrapping;
        noiseTexture.unpackAlignment = 1;
        noiseTexture.needsUpdate = true;
    }
    return noiseTexture;
}

/**
 * The shader's noise3 on the CPU: the same texels, filtered the same way
 * (trilinear between texel centres, wrapping). `c` is in noise cells.
 */
export function overcastNoise(cx: number, cy: number, cz: number): number {
    const data = overcastNoiseData();
    const n = NOISE_TEXELS;
    const tx = cx * NOISE_TEXELS_PER_CELL, ty = cy * NOISE_TEXELS_PER_CELL, tz = cz * NOISE_TEXELS_PER_CELL;
    const x0 = Math.floor(tx), y0 = Math.floor(ty), z0 = Math.floor(tz);
    const fx = tx - x0, fy = ty - y0, fz = tz - z0;
    const w = (i: number) => ((i % n) + n) % n;
    const at = (x: number, y: number, z: number) => data[(w(z) * n + w(y)) * n + w(x)] / 255;
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    return lerp(
        lerp(lerp(at(x0, y0, z0), at(x0 + 1, y0, z0), fx), lerp(at(x0, y0 + 1, z0), at(x0 + 1, y0 + 1, z0), fx), fy),
        lerp(lerp(at(x0, y0, z0 + 1), at(x0 + 1, y0, z0 + 1), fx), lerp(at(x0, y0 + 1, z0 + 1), at(x0 + 1, y0 + 1, z0 + 1), fx), fy),
        fz);
}

/** Samples of the CPU's march towards the sun. */
const SUN_MARCH_STEPS = 32;
/** Its reach (m): the slab is crossed long before this unless the sun is low. */
const SUN_MARCH_MAX_M = 60_000;

/**
 * How much direct sunlight reaches the camera through the deck, 0 to 1, from
 * the uniforms as they stand (the same density as the shader's, without the
 * detail octave). The sun's glare is drawn over the cloud pass, so it is
 * faded by this rather than covered.
 */
/**
 * The cloud layer as the globe draws it from high up (the atmosphere shell),
 * where the scene's clouds stop: the same planet-tied weather map and large
 * shape, read once at the layer's height, so the clouds seen from orbit are
 * the ones the camera flies through lower down.
 */
export const GLOBE_CLOUD_UNIFORMS = {
    /** Cover 0..1; 0 = no layer. */
    uGlobeCloud: { value: 0 },
    uCloudBase: { value: 2500 },
    uCloudTop: { value: 5000 },
    uCloudWeather: { value: 1 },
    /** The wind's drift, ECEF metres. */
    uCloudDrift: { value: new THREE.Vector3() },
    /** The volumetric clouds' noise texture: the same uniform object. */
    uCloudNoise: OVERCAST_UNIFORMS.uNoise,
    /** Layer opacity by altitude, for the styles that do not hand over by distance (A, B). */
    uCloudOn: { value: 0 },
    /** Whether the layer shades the ground. */
    uCloudShadow: { value: 1 },
    /** The scene clouds' own light and handover distances: the same uniform objects. */
    uCloudHandover: OVERCAST_UNIFORMS.uHandover,
    uCloudShadowHandover: OVERCAST_UNIFORMS.uShadowHandover,
    /** Whether the scene's clouds are impostors: they are in the depth buffer. */
    uCloudPuffs: { value: 0 },
    /** The camera in the impostor layout's frame (cloud space x, z). */
    uCloudCamCell: { value: new THREE.Vector2() },
    uCloudSun: OVERCAST_UNIFORMS.uSunColour,
    uCloudAmbientTop: OVERCAST_UNIFORMS.uAmbientTop,
    uCloudAmbientBase: OVERCAST_UNIFORMS.uAmbientBase,
};

export const GLOBE_CLOUD_PARS = `
  uniform float uGlobeCloud;
  uniform float uCloudBase;
  uniform float uCloudTop;
  uniform float uCloudWeather;
  uniform vec3 uCloudDrift;
  uniform highp sampler3D uCloudNoise;
  uniform float uCloudOn;
  uniform float uCloudShadow;
  uniform vec2 uCloudHandover;
  uniform vec2 uCloudShadowHandover;
  uniform float uCloudPuffs;
  uniform vec2 uCloudCamCell;
  uniform vec3 uCloudSun;
  uniform vec3 uCloudAmbientTop;
  uniform vec3 uCloudAmbientBase;

  float cloudNoise3(vec3 c) {
    return texture(uCloudNoise, c * ${(1 / NOISE_CELLS).toFixed(6)} + ${(0.5 / NOISE_TEXELS).toFixed(6)}).r;
  }

  // The weather map at planet point q (drifted ECEF): local cover, and the
  // clouds' height as a share of the layer. As the scene's weather().
  vec2 globeWeather(vec3 q) {
    if (uCloudWeather < 0.5) return vec2(uGlobeCloud, 1.0);
    vec3 g = normalize(q) * ${WGS84_A.toFixed(1)};
    float wc = cloudNoise3(g * ${(1 / WEATHER_CELL_M).toExponential(6)} + vec3(0.0, ${WEATHER_PLANE[0].toFixed(1)}, 0.0));
    float wt = cloudNoise3(g * ${(1 / TYPE_CELL_M).toExponential(6)} + vec3(0.0, ${WEATHER_PLANE[1].toFixed(1)}, 0.0));
    float spread = ${WEATHER_SPREAD.toFixed(2)} * (1.0 - 0.8 * smoothstep(0.75, 1.0, uGlobeCloud));
    return vec2(clamp(uGlobeCloud + (wc - 0.5) * spread, 0.0, 1.0),
      mix(${TYPE_MIN_TOP.toFixed(2)}, 1.0, smoothstep(0.3, 0.7, wt)));
  }

  // How much of each shape octave a pixel fw metres wide still resolves: past
  // that they fade to their mean, so clouds blur rather than shimmer.
  vec2 globeOctaves(float fw) {
    return vec2(1.0 - smoothstep(${(SHAPE_CELL_M[0] * 0.5).toFixed(1)}, ${(SHAPE_CELL_M[0] * 2).toFixed(1)}, fw),
      1.0 - smoothstep(${(SHAPE_CELL_M[1] * 0.5).toFixed(1)}, ${(SHAPE_CELL_M[1] * 2).toFixed(1)}, fw));
  }

  // How far inside a cloud a point is (above 0: cloud), at share hh of the
  // clouds' height there. As the scene's shapeField(), domes included.
  float globeField(vec3 q, float hh, float cov, vec2 oct) {
    float s0 = oct.x > 0.0 ? mix(0.5, cloudNoise3(q * (1.0 / ${SHAPE_CELL_M[0].toFixed(1)})), oct.x) : 0.5;
    float s1 = oct.y > 0.0 ? mix(0.5, cloudNoise3(q * (1.0 / ${SHAPE_CELL_M[1].toFixed(1)}) + vec3(${OCTAVE_OFFSETS[1].join(', ')})), oct.y) : 0.5;
    return s0 * 0.65 + s1 * 0.35 - (1.0 - cov) - ${DOME_LIFT.toFixed(2)} * hh * hh - 2.0 * max(0.0, hh - 0.9);
  }

  // Opacity for a field value. Once a pixel is wider than the clouds it holds
  // many: its opacity is then the weather map's cover, their share of it.
  float globeOpacity(float f, float cov, vec2 oct) {
    float far = 1.0 - oct.x;
    float soft = 0.025 + 0.25 * far;
    return mix(smoothstep(-soft, soft, f), smoothstep(0.05, 0.6, cov), far * far);
  }

  // Opacity straight over q, for the layer's shadow on the ground.
  float globeCloudAlpha(vec3 q, float fw) {
    q += uCloudDrift;
    vec2 w = globeWeather(q);
    vec2 oct = globeOctaves(fw);
    return globeOpacity(globeField(q, 0.2, w.x, oct), w.x, oct);
  }

  // The impostor layout's random numbers (rand() in overcastImpostorModelBuilder).
  uint clumpNext(inout uint s) {
    s = (s ^ (s >> 15)) * 0x2c1b3c6du + 0x6d2b79f5u;
    s ^= s >> 13;
    return (s * 0x297a2d39u) ^ (s >> 16);
  }

  // The way to cloud-space c (m) from the middle of the nearest impostor
  // cell's cloud, as the layout places them, one per cell.
  vec2 globeClumpAway(vec2 c) {
    ivec2 cell = ivec2(floor(c / ${IMPOSTOR_CELL_M.toFixed(1)} + 0.5));
    vec2 nearest = vec2(1e6);
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        ivec2 at = cell + ivec2(i, j);
        uint s = (uint(at.x) * 73856093u) ^ (uint(at.y) * 19349663u);
        float rx = float(clumpNext(s)) / 4294967296.0;
        float rz = float(clumpNext(s)) / 4294967296.0;
        vec2 away = c - (vec2(at) + vec2(rx, rz) - 0.5) * ${IMPOSTOR_CELL_M.toFixed(1)};
        if (dot(away, away) < dot(nearest, nearest)) nearest = away;
      }
    }
    return nearest;
  }

  float globeColumnShade(float aboveM) {
    return clamp(exp(-max(aboveM - ${COLUMN_SHADE_FROM_M.toFixed(1)}, 0.0) / ${COLUMN_SHADE_LENGTH_M.toFixed(1)}), ${COLUMN_SHADE_FLOOR.toFixed(2)}, 1.0);
  }

  // Unlit to sunlit side, as the scene's surface shading.
  float globeSurface(float facing) {
    return mix(${SURFACE_DARK.toFixed(2)}, ${SURFACE_LIT.toFixed(2)}, facing);
  }
`;

/** View distance (m) the scene's clouds reach, volumetric and impostors, before the globe's layer has them. */
const HANDOVER_FAR_M = 160_000;

/**
 * Where the scene's clouds hand over to the globe's layer for a camera
 * `altitudeM` up, as uHandover. The volumetric clouds' distance shrinks on
 * the climb, so they go from the far ones to the near. The impostors keep
 * theirs: next to a smooth cloud a puff only passes unnoticed where it is a
 * few pixels wide, and from high enough up that is all of them. The ground
 * shadows change hands at the shrinking distance in both. Returns whether any
 * scene cloud is still in reach (their tops are at `topM`).
 */
export function cloudHandover(altitudeM: number, topM: number, impostors: boolean, out: THREE.Vector2, shadow: THREE.Vector2): boolean {
    const near = HANDOVER_FAR_M + (20_000 - HANDOVER_FAR_M) * smoothJs(15_000, 35_000, altitudeM);
    const end = impostors ? HANDOVER_FAR_M : near;
    out.set(end * 0.8, end);
    shadow.set(near * 0.8, near);
    return altitudeM - topM < end;
}

/** Scene to ECEF, in doubles: the CPU's half of the shader's fieldPoint(). */
const ecefFrame = { x: 0, y: 0, z: 0, m: new Float64Array(9) };
const _field = new Float64Array(3);

/**
 * The scene's frame on the planet, each frame: the cloud field is tied to the
 * planet (ECEF), so it stays put as the scene origin moves and is one field
 * from the ground to orbit.
 */
export function setOvercastFrame(basis: EnuBasis): void {
    // Scene (x, y, z) is ENU (x, -z, y): east, up, south.
    const M = basis.enuToEcef;
    const m = ecefFrame.m;
    m.set([M[0], M[2], -M[1], M[3], M[5], -M[4], M[6], M[8], -M[7]]);
    ecefFrame.x = basis.origin.x;
    ecefFrame.y = basis.origin.y;
    ecefFrame.z = basis.origin.z;
    OVERCAST_UNIFORMS.uEcefOrigin.value.set(basis.origin.x, basis.origin.y, basis.origin.z);
    // Matrix3.set takes rows.
    OVERCAST_UNIFORMS.uEcefRot.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
}

/** ECEF of a scene point (no wind): the field point is this of the point plus the drift. */
export function ecefOfScene(x: number, y: number, z: number, out: Float64Array = new Float64Array(3)): Float64Array {
    const m = ecefFrame.m;
    out[0] = ecefFrame.x + m[0] * x + m[1] * y + m[2] * z;
    out[1] = ecefFrame.y + m[3] * x + m[4] * y + m[5] * z;
    out[2] = ecefFrame.z + m[6] * x + m[7] * y + m[8] * z;
    return out;
}

function smoothJs(e0: number, e1: number, x: number): number {
    const k = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return k * k * (3 - 2 * k);
}

/** The shader's weather() at a field point: [local cover, cloud-top share of the layer]. */
export function cloudWeather(q: Float64Array, cover: number): [number, number] {
    if (OVERCAST_UNIFORMS.uWeatherOn.value <= 0.5) {
        return [cover, 1];
    }
    const k = WGS84_A / Math.hypot(q[0], q[1], q[2]);
    const gx = q[0] * k, gy = q[1] * k, gz = q[2] * k;
    const wc = overcastNoise(gx / WEATHER_CELL_M, gy / WEATHER_CELL_M + WEATHER_PLANE[0], gz / WEATHER_CELL_M);
    const wt = overcastNoise(gx / TYPE_CELL_M, gy / TYPE_CELL_M + WEATHER_PLANE[1], gz / TYPE_CELL_M);
    const spread = WEATHER_SPREAD * (1 - 0.8 * smoothJs(0.75, 1, cover));
    return [Math.min(1, Math.max(0, cover + (wc - 0.5) * spread)),
        TYPE_MIN_TOP + (1 - TYPE_MIN_TOP) * smoothJs(0.3, 0.7, wt)];
}

/** The shader's two-octave cloud shape at a field point (near: the finer octave in full). */
export function cloudShape(q: Float64Array): number {
    const [a0, a1] = SHAPE_CELL_M;
    const o = OCTAVE_OFFSETS[1];
    return overcastNoise(q[0] / a0, q[1] / a0, q[2] / a0) * 0.65
        + overcastNoise(q[0] / a1 + o[0], q[1] / a1 + o[1], q[2] / a1 + o[2]) * 0.35;
}

export function overcastSunTransmittance(): number {
    const u = OVERCAST_UNIFORMS;
    const cov = u.uCoverage.value;
    if (cov <= 0) {
        return 1;
    }
    if (u.uMode.value === 0) {
        // A: a grey sky, as the composite greys it.
        return 1 - 0.92 * cov * cov * (3 - 2 * cov);
    }
    const c = u.uCamPos.value, s = u.uSun.value, dr = u.uDrift.value;
    const base = u.uBase.value, top = u.uTop.value;
    const originAlt = u.uOriginAlt.value;
    const heightOf = (x: number, y: number, z: number) => y + originAlt + (x * x + z * z) * (0.5 / WGS84_A);
    // Enter and leave the flat slab, as the shader does.
    const y0 = heightOf(c.x, c.y, c.z);
    let t0 = 0, t1 = SUN_MARCH_MAX_M;
    if (Math.abs(s.y) > 1e-5) {
        const ta = (base - 50 - y0) / s.y, tb = (top + 50 - y0) / s.y;
        t0 = Math.max(0, Math.min(ta, tb));
        t1 = Math.min(SUN_MARCH_MAX_M, Math.max(ta, tb));
    } else if (y0 < base || y0 > top) {
        return 1;
    }
    if (t1 <= t0) {
        return 1;
    }
    const smooth = (e0: number, e1: number, x: number) => {
        const k = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
        return k * k * (3 - 2 * k);
    };
    let od = 0;
    const dt = (t1 - t0) / SUN_MARCH_STEPS;
    for (let i = 0; i < SUN_MARCH_STEPS; i++) {
        const t = t0 + (i + 0.5) * dt;
        const px = c.x + s.x * t, py = c.y + s.y * t, pz = c.z + s.z * t;
        const h = (heightOf(px, py, pz) - base) / (top - base);
        if (h <= 0 || h >= 1) continue;
        // The weather map and shape field, as the shader's shapeField().
        const q = ecefOfScene(px + dr.x, py + dr.y, pz + dr.z, _field);
        const [cover, typeTop] = cloudWeather(q, cov);
        const hc = h / typeTop;
        if (hc >= 1) continue;
        const sh = cloudShape(q);
        const profile = smooth(0, 0.03, hc) * (1 - smooth(0.8, 1, hc));
        const d = Math.min(1, Math.max(0, (sh - (1 - cover + DOME_LIFT * hc * hc)) * u.uEdge.value)) * profile;
        od += d * dt;
    }
    let tr = Math.exp(-od * u.uExtinction.value);
    // Past the march's reach a low sun is still behind the far deck, as the shader fills it.
    if (heightOf(c.x + s.x * SUN_MARCH_MAX_M, c.y + s.y * SUN_MARCH_MAX_M, c.z + s.z * SUN_MARCH_MAX_M) < top) {
        tr *= 1 - smooth(0.4, 1, cov);
    }
    return tr;
}

const UPSAMPLE_FRAGMENT_PROGRAM = `
  precision highp float;
  uniform sampler2D uClouds;
${COMMON_PARS}

  // Scene distance at the centre of the block a low-resolution pixel stands for.
  float lowDepth(vec2 texel) {
    return sceneDistance(uViewport.xy + (texel + 0.5) / uLowSize * uViewport.zw);
  }

  float bayer4() {
    if (uNoiseDither > 0.5) {
      // Random noise instead of the ordered pattern: a fixed white-noise
      // threshold per screen pixel, so edges grain without a grid.
      vec3 q = fract(vec3(gl_FragCoord.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }
    ivec2 b = ivec2(mod(gl_FragCoord.xy, 4.0));
    int index = b.x + b.y * 4;
    float threshold = 0.0;
    ${[0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
        .map((v, i) => `if (index == ${i}) threshold = ${((v + 0.5) / 16).toFixed(5)};`).join('\n    ')}
    return threshold;
  }

  // B: the stratus layer's 2D cover at a point of the cloud base.
  float shellShape(vec3 q) {
    vec3 g = normalize(q) * A;
    return noise3(g / 5200.0 + vec3(0.0, 7.7, 0.0)) * 0.6
      + noise3(g / 1900.0 + vec3(0.0, 2.3, 0.0)) * 0.28
      + noise3(g / 600.0 + vec3(0.0, 9.1, 0.0)) * 0.12;
  }
  float shellAlpha(vec3 q, out float s, out float cov) {
    cov = weather(q).x;
    s = shellShape(q);
    return smoothstep(1.0 - cov - 0.03, 1.0 - cov + 0.12, s);
  }

  // C: the march, upsampled. A 4x4-texel tent (or a 2x2 bilinear, sharper)
  // over the low-resolution clouds, each tap weighted by how close its depth
  // is to this pixel's, so clouds stop at ridges and aircraft.
  vec4 marched(float here) {
    vec2 pos = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw * uLowSize - 0.5;
    vec2 base = floor(pos);
    float radius = uTent > 0.5 ? 2.0 : 1.0;
    // Empty footprint, nothing to filter: each bilinear fetch below is the
    // mean of a 2x2 block of texels, so four times it bounds every alpha in
    // the block. Below the rim's lower edge rimmed() draws nothing, so a
    // footprint with no texel that high comes out exactly empty; most sky and
    // clear ground skips the depth-weighted taps.
    float lo = mix(0.06, 0.275, uRimSharp);
    float blockMax;
    if (radius < 1.5) {
      blockMax = texture2D(uClouds, (base + 1.0) / uLowSize).a;
    } else {
      blockMax = max(
        max(texture2D(uClouds, base / uLowSize).a, texture2D(uClouds, (base + vec2(2.0, 0.0)) / uLowSize).a),
        max(texture2D(uClouds, (base + vec2(0.0, 2.0)) / uLowSize).a, texture2D(uClouds, (base + 2.0) / uLowSize).a));
    }
    if (blockMax * 4.0 < lo) return vec4(0.0);
    vec4 sum = vec4(0.0);
    float total = 0.0;
    vec4 nearest = vec4(0.0);
    float nearestDiff = 1e30;
    for (int j = -1; j < 3; j++) {
      for (int i = -1; i < 3; i++) {
        vec2 o = base + vec2(float(i), float(j));
        vec2 d = abs(o - pos);
        float tent = max(0.0, radius - d.x) * max(0.0, radius - d.y);
        if (tent <= 0.0) continue;
        vec2 texel = clamp(o, vec2(0.0), uLowSize - 1.0);
        vec4 c = texture2D(uClouds, (texel + 0.5) / uLowSize);
        float diff = abs(lowDepth(texel) - here) / max(here, 1.0);
        float w = tent / (diff * 50.0 + 1e-3);
        sum += c * w;
        total += w;
        if (diff < nearestDiff) {
          nearestDiff = diff;
          nearest = c;
        }
      }
    }
    return nearestDiff > 0.05 ? nearest : sum / max(total, 1e-6);
  }

  // The cover's rim: rim sharpness narrows the band the alpha fades over,
  // down to a hard cut; with the dither on, that band is the dithered rim.
  // Returns the colour to draw, premultiplied, or alpha 0 for none.
  vec4 rimmed(vec4 c) {
    float lo = mix(0.06, 0.275, uRimSharp), hi = mix(0.5, 0.285, uRimSharp);
    float a = smoothstep(lo, hi, c.a);
    vec3 own = min(c.rgb / max(c.a, 1e-3), vec3(1.2));
    // One return, no branch out: D3D's compiler (ANGLE) otherwise warns the
    // result may be uninitialised.
    float stippled = a > bayer4() ? 1.0 : 0.0;
    float alpha = uStipple > 0.5 ? stippled : a;
    return vec4(own * alpha, alpha);
  }

  void main() {
    float here = sceneDistance(gl_FragCoord.xy);
    bool terrain = here < uSceneFar * float(${SCENE_DEPTH_SKY_CUT});
    vec3 viewDir;
    vec3 dir = viewRay((gl_FragCoord.xy - uViewport.xy) / uViewport.zw, viewDir);
    float sceneT = terrain ? here / max(1e-4, -viewDir.z) : 1e9;
    float camH = heightOf(uCamPos);

    vec4 cloud = vec4(0.0);
    if (uMode < 0.5) {
      // A: no bodies, a grey sky. The cover greys the sky out.
      if (!terrain) {
        float a = smoothstep(0.0, 1.0, uCoverage) * 0.92;
        // A dull, neutral grey: the haze colour is the sky's blue.
        vec3 grey = vec3(dot(uHazeColour, vec3(0.3, 0.55, 0.15))) * 1.15;
        cloud = vec4(grey * a, a);
      }
    } else if (uMode < 1.5) {
      // B: one textured layer at the cloud base.
      float tp = abs(dir.y) > 1e-4 ? (uBase - camH) / dir.y : -1.0;
      if (tp > 0.0 && tp < min(sceneT, MAX_T)) {
        vec3 hit = uCamPos + dir * tp;
        vec3 q = fieldPoint(hit);
        float s, cov;
        float a = shellAlpha(q, s, cov);
        if (a > 0.0) {
          vec3 col;
          if (camH > uBase) {
            // From above: sunlit, its lumps shaded by the shape's slope.
            float e = 150.0;
            float sx = shellShape(q + vec3(e, 0.0, 0.0)) - shellShape(q - vec3(e, 0.0, 0.0));
            float sz = shellShape(q + vec3(0.0, 0.0, e)) - shellShape(q - vec3(0.0, 0.0, e));
            vec3 n = normalize(vec3(-sx * 14.0, 1.0, -sz * 14.0));
            float lambert = clamp(dot(n, uSun) * 0.6 + 0.4, 0.0, 1.0);
            col = uSunColour * lambert * 0.75 + uAmbientTop * 0.8;
          } else {
            // From below: grey, darker where the layer is thick.
            float thick = smoothstep(0.0, 0.25, s - (1.0 - cov));
            col = mix(uAmbientTop * 1.5, uAmbientBase, thick);
          }
          col = applyHaze(col, dir * tp, 0.0);
          cloud = vec4(col * a, a);
        }
      }
      // Inside the layer: fog.
      float inside = 1.0 - smoothstep(60.0, 220.0, abs(camH - uBase));
      if (inside > 0.0) {
        float f = inside * smoothstep(0.1, 0.8, uCoverage) * 0.9;
        cloud = cloud * (1.0 - f) + vec4(uAmbientTop * 1.4 * f, f);
      }
    } else if (uMode < 2.5) {
      cloud = marched(here);
    }

    if (uMode > 0.5 && cloud.a > 0.0) {
      cloud = rimmed(cloud);
    }
    if (cloud.a >= 0.999) {
      gl_FragColor = cloud;
      return;
    }

    // Ground: the cover's shadow and gloom, smooth and at full resolution.
    // The pixel is ground seen through haze, G T + I; darkened by s it is
    // G T s + I. With the inscatter I known, that is the pixel times s plus
    // I (1 - s): only the ground darkens, the haze in front stays lit.
    float s = 1.0;
    if (terrain) {
      vec3 hit = uCamPos + dir * sceneT;
      // Only ground under the deck takes the shadow: the impostor clouds write
      // depth too, and shading them by the deck above greyed the clouds.
      // Their flat undersides lie right at uBase, where the depth's rounding
      // chose pixel by pixel: dark patches with ragged edges. So the shadow
      // starts a little lower, more so far off where depth is coarser.
      float ground = smoothstep(0.0, 20.0, uBase - heightOf(hit) - 5.0 - sceneT * 0.0005);
      if (uShadowsOn > 0.5 && uMode > 0.5 && ground > 0.0) {
        if (uMode < 1.5) {
          if (uSun.y > 0.03) {
            vec3 p = hit + uSun * ((uBase - heightOf(hit)) / uSun.y);
            float sh, cov;
            s = 1.0 - shellAlpha(fieldPoint(p), sh, cov) * (1.0 - ${SHADOW_FLOOR.toFixed(2)});
          }
        } else {
          // Past the handover the globe's layer shades the ground, and has
          // drawn its clouds over it already: no shadow on those.
          float there = smoothstep(uShadowHandover.x, mix(uShadowHandover.x, uShadowHandover.y, 0.5), sceneT);
          s = there < 1.0 ? mix(deckShadow(hit), 1.0, there) : 1.0;
        }
      }
      if (uGloom > 0.5) {
        s *= 1.0 - 0.45 * smoothstep(0.2, 1.0, uCoverage);
      }
      s = mix(1.0, s, ground);
    }
    if (s >= 0.999) {
      if (cloud.a <= 0.0) discard;
      gl_FragColor = cloud;
      return;
    }
    vec3 inscatter = applyHaze(vec3(0.0), dir * sceneT, 0.0);
    vec4 shade = vec4(inscatter * (1.0 - s), 1.0 - s);
    // Cloud over darkened ground: one premultiplied over the other.
    gl_FragColor = cloud + shade * (1.0 - cloud.a);
  }
`;

const _rotation = new THREE.Matrix4();
const _prevClear = new THREE.Color();
let marchMesh: THREE.Mesh | undefined;
const marchCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
let marchCount = 0;

/** Dev aid (globalThis.__overcast): whether the march runs, and into what. */
let lastRenderer: THREE.WebGLRenderer | undefined;
let lastUpsample: THREE.ShaderMaterial | undefined;
export function overcastDebug(): Record<string, unknown> {
    const out: Record<string, unknown> = { marches: marchCount, targets: [...lowTargets.keys()], scale: OVERCAST_SCALE.value };
    const target = [...lowTargets.values()][0];
    if (lastRenderer && target) {
        const buf = new Uint8Array(4 * 3);
        const rows = [0.2, 0.5, 0.8].map(f => {
            lastRenderer!.readRenderTargetPixels(target, Math.floor(target.width / 2), Math.floor(target.height * f), 1, 1, buf);
            return [...buf.slice(0, 4)];
        });
        out.pixels = rows;
    }
    if (lastRenderer) {
        const programs = (lastRenderer.info.programs ?? []) as unknown as Array<{ name: string; diagnostics?: { runnable: boolean; fragmentShader: { log: string }; vertexShader: { log: string }; programLog: string } }>;
        out.failed = programs.filter(p => p.diagnostics && !p.diagnostics.runnable)
            .map(p => ({ name: p.name, frag: p.diagnostics!.fragmentShader.log.slice(0, 600), vert: p.diagnostics!.vertexShader.log.slice(0, 300), prog: p.diagnostics!.programLog.slice(0, 300) }));
    }
    if (lastUpsample) {
        const u = lastUpsample.uniforms;
        out.upsample = { low: u.uLowSize.value.toArray(), vp: u.uViewport.value.toArray(), tex: !!u.uClouds.value };
    }
    return out;
}

/** One low-resolution target per size: the main view, its fovea and the MFD are drawn at sizes of their own. */
const lowTargets = new Map<string, THREE.WebGLRenderTarget>();

/**
 * The temporal resolve: this frame's march blended into the history of the
 * frames before, reprojected by the camera's turn. The history is clamped to
 * the range of this frame's neighbourhood, so what changed (a ridge passing,
 * a fast turn) shows at once instead of smearing.
 */
const RESOLVE_FRAGMENT_PROGRAM = `
  precision highp float;
  uniform sampler2D uCurrent;
  uniform sampler2D uHistory;
  uniform vec2 uLowSize;
  uniform mat3 uCamRot;
  uniform mat4 uProjInv;
  uniform mat3 uPrevRotInv;
  uniform mat4 uPrevProj;
  uniform float uHistoryValid;

  void main() {
    vec2 uv = gl_FragCoord.xy / uLowSize;
    vec2 texel = 1.0 / uLowSize;
    vec4 cur = texture2D(uCurrent, uv);
    vec4 lo = cur;
    vec4 hi = cur;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec4 n = texture2D(uCurrent, uv + vec2(float(i), float(j)) * texel);
        lo = min(lo, n);
        hi = max(hi, n);
      }
    }
    // Nothing here or around: the history clamps to empty, so does the blend.
    if (hi == vec4(0.0)) {
      gl_FragColor = vec4(0.0);
      return;
    }
    // Where this pixel's view direction pointed last frame. Clouds are far
    // next to the camera's own travel in a frame: the direction alone will do.
    vec4 nearPoint = uProjInv * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec3 dir = uCamRot * normalize(nearPoint.xyz / nearPoint.w);
    vec4 clip = uPrevProj * vec4(uPrevRotInv * dir, 0.0);
    vec2 prevUv = clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5;
    bool inside = clip.w > 0.0 && all(greaterThanEqual(prevUv, vec2(0.0))) && all(lessThanEqual(prevUv, vec2(1.0)));
    if (uHistoryValid < 0.5 || !inside) {
      gl_FragColor = cur;
      return;
    }
    vec4 hist = clamp(texture2D(uHistory, prevUv), lo, hi);
    gl_FragColor = mix(hist, cur, ${TEMPORAL_BLEND.toFixed(3)});
  }
`;

const RESOLVE_UNIFORMS = {
    uCurrent: { value: null as THREE.Texture | null },
    uHistory: { value: null as THREE.Texture | null },
    uPrevRotInv: { value: new THREE.Matrix3() },
    uPrevProj: { value: new THREE.Matrix4() },
    uHistoryValid: { value: 0 },
};
let resolveMesh: THREE.Mesh | undefined;

/** Two history targets per low size, written in turn; half float so a small blend share still moves the value. */
interface History { targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]; next: number; valid: boolean;
    prevRot: THREE.Matrix3; prevProj: THREE.Matrix4 }
const histories = new Map<string, History>();

function historyFor(width: number, height: number): History {
    const key = `${width}x${height}`;
    let h = histories.get(key);
    if (!h) {
        if (histories.size >= 6) {
            for (const old of histories.values()) old.targets.forEach(t => t.dispose());
            histories.clear();
        }
        const make = () => new THREE.WebGLRenderTarget(width, height, {
            type: THREE.HalfFloatType,
            format: THREE.RGBAFormat,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: false,
            generateMipmaps: false,
        });
        h = { targets: [make(), make()], next: 0, valid: false, prevRot: new THREE.Matrix3(), prevProj: new THREE.Matrix4() };
        histories.set(key, h);
    }
    return h;
}

function lowTargetFor(width: number, height: number): THREE.WebGLRenderTarget {
    const key = `${width}x${height}`;
    let target = lowTargets.get(key);
    if (!target) {
        // A few sizes at most; a resize leaves the old ones behind, so start over.
        if (lowTargets.size >= 6) {
            for (const t of lowTargets.values()) t.dispose();
            lowTargets.clear();
        }
        target = new THREE.WebGLRenderTarget(width, height, {
            // 8 bits: premultiplied cloud light stays under 1.
            type: THREE.UnsignedByteType,
            format: THREE.RGBAFormat,
            // Linear for the upsample's empty-block test; every other read
            // is at a texel centre, where linear returns the texel itself.
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: false,
            generateMipmaps: false,
            // The colour, and the clouds' distances for the blur.
            count: 2,
        });
        const distance = target.textures[1];
        distance.type = THREE.HalfFloatType;
        distance.format = THREE.RedFormat;
        distance.minFilter = distance.magFilter = THREE.NearestFilter;
        lowTargets.set(key, target);
    }
    return target;
}

/**
 * Before the upsample draws: take this draw's camera and viewport, then march
 * the clouds into a low-resolution target of that viewport's shape (a nested
 * render, which three.js supports from inside onBeforeRender) and hand the
 * upsample its texture.
 */
function marchOvercast(this: THREE.Object3D, renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
    geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group): void {
    updateUniforms.call(this as THREE.Mesh, renderer, scene, camera, geometry, material, group);
    const u = OVERCAST_UNIFORMS;
    u.uCamRot.value.setFromMatrix4(_rotation.extractRotation(camera.matrixWorld));
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    renderer.getCurrentViewport(u.uViewport.value);
    const scale = OVERCAST_SCALE.value;
    const width = Math.max(1, Math.round(u.uViewport.value.z * scale));
    const height = Math.max(1, Math.round(u.uViewport.value.w * scale));
    u.uLowSize.value.set(width, height);

    // Only the volumetric style marches; the others draw in the composite alone.
    if (marchMesh && u.uMode.value === 2) {
        marchCount++;
        lastRenderer = renderer;
        lastUpsample = material as THREE.ShaderMaterial;
        const target = lowTargetFor(width, height);
        const previous = renderer.getRenderTarget();
        const face = renderer.getActiveCubeFace();
        const mip = renderer.getActiveMipmapLevel();
        const autoClear = renderer.autoClear;
        renderer.getClearColor(_prevClear);
        const clearAlpha = renderer.getClearAlpha();
        renderer.autoClear = false;
        u.uFrame.value = (u.uFrame.value + 1) % 4096;
        renderer.setRenderTarget(target);
        renderer.render(marchMesh, marchCamera);
        CLOUD_DISTANCE.value = target.textures[1];
        let result: THREE.Texture = target.texture;
        if (resolveMesh && OVERCAST_TEMPORAL.value) {
            const history = historyFor(width, height);
            const write = history.targets[history.next];
            const read = history.targets[1 - history.next];
            const r = RESOLVE_UNIFORMS;
            r.uCurrent.value = target.texture;
            r.uHistory.value = read.texture;
            r.uHistoryValid.value = history.valid ? 1 : 0;
            r.uPrevRotInv.value.copy(history.prevRot).transpose();
            r.uPrevProj.value.copy(history.prevProj);
            renderer.setRenderTarget(write);
            renderer.render(resolveMesh, marchCamera);
            history.next = 1 - history.next;
            history.valid = true;
            history.prevRot.copy(u.uCamRot.value);
            history.prevProj.copy(camera.projectionMatrix);
            result = write.texture;
        }
        renderer.setRenderTarget(previous, face, mip);
        renderer.autoClear = autoClear;
        renderer.setClearColor(_prevClear, clearAlpha);
        (material as THREE.ShaderMaterial).uniforms.uClouds.value = result;
    }
    (material as THREE.ShaderMaterial).uniformsNeedUpdate = true;
}
// Survives ModelManager's per-entity clone (see cloneObj).
(marchOvercast as { keepOnClone?: boolean }).keepOnClone = true;

/** Meshes drawn along with the overcast, right before and right after it. */
export interface OvercastCompany {
    behind(): THREE.Mesh[];
    front(): THREE.Mesh[];
}

export class OvercastModelLibBuilder implements ModelLibBuilder {

    constructor(public type: string, private readonly company?: OvercastCompany) { }

    build(_materials: unknown): Model {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(
            new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);

        OVERCAST_UNIFORMS.uNoise.value = overcastNoiseTexture();
        // The march: every pixel of the low target written, no blending.
        marchMesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
            vertexShader: VERTEX_PROGRAM,
            fragmentShader: MARCH_FRAGMENT_PROGRAM,
            uniforms: { ...OVERCAST_UNIFORMS, ...SCENE_DEPTH_UNIFORMS, ...HAZE_UNIFORMS },
            depthTest: false,
            depthWrite: false,
            blending: THREE.NoBlending,
            side: THREE.DoubleSide,
        }));
        marchMesh.frustumCulled = false;

        resolveMesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
            vertexShader: VERTEX_PROGRAM,
            fragmentShader: RESOLVE_FRAGMENT_PROGRAM,
            uniforms: {
                ...RESOLVE_UNIFORMS,
                uLowSize: OVERCAST_UNIFORMS.uLowSize,
                uCamRot: OVERCAST_UNIFORMS.uCamRot,
                uProjInv: OVERCAST_UNIFORMS.uProjInv,
            },
            depthTest: false,
            depthWrite: false,
            blending: THREE.NoBlending,
            side: THREE.DoubleSide,
        }));
        resolveMesh.frustumCulled = false;

        // The upsample, composited premultiplied like the shell.
        const material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_PROGRAM,
            fragmentShader: UPSAMPLE_FRAGMENT_PROGRAM,
            uniforms: {
                uClouds: { value: null as THREE.Texture | null },
                ...OVERCAST_UNIFORMS,
                ...SCENE_DEPTH_UNIFORMS,
                ...HAZE_UNIFORMS,
            },
            depthTest: false,
            depthWrite: false,
            transparent: true,
            blending: THREE.CustomBlending,
            blendEquation: THREE.AddEquation,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            side: THREE.DoubleSide,
            userData: {},
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'overcast';
        mesh.frustumCulled = false;
        mesh.onBeforeRender = marchOvercast;
        // Over the shell: the deck hides what lies behind it.
        mesh.renderOrder = 10;
        return {
            lod: [{ flats: [], volumes: [...this.company?.behind() ?? [], mesh, ...this.company?.front() ?? []] }],
            animations: [],
            maxSize: 2,
            center: new THREE.Vector3(),
        };
    }
}

/** The far clouds' blur, a model of its own: see makeCloudBlur. */
export class CloudBlurModelLibBuilder implements ModelLibBuilder {

    constructor(public type: string) { }

    build(_materials: unknown): Model {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(
            new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        return {
            lod: [{ flats: [], volumes: [makeCloudBlur(geometry, VERTEX_PROGRAM, OVERCAST_UNIFORMS, WGS84_A)] }],
            animations: [],
            maxSize: 2,
            center: new THREE.Vector3(),
        };
    }
}
