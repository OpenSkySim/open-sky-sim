import * as THREE from 'three';
import { EARTH_ATMOSPHERE } from '../../atmosphere/atmosphere';
import { EARTH_MAP_PARS_FRAGMENT, EARTH_MAP_UNIFORMS } from '../../earthMap';
import { GLOBE_SNOW_PARS_FRAGMENT, GLOBE_SNOW_UNIFORMS } from '../../globeSnowMap';
import { HAZE_PARS_FRAGMENT, HAZE_UNIFORMS } from '../../materials/shaders/haze';
import { SCENE_DEPTH_PARS_FRAGMENT, SCENE_DEPTH_SKY_CUT, SCENE_DEPTH_UNIFORMS } from '../../materials/shaders/sceneDepth';
import { WGS84_A, WGS84_B } from '../../../terrain/geodesy';
import { GLOBE_CLOUD_PARS, GLOBE_CLOUD_UNIFORMS } from './overcastModelBuilder';
import { Model, ModelLibBuilder } from '../models';
import { updateUniforms } from '../../utils';

/**
 * The atmosphere seen from outside: a full-screen pass over the finished scene.
 *
 * The sky dome is a picture of the air as seen from inside it, painted on a
 * sphere at infinity. From above the air it is the wrong object entirely: the
 * atmosphere becomes a thin luminous shell round a ball, with a bright limb, a
 * terminator, blue-shifted haze over the ground and a sky that goes black
 * overhead. None of that can be baked into a dome, so this pass ray-marches the
 * real thing.
 *
 * Per pixel it takes the view ray, intersects it with the ellipsoid and with a
 * shell round it, and single-scatters along the part of the ray between the
 * eye and whatever ends it - the terrain, read back from the resolved scene
 * depth, or the bare ellipsoid where no terrain has been baked. The result is
 * composited with premultiplied alpha, `dst * transmittance + inscatter`, which
 * is what puts aerial perspective on the terrain and the glowing limb round it
 * in the same pass.
 *
 * It runs in the foreground-sky layer beside the sun's glare, for the same
 * reason: it needs the scene's depth and lies over the scene rather than
 * behind it. Coefficients are the ones the CPU model in atmosphere.ts uses.
 */

/** Top of the atmosphere above the ellipsoid, metres. */
const SHELL_HEIGHT_M = 100_000;

/**
 * Aerosol load seen from outside, against the sky dome's. The CPU model runs a
 * hazy maritime 5x because that is what makes a memorable sunset from the
 * ground; from orbit the same load turns every long slant path milky and hides
 * the surface, and clear air is what the photographs show.
 */
const SHELL_TURBIDITY_SCALE = 0.2;

/**
 * Up to this many baked areas are told apart from the sea-level fill that
 * pads their ancestor tiles out to whole quadrants.
 */
export const SHELL_MAX_AREAS = 8;

/** Widest blend at an area's edge, degrees of arc (about 55 km), seen from high up. */
const AREA_FEATHER_DEG = 0.5;
/**
 * A small area's blend is narrowed to this share of its shorter side: a full
 * 0.5 deg across an island's box laid the map's coarse land over most of it.
 */
const AREA_FEATHER_SHARE = 0.1;
/**
 * The blend lies inside the area, over baked ground, so near the ground it is
 * kept narrow: its width is this many times the camera's height, never less
 * than AREA_FEATHER_MIN_M. A full 55 km band laid the map's land at up to
 * half strength over real terrain anywhere within it of the box's edge -
 * low-lying ground passes fillGround's height test - and a coastal town
 * 24 km in from one looked to be under a green veil. Outside the box there
 * is only the sea-level padding to blend over, which the map has to hide.
 */
const AREA_FEATHER_PER_HEIGHT = 2;
const AREA_FEATHER_MIN_M = 1000;

/** The edge blend's widest extent (radians) for a camera `heightM` up; see AREA_FEATHER_PER_HEIGHT. */
export function areaFeatherRad(heightM: number): number {
    const metres = Math.max(AREA_FEATHER_MIN_M, AREA_FEATHER_PER_HEIGHT * Math.max(0, heightM));
    return Math.min(AREA_FEATHER_DEG * Math.PI / 180, metres / WGS84_A);
}

/**
 * How far terrain may lie from the ellipsoid and still be believed: the
 * highest ground plus the geoid, with room to spare. A coarse flat tile
 * further out than this is drawn as the globe instead.
 */
const TERRAIN_SLACK_M = 12_000;

/** View-ray samples on each side of the closest approach. */
const VIEW_STEPS = 12;
/** Camera heights (m) over which the globe's clouds go from the impostors' light to the sun's in space. */
const PUFF_LIGHT_FROM_M = 100_000;
const PUFF_LIGHT_TO_M = 250_000;
/** Most steps through the globe's cloud layer per pixel. */
const GLOBE_CLOUD_STEPS = 64;
/** Samples along each sun ray. */
const SUN_STEPS = 5;

const VERTEX_PROGRAM = `
  precision highp float;
  uniform float uQuadDepth;
  uniform vec3 uQuadEdge;
  void main() {
    // A quad already in clip space; no camera is involved. All of the view on
    // the near side of the line dot(p, uQuadEdge.xy) = uQuadEdge.z.
    vec2 n = uQuadEdge.xy;
    vec2 p = n * (uQuadEdge.z + 4.0 * (position.y - 1.0)) + vec2(-n.y, n.x) * 4.0 * position.x;
    gl_Position = vec4(p, uQuadDepth * 2.0 - 1.0, 1.0);
  }
`;

