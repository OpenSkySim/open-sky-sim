import { HAZE_PARS_VERTEX } from './haze';
import { WANTS_TIGHT_DEPTH } from '../../../render/tightDepth';
import { COLOUR_ADJUST_PARS } from './colourAdjust';
import { LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX, TIGHT_DEPTH_VERTEX } from './logDepth';
import { SNOW_OBJECT_PARS_VERTEX } from './snow';
import { TILE_DRAW_PARS_VERTEX, TILE_DRAW_VERTEX } from './tileBatch';
import { LEAF_STAGES } from '../../../snow/winter';
import { SEASONAL_SPECIES, SEASON_LEAF_RGB, SEASON_REF_LUMA, SPECIES_COUNT, TREE_VIEW_BAND_LIMITS_DEG, TREE_VIEW_COUNT } from '../../vegetation/treeSprites';

/**
 * Trees closer together on screen than this many pixels are thinned out.
 *
 * A dense forest a few kilometres off packs several trees into every pixel:
 * hundreds of thousands of alpha-tested quads, each a pixel or two wide,
 * drawn over one another for a canopy the eye reads as one texture. Past the
 * distance where a tile's spacing projects to this, each tree is kept with
 * the probability that holds the on-screen spacing there, by its own
 * distance rather than its tile's (a tile is 6-7 km across). Four, not three:
 * at three a far forest still cost ~3 ms of an integrated GPU's vertex work,
 * and the kept trees grow (TREE_MAX_GROW) to cover the same ground.
 */
export const TREE_MIN_SPACING_PX = 4;
/**
 * How much a kept tree may grow to cover for the ones dropped round it: by
 * the square root of what was dropped, so the canopy covers about as much
 * ground, up to this factor.
 */
export const TREE_MAX_GROW = 1.6;
/** A tree near its cut-off shrinks to nothing over this share of the keep fraction, rather than popping. */
const TREE_THIN_FADE = 0.25;
/**
 * Over this last share of the trees view range (uTreeRangeM) the trees thin
 * out to none, so the forest has no hard edge. Within it the screen-space
 * thinning alone sets how many are drawn: it holds them TREE_MIN_SPACING_PX
 * apart on screen at any distance, so a far forest costs about what the
 * screen area it covers does, not what its ground area does.
 */
export const TREE_RANGE_FADE = 0.25;
/** A tree's quad, metres: see treeBillboards.ts's buildTreeQuadGeometry. */
export const TREE_QUAD_WIDTH_M = 10;
export const TREE_QUAD_HEIGHT_M = 14;
/**
 * Point sprites (TreeBillboardPointVertProgram) under this many pixels tall
 * draw as a flat dot of the leaf colour instead of a sprite: the atlas has
 * nothing to show in two or three pixels, and sampling it there only picks
 * transparent texels at random from frame to frame.
 */
export const TREE_POINT_DOT_PX = 3;
/**
 * The screen-space thinning holds trees TREE_MIN_SPACING_PX apart by the
 * screen area their ground covers, not by distance alone: seen at a grazing
 * angle the ground is squashed up the screen by the sine of the view's
 * elevation above it, which packed a far forest's trees many times denser
 * than four pixels apart - most of a view's trees, all on its last few rows.
 * The sine is floored here, for ground seen edge-on or from below.
 */
export const TREE_MIN_GRAZE = 0.05;

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/** Uniforms, attributes and varyings both tree programs share (instanceMatrix aside). */
const TREE_PARS = `
  precision highp float;

  uniform float halfWidth;
  uniform float halfHeight;
  uniform int shadingType;
  uniform vec3 color;
  uniform vec3 uNoonForest;
  uniform vec3 uSunDir;
  uniform vec3 uSunAmbient;
  uniform vec3 uSunDirect;
  /** The player's tree saturation, brightness and hue; see colourAdjust.ts. */
  uniform vec3 uAdjTrees;
  /** Metres between this patch's trees, for the screen-space thinning; 0 keeps them all. */
#ifdef USE_BATCHING
  #define uTreeSpacingM tileDrawA.x
#else
  uniform float uTreeSpacingM;
#endif
  /** The player's trees view range, metres; 0 or less is unlimited. */
  uniform float uTreeRangeM;
${TILE_DRAW_PARS_VERTEX}
${COLOUR_ADJUST_PARS}
  attribute vec4 instanceShade;
  attribute float instanceSpecies;
  /** The tree's thinning hash in [0, 1): its place in the patch's scatter order (treeScatter.ts), carried with it when the instances are reordered (orderTreesFor). */
  attribute float instanceHash;
  attribute vec3 instanceNormal;
  /** The atlas's (cols, rows) of cells, from its texture (see spriteAtlas.ts). */
  uniform vec2 uAtlasGrid;

  varying vec3 vPosition;
  varying vec3 vLeaf;
  varying vec3 vTrunk;
  /** 1 for a broadleaf standing bare. */
  varying float vBare;
${WANTS_TIGHT_DEPTH}
${LOG_DEPTH_PARS_VERTEX}
${HAZE_PARS_VERTEX}
${SNOW_OBJECT_PARS_VERTEX}
`;

