import * as THREE from 'three';
import { SNOW_BANDS, SNOW_BAND_M, SNOW_CELL_M, SNOW_EXPOSURES, SNOW_GRID } from '../../../snow/snowModel';
import { SHADE_SUNS, SKY_SHARE } from '../../../snow/snowShade';
import { LEAF_STAGES } from '../../../snow/winter';
import { WGS84_A } from '../../../terrain/geodesy';

const f = (v: number) => v.toFixed(4);

/**
 * Snow on the ground, for the land shader. Filled in by SnowField
 * (snow/snowField.ts) and shared by reference, like the sun's uniforms.
 */
export const SNOW_UNIFORMS = {
    /** 1 while a date is set and its snow is worked out. */
    uSnowOn: { value: 0 },
    /**
     * Snow heights, metres: x east and y south over the climate cells, z the
     * altitude bands, and the four exposure classes in the channels.
     */
    uSnowTable: { value: null as THREE.Data3DTexture | null },
    /**
     * What the cold has done (snow/winter.ts), on the same grid as the snow:
     * brown grass, bare broadleaf trees, lake ice in metres, the air's degC.
     */
    uWinterTable: { value: null as THREE.Data3DTexture | null },
    /** The leaf stage of a broadleaf tree where it stands, on the winter table's grid (winter.ts's seasonStage), in the first channel. */
    uLeafStageTable: { value: null as THREE.Data3DTexture | null },
    /** Snow come down while flying (snow/snowfall.ts): height in metres where it is cold enough, and how hard it snows now. */
    uFallMap: { value: null as THREE.DataTexture | null },
    /** The map's middle in scene x, z, its width in metres, and 1 once there is one. */
    uFallAt: { value: new THREE.Vector4(0, 0, 1, 0) },
    /** Scene x, z of the middle of the climate grid, and its width in metres. */
    uSnowCentre: { value: new THREE.Vector3(0, 0, SNOW_CELL_M * SNOW_GRID) },
    /** Altitude above the ellipsoid of scene y = 0. */
    uSnowOriginAlt: { value: 0 },
    /** The day's four stand-in suns; see snowShade.ts. */
    uSnowSuns: { value: new Float32Array(SHADE_SUNS * 3) },
    /** Share of each that clears the terrain, near and far; and where: centre x, z and width, metres. */
    uSnowShadeFine: { value: null as THREE.DataTexture | null },
    uSnowShadeCoarse: { value: null as THREE.DataTexture | null },
    /** Share of the day's sun the ground itself gets over the same squares, slope and shade; see groundSun. */
    uSnowSunFine: { value: null as THREE.DataTexture | null },
    uSnowSunCoarse: { value: null as THREE.DataTexture | null },
    uSnowFineAt: { value: new THREE.Vector3(0, 0, 0) },
    uSnowCoarseAt: { value: new THREE.Vector3(0, 0, 0) },
    /** Lying snow's colour before light, linear: the palette's (SceneMaterialManager.setPalette). */
    uSnowColor: { value: new THREE.Color(1, 1, 1) },
};

/** How far the earth has dropped away under the scene's level at a point, metres: exact, as the map looks a thousand kilometres out. */
const EARTH_DROP = `
  float earthDrop(vec2 p) {
    float d2 = dot(p, p);
    return d2 / (${f(WGS84_A)} + sqrt(max(${f(WGS84_A)} * ${f(WGS84_A)} - d2, 0.0)));
  }
`;