const FRAGMENT_PROGRAM = `
  precision highp float;

  // The camera of this draw, set per draw (onBeforeRender): its world
  // rotation, its inverse projection (which carries any view offset, as a
  // fovea's does) and the viewport, in gl_FragCoord pixels, it is drawn into.
  uniform mat3 uCamRot;
  uniform mat4 uProjInv;
  uniform vec4 uViewport;
  /** Ellipsoid centre minus camera, scene axes, metres. */
  uniform vec3 uCentre;
  /** Unit polar axis in scene axes. */
  uniform vec3 uAxis;
  uniform vec3 uSun;
  /** Camera height above the ellipsoid, metres, from doubles on the CPU. */
  uniform float uCamHeight;
  /** 0 = shell off, 1 = full. Faded in with altitude on the CPU. */
  uniform float uWeight;
  /**
   * The same for open sky, which fades in lower and faster: the dome stays a
   * pale day blue however high the camera goes, and fading that into the
   * black of space reads as grey, so the shell's own sky - still blue that
   * low - takes over before it darkens.
   */
  uniform float uSkyWeight;
  /** Exposure multiplier for open sky. */
  uniform float uSkyGain;
  uniform float uExposure;
  /** Radiance of open ocean where no terrain is drawn. */
  uniform vec3 uSurface;
  /** ECEF x (0 N 0 E) and y (0 N 90 E) in scene axes; uAxis is ECEF z. */
  uniform vec3 uEcefX;
  uniform vec3 uEcefY;
  /** Baked areas as (west, south, east, north), radians. */
  uniform vec4 uAreas[${SHELL_MAX_AREAS}];
  uniform int uAreaCount;
  /** How far the globe map is drawn over baked terrain, 0 to 1, by altitude. */
  uniform float uGlobe;
  // The map mode (state/mapView.ts): the globe map outside every baked area
  // and on the bare ellipsoid, nothing over baked terrain, and no air at all.
  uniform float uMapMode;
  // The bake's sea colour: the map's water is drawn in it, so a baked area's
  // sea does not stand out as a darker box in the map's.
  uniform vec3 uMapWater;
  // Paint the map's land over the sea-level fill outside every baked area at
  // any height, below the shell too (uWeight 0), so the world goes on past an
  // area's edge instead of ending in sea. Fogged like the terrain as the air
  // fades out (the scene's fog is scaled by 1 - uWeight the same way).
  uniform float uLowFill;
  // The palette's light factor for imagery (Palette.light), which the baked
  // terrain's own imagery is multiplied by: low down the fill stands in for
  // that terrain, so it has to go dark at night with it, not stay map-lit.
  uniform vec3 uFillLight;
  // The player's Blue Marble range (m): past it the map is painted over
  // whatever the scene drew, at any height, faded in over its last tenth.
  // Negative is off.
  uniform float uMapFromM;
  // Ground nearer the camera than this (m) is deep inside a baked area and
  // short of the Blue Marble range: nothing for the shell to paint there,
  // known before any of the per-pixel area tests (see bakedInsideRadiusM).
  uniform float uInsideM;
  // The fill's ground is flat at sea level past a ramp of uRampM from each
  // area's edge, never higher than uRampTopM on it: anything above that is
  // not ground (a cloud, an aircraft) and keeps its own colour.
  uniform float uRampM;
  uniform float uRampTopM;
${HAZE_PARS_FRAGMENT}
${SCENE_DEPTH_PARS_FRAGMENT}

  const float A = ${WGS84_A.toFixed(1)};
  const float SQUASH = ${(WGS84_A / WGS84_B - 1).toFixed(9)};
  const float TOP = ${SHELL_HEIGHT_M.toFixed(1)};
  const vec3 BETA_R = vec3(${EARTH_ATMOSPHERE.rayleighScattering.map(v => v.toExponential(4)).join(', ')});
  const float HR = ${EARTH_ATMOSPHERE.rayleighScaleHeight.toFixed(1)};
  const float BETA_M = ${(EARTH_ATMOSPHERE.mieScattering * SHELL_TURBIDITY_SCALE).toExponential(4)};
  const float BETA_M_EXT = ${(EARTH_ATMOSPHERE.mieExtinction * SHELL_TURBIDITY_SCALE).toExponential(4)};
  const float HM = ${EARTH_ATMOSPHERE.mieScaleHeight.toFixed(1)};
  const float MIE_G = ${EARTH_ATMOSPHERE.mieG.toFixed(3)};
  const vec3 BETA_O = vec3(${EARTH_ATMOSPHERE.ozoneAbsorption.map(v => v.toExponential(4)).join(', ')});
  const float OZ_C = ${EARTH_ATMOSPHERE.ozoneCentre.toFixed(1)};
  const float OZ_W = ${EARTH_ATMOSPHERE.ozoneHalfWidth.toFixed(1)};
  const float PI = 3.14159265;
  const float TERRAIN_SLACK = ${TERRAIN_SLACK_M.toFixed(1)};
  const float AREA_FEATHER = ${(AREA_FEATHER_DEG * Math.PI / 180).toFixed(6)};
  const float AREA_FEATHER_PER_HEIGHT = ${AREA_FEATHER_PER_HEIGHT.toFixed(3)};
  const float AREA_FEATHER_MIN_M = ${AREA_FEATHER_MIN_M.toFixed(1)};
${EARTH_MAP_PARS_FRAGMENT}
${GLOBE_SNOW_PARS_FRAGMENT}
${GLOBE_CLOUD_PARS}

  // The ellipsoid becomes a sphere of radius A when the polar axis is stretched
  // by a/b, and the shell is close enough to concentric with it that the same
  // stretch serves. Lengths along a ray stay in real metres because the
  // direction is stretched, not renormalised.
  vec3 toSphere(vec3 v) {
    return v + SQUASH * dot(v, uAxis) * uAxis;
  }

  vec3 extinctionAt(float h) {
    float dR = exp(-h / HR);
    float dM = exp(-h / HM);
    float dO = max(0.0, 1.0 - abs(h - OZ_C) / OZ_W);
    return BETA_R * dR + vec3(BETA_M_EXT * dM) + BETA_O * dO;
  }

  // Optical depth from p to the top of the shell, along unit direction s.
  vec3 sunDepth(vec3 p, vec3 s) {
    float r = length(p);
    float b = dot(p, s);
    float rt = A + TOP;
    float reach = -b + sqrt(max(0.0, b * b - (r - rt) * (r + rt)));
    vec3 tau = vec3(0.0);
    float prev = 0.0;
    for (int i = 0; i < ${SUN_STEPS}; i++) {
      float u = (float(i) + 1.0) / float(${SUN_STEPS});
      float edge = reach * u * u;
      float mid = 0.5 * (prev + edge);
      vec3 q = p + s * mid;
      tau += extinctionAt(max(0.0, length(q) - A)) * (edge - prev);
      prev = edge;
    }
    return tau;
  }

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float stars(vec3 dir) {
    float total = 0.0;
    for (int layer = 0; layer < 2; layer++) {
      float density = layer == 0 ? 90.0 : 200.0;
      vec3 p = dir * density;
      vec3 id = floor(p);
      vec3 f = fract(p) - 0.5;
      float h = hash(id + float(layer) * 31.7);
      vec3 jitter = vec3(hash(id + 3.1), hash(id + 7.9), hash(id + 13.3)) - 0.5;
      float d = length(f - jitter * 0.6);
      float brightness = h > 0.965 ? (h - 0.965) / 0.035 : 0.0;
      total += brightness * smoothstep(0.16, 0.0, d);
    }
    return total;
  }

  // Geodetic latitude and longitude of a point in the stretched frame. The
  // stretch put a / b on the polar component, which is what turns the sphere's
  // parametric latitude back into a geodetic one.
  // Real ECEF metres of a point in the stretched frame.
  vec3 ecefOf(vec3 p) {
    return vec3(dot(p, uEcefX), dot(p, uEcefY), dot(p, uAxis) / (1.0 + SQUASH));
  }

  vec2 latLon(vec3 p) {
    float x = dot(p, uEcefX);
    float y = dot(p, uEcefY);
    float z = dot(p, uAxis);
    return vec2(atan(z * (1.0 + SQUASH), length(vec2(x, y))), atan(y, x));
  }

  // Where a ray (a = d.d, b = o.d) crosses the sphere h metres up, near or
  // far side, from the camera's exact height; -1 for a miss.
  float crossing(float a, float b, float h, bool far) {
    float c = (uCamHeight - h) * (2.0 * A + uCamHeight + h);
    float disc = b * b - a * c;
    if (disc <= 0.0) return -1.0;
    float sq = sqrt(disc);
    // The form that does not cancel two planet-sized numbers.
    if (far) return b > 0.0 ? -c / (b + sq) : (-b + sq) / a;
    return b < 0.0 ? c / (-b + sq) : -1.0;
  }

  // The ray's [enter, exit] of the cloud layer.
  vec2 cloudSpan(float a, float b) {
    if (uCamHeight < uCloudBase) {
      return vec2(crossing(a, b, uCloudBase, true), crossing(a, b, uCloudTop, true));
    }
    float enter = uCamHeight > uCloudTop ? crossing(a, b, uCloudTop, false) : 0.0;
    if (enter < 0.0) return vec2(0.0);
    float down = crossing(a, b, uCloudBase, false);
    return vec2(enter, down > 0.0 ? down : crossing(a, b, uCloudTop, true));
  }

  // globeField() broken up into the impostors' clumps by gClumps (0..1): the
  // cloud of the nearest cell, there and as big as the layout makes it.
  // gClumpDir: the way out from its middle, 1 long at the edge.
  float gClumps = 0.0;
  vec2 gClumpDir = vec2(0.0);
  float layerField(vec3 q, vec2 cell, float hh, vec2 w, vec2 oct) {
    float f = globeField(q, hh, w.x, oct);
    if (gClumps <= 0.0 || w.x < 0.1) return f;
    // Too far outside the field for a clump to reach here: most clear sky.
    if (f + 0.35 * hh * hh < -0.25) return f;
    vec2 away = globeClumpAway(cell);
    gClumpDir = away / 1700.0;
    if (dot(gClumpDir, gClumpDir) > 1.2) return mix(f, -0.1, gClumps);
    // The layout reads the field at the cloud's middle, 600 m over the base.
    vec3 middle = q - ecefOf(toSphere(vec3(away.x, 0.0, away.y)))
      + normalize(q) * (600.0 - hh * w.y * (uCloudTop - uCloudBase));
    float margin = globeField(middle, 0.0, w.x, vec2(1.0));
    if (margin <= 0.0) return mix(f, -0.1, gClumps);
    float grow = min(1.0, margin / 0.12);
    gClumpDir = away / ((700.0 + 1100.0 * grow) * (0.7 + 0.3 * w.y) * 1.1);
    float up = hh / (0.35 + 0.65 * grow);
    float ragged = 0.9 * (cloudNoise3(q * (1.0 / 450.0)) - 0.5);
    return mix(f, 0.16 * (1.0 + ragged - dot(gClumpDir, gClumpDir) - 0.8 * up * up), gClumps);
  }

  // The globe's clouds along a ray's stretch in the layer: a few steps
  // through the scene clouds' own large shape, so they have height, sides
  // and parallax. As many steps as the stretch has pixels' worth of cloud:
  // from far out, where a cloud is a few pixels, one or two. Returns the
  // opacity, and the scene-lit colour, sun facing and distance of the hit.
  float globeClouds(vec3 o, vec3 d, vec3 sun, vec2 range, float pixel, float cosTheta, vec3 dir,
      out vec3 own, out float facing, out float tHit) {
    own = vec3(0.0);
    facing = 0.5;
    float depth = uCloudTop - uCloudBase;
    float span = min(range.y - range.x, 160000.0);
    vec3 entry = o + d * range.x;
    float fw = range.x * pixel / sqrt(max(abs(dot(normalize(entry), normalize(d))), 0.05));
    vec2 oct = globeOctaves(fw);
    // The scene's clouds drop the finer octave far off, so low down, where
    // the two meet far away, this does too; high up it is all detail there is.
    oct.y *= 1.0 - smoothstep(20000.0, 50000.0, range.x) * (1.0 - smoothstep(25000.0, 45000.0, uCamHeight));
    float steps = clamp(ceil(span / max(700.0, fw * 3.0)), 1.0, ${GLOBE_CLOUD_STEPS.toFixed(1)});
    float dt = span / steps;
    // Clumps finer than a few pixels are left to their mean cover.
    gClumps = uCloudPuffs * (1.0 - smoothstep(500.0, 1500.0, fw));
    vec3 ecefO = ecefOf(o) + uCloudDrift;
    vec3 ecefD = ecefOf(d);
    float best = -1e3, bestCov = 0.0, bestTop = 1.0, prev = -1e3;
    float tPrev = range.x;
    bool met = false;
    tHit = range.x;
    vec2 w = vec2(0.0);
    float tWeather = -1e9;
    for (int i = 0; i <= ${GLOBE_CLOUD_STEPS}; i++) {
      if (float(i) > steps) break;
      float t = range.x + float(i) * dt;
      vec3 q = ecefO + ecefD * t;
      // The weather map changes over 14 km and more.
      if (t - tWeather > 1500.0) {
        w = globeWeather(q);
        tWeather = t;
      }
      float h = clamp((length(o + d * t) - A - uCloudBase) / depth, 0.0, 1.0);
      float f = layerField(q, uCloudCamCell + dir.xz * t, h / w.y, w, oct);
      if (f > best) {
        best = f;
        bestCov = w.x;
        bestTop = w.y;
        if (!met) tHit = t;
      }
      if (!met && f > 0.0) {
        met = true;
        if (i > 0) {
          // The surface lies between the two steps: close in on it, or the
          // steps show as contour lines round every cloud.
          float lo = tPrev, hi = t, fLo = prev, fHi = f;
          for (int k = 0; k < 3; k++) {
            float m = mix(lo, hi, clamp(fLo / (fLo - fHi), 0.15, 0.85));
            float hm = clamp((length(o + d * m) - A - uCloudBase) / depth, 0.0, 1.0);
            float fm = layerField(ecefO + ecefD * m, uCloudCamCell + dir.xz * m, hm / w.y, w, oct);
            if (fm > 0.0) { hi = m; fHi = fm; } else { lo = m; fLo = fm; }
          }
          tHit = mix(lo, hi, clamp(fLo / (fLo - fHi), 0.0, 1.0));
        }
      }
      if (f > 0.03) break;
      prev = f;
      tPrev = t;
    }
    float alpha = globeOpacity(best, bestCov, oct);
    alpha *= mix(1.0, 0.7, uCloudPuffs - gClumps);
    if (alpha <= 0.0) return 0.0;
    vec3 q = ecefO + ecefD * tHit;
    float bestH = clamp((length(o + d * tHit) - A - uCloudBase) / depth, 0.0, 1.0);
    float hh = bestH / bestTop;
    // Thicker cloud toward the sun: the side in shade.
    if (oct.x > 0.0) {
      vec3 e = ecefOf(sun) * 700.0;
      float up = dot(normalize(q), ecefOf(sun)) * 700.0 / depth;
      float slope = globeField(q + e, min(hh + up / bestTop, 0.9), bestCov, oct) - globeField(q - e, clamp(hh - up / bestTop, 0.0, 0.9), bestCov, oct);
      facing = clamp(0.55 - slope * 3.0, 0.0, 1.0);
    }
    float g2 = 0.36;
    float phase = mix(1.0, (1.0 - g2) / pow(1.0 + g2 - 1.2 * cosTheta, 1.5), 0.4);
    vec3 ambient = mix(uCloudAmbientBase, uCloudAmbientTop, smoothstep(0.0, 0.7, bestH));
    own = 0.85 * (uCloudSun * 0.5 * phase * max(uSun.y + 0.1, 0.0) + ambient)
      * globeSurface(facing) * globeColumnShade((1.0 - min(hh, 1.0)) * bestTop * depth);
    if (gClumps > 0.0) {
      // The impostors' own light, on the clump as one round puff.
      layerField(q, uCloudCamCell + dir.xz * tHit, hh, vec2(bestCov, bestTop), oct);
      vec2 away = gClumpDir;
      vec3 n = normalize(vec3(away.x, 0.35 + hh, away.y));
      float lambert = clamp(dot(n, uSun) * 0.6 + 0.4, 0.0, 1.0);
      vec3 puffLit = mix(uCloudAmbientTop * 1.08, uCloudSun * 0.8 + uCloudAmbientTop * 0.45, lambert) * 0.95;
      own = mix(own, puffLit, gClumps);
      facing = mix(facing, lambert, gClumps);
    }
    own = min(own, vec3(1.2));
    return alpha;
  }

  // How far inside a baked area a point is: 0 outside every area, rising to
  // 1 at the feather in from the nearest edge. Boxes clip coasts their bake
  // may not have mapped, so their edges are blended rather than drawn. The
  // feather is narrow near the ground (see areaFeatherRad), where it lies
  // over real baked terrain, and AREA_FEATHER wide from high up; less in a
  // small area.
  float bakedAreaDepth(vec2 ll) {
    float depth = 0.0;
    float byHeight = min(AREA_FEATHER,
      max(AREA_FEATHER_MIN_M, AREA_FEATHER_PER_HEIGHT * max(uCamHeight, 0.0)) / A);
    for (int i = 0; i < ${SHELL_MAX_AREAS}; i++) {
      if (i >= uAreaCount) {
        break;
      }
      vec4 r = uAreas[i];
      float ew = min(ll.y - r.x, r.z - ll.y) * cos(ll.x);
      float ns = min(ll.x - r.y, r.w - ll.x);
      float feather = min(byHeight,
        ${AREA_FEATHER_SHARE.toFixed(3)} * min((r.z - r.x) * cos(ll.x), r.w - r.y));
      depth = max(depth, smoothstep(0.0, feather, min(ew, ns)));
    }
    return depth;
  }

  // Distance (m) from a point outside every area to the nearest one.
  float areaDistanceM(vec2 ll) {
    float best = 1e9;
    for (int i = 0; i < ${SHELL_MAX_AREAS}; i++) {
      if (i >= uAreaCount) {
        break;
      }
      vec4 r = uAreas[i];
      float ew = max(max(r.x - ll.y, ll.y - r.z), 0.0) * cos(ll.x);
      float ns = max(max(r.y - ll.x, ll.x - r.w), 0.0);
      best = min(best, length(vec2(ew, ns)) * A);
    }
    return best;
  }

  // 1 where a fill pixel is low enough to be the fill's own ground. The
  // fill's chords only sag below the ellipsoid, so the slack above it is
  // small: a flat 60 m took in anything standing on the sea out there - a
  // ship steaming past an area's edge was painted over in the map's water.
  // It grows with distance for the hit's own error far out.
  float fillGround(vec3 hit, vec2 ll, float dist) {
    float top = 2.0 + 0.002 * dist + uRampTopM * (1.0 - smoothstep(0.0, uRampM, areaDistanceM(ll)));
    return step(length(hit) - A, top);
  }

  void main() {
    // Never on the map (F10).
    float cloudOn = uGlobeCloud > 0.0 && uMapMode < 0.5 ? uCloudOn : 0.0;
    if (uWeight <= 0.0 && uLowFill < 0.5 && cloudOn <= 0.0) {
      discard;
    }
    vec2 ndc = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw * 2.0 - 1.0;
    vec4 nearPoint = uProjInv * vec4(ndc, -1.0, 1.0);
    vec3 viewDir = normalize(nearPoint.xyz / nearPoint.w);
    vec3 dir = uCamRot * viewDir;

    vec3 o = toSphere(-uCentre);
    vec3 d = toSphere(dir);
    vec3 sun = normalize(toSphere(uSun));
    float a = dot(d, d);
    float b = dot(o, d);
    float rt = A + TOP;
    float cTop = uCamHeight > TOP
      ? (uCamHeight - TOP) * (2.0 * A + uCamHeight + TOP)
      : -(TOP - uCamHeight) * (2.0 * A + uCamHeight + TOP);
    float cGround = uCamHeight * (2.0 * A + uCamHeight);
    float discTop = b * b - a * cTop;
    float discGround = b * b - a * cGround;

    float sceneW = sceneDistance(gl_FragCoord.xy);
    bool terrain = sceneW < uSceneFar * float(${SCENE_DEPTH_SKY_CUT});
    float terrainT = sceneW / max(1e-4, -viewDir.z);
    // Pixel height in tangent units: the inverse projection's [1][1] is the
    // tangent of half this draw's vertical extent.
    float pixel = 2.0 * uProjInv[1][1] / uViewport.w;
    // An impostor cloud of the scene in this pixel: its depth lies at cloud
    // height, where the cloud field has a cloud (a mountain that high mostly
    // has not). The map must not be painted over it.
    bool puff = false;
    if (uCloudPuffs > 0.5 && cloudOn > 0.0 && terrain && terrainT < uCloudHandover.y) {
      vec3 at = o + d * terrainT;
      float h = length(at) - A;
      if (h > uCloudBase - 100.0 && h < uCloudTop + 1500.0) {
        vec3 q = ecefOf(at) + uCloudDrift;
        puff = globeField(q, 0.0, globeWeather(q).x, vec2(1.0)) > -0.3;
      }
    }
    // The stretch of the ray inside the cloud layer the globe draws: none
    // nearer than the scene's own clouds reach, or behind the scene.
    vec2 cloudRange = vec2(0.0);
    if (cloudOn > 0.0) {
      cloudRange = cloudSpan(a, b);
      cloudRange.x = max(cloudRange.x, uCloudHandover.x);
      if (puff || terrain && uGlobe < 1.0 && abs(length(o + d * terrainT) - A) <= TERRAIN_SLACK) {
        cloudRange.y = min(cloudRange.y, terrainT);
      } else if (discGround > 0.0 && b < 0.0) {
        cloudRange.y = min(cloudRange.y, cGround / (-b + sqrt(discGround)));
      }
    }
    bool clouds = cloudRange.y > cloudRange.x;
    if (uWeight <= 0.0 && terrain && terrainT < uInsideM && !clouds) {
      discard;
    }

    // Below the shell only the map's land over the fill is drawn: nothing
    // else to do for the sky or for baked terrain.
    if (uWeight <= 0.0 && (!terrain || bakedAreaDepth(latLon(o + d * terrainT)) >= 1.0)) {
      // Unless the ground there is past the Blue Marble range.
      bool beyond = uMapFromM >= 0.0 && (terrain ? terrainT > uMapFromM * 0.9 : discGround > 0.0);
      if (!beyond && !clouds) {
        discard;
      }
    }

    vec3 star = vec3(stars(dir));

    if (discTop <= 0.0) {
      // Misses the shell altogether: only the stars are behind it. A terrain
      // pixel cannot get here, having been hit inside the shell.
      gl_FragColor = vec4(terrain ? vec3(0.0) : star, 0.0);
      return;
    }
    float sq = sqrt(discTop);
    float tNear = max(0.0, (-b - sq) / a);
    float tFar = (-b + sq) / a;
    if (tFar <= 0.0) {
      gl_FragColor = vec4(terrain ? vec3(0.0) : star, 0.0);
      return;
    }

    if (terrain) {
      // The tiles are believed only near the ellipsoid: the coarsest are flat
      // facets whose middles sag hundreds of kilometres under the curve, and
      // from far enough out those are all there is. Once the map has fully
      // taken over, the air is marched to the ellipsoid too.
      vec3 th = o + d * terrainT;
      if (!puff && (uGlobe >= 1.0 || abs(length(th) - A) > TERRAIN_SLACK)) {
        terrain = false;
      }
    }
    bool fallback = false;
    float tEnd = tFar;
    if (terrain) {
      tEnd = min(tEnd, terrainT);
    } else if (discGround > 0.0) {
      float tg = (-b - sqrt(discGround)) / a;
      if (tg > 0.0) {
        tEnd = min(tEnd, tg);
        fallback = true;
      }
    }
    if (tEnd <= tNear) {
      gl_FragColor = vec4(0.0);
      return;
    }
    vec2 hitLatLon = latLon(o + d * tEnd);

    // Closest approach splits the ray in two; each half is sampled densest at
    // the split, which is where the air is thickest for a ray skimming the limb
    // and is the ground end (or the eye end) for the rest.
    float tc = clamp(-b / a, tNear, tEnd);
    float cosTheta = dot(normalize(d), sun);
    float phaseR = 3.0 / (16.0 * PI) * (1.0 + cosTheta * cosTheta);
    float g2 = MIE_G * MIE_G;
    float phaseM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + cosTheta * cosTheta))
      / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * MIE_G * cosTheta, 1.5));

    vec3 tau = vec3(0.0);
    vec3 radiance = vec3(0.0);
    for (int half_ = 0; half_ < 2; half_++) {
      float span = half_ == 0 ? tc - tNear : tEnd - tc;
      // No air below the shell: the terrain's own fog stands in for it.
      if (span <= 0.0 || uWeight <= 0.0) {
        continue;
      }
      for (int i = 0; i < ${VIEW_STEPS}; i++) {
        // The near half is walked from the eye in, which is from u = 1 down.
        int k = half_ == 0 ? ${VIEW_STEPS - 1} - i : i;
        float u0 = float(k) / float(${VIEW_STEPS});
        float u1 = float(k + 1) / float(${VIEW_STEPS});
        float e0 = u0 * u0 * span;
        float e1 = u1 * u1 * span;
        float t0 = half_ == 0 ? tc - e1 : tc + e0;
        float t1 = half_ == 0 ? tc - e0 : tc + e1;
        float dt = t1 - t0;
        float tm = 0.5 * (t0 + t1);
        vec3 p = o + d * tm;
        float r = length(p);
        float h = max(0.0, r - A);
        vec3 ext = extinctionAt(h);
        vec3 stepTau = ext * dt;
        vec3 view = exp(-(tau + 0.5 * stepTau));

        vec3 up = p / r;
        float bs = dot(p, sun);
        float lit = (bs < 0.0 && bs * bs - (r - A) * (r + A) > 0.0) ? 0.0 : 1.0;
        if (lit > 0.0) {
          vec3 sunT = exp(-sunDepth(p, sun));
          float dR = exp(-h / HR);
          float dM = exp(-h / HM);
          vec3 scatter = BETA_R * dR * (phaseR + 0.25 / (4.0 * PI))
            + vec3(BETA_M * dM * phaseM);
          radiance += view * sunT * scatter * dt;
        }
        tau += stepTau;
      }
    }

    vec3 transmittance = exp(-tau);
    vec3 emission = radiance;
    float alpha = 1.0;
    // Outside every baked area the tiles are sea-level fill padding the
    // ancestors out to whole quadrants: real only where the map says sea.
    float fill = terrain ? 1.0 - bakedAreaDepth(hitLatLon) : 0.0;
    if (uLowFill > 0.5 && fill > 0.0) {
      fill *= fillGround(o + d * tEnd, hitLatLon, tEnd);
    }
    // How much of the globe map is drawn: over baked terrain as the camera
    // climbs, on the bare ellipsoid as the shell itself fades in, never on
    // open sky. The map is opaque: once it is in, nothing under it shows.
    // No scene there at all - the bare ellipsoid, or a crack between tiles -
    // takes the map almost as soon as the shell is on, as nothing else could
    // show through but the sky behind the ground.
    float beyondMap = uMapFromM < 0.0 || !(terrain || fallback) ? 0.0 : smoothstep(uMapFromM * 0.9, uMapFromM, tEnd);
    float globe = fallback ? max(max(uGlobe, min(1.0, uWeight * 10.0)), beyondMap) : (terrain ? max(uGlobe, beyondMap) : 0.0);
    vec4 globeColour = vec4(0.0);
    bool openSky = false;
    float mapWater = 0.0;

    if (terrain) {
      // Daylight on the far side of the terminator: the scene was lit for one
      // sun direction all over, so the shell dims it by the local sun height.
      vec3 hit = o + d * tEnd;
      float mu = dot(normalize(hit), sun);
      float day = mix(0.06, 1.0, smoothstep(-0.08, 0.18, mu));
      float shell = mix(1.0, day, uWeight);
      float mean = dot(transmittance, vec3(1.0 / 3.0)) * shell;
      alpha = 1.0 - mean;
    } else if (!fallback) {
      // Open sky over the limb: the stars shine through what air is in front.
      // Lower down, where the sky's exposure is raised, they show wherever it
      // is dark enough behind them: overhead by day, all over by night.
      vec3 behind = 1.0 - exp(-radiance * uExposure * uSkyGain);
      float dark = 1.0 - smoothstep(0.03, 0.2, dot(behind, vec3(0.2126, 0.7152, 0.0722)));
      emission += star * transmittance * max(dark, smoothstep(0.9, 1.0, uWeight));
      // The shell's own sky takes the place of the dome (crossfaded by
      // uSkyWeight) rather than lying over it, so the dome has nothing left to
      // show when it is switched off.
      alpha = 1.0;
      openSky = true;
    }
    vec3 toned = 1.0 - exp(-emission * uExposure * (openSky ? uSkyGain : 1.0));
    // The cloud layer's shadow on the ground: the layer over the point, toward the sun.
    float groundShadow = 0.0;
    if (cloudOn > 0.0 && uCloudShadow > 0.5 && (terrain || fallback)) {
      vec3 hit = o + d * tEnd;
      float mu = dot(normalize(hit), sun);
      float there = smoothstep(uCloudShadowHandover.x, mix(uCloudShadowHandover.x, uCloudShadowHandover.y, 0.5), tEnd);
      float hMid = mix(uCloudBase, uCloudTop, 0.2);
      if (mu > 0.0 && there > 0.0 && length(hit) - A < uCloudBase) {
        groundShadow = globeCloudAlpha(ecefOf(hit + sun * (hMid / max(mu, 0.1))), tEnd * pixel) * 0.7 * cloudOn * there;
      }
    }
    if (globe > 0.0 || terrain) {
      vec3 hit = o + d * tEnd;
      float mu = dot(normalize(hit), sun);
      vec3 sunT = exp(-sunDepth(hit, sun));
      float direct = max(0.0, mu) * (1.0 / PI);
      // Sun glint: the ocean is a mirror, so the disc's reflection is the one
      // bright thing on it. Tight lobe on the half vector.
      vec3 toEye = normalize(-d);
      vec3 nrm = normalize(hit);
      float glint = pow(max(dot(nrm, normalize(sun + toEye)), 0.0), 4000.0) * 60.0;

      // The pixel's footprint on the ground picks the map's filtering.
      float incidence = max(abs(dot(nrm, toEye)), 0.02);
      vec4 mapSample = earthAlbedo(hitLatLon, tEnd * pixel / sqrt(incidence));
      vec3 albedo = mapSample.rgb;
      // The map's water takes the ocean radiance the rest of the planet is
      // drawn with, and the glint. Where it is water comes from the mask in
      // the map's alpha (tools/prep_earth_mask.py). Without one it is told by
      // colour - near black with a blue cast, or near black at all where JPEG
      // noise swamps the cast - which takes shallow, green seas such as Azov
      // for land.
      float water = uEarthMask > 0.5 ? mapSample.a : max(smoothstep(1.6, 3.0, albedo.b / max(albedo.g, 1e-4)),
        smoothstep(0.006, 0.002, max(albedo.r, albedo.g)));
      if (uGlobeSnow > 0.5) {
        float white = globeWinter(hitLatLon, tEnd * pixel / sqrt(incidence), albedo, water);
        // Snow keeps little of the low sun's tint, as the scene's snow and clouds do: it would look like sand.
        sunT = mix(sunT, vec3(dot(sunT, vec3(0.3, 0.55, 0.15))), 0.8 * white);
      }
      vec3 surface = mix(albedo, uSurface, water);
      mapWater = water;
      // The air's own glow over the sea is most of what is seen of it from up
      // here, and turned it pale: it is thinned over water where the air is
      // clear, and left whole towards the horizon, where sea and land fade alike.
      vec3 seaAir = emission * (1.0 - 0.7 * water * dot(transmittance, vec3(1.0 / 3.0)));
      toned = 1.0 - exp(-seaAir * uExposure);

      // The cloud layer's shadow on the map; the scene's ground takes its below.
      float sunShade = 1.0 - groundShadow;
      // Low down there is no march to bring the sky's light in, so the
      // ambient term stands in for it, and the terrain's fog for the air.
      // Scaled by the terrain's own light, or the fill glows at a quarter of
      // daylight beside terrain that went black at night.
      vec3 ambient = mix(0.25 * uFillLight, vec3(0.02), uWeight);
      vec3 lit = (transmittance * (surface * (sunT * sunShade * direct * 3.0 + ambient) + sunT * glint * water * step(0.0, mu)));
      globeColour = vec4(1.0 - exp(-(seaAir + lit) * uExposure), 1.0);
      // Low down the fill outside the areas is drawn as land, so the map's
      // water is painted on it too, in the bake's sea colour like the map mode.
      globeColour.rgb = mix(globeColour.rgb, uMapWater, water * (1.0 - uWeight));
      // The terrain's haze, so the fill past an area's edge recedes with the
      // tiles beside it. It fades out as the shell's own air takes over.
      globeColour.rgb = applyHaze(globeColour.rgb, dir * tEnd, 0.0);
      // Over terrain the map's sea comes in on the later schedule, inside an
      // area or out: the fill is the same water as an area's sea, so an
      // area's edge does not show as a step in it. The map's land comes in
      // with the shell over baked land - softly, as the bake is the sharper
      // picture - but at once over fill, which has nothing to show there.
      if (terrain) {
        float land = mix(uWeight, max(uLowFill, min(1.0, uWeight * 10.0)), fill);
        // Over fill the water is painted as well while the low fill is on:
        // the ground there is drawn as land, with no sea of its own.
        globe = max(max(uGlobe, land * (1.0 - water * (1.0 - uLowFill * fill))), beyondMap);
      }
    }
    if (puff) globe = 0.0;
    if (uMapMode > 0.5) {
      // Premultiplied: the map where nothing was baked, see-through elsewhere.
      float g = fallback ? 1.0 : (terrain ? fill : 0.0);
      gl_FragColor = mix(globeColour, vec4(uMapWater, 1.0), mapWater) * g;
      return;
    }
    // Premultiplied, so drawing the globe over the faded air is a plain mix.
    float weight = openSky ? uSkyWeight : uWeight;
    gl_FragColor = mix(vec4(toned * weight, alpha * weight), globeColour, globe);
    if (groundShadow > 0.0 && terrain) {
      // Only the scene's ground under this darkens: the air in front of it,
      // the terrain's haze and the shell's own, stays lit.
      vec3 inscatter = applyHaze(vec3(0.0), dir * tEnd, 0.0);
      float through = (1.0 - gl_FragColor.a) * groundShadow;
      gl_FragColor += vec4(inscatter * through, through);
    }
    if (cloudRange.y > cloudRange.x) {
      vec3 own;
      float facing, tc;
      float cloudA = globeClouds(o, d, sun, cloudRange, pixel, dot(normalize(d), sun), dir, own, facing, tc);
      cloudA *= cloudOn * smoothstep(uCloudHandover.x, mix(uCloudHandover.x, uCloudHandover.y, 0.5), tc);
      if (cloudA > 0.0) {
        // Low down lit and hazed as the scene's clouds, seen through what air
        // the shell has by then; from space by the sun over the cloud itself.
        vec3 pc = o + d * tc;
        float muc = dot(normalize(pc), sun);
        float mean = dot(transmittance, vec3(1.0 / 3.0)) * mix(0.06, 1.0, smoothstep(-0.08, 0.18, muc));
        vec3 air = 1.0 - exp(-emission * uExposure);
        vec3 cloudColour = applyHaze(own, dir * tc, 0.0) * mix(1.0, mean, uWeight) + air * uWeight;
        // Beside impostors the layer keeps their light until they are gone.
        float space = uWeight * (uCloudPuffs > 0.5 ? smoothstep(${PUFF_LIGHT_FROM_M.toFixed(1)}, ${PUFF_LIGHT_TO_M.toFixed(1)}, uCamHeight) : 1.0);
        if (space > 0.0) {
          // Lower tops lie in the shade of taller ones, as in the scene's light.
          float relief = mix(0.75, 1.0, smoothstep(0.0, 0.7, (length(pc) - A - uCloudBase) / (uCloudTop - uCloudBase)));
          vec3 sunTc = exp(-sunDepth(pc, sun));
          // Half the low sun's tint: the scene's clouds stay nearly white.
          sunTc = mix(vec3(dot(sunTc, vec3(0.3, 0.55, 0.15))), sunTc, 0.5);
          vec3 lit = 0.5 * globeSurface(facing) * relief * (sunTc * max(0.0, muc) * (3.0 / PI) + 0.03);
          cloudColour = mix(cloudColour, 1.0 - exp(-(emission + transmittance * lit) * uExposure), space);
        }
        // Premultiplied "over".
        gl_FragColor = mix(gl_FragColor, vec4(cloudColour, 1.0), cloudA);
      }
    }

    // A triangular dither of one 8-bit sRGB step against banding in the
    // smooth sky gradient. The scene target stores sRGB (WebGL2), so the step
    // is taken in that encoding and converted back to linear here; a step of
    // the old linear storage is many sRGB steps at the dark end and showed as
    // grain. The step shrinks to nothing at zero, so black space stays black.
    vec2 fc = gl_FragCoord.xy;
    float n = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))))
      + fract(52.9829189 * fract(dot(fc + vec2(47.0, 17.0), vec2(0.06711056, 0.00583715)))) - 1.0;
    vec3 c = max(gl_FragColor.rgb, 0.0);
    vec3 s = pow(c, vec3(1.0 / 2.2));
    vec3 stepLinear = pow(s + 1.0 / 255.0, vec3(2.2)) - c;
    gl_FragColor.rgb = max(c + n * stepLinear * min(s * 255.0, vec3(1.0)), 0.0);
  }
`;