/**
 * The tree's base and scale, and the thinning: sets `worldBase` and `s`, or
 * moves the vertex out of the clip volume and returns for a tree it drops.
 * The hash is fixed per tree, so the same trees stay as the camera moves,
 * and the ones no part of the patch can keep are a tail the draw leaves off
 * (treeInstancesToDraw). A dropped tree leaves here, before the lighting
 * and the billboard: the trees cost vertex work, not fill.
 */
const TREE_THIN = `
    vec4 worldBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float s = length(instanceMatrix[0].xyz);
#if __VERSION__ >= 300
    if (uTreeSpacingM > 0.0) {
      float dist = length(cameraPosition - worldBase.xyz);
      float pixelM = dist / (projectionMatrix[1][1] * max(halfHeight, 1.0));
      float spacingPx = uTreeSpacingM / max(pixelM, 1.0e-6);
      // By screen area: see TREE_MIN_GRAZE.
      float graze = clamp(abs(cameraPosition.y - worldBase.y) / max(dist, 1.0e-3), ${f(TREE_MIN_GRAZE)}, 1.0);
      float screenKeep = (spacingPx * spacingPx) * graze / ${f(TREE_MIN_SPACING_PX * TREE_MIN_SPACING_PX)};
      // The trees view range, see TREE_RANGE_FADE.
      float rangeKeep = uTreeRangeM > 0.0
          ? clamp((uTreeRangeM - dist) / (${f(TREE_RANGE_FADE)} * uTreeRangeM), 0.0, 1.0) : 1.0;
      float keep = min(1.0, min(rangeKeep, screenKeep));
      float h = instanceHash;
      float fade = keep > 0.0 ? clamp((keep - h) / (${f(TREE_THIN_FADE)} * keep), 0.0, 1.0) : 0.0;
      if (fade <= 0.0) {
        // Outside the clip volume: never rasterised.
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
      // Grown only for what the screen-space thinning dropped, by what it
      // drops of the trees the range keeps.
      s *= fade * min(${f(TREE_MAX_GROW)}, inversesqrt(max(min(1.0, screenKeep / max(rangeKeep, 1.0e-6)), 1.0e-4)));
    }
#endif
`;

/**
 * Leaf and trunk colour, per tree rather than per pixel: the ground colour
 * mixed 50:50 with the palette green, darkened by the brightness factor,
 * pushed away from its own grey for saturation, and lit exactly the way the
 * terrain is.
 */