/** Snow height (m) at a place - scene x, altitude, scene z - getting `sun` of the day's light; either stage. */
const SNOW_LOOKUP = `
  precision highp sampler3D;
  uniform sampler3D uSnowTable;
  uniform sampler3D uWinterTable;
  uniform sampler3D uLeafStageTable;
  uniform vec3 uSnowCentre;
  uniform highp sampler2D uFallMap;
  uniform vec4 uFallAt;

  /** Where a place falls in the tables. */
  vec3 snowCell(vec3 at) {
    return vec3((at.xz - uSnowCentre.xy) / uSnowCentre.z + 0.5, (at.y / ${f(SNOW_BAND_M)} + 0.5) / ${f(SNOW_BANDS)});
  }

  /** Brown grass 0..1, bare broadleaf trees 0..1, lake ice in metres. */
  vec3 winterAt(vec3 at) {
    return textureLod(uWinterTable, snowCell(at), 0.0).rgb;
  }

  /** The leaf stage of a broadleaf tree there, 0 (bare) to ${f(LEAF_STAGES - 1)}; round it. */
  float leafStageAt(vec3 at) {
    return textureLod(uLeafStageTable, snowCell(at), 0.0).r;
  }

  /** New snow: what the clouds here have dropped, where the air is cold enough for it (snowShare in snowModel.ts). */
  float newSnowAt(vec3 at) {
    if (uFallAt.w < 0.5) return 0.0;
    float degC = textureLod(uWinterTable, snowCell(at), 0.0).a;
    return textureLod(uFallMap, (at.xz - uFallAt.xy) / uFallAt.z + 0.5, 0.0).r * clamp((2.0 - degC) * 0.5, 0.0, 1.0);
  }

  float snowDepthAt(vec3 at, float sun) {
    vec4 d = textureLod(uSnowTable, snowCell(at), 0.0);
    return newSnowAt(at) + (sun < ${f(SNOW_EXPOSURES[1])}
        ? mix(d.x, d.y, clamp((sun - ${f(SNOW_EXPOSURES[0])}) / ${f(SNOW_EXPOSURES[1] - SNOW_EXPOSURES[0])}, 0.0, 1.0))
        : sun < ${f(SNOW_EXPOSURES[2])}
        ? mix(d.y, d.z, (sun - ${f(SNOW_EXPOSURES[1])}) / ${f(SNOW_EXPOSURES[2] - SNOW_EXPOSURES[1])})
        : mix(d.z, d.w, min((sun - ${f(SNOW_EXPOSURES[2])}) / ${f(SNOW_EXPOSURES[3] - SNOW_EXPOSURES[2])}, 1.0)));
  }
`;

/**
 * How snow of a height covers a surface: it whitens evenly as the snow gets
 * deeper, from nothing with no visible start, with no pattern of its own.
 */
const SNOW_SHARE = `
  /** take is the height that hides it in full and the most that can be hidden, up the up part of its normal. */
  float snowShare(float depth, vec2 take, float up) {
    // It slides off what is steeper than about 55 degrees.
    return smoothstep(0.0, take.x, depth) * take.y * smoothstep(0.5, 0.7, up);
  }
`;

/**
 * The winter's own colours. A colour is turned to straw or to soil at its
 * own brightness (dead grass and dry soil being paler), so it holds in every colour mode and time of day.
 */
export const WINTER_COLOUR_PARS = `
  /** amount: how far to straw (x) and to bare soil (y). */
  vec3 winterColour(vec3 c, vec2 amount) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(c, l * vec3(2.6, 1.9, 0.9), amount.x);
    return mix(c, l * vec3(2.7, 1.75, 1.0), amount.y);
  }

  /** Lake ice's colour, of the lying snow's: grey, a little blue. */
  const vec3 LAKE_ICE_TINT = vec3(0.5, 0.6, 0.68);

  /** Share of a lake's face that is ice, by its thickness (m): it closes over in the first few centimetres. */
  float iceShare(float thickness) {
    return smoothstep(0.01, 0.06, thickness);
  }
`;

/** Where the squares round the camera lie, and one looked up; vertex stage. */
const SNOW_SQUARES = `
${EARTH_DROP}
  uniform float uSnowOn;
  uniform vec3 uRenderOrigin;
  uniform float uSnowOriginAlt;
  uniform vec3 uSnowFineAt;
  uniform vec3 uSnowCoarseAt;

  /** One square's map at p, running out into beyond at its rim. */
  vec4 snowSquareOf(sampler2D map, vec3 at, vec2 p, vec4 beyond) {
    if (at.z <= 0.0) return beyond;
    vec2 q = (p - at.xy) / at.z;
    float rim = max(abs(q.x), abs(q.y));
    if (rim >= 0.5) return beyond;
    return mix(textureLod(map, q + 0.5, 0.0), beyond, smoothstep(0.42, 0.5, rim));
  }

`;

/** The share of the day's sun a face turned n gets at p: roofs, trees, banks. */
const SNOW_EXPOSURE = `
${SNOW_SQUARES}
  uniform vec3 uSnowSuns[${SHADE_SUNS}];
  /** The four suns' shares that clear the terrain. */
  uniform sampler2D uSnowShadeFine;
  uniform sampler2D uSnowShadeCoarse;

  float snowExposure(vec3 n, vec2 p) {
    vec4 through = snowSquareOf(uSnowShadeCoarse, uSnowCoarseAt, p, vec4(1.0));
    through = snowSquareOf(uSnowShadeFine, uSnowFineAt, p, through);
    vec4 facing = max(vec4(dot(n, uSnowSuns[0]), dot(n, uSnowSuns[1]), dot(n, uSnowSuns[2]), dot(n, uSnowSuns[3])), 0.0);
    return ${f(SKY_SHARE)} + dot(facing, through);
  }
`;