/**
 * Written once per frame by the game; shared by reference with the material.
 * The camera's (uCamRot, uProjInv, uViewport) are set per draw instead, by
 * {@link setShellCamera}: one frame draws the shell for the main view, its
 * fovea and the weapons-target MFD, each through a camera of its own.
 */
export const ATMOSPHERE_SHELL_UNIFORMS = {
    uCamRot: { value: new THREE.Matrix3() },
    uProjInv: { value: new THREE.Matrix4() },
    uViewport: { value: new THREE.Vector4(0, 0, 1, 1) },
    uCentre: { value: new THREE.Vector3() },
    uAxis: { value: new THREE.Vector3(0, 1, 0) },
    uSun: { value: new THREE.Vector3(0, 1, 0) },
    uCamHeight: { value: 0 },
    uWeight: { value: 0 },
    uSkyWeight: { value: 0 },
    uSkyGain: { value: 1 },
    uExposure: { value: 4 },
    // Deep navy: uExposure lifts it about fourfold, and the air adds its own blue.
    uSurface: { value: new THREE.Vector3(0.002, 0.008, 0.035) },
    uEcefX: { value: new THREE.Vector3(1, 0, 0) },
    uEcefY: { value: new THREE.Vector3(0, 0, -1) },
    uGlobe: { value: 0 },
    uMapMode: { value: 0 },
    uMapWater: { value: new THREE.Color() },
    uLowFill: { value: 0 },
    uFillLight: { value: new THREE.Vector3(1, 1, 1) },
    uMapFromM: { value: -1 },
    uInsideM: { value: 0 },
    uQuadDepth: { value: 0 },
    uQuadEdge: { value: new THREE.Vector3(0, 1, 2) },
    uRampM: { value: 1 },
    uRampTopM: { value: 0 },
    uAreas: { value: Array.from({ length: SHELL_MAX_AREAS }, () => new THREE.Vector4()) },
    uAreaCount: { value: 0 },
};


