/**
 * Small stone, shrub, bush and tree billboards over a tile's
 * already-baked bare/open-ground facets - the same "no new bake stage" trick
 * treeBillboards.ts uses: a tile that streams in with a natural,
 * non-forested ground class can be scattered the moment it decodes, entirely
 * at runtime, straight from PtmTile.landAttrs. This file holds the rules
 * (densities, the green split, the rock quad); treeScatter.ts scatters them.
 *
 * Each candidate point picks rock, shrub, bush or tree by how green the
 * facet's own baked ground colour is (see greenSplit): a neutral/tan patch
 * stays all rock, a mildly green one grows mostly shrubs with the odd rock,
 * a more solidly green patch starts mixing in bushes - a step up in size
 * between a shrub and a full tree - and once it leans green enough to read
 * as proper growth it starts mixing in the occasional full tree too (but
 * nothing at all grows on mapped grass, see growsOnGreen) - the
 * same per-triangle tint used to tint every sprite kind once picked (see
 * tints/groundRatio mixing, shared with treeBillboards.ts). Shrubs, bushes
 * and trees here reuse the exact same Species sprites and tree meshes as
 * treeBillboards.ts's own forest/shrubland classes (TREE_CLASS/SHRUB_CLASS)
 * - this is a second,
 * independent source of vegetation instances for facets landcover never
 * classified as forest/shrubland in the first place, not a replacement for
 * it.
 *
 * Deliberately excludes anything already classified as forest/shrubland (a
 * clearing inside a wood would double up with the canopy above it),
 * farmland, built-up area, sand (beach already reads as bare) and
 * water/wetland/snow - see OPEN_GROUND_CLASSES. Roads and runways are
 * excluded the same way trees are, via the caller's exclusion callback (see
 * treeScatter.ts, which scatters both from the same
 * road/airfield masks).
 */

import * as THREE from 'three';

// TerrainClass values spelled out: it is a `const enum`, and the tsx test
// runner leaves an imported const-enum binding undefined (see tileMesh.ts's
// GROUND_CLASS / treeBillboards.ts's TREE_CLASS for the same workaround).
// Deliberately excludes TerrainClass.Unknown (0, no cover bake for this
// facet - see tones.ts): it shows up on nearly every tile (any facet a cover
// source doesn't cover, not just a fully unbaked region), so including it
// here made terrainEntity.ts's treeSource gate below match almost every
// resident tile at once - a burst of simultaneous attachTrees() calls (atlas
// builds, road loads, per-tile synchronous mesh building) that stalled the
// whole reconcile loop to a crawl. Keeping this to real classified ground
// keeps that gate selective, at the cost of a cover-data gap (e.g. the known
// Sentinel-2 hole over Gran Canaria) staying bare until it is re-baked.
export const OPEN_GROUND_CLASSES = new Set<number>([
    3, // Grass
    6, // Bare
    11, // Moss
    13, // Ground
]);

// TerrainClass.Grass, spelled out like the rest.
const GRASS_CLASS = 3;

/**
 * Whether open ground of a class grows shrubs, bushes and lone trees where it
 * is green. Not grass: meadow, lawn, garden and pasture are mapped as that
 * because nothing else stands on them. Its bare patches keep their rocks.
 */
export function growsOnGreen(cls: number): boolean {
    return cls !== GRASS_CLASS;
}

/**
 * Every class this file ever scatters onto, exposed so terrainEntity.ts's
 * upload callback can decide whether a tile needs attachTrees() called on it
 * at all (see its `treeSource` gate) without duplicating this file's class
 * list - a tile with zero Tree triangles used to skip attachTrees()
 * entirely, which silently starved pure open-ground tiles of clutter too
 * once this scatter was folded into the same call.
 */
export const CLUTTER_ELIGIBLE_CLASSES: ReadonlySet<number> = OPEN_GROUND_CLASSES;

/** One clutter instance (rock, shrub or tree) per this many square metres of eligible ground at zero green bias - denser than a forest since most of what this spacing governs is tiny (see STONE_HALF_WIDTH_M/STONE_HEIGHT_M). Actual spacing tightens further on green ground - see GREEN_DENSITY_BOOST. */
export const CLUTTER_SPACING_M2 = 35;
/**
 * How much denser clutter gets as a facet's green bias rises to 1 - e.g. 1.5
 * means fully green ground gets 2.5x the instance density of bare/tan
 * ground. Applied on top of the rock/shrub/tree split (see greenSplit), so
 * grassy ground doesn't just trade rocks for shrubs one-for-one, it visibly
 * grows more stuff overall, the way a real meadow is denser with vegetation
 * than a stony patch is with rocks.
 */