/**
 * Vertex side: where the spot is (scene x, altitude, scene z) and how much of
 * the day's sun it gets. That is read from a map of the land's own slopes, not
 * from the facet's normal: near the melting point a little more sun decides
 * between bare and white, and each facet for itself drew the triangles.
 */
export const SNOW_PARS_VERTEX = `
${SNOW_SQUARES}
  uniform sampler2D uSnowSunFine;
  uniform sampler2D uSnowSunCoarse;

  float groundSun(vec2 p) {
    return snowSquareOf(uSnowSunFine, uSnowFineAt, p, snowSquareOf(uSnowSunCoarse, uSnowCoarseAt, p, vec4(1.0))).r;
  }
  varying vec3 vSnowAt;
  varying float vSnowSun;
  varying vec2 vSnowTake;
  varying vec2 vWinterTake;
`;

/** The snow height, metres, that covers open ground in full. */
const OPEN_GROUND_M = 0.03;

/**
 * Per land cover class (TerrainClass 0..15): the snow height, metres, that
 * hides it, and the most of it snow can hide - a wood seen from above stays
 * part trees; houses and streets are drawn on their own. All open ground whitens
 * alike, so thin snow does not draw the borders between fields.
 */
const SNOW_TAKE: ReadonlyArray<readonly [number, number]> = [
    [OPEN_GROUND_M, 1], // unknown
    [0.06, 0.4], // tree
    [OPEN_GROUND_M, 1], // shrub
    [OPEN_GROUND_M, 1], // grass
    [OPEN_GROUND_M, 1], // crop
    [OPEN_GROUND_M, 1], // built
    [OPEN_GROUND_M, 1], // bare
    [0.02, 1], // snow
    [OPEN_GROUND_M, 1], // water
    [OPEN_GROUND_M, 1], // wetland
    [0.06, 0.3], // mangrove
    [OPEN_GROUND_M, 1], // moss
    [OPEN_GROUND_M, 1], // sand
    [OPEN_GROUND_M, 1], // ground
    [OPEN_GROUND_M, 1], // heath
    [OPEN_GROUND_M, 1],
];

/**
 * Per land cover class: how far it turns to straw where the grass is all
 * brown, and to bare soil and twigs where the broadleaf trees are all bare
 * (fields lie ploughed for as long). A wood keeps its conifers' share green.
 */
const WINTER_TAKE: ReadonlyArray<readonly [number, number]> = [
    [0.85, 0], // unknown
    [0, 0.55], // tree
    [0.2, 0.6], // shrub
    [0.85, 0], // grass
    [0, 0.85], // crop
    [0.4, 0], // built
    [0, 0], // bare
    [0, 0], // snow
    [0.85, 0], // water
    [0.75, 0], // wetland
    [0, 0], // mangrove
    [0.6, 0], // moss
    [0, 0], // sand
    [0.7, 0], // ground
    [0.5, 0], // heath
    [0, 0],
];

/** Fresh snow against the palette's snow tone, which stands for old ice and firn. */
export const SNOW_BRIGHTNESS = 1.08;

/** The take of a cover class; both stages. */
export const SNOW_TAKE_PARS = `
  const vec2 SNOW_TAKE[${SNOW_TAKE.length}] = vec2[${SNOW_TAKE.length}](
    ${SNOW_TAKE.map(([h, most]) => `vec2(${f(h)}, ${f(most)})`).join(', ')});

  vec2 snowTakeOf(float coverClass) {
    return SNOW_TAKE[clamp(int(floor(coverClass + 0.5)), 0, ${SNOW_TAKE.length - 1})];
  }

  const vec2 WINTER_TAKE[${WINTER_TAKE.length}] = vec2[${WINTER_TAKE.length}](
    ${WINTER_TAKE.map(([straw, soil]) => `vec2(${f(straw)}, ${f(soil)})`).join(', ')});

  vec2 winterTakeOf(float coverClass) {
    return WINTER_TAKE[clamp(int(floor(coverClass + 0.5)), 0, ${WINTER_TAKE.length - 1})];
  }
`;