/**
 * How far (m) round a camera at `latRad`, `lonRad` every point of the ground
 * is sure to be fully inside one of `areas` (west, south, east, north in
 * radians), by the shell's own bakedAreaDepth: its distance in from the
 * nearest edge, less the feather (for a camera `heightM` up, as the shader
 * takes it), with the meridians' convergence and a tenth to spare taken off.
 * 0 when the camera is not well inside any.
 *
 * The shell runs over every pixel below the air too (it paints the land past
 * an area's edge), and spent most of a 1.2 ms pass at 3440x1300 working out
 * that near ground is baked ground.
 */
export function bakedInsideRadiusM(
    latRad: number, lonRad: number, areas: readonly THREE.Vector4[], count: number, heightM: number,
): number {
    const feather = areaFeatherRad(heightM);
    const cosLat = Math.cos(latRad);
    let best = 0;
    for (let i = 0; i < Math.min(count, areas.length); i++) {
        const r = areas[i];
        const ewRad = Math.min(lonRad - r.x, r.z - lonRad);
        const ns = Math.min(latRad - r.y, r.w - latRad);
        if (ewRad <= 0 || ns <= 0) {
            continue;
        }
        // The feather is largest where the meridians are widest apart.
        const f = Math.min(feather, AREA_FEATHER_SHARE * Math.min(r.z - r.x, r.w - r.y));
        let d = Math.max(0, Math.min(ns, ewRad * cosLat) - f);
        for (let k = 0; k < 2; k++) {
            // A point d off can be that much nearer the pole, where a degree of longitude is shorter.
            const shrink = Math.max(0, Math.cos(Math.abs(latRad) + d)) / Math.max(1e-6, cosLat);
            d = Math.max(0, Math.min(ns, ewRad * cosLat * shrink) - f);
        }
        best = Math.max(best, d * WGS84_A * 0.9);
    }
    return best;
}