const TREE_SHADE = `
    float kind = instanceSpecies;
    vBare = 0.0;
    float tintStage = -1.0;
#ifdef LEAF_FALL
    if (uSnowOn > 0.5) {
      // The trees of a wood drop their leaves one by one, each at its own share.
      float turn = fract(instanceHash * 613.0 + 0.11);
      float seasonal = ${SEASONAL_SPECIES.map((s, i) => `abs(kind - ${f(s)}) < 0.5 ? ${f(i)} : `).join('')}-1.0;
      if (seasonal >= 0.0) {
        float stage = floor(leafStageAt(snowPlace(worldBase.xyz)) + 0.5);
        if (winterAt(snowPlace(worldBase.xyz)).y > turn) stage = 0.0;
        kind = ${f(SPECIES_COUNT)} + seasonal * ${f(LEAF_STAGES)} + stage;
        vBare = stage < 0.5 ? 1.0 : 0.0;
        tintStage = stage;
      }
    }
#endif
    vPosition = vec3(worldBase.x, 0.0, worldBase.z);
    vHazeRay = worldBase.xyz;
    // The sampled ground colour is the baked (daylight) satellite colour, so
    // it is used as a colour *ratio* against a typical forest value and applied
    // to the palette colour: brightness then comes from the palette - which
    // darkens at dusk and night like the terrain's own - and only the local
    // hue/lightness variation comes from the ground under the tree.
    vec3 groundRatio = clamp(instanceShade.rgb / 0.25, 0.3, 2.0);
    vec3 leaf = color * mix(vec3(1.0), groundRatio, 0.5) * instanceShade.a;
    float leafLuma = dot(leaf, vec3(0.299, 0.587, 0.114));
    vLeaf = max(mix(vec3(leafLuma), leaf, 1.6), 0.0);
    vLeaf = adjustColour(vLeaf, uAdjTrees);
    // A seasonal tree's leaves take their stage's colour: the spring green, the autumn yellow and orange.
    if (tintStage >= 0.0) {
      vec3 seasonRGB = ${SEASON_LEAF_RGB.map((t, i) => `tintStage < ${f(i + 0.5)} ? vec3(${t.map(f).join(', ')}) : `).join('')}vec3(0.117, 0.389, 0.197);
      vLeaf = seasonRGB * (leafLuma / ${f(SEASON_REF_LUMA)});
    }

    // Lit exactly the way the terrain is (same sun uniforms, same ambient and
    // direct terms, same facet normal), in absolute terms: the leaves darken
    // at dusk, warm and cool with the sun and brighten by day together with
    // the ground they stand on, and slopes shade by their aspect to the sun.
    vec3 n = normalize(instanceNormal);
    vec3 lit = uSunAmbient * mix(0.4, 1.0, 0.5 + 0.5 * n.y)
        + uSunDirect * pow(max(dot(n, uSunDir), 0.0), 1.69);
    vLeaf *= lit;
    // Trunks are not tinted, so dim them by how far the palette's forest colour
    // has darkened from its noon value, and light them the same way.
    vec3 lumaW = vec3(0.299, 0.587, 0.114);
    vTrunk = lit * clamp(dot(color, lumaW) / max(dot(uNoonForest, lumaW), 0.001), 0.03, 1.0);
#ifdef GROUND_SNOW
    // The slope is baked in the bake's frame, so it turns with the tile (see terrainVP).
    setSnow(worldBase.xyz, normalize(mat3(modelMatrix) * instanceNormal));
    // A tree stands upright on however steep a slope.
    vSnowSpot.y = 1.0;
#endif
`;

/** The tangents of TREE_VIEW_BAND_LIMITS_DEG: the camera's elevation is compared as rise over run, not through an atan per vertex. */
const BAND_TANS = TREE_VIEW_BAND_LIMITS_DEG.map(d => Math.tan(d * Math.PI / 180).toFixed(4));

/**
 * The atlas cell to sample: sets `cellOrigin`, the cell's corner, and
 * `mirror`. Bands of the camera's elevation above the tree, split at
 * TREE_VIEW_BAND_LIMITS_DEG, pick the baked view (0/30/60/75/90 degrees);
 * a kind's views follow one another row-major through the atlas's cells,
 * as treeSprites.ts's atlasCell lays them out. `mirror` flips about half
 * the trees left to right, by their hash, so neighbours of one species are
 * not clones of each other.
 */
const TREE_ATLAS_CELL = `
    vec2 toCam = cameraPosition.xz - worldBase.xz;
    float horizDist = max(length(toCam), 0.001);
    float elevTan = max(cameraPosition.y - worldBase.y, 0.0) / horizDist;
    float view = elevTan < ${BAND_TANS[0]} ? 0.0
        : elevTan < ${BAND_TANS[1]} ? 1.0
        : elevTan < ${BAND_TANS[2]} ? 2.0
        : elevTan < ${BAND_TANS[3]} ? 3.0 : 4.0;
    float cellIndex = kind * ${f(TREE_VIEW_COUNT)} + view;
    float cellRow = floor((cellIndex + 0.5) / uAtlasGrid.x);
    vec2 cellOrigin = vec2(cellIndex - cellRow * uAtlasGrid.x, cellRow) / uAtlasGrid;
    float mirror = step(0.5, fract(instanceHash * 7919.0 + 0.37));
`;

/** One atlas cell's size in uv. */
export const TREE_ATLAS_CELL_UV = '(1.0 / uAtlasGrid)';

/**
 * Billboarded tree with a discrete 5-angle atlas instead of a single
 * always-facing quad: the atlas cell sampled is picked here, per frame, from
 * the camera's elevation angle above the tree - how far down it is looking,
 * not its horizontal orbit angle, since a plane overwhelmingly changes
 * altitude and dive angle over a tree rather than circling it at a fixed
 * height. 0 degrees (eye-level) samples the side silhouette, 90 degrees
 * (looking straight down) samples the tree's plan view. See treeAtlas.ts for
 * the atlas layout this must agree with, and treeSprites.ts for the source
 * art and why elevation, not azimuth, is what picks the view.
 *
 * The quad itself still expands in view space like ImpostorVertProgram, so a
 * tree's silhouette always reads edge-on to the camera; only the texture
 * pasted onto it changes with viewing angle, not the geometry.
 */