/**
 * Fragment side. The height of the snow is looked up per pixel, not per
 * vertex: a far facet reaches from a bare valley to a deep snowfield, and
 * interpolating the snow across it would bring the snow line down to the
 * valley floor. Altitude and sun do interpolate.
 */
export const SNOW_PARS_FRAGMENT = `
  uniform float uSnowOn;
${SNOW_LOOKUP}
${SNOW_SHARE}
${WINTER_COLOUR_PARS}
  varying vec3 vSnowAt;
  varying float vSnowSun;
  varying vec2 vSnowTake;
  varying vec2 vWinterTake;

  /** Share of the ground under snow: take is snowTakeOf its cover, up the up part of its normal. */
  float snowCover(vec2 take, float up) {
    return snowShare(snowDepthAt(vSnowAt, vSnowSun), take, up);
  }
`;

/**
 * Snow on what stands or lies on the ground - roofs, trees, roads, runways -
 * for materials built with `snow`, under GROUND_SNOW. Its height is looked up
 * per vertex: such a thing is small, or as level as the ground beside it.
 */
export interface ObjectSnow {
    /** The snow height, metres, that hides it. */
    hiddenAtM: number;
    /** The most of it snow can hide, 0..1: a road is cleared and driven on. */
    most: number;
    /** The same where the material's second tone shows. */
    mostSecond?: number;
    /** How far it turns to straw, and to bare soil, in a hard winter: grass strips and banks. */
    winter?: readonly [number, number];
}

/** Snow on lake ice: the wind keeps some of it swept. */
export const LAKE_SNOW: ObjectSnow = { hiddenAtM: 0.06, most: 0.9 };

/** Vertex side of ObjectSnow. The program must know uSunDir, uSunAmbient and uSunDirect (SNOW_SUN_PARS). */
export const SNOW_OBJECT_PARS_VERTEX = `
#ifdef GROUND_SNOW
${SNOW_EXPOSURE}
${SNOW_LOOKUP}
  uniform vec3 uSnowColor;
  /** Snow height, up part of the normal. */
  varying vec2 vSnowSpot;
  /** The snow's colour in this light. */
  varying vec3 vSnowLit;
  /** The winter colours to take on; see winterColour. */
  uniform vec2 uWinterTake;
  varying vec2 vWinter;

  /** Where a camera-relative point is: scene x, altitude, scene z. */
  vec3 snowPlace(vec3 cameraRelative) {
    vec3 at = cameraRelative + uRenderOrigin;
    return vec3(at.x, at.y + uSnowOriginAlt + earthDrop(at.xz), at.z);
  }

  /** Lit as the land shader lights the snow beside it, so the two are one white. */
  void setSnow(vec3 cameraRelative, vec3 n) {
    vSnowSpot = vec2(0.0);
    vSnowLit = vec3(0.0);
    vWinter = vec2(0.0);
    if (uSnowOn > 0.5) {
      vec3 at = snowPlace(cameraRelative);
      vSnowSpot = vec2(snowDepthAt(at, snowExposure(n, at.xz)), n.y);
      if (uWinterTake.x + uWinterTake.y > 0.0) {
        vWinter = uWinterTake * winterAt(at).xy;
      }
      vSnowLit = uSnowColor * (uSunAmbient * mix(0.3, 1.0, 0.5 + 0.5 * n.y)
          + uSunDirect * pow(max(dot(n, uSunDir), 0.0), 2.2));
    }
  }
#endif
`;

/** The sun's uniforms, for a vertex program that has no other use for them. */
export const SNOW_SUN_PARS = `
#ifdef GROUND_SNOW
  uniform vec3 uSunDir;
  uniform vec3 uSunAmbient;
  uniform vec3 uSunDirect;
#endif
`;

/** Fragment side: objectSnow is the share under snow, of the second tone where second is 1. */
export const SNOW_OBJECT_PARS_FRAGMENT = `
#ifdef GROUND_SNOW
${SNOW_SHARE}
${WINTER_COLOUR_PARS}
  varying vec2 vWinter;
  /** ObjectSnow: hiddenAtM, most, mostSecond. */
  uniform vec3 uSnowTake;
  varying vec2 vSnowSpot;
  varying vec3 vSnowLit;

  float objectSnow(float second) {
    return snowShare(vSnowSpot.x, vec2(uSnowTake.x, mix(uSnowTake.y, uSnowTake.z, second)), vSnowSpot.y);
  }
#endif
`;