const _rotation = new THREE.Matrix4();

/**
 * The ray uniforms from the camera and viewport of the draw under way, so
 * every pass the shell is drawn in sees the sky through its own camera.
 */
/**
 * The depth (0 to 1, logarithmic as the scene's) to draw the shell's quad at,
 * when all it has to paint is ground at least `insideM` away, or sky: the
 * depth test then drops every nearer pixel before it is shaded. Those would be
 * discarded one by one, at 2 ms a frame on an integrated GPU. `insideM` is
 * along the ray and depth along the view axis, so it is taken at the view's
 * corner, where the two differ most.
 */
export function shellQuadDepth(insideM: number, projectionInverse: THREE.Matrix4, far: number): number {
    let spread = 0;
    for (const x of [-1, 1]) {
        for (const y of [-1, 1]) {
            _corner.set(x, y, -1).applyMatrix4(projectionInverse);
            spread = Math.max(spread, Math.hypot(_corner.x, _corner.y) / Math.max(1e-6, -_corner.z));
        }
    }
    // A little short, for the depth buffer's rounding.
    const w = Math.max(0, insideM) * 0.99 / Math.hypot(1, spread);
    return Math.min(1, Math.log2(1 + w) / Math.log2(1 + far));
}

/**
 * The line in the view (ndc: dot(p, xy) = z) the shell's quad ends at, when
 * all it has to paint is ground at least `insideM` away: ground lies below
 * the horizon, and the sky above it would only be worked out to be left
 * alone. The fill's ground may stand `riseM` above the camera and 2 m in a
 * kilometre more (fillGround). `up` is geocentric, 0.2 degrees off at worst.
 */
