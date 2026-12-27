import { HAZE_MATERIAL_PARS_FRAGMENT } from './haze';
import { WANTS_TIGHT_DEPTH } from '../../../render/tightDepth';
import { DITHER_PARS_FRAGMENT } from './dither';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT } from './logDepth';
import { LAKE_SNOW, SNOW_BRIGHTNESS, SNOW_PARS_FRAGMENT, SNOW_TAKE_PARS } from './snow';
import { SHARED_CORNERS, SHARED_CORNERS_LIGHT, SHARED_CORNERS_SNOW } from './sharedCorners';
import { TERRAIN_COVER_PARS } from './terrainCover';
import { LAND_TONE_BASE, TerrainTone } from '../../../terrain/tones';

/**
 * Terrain land fragments.
 *
 * ConstantFragProgram with one substitution: the base colour is the varying
 * the terrain vertex program resolved per facet, not a material-wide uniform.
 * Fog is identical, deliberately — terrain has to recede into exactly the same
 * haze as everything standing on it.
 *
 * The duotone branch that program carries is gone: it exists for authored
 * two-tone surfaces, and every terrain mode is a single colour under coloured
 * light.
 *
 * The one addition is the reveal: a leaf tile coming in over its parent, or
 * a land-use fill too small to show from here, drops fragments on an ordered
 * dither by how far in it is (vReveal, from the vertex program), so what is
 * underneath - the parent tile, or the ground the fill lies on - shows
 * through the holes.
 *
 * The other addition is the far cover texture. A coarse tile that has one
 * (uHasCoverTex) takes its base colour from the texel under the fragment,
 * resolved through the same facetColor the vertex program applied to the
 * facet, so the four colour modes and the leaf dissolving in over it agree.
 * A no-data texel keeps the facet colour. A water texel (PTX_WATER) is the
 * water mesh's colour, unlit like it: the strokes and small waters a far
 * tile no longer draws as meshes. See coverTextures.ts.
 */
/**
 * Cosine of the steepest facet a far-texture water texel may colour (15 deg).
 * Steeper, the facet keeps its own colour; see the water test in main.
 */
export const COVER_WATER_MIN_FACET_UP = Math.cos(15 * Math.PI / 180);