export const GREEN_DENSITY_BOOST = 3;
/**
 * Last-resort safety valve, not a density knob - same reasoning as
 * treeBillboards.ts's TOTAL_TREE_SAFETY_CAP: the mesh builders build every
 * instance's matrix in one synchronous pass, so this also bounds how long
 * that pass can run for a tile with a lot of open ground.
 */
export const TOTAL_CLUTTER_SAFETY_CAP = 6000;
const STONE_HALF_WIDTH_M = 0.45;
export const STONE_HEIGHT_M = 0.7;
/** A rock's instance scale is 0.6 plus up to this. */
export const STONE_SCALE_MIN = 0.6;
export const STONE_SCALE_JITTER = 0.7;

/**
 * How strongly a facet's baked colour has to lean green before it grows
 * anything at all instead of staying rock, and how sharply that switches
 * over. `greenBias` is 0 for a neutral/grey/tan colour (all rocks) and rises
 * toward 1 the further green sits above red and blue; a real grassy tint
 * only has to lean mildly green to already read as "growing something", so
 * the divisor is small rather than requiring saturated green. Smaller than
 * the original tuning so more of what "open ground" actually looks like
 * (a lot of it is at least a little green) grows something - see
 * GREEN_DENSITY_BOOST for making that growth visibly denser, too.
 */
const GREEN_BIAS_DIVISOR = 0.09;
/** greenBias above which a shrub-worthy patch starts mixing in the odd full tree - grassland scattered with the occasional lone tree, not a shrub-only scrubland. */
const GREEN_TREE_THRESHOLD = 0.45;
/** Of the green portion at greenBias = 1, the largest share that goes to trees rather than shrub/bush - grassland stays shrub/bush-dominant even at full green, it doesn't flip to forest. */
const GREEN_TREE_MAX_SHARE = 0.5;
/** greenBias above which the remaining (non-tree) share starts mixing in bushes - lower than the tree threshold, so bushes are the mid-green step between plain shrub and full tree. */
const GREEN_BUSH_THRESHOLD = 0.2;
/** Of the non-tree portion at greenBias = 1, the largest share that goes to bushes rather than shrubs. */
const GREEN_BUSH_MAX_SHARE = 0.45;

export interface GreenSplit {
    /** 0..1, this candidate's odds of growing anything at all (vs. staying a rock). */
    pGreen: number;
    /** 0..1, given it grows something, its odds of being a full tree. */
    pTreeGivenGreen: number;
    /** 0..1, given it grows something and isn't a tree, its odds of being a bush rather than a plain shrub. */
    pBushGivenNotTree: number;
}

/** How a facet's sampled ground colour splits a candidate point between rock, shrub, bush and tree - see the constants above. */
export function greenSplit(r: number, g: number, b: number): GreenSplit {
    const pGreen = Math.min(Math.max((g - Math.max(r, b)) / GREEN_BIAS_DIVISOR, 0), 1);
    const pTreeGivenGreen = Math.min(Math.max(
        (pGreen - GREEN_TREE_THRESHOLD) / (1 - GREEN_TREE_THRESHOLD), 0), 1) * GREEN_TREE_MAX_SHARE;
    const pBushGivenNotTree = Math.min(Math.max(
        (pGreen - GREEN_BUSH_THRESHOLD) / (1 - GREEN_BUSH_THRESHOLD), 0), 1) * GREEN_BUSH_MAX_SHARE;
    return { pGreen, pTreeGivenGreen, pBushGivenNotTree };
}

/** One rock's quad, for the same billboard shader as the trees. */
export function buildStoneQuadGeometry(): THREE.BufferGeometry {
    const hw = STONE_HALF_WIDTH_M;
    const h = STONE_HEIGHT_M;
    // Four corners and an index, as the trees' quad: the vertex program runs
    // once per corner, not twice for the shared two.
    const positions = new Float32Array([
        -hw, 0, 0, hw, 0, 0, hw, h, 0, -hw, h, 0,
    ]);
    // v=1 at the ground vertices, v=0 at the top — matches the atlas, whose
    // cells are drawn ground-up (see stoneAtlas.ts / stoneSprites.ts).
    const uvs = new Float32Array([
        0, 1, 1, 1, 1, 0, 0, 0,
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    return geometry;
}