export function shellQuadEdge(projectionInverse: THREE.Matrix4, camRot: THREE.Matrix3, up: THREE.Vector3,
    insideM: number, riseM: number, out: THREE.Vector3): THREE.Vector3 {
    if (insideM <= 0) {
        return out.set(0, 1, 2);
    }
    const slope = Math.max(0, riseM + 2) / insideM + 0.002 + 0.005;
    // A pixel's ray, not normalised, is linear in ndc; so is its rise.
    const rise = (x: number, y: number) => _corner.set(x, y, -1).applyMatrix4(projectionInverse).applyMatrix3(camRot).dot(up);
    const middle = rise(0, 0);
    const gx = rise(1, 0) - middle, gy = rise(0, 1) - middle;
    const steep = Math.hypot(gx, gy);
    let longest = 0;
    for (const x of [-1, 1]) {
        for (const y of [-1, 1]) {
            longest = Math.max(longest, _corner.set(x, y, -1).applyMatrix4(projectionInverse).length());
        }
    }
    if (steep < 1e-4 * longest) {
        return out.set(0, 1, 2); // straight up or down
    }
    return out.set(gx / steep, gy / steep, THREE.MathUtils.clamp((slope * longest - middle) / steep, -2, 2));
}

const _corner = new THREE.Vector3();
const _up = new THREE.Vector3();