export const TerrainFragProgram: string = `
  precision highp float;
  precision highp int;

  uniform float distance;
  uniform int shadingType;
  uniform int fogType;
  varying vec3 vHazeRay;

#ifdef TILE_PAGES
  // Many tiles in one draw (tilePages.ts): the raster is a layer of an array.
  uniform highp sampler2DArray uCoverPages;
  varying vec2 vCoverDraw;
  #define COVER_LAYER floor(vCoverDraw.x + 0.5)
  #define COVER_SIZE textureSize(uCoverPages, 0).xy
  #define coverFetch(at) texelFetch(uCoverPages, ivec3(at, int(COVER_LAYER)), 0)
  #define coverSample(uv) texture(uCoverPages, vec3(uv, COVER_LAYER))
  #define uHasCoverTex (vCoverDraw.x > -0.5 ? 1.0 : 0.0)
  #define uCoverFromM vCoverDraw.y
#else
  uniform sampler2D uCoverTex;
  uniform float uHasCoverTex;
  #define COVER_SIZE textureSize(uCoverTex, 0)
  #define coverFetch(at) texelFetch(uCoverTex, at, 0)
  #define coverSample(uv) texture2D(uCoverTex, uv)
#endif
  /** The player's far-texture switch, one uniform for every draw. */
  uniform float uCoverEnabled;
  /** The texture is read past this distance only; a leaf keeps its facets close up. */
#ifndef TILE_PAGES
  uniform float uCoverFromM;
#endif
  /** The water mesh's colour (TERRAIN_WATER, tweaked), for water texels. */
  uniform vec3 uCoverWater;

${SHARED_CORNERS}
  PER_FACET vec3 vLight;
  varying vec3 vBase;
  varying float vReveal;
  varying vec2 vCoverUv;
  varying float vDist;
#ifndef TILE_PAGES
  varying float vCameraAbove;
#endif
  varying float vHeightOverCamera;
#ifndef TILE_PAGES
  varying float vFacetUp;
#endif
${WANTS_TIGHT_DEPTH}
${LOG_DEPTH_PARS_FRAGMENT}
${HAZE_MATERIAL_PARS_FRAGMENT}
${DITHER_PARS_FRAGMENT}
${TERRAIN_COVER_PARS}
${SNOW_TAKE_PARS}
${SNOW_PARS_FRAGMENT}
  #define SNOW_TONE (toneColor(${(TerrainTone.Snow - LAND_TONE_BASE).toFixed(1)}) * ${SNOW_BRIGHTNESS.toFixed(2)})
${SHARED_CORNERS_SNOW}
  /** How the texel last resolved takes snow (snowTakeOf). */
  vec2 texelTake = vec2(1.0, 0.0);
  /** What the cold has done here (winterAt); none without a date. */
  vec3 winter = vec3(0.0);

  /**
   * One cover texel's verdict: what it shows (kind 0 land, 1 water, 2 no data)
   * and, for land, its colour.
   */
  vec3 coverTexelColour(vec4 texel, out float kind) {
    // Alpha is the class byte; 255 is no data (PTX_NO_DATA), 254 water (PTX_WATER).
    float coverClass = floor(texel.a * 255.0 + 0.5);
    kind = coverClass > 254.5 ? 2.0 : coverClass > 253.5 ? 1.0 : 0.0;
    texelTake = snowTakeOf(coverClass);
    return kind == 0.0
        ? winterColour(facetColor(texel.rgb, coverClass, 1.0), winterTakeOf(coverClass) * winter.xy) : vec3(0.0);
  }

  /**
   * A magnified cover texture, filtered by hand: nearest sampling showed a
   * coarse tile's texels as hard squares and its coast as their staircase.
   * Each of the four texels round the point votes for land, water or no data
   * with its bilinear weight; the heaviest wins, which puts a coast on a
   * smooth line between texel centres, and land is the weighted mean of the
   * land texels' colours. Class and sentinel bytes are never interpolated.
   */
  vec3 coverMagnified(vec2 uv, out float kind) {
    ivec2 size = COVER_SIZE;
    vec2 st = uv * vec2(size) - 0.5;
    vec2 f = fract(st);
    ivec2 i0 = ivec2(floor(st));
    vec3 landSum = vec3(0.0);
    vec3 votes = vec3(0.0);
    vec2 takeSum = vec2(0.0);
    for (int k = 0; k < 4; k++) {
      ivec2 o = ivec2(k & 1, k >> 1);
      float w = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
      ivec2 at = clamp(i0 + o, ivec2(0), size - 1);
      float kk;
      vec3 c = coverTexelColour(coverFetch(at), kk);
      if (kk == 0.0) {
        landSum += c * w;
        takeSum += texelTake * w;
        votes.x += w;
      } else if (kk == 1.0) {
        votes.y += w;
      } else {
        votes.z += w;
      }
    }
    kind = votes.x >= votes.y && votes.x >= votes.z ? 0.0 : votes.y >= votes.z ? 1.0 : 2.0;
    texelTake = takeSum / max(votes.x, 1.0e-3);
    return kind == 0.0 ? landSum / votes.x : vec3(0.0);
  }

  /**
   * Whether a water texel is part of a lake rather than of a river, whose
   * ribbon is a texel or two wide: most of the texels round it are water.
   * The ground must stand above the sea, which does not freeze.
   */
  bool lakeTexel(vec2 uv) {
    if (vSnowAt.y < 1.5) {
      return false;
    }
    ivec2 size = COVER_SIZE;
    ivec2 at = ivec2(uv * vec2(size));
    int water = 0;
    for (int k = 0; k < 9; k++) {
      ivec2 o = (ivec2(k % 3, k / 3) - 1) * 3;
      float cls = coverFetch(clamp(at + o, ivec2(0), size - 1)).a * 255.0;
      water += cls > 253.5 && cls < 254.5 ? 1 : 0;
    }
    return water >= 5;
  }

  /**
   * Whether water on a height-only tile is more than a river: a ribbon through
   * the middle of these 25 samples, six texels each way, meets five of them,
   * a straight coast over half, a narrow bay still a third. No data is open sea.
   */
  bool broadWater(vec2 uv) {
    ivec2 size = COVER_SIZE;
    ivec2 at = ivec2(uv * vec2(size));
    int water = 0;
    for (int k = 0; k < 25; k++) {
      ivec2 o = (ivec2(k % 5, k / 5) - 2) * 3;
      water += coverFetch(clamp(at + o, ivec2(0), size - 1)).a * 255.0 > 253.5 ? 1 : 0;
    }
    return water >= 8;
  }

  /**
   * The nearest land beside a water texel, for a steep facet of a height-only
   * tile, which has no colour of its own to fall back on. False: none near.
   */
  bool landBeside(vec2 uv, out vec3 land) {
    ivec2 size = COVER_SIZE;
    ivec2 at = ivec2(uv * vec2(size));
    for (int r = 1; r <= 4; r++) {
      for (int k = 0; k < 9; k++) {
        ivec2 o = (ivec2(k % 3, k / 3) - 1) * r;
        float kind;
        vec3 c = coverTexelColour(coverFetch(clamp(at + o, ivec2(0), size - 1)), kind);
        if (kind == 0.0) {
          land = c;
          return true;
        }
      }
    }
    return false;
  }

  void main() {
    // Texels per pixel of the cover texture, taken here in uniform control
    // flow: past one the mips and nearest sampling do the job, under it the
    // texture is magnified and filtered by hand.
    float coverTexelsPerPx = max(fwidth(vCoverUv.x), fwidth(vCoverUv.y)) * float(COVER_SIZE.x);
    // <= so that 0 drops every fragment: the threshold bottoms out at 0 for
    // one cell in sixteen, which a plain < would keep.
    if (vReveal < 1.0 && vReveal <= bayerThreshold(gl_FragCoord.xy) + 0.5) {
      discard;
    }
    // An under-parent seen from below: only its top may fill in for the leaves.
    // Only what hangs over the camera counts: a facet turned away from a
    // camera well above it is no ceiling, and dropping it leaves a hole
    // wherever the leaves have not arrived.
#ifdef TILE_PAGES
    float vCameraAbove = vFacet.w > 0.5 ? dot(vFacet.xyz, -vHazeRay) : 1.0;
#endif
    if (vCameraAbove < 0.0 && vHeightOverCamera > 0.0) {
      discard;
    }

    if (uSnowOn > 0.5) {
      winter = winterAt(vSnowAt);
    }
    vec3 base = winterColour(vBase, vWinterTake * winter.xy);
    vec3 facetLight = vLight;
${SHARED_CORNERS_LIGHT}
    vec3 light = facetLight;
    vec2 take = vSnowTake;
    // A height-only tile (HEIGHT_ONLY_FROM_M) has its texture and nothing else.
    bool heightOnly = uCoverFromM < -1.5;
    if (uHasCoverTex > 0.5 && (heightOnly || (uCoverEnabled > 0.5 && vDist > uCoverFromM))) {
      float kind;
      vec3 land = coverTexelsPerPx < 1.0
          ? coverMagnified(vCoverUv, kind)
          : coverTexelColour(coverSample(vCoverUv), kind);
      if (heightOnly && kind == 2.0) {
        kind = 1.0; // no leaf there: open sea
      }
      // Water lies level. The texture puts a river where it is, but a far
      // tile's coarse mesh smooths the valley wall over that footprint, so
      // on a steep facet the water texel is the slope, not the river: keep
      // the facet's own colour there (Skardu, the Indus at the cliff foot).
      // A height-only tile's shore is in the texture alone: a cliff's facet runs
      // from its top out into the sea, and coloured whole it is a spike of
      // land on the water. There only a river gives way to the slope.
      if (kind == 1.0 && vFacetUp < ${COVER_WATER_MIN_FACET_UP.toFixed(4)}
          && !(heightOnly && broadWater(vCoverUv))) {
        kind = 3.0; // neither water nor no data: the facet colour, never discarded
        if (heightOnly && landBeside(vCoverUv, land)) {
          kind = 0.0;
        }
      }
      if (kind == 1.0) {
        base = uCoverWater;
        light = vec3(1.0);
        take.y = 0.0;
        float ice = iceShare(winter.z);
        if (ice > 0.0 && lakeTexel(vCoverUv)) {
          base = mix(base, SNOW_TONE * LAKE_ICE_TINT, ice);
          light = mix(light, facetLight, ice);
          take = vec2(${LAKE_SNOW.hiddenAtM.toFixed(4)}, ${LAKE_SNOW.most.toFixed(4)} * ice);
        }
      } else if (kind == 0.0) {
        base = land;
        take = texelTake;
      } else if (kind == 2.0 && uCoverFromM < 0.0) {
        // The map mode (a negative reach, see setCoverUnderlay): no data is
        // water, drawn by the texture underlay beneath, not this facet.
        discard;
      }
    }
    if (uSnowOn > 0.5 && take.y > 0.0) {
      base = mix(base, SNOW_TONE, snowCover(take, vFacetUp));
    }
    vec3 diffuse = base * light;
    gl_FragColor = vec4(hazed(diffuse, vHazeRay), 1.0);
${LOG_DEPTH_FRAGMENT}
  }
`;