export const TreeBillboardVertProgram: string = `
${TREE_PARS}
  varying vec2 vUv;

  void main() {
${TREE_THIN}

    // Billboard about world up, not camera up: using the camera's view-space
    // x/y directly would roll the quad with the aircraft's bank, tilting
    // trees over whenever the plane banks. Instead build a right axis
    // perpendicular to both world up and the line of sight, so the quad
    // always stands vertical in world space regardless of camera roll.
    // The quad's up axis then tilts back so the quad faces the camera:
    // keeping it world-vertical showed it edge-on when looking steeply down,
    // squashing the near trees into slivers radiating from the nadir (and
    // the 60/90 degree top-down sprites onto a quad seen side-on).
    vec3 toCamWorld = cameraPosition - worldBase.xyz;
    vec3 worldUp = vec3(0.0, 1.0, 0.0);
    vec2 toCamH = toCamWorld.xz;
    vec3 rightW;
    if (dot(toCamH, toCamH) > 1e-6) {
      rightW = normalize(cross(worldUp, vec3(toCamH.x, 0.0, toCamH.y)));
    } else {
      // Straight overhead: no horizontal direction, use the camera's right.
      rightW = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]) + vec3(1e-6, 0.0, 0.0));
    }
    vec3 upW = normalize(cross(normalize(toCamWorld), rightW));
    vec3 worldOffset = (rightW * position.x + upW * position.y) * s;

    vec4 viewCenter = viewMatrix * (worldBase + vec4(worldOffset, 0.0));
    // The quad is screen-aligned, so looking steeply down its "up" runs along
    // the ground and the tree's top sits at the base's depth - inside any
    // terrain rising behind it, which slices the sprite away more and more
    // as the pitch grows. A real tree's top is nearer the camera by
    // height * sin(elevation); push the quad toward the camera by that (depth
    // only, so its on-screen size is unchanged).
    float sinElev = clamp((cameraPosition.y - worldBase.y) / max(length(toCamWorld), 0.001), 0.0, 1.0);
    viewCenter.z += position.y * s * sinElev;

${TREE_SHADE}
${TREE_ATLAS_CELL}
    vUv = cellOrigin + vec2(mix(uv.x, 1.0 - uv.x, mirror), uv.y) * ${TREE_ATLAS_CELL_UV};

    vec4 pos = projectionMatrix * viewCenter;
    if (shadingType != 3) {
      pos.x = floor(pos.x / pos.w * halfWidth + 0.5) / halfWidth * pos.w;
      pos.y = floor(pos.y / pos.w * halfHeight + 0.5) / halfHeight * pos.w;
    }
    gl_Position = pos;
    // The depth of its foot, for the whole quad; near ones span too much of theirs.
    float footM = -(viewMatrix * worldBase).z;
    #define TIGHT_DEPTH_FROM (footM > 100.0 ? footM : 0.0)
${LOG_DEPTH_VERTEX}
${TIGHT_DEPTH_VERTEX}
  }
`;

/**
 * A far tree as one point sprite instead of a quad: one vertex run per tree
 * instead of four, for trees a few pixels tall, where the quad's world-up
 * framing and depth push make no visible difference. The sprite is a square
 * as tall as the tree, centred half way up it; the fragment program samples
 * the same atlas cell inside it (TreeBillboardPointFragProgram). Drawn from
 * an InstancedBufferGeometry sharing the quad mesh's instance buffers (see
 * treeScatter.ts), so it needs its own instanceMatrix declaration: three
 * declares it only for an InstancedMesh.
 */
export const TreeBillboardPointVertProgram: string = `
${TREE_PARS}
  attribute mat4 instanceMatrix;
  varying vec2 vCellOrigin;
  varying float vPointPx;
  varying float vMirror;

  void main() {
${TILE_DRAW_VERTEX}
${TREE_THIN}
${TREE_SHADE}
${TREE_ATLAS_CELL}
    vCellOrigin = cellOrigin;
    vMirror = mirror;
    float heightM = ${f(TREE_QUAD_HEIGHT_M)} * s;
    vec4 viewCenter = viewMatrix * (worldBase + vec4(0.0, 0.5 * heightM, 0.0, 0.0));
    vec4 pos = projectionMatrix * viewCenter;
    vPointPx = heightM * projectionMatrix[1][1] * max(halfHeight, 1.0) / max(pos.w, 1.0e-6);
    gl_PointSize = max(vPointPx, 1.0);
    gl_Position = pos;
    // One depth for the whole sprite, so the bound is the depth itself.
    #define TIGHT_DEPTH_FROM pos.w
${LOG_DEPTH_VERTEX}
${TIGHT_DEPTH_VERTEX}
  }
`;