function setShellCamera(this: THREE.Object3D, renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
    geometry: THREE.BufferGeometry, material: THREE.Material, group: THREE.Group): void {
    updateUniforms.call(this as THREE.Mesh, renderer, scene, camera, geometry, material, group);
    const u = ATMOSPHERE_SHELL_UNIFORMS;
    u.uCamRot.value.setFromMatrix4(_rotation.extractRotation(camera.matrixWorld));
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    renderer.getCurrentViewport(u.uViewport.value);
    const bare = u.uWeight.value <= 0 && (GLOBE_CLOUD_UNIFORMS.uGlobeCloud.value <= 0 || GLOBE_CLOUD_UNIFORMS.uCloudOn.value <= 0
        || u.uMapMode.value >= 0.5);
    u.uQuadDepth.value = bare && !renderer.capabilities.reversedDepthBuffer
        ? shellQuadDepth(u.uInsideM.value, camera.projectionMatrixInverse, SCENE_DEPTH_UNIFORMS.uSceneFar.value) : 0;
    if (bare) {
        shellQuadEdge(camera.projectionMatrixInverse, u.uCamRot.value, _up.copy(u.uCentre.value).normalize().negate(),
            u.uInsideM.value, u.uRampTopM.value - u.uCamHeight.value, u.uQuadEdge.value);
    } else {
        u.uQuadEdge.value.set(0, 1, 2);
    }
    (material as THREE.ShaderMaterial).uniformsNeedUpdate = true;
}
// Survives ModelManager's per-entity clone (see cloneObj).
(setShellCamera as { keepOnClone?: boolean }).keepOnClone = true;

export class AtmosphereShellModelLibBuilder implements ModelLibBuilder {

    constructor(public type: string) { }

    build(_materials: unknown): Model {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(
            new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        const material = new THREE.ShaderMaterial({
            vertexShader: VERTEX_PROGRAM,
            fragmentShader: FRAGMENT_PROGRAM,
            uniforms: { ...ATMOSPHERE_SHELL_UNIFORMS, ...GLOBE_CLOUD_UNIFORMS, ...EARTH_MAP_UNIFORMS, ...GLOBE_SNOW_UNIFORMS, ...SCENE_DEPTH_UNIFORMS, ...HAZE_UNIFORMS },
            // Against the scene's own depth, which is still in the target: see
            // shellQuadDepth.
            depthTest: true,
            depthWrite: false,
            transparent: true,
            blending: THREE.CustomBlending,
            blendEquation: THREE.AddEquation,
            // Premultiplied: the colour already carries the inscatter and the
            // alpha is what the scene loses to the air in front of it.
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            side: THREE.DoubleSide,
            userData: {},
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'atmosphereShell';
        mesh.frustumCulled = false;
        mesh.onBeforeRender = setShellCamera;
        mesh.renderOrder = 0;
        return {
            lod: [{ flats: [], volumes: [mesh] }],
            animations: [],
            maxSize: 2,
            center: new THREE.Vector3(),
        };
    }
}
