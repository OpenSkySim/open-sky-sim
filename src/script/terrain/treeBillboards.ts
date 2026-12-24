/**
 * Tree billboards over a tile's already-baked forest facets: the per-class
 * densities and the screen-space thinning. The scatter itself, generated
 * lazily as far as the camera needs it, is treeScatter.ts.
 *
 * No new bake stage or sidecar: `PtmTile.landAttrs` already carries an
 * observed {@link TerrainClass} per land triangle (from the ESA WorldCover
 * cover bake), so a tile that streams in with `TerrainClass.Tree` triangles
 * can be scattered with trees the moment it decodes, entirely at runtime.
 *
 * Species selection has one climate input, the tile's latitude: forest
 * within TROPICS_FULL_DEG of the equator is tropical (rainforest emergents,
 * canopy broadleaves, palms), beyond TROPICS_EDGE_DEG temperate (maple,
 * pine, linden, fir), and mixed in between. Within a biome each tree picks
 * uniformly at random (a deterministic per-instance hash) across its roster
 * - a forest is a mix, not a monoculture per tile. Mangrove is its own class
 * and grows mangroves; a lone tree on open tropical ground is often a
 * savanna acacia. All species share one atlas, so a patch's whole forest is
 * a single InstancedMesh with a per-instance species attribute.
 */

import * as THREE from 'three';
import {
    TREE_MAX_GROW, TREE_MIN_GRAZE, TREE_MIN_SPACING_PX, TREE_RANGE_FADE,
} from '../scene/materials/shaders/treeBillboardVP';
import { Species, TEMPERATE_FOREST, TROPICAL_FOREST } from '../scene/vegetation/treeSprites';
import { TileView } from './tileFrameBounds';
import { TileKey, tileBounds } from './tiling';

// TerrainClass.Tree spelled out: it is a `const enum`, and the tsx test
// runner leaves an imported const-enum binding undefined (see tileMesh.ts's
// GROUND_CLASS for the same workaround).
export const TREE_CLASS = 1;
// TerrainClass.Shrub, same const-enum workaround.
export const SHRUB_CLASS = 2;
// TerrainClass.Mangrove: a coastal forest standing in water, scattered as one.
export const MANGROVE_CLASS = 10;
// TerrainClass.Heath: dwarf shrubs, thinner than scrub.
export const HEATH_CLASS = 14;
/** Shrubland is denser than woodland but each plant is small. */
const SHRUB_SPACING_M2 = 60;
/** Heath is open ground with the odd clump of heather or gorse, not a thicket. */
const HEATH_SPACING_M2 = 180;
export const SHRUB_SCALE = 0.22;
/** A bush reads as a small tree-like clump, between a shrub and a full tree - see stones.ts's greenSplit, the only place that scatters this species today. */
export const BUSH_SCALE = 0.5;

/**
 * One tree per this many square metres of forest-classed triangle area,
 * applied uniformly everywhere - no per-tile scaling, so density does not
 * depend on how much forest a given tile happens to contain. Only leaf tiles
 * get trees at all (see terrainEntity.ts's upload callback); a coarse
 * ancestor tile is routinely resident purely as a cache fallback for an area
 * its own leaf descendants already cover, so giving it trees too was
 * multiplying density by however many LOD levels happened to be cached over
 * the same ground. The only other limit is TOTAL_TREE_SAFETY_CAP below, a
 * last-resort valve, not something that shapes normal density - but tuned
 * with real dense forest in mind: a wide, high-altitude view over
 * continuous woodland can legitimately have several dozen leaf tiles
 * resident at once, and 60 m^2/tree measured 455k total instances and a
 * ~9 FPS frame time over one such area, worse than any one tile's own cap.
 */
const TREE_SPACING_M2 = 200;

/** Every class this scatter grows something on, for terrainEntity.ts's treeSource gate. */
export const TREE_SCATTER_CLASSES: ReadonlySet<number> = new Set([
    TREE_CLASS, SHRUB_CLASS, MANGROVE_CLASS, HEATH_CLASS,
]);

/** Within this many degrees of the equator forest is wholly tropical... */
export const TROPICS_FULL_DEG = 20;
/** ...and beyond this many wholly temperate, the two mixed in between. */
export const TROPICS_EDGE_DEG = 27;

/** The share of a forest at latitude `latDeg` that is tropical, 0..1. */
export function tropicalityAt(latDeg: number): number {
    return Math.min(Math.max((TROPICS_EDGE_DEG - Math.abs(latDeg)) / (TROPICS_EDGE_DEG - TROPICS_FULL_DEG), 0), 1);
}

/** tropicalityAt the centre of tile `id`; 0 (temperate) for a tile with no id. */
export function tileTropicality(id: TileKey | undefined): number {
    if (!id) {
        return 0;
    }
    const b = tileBounds(id);
    return tropicalityAt((b.north + b.south) / 2);
}

function pickFrom(roster: readonly Species[], pick: number): Species {
    return roster[Math.min(Math.floor(pick * roster.length), roster.length - 1)];
}

/**
 * A forest tree's species: from the tropical roster with probability
 * `tropicality` (by `biomePick`), else the temperate one, uniformly by `pick`.
 * Both picks are uniform in [0, 1).
 */
export function forestSpecies(pick: number, biomePick: number, tropicality: number): Species {
    return pickFrom(biomePick < tropicality ? TROPICAL_FOREST : TEMPERATE_FOREST, pick);
}

/** A lone tree on open green ground: in the tropics half of them are savanna acacias. */
export function loneTreeSpecies(pick: number, biomePick: number, tropicality: number): Species {
    if (biomePick < tropicality && pick < 0.5) {
        return Species.ACACIA;
    }
    return forestSpecies(biomePick < tropicality ? pick * 2 - 1 : pick, biomePick, tropicality);
}

/** Square metres per plant for a scattered class, or 0 for one that grows nothing here. */
export function spacingOf(cls: number): number {
    switch (cls) {
        case TREE_CLASS:
        case MANGROVE_CLASS:
            return TREE_SPACING_M2;
        case SHRUB_CLASS:
            return SHRUB_SPACING_M2;
        case HEATH_CLASS:
            return HEATH_SPACING_M2;
        default:
            return 0;
    }
}
/**
 * Last-resort safety valve, not a density knob - see TREE_SPACING_M2. Kept
 * low on purpose: buildTreeMesh builds every instance's matrix in one
 * synchronous pass (no pacing within a single tile), so this is also
 * effectively a ceiling on how long that pass can run - a large tile hitting
 * this cap is a visibly thinner treeline than its true density, not the
 * full-frame stall a much higher cap would risk once it triggers.
 */
export const TOTAL_TREE_SAFETY_CAP = 8000;
const TREE_HALF_WIDTH_M = 5;
export const TREE_HEIGHT_M = 14;

export function hash01(n: number): number {
    const s = Math.sin(n * 12.9898) * 43758.5453;
    return s - Math.floor(s);
}

/**
 * The share of trees the trees view range keeps this far from the camera
 * (see TREE_RANGE_FADE): all of them until the last stretch of the range,
 * none past it. The shader's rule, on the CPU.
 */
export function treeRangeKeep(distanceM: number): number {
    if (treeRangeM === Infinity) {
        return 1;
    }
    return Math.min(1, Math.max(0, (treeRangeM - distanceM) / (TREE_RANGE_FADE * treeRangeM)));
}

/** User-adjustable overall density multiplier, see TerrainEntityOptions.treeDensity. 0 turns trees off entirely. */
export const TREE_DENSITY_MULTIPLIER_MIN = 0;
export const TREE_DENSITY_MULTIPLIER_MAX = 20;
export const TREE_DENSITY_MULTIPLIER_DEFAULT = 1;

export function clampTreeDensityMultiplier(value: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return TREE_DENSITY_MULTIPLIER_DEFAULT;
    }
    return Math.min(TREE_DENSITY_MULTIPLIER_MAX, Math.max(TREE_DENSITY_MULTIPLIER_MIN, value));
}

/** One tree's quad: the billboard shader stands it up facing the camera. */
export function buildTreeQuadGeometry(): THREE.BufferGeometry {
    const hw = TREE_HALF_WIDTH_M;
    const h = TREE_HEIGHT_M;
    // Four corners and an index, not six vertices: every instance runs the
    // whole vertex program per corner, and the shared two are run once.
    const positions = new Float32Array([
        -hw, 0, 0, hw, 0, 0, hw, h, 0, -hw, h, 0,
    ]);
    // v=1 at the ground vertices, v=0 at the treetop — matches the sprite
    // atlas, whose cells are drawn canopy-up (see treeAtlas.ts / treeSprites.ts).
    const uvs = new Float32Array([
        0, 1, 1, 1, 1, 0, 0, 0,
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    return geometry;
}

/** Average metres between a tile's trees at `densityScale` (see TREE_SPACING_M2). */
export function treeSpacingM(densityScale: number): number {
    return Math.sqrt(TREE_SPACING_M2 / Math.max(densityScale, 1e-3));
}

/**
 * A mesh that sets `userData.treeSizeM`, the tallest any of its instances
 * can be drawn (grown included), draws none of them once that is under this
 * many pixels at its near edge (treeInstancesToDraw). The rocks set it: at
 * well under a metre they are sub-pixel a kilometre or two out, where the
 * spacing thinning alone still submitted every one.
 */
export const TREE_MIN_SIZE_PX = 0.5;

/** The tallest a scattered quad `heightM` high, at instance scale up to `maxScale`, is drawn: the thinning may grow it. */
export function grownSizeM(heightM: number, maxScale: number): number {
    return heightM * maxScale * TREE_MAX_GROW;
}

/**
 * A tree mesh's instances stored in the order they survive the thinning for
 * one eye (orderTreesFor), so the ones it keeps are a prefix from anywhere
 * near that eye rather than only at the patch's near edge.
 *
 * The shader keeps a tree while its hash is under the keep fraction at its
 * own distance d, (spacing / (d * pixelAngle))^2 / TREE_MIN_SPACING_PX^2
 * capped at 1, which is hash * d^2 < (spacing / (TREE_MIN_SPACING_PX *
 * pixelAngle))^2: one score per tree against one threshold per frame. Before
 * any order the instances sit in hash order and the near edge's fraction is
 * the prefix, which across a patch a kilometre or two deep submitted three
 * to five trees for every one the shader kept.
 */
interface TreeOrder {
    /**
     * The eye the order was made for, in the tile group's frame: a re-base
     * (FrameShift) moves the tile and the eye together, which is no move.
     */
    eye: THREE.Vector3;
    /** Metres per unit of the tile group's frame: it scales the quantised land up (see PtmTile.quantScale). */
    metresPerUnit: number;
    /** The nearest tree's distance from that eye, in metres. */
    nearM: number;
    /** hash * d^2 of each instance from that eye, ascending: the stored order. */
    scores: Float32Array;
}

/**
 * Past this much slack an order is made again (see treeOrderSlack): the
 * prefix then carries 40 % more trees than the shader can keep.
 */
export const TREE_REORDER_SLACK = 1.4;

const toTile = new THREE.Matrix4();
const point = new THREE.Vector3();
/** For a caller with no TileView of its own at hand. */
const ownView = new TileView();

/**
 * The distance inside which the thinning keeps every tree of a mesh with
 * `spacingM`: where its keep fraction reaches 1. A tree's score (TreeOrder)
 * is under its square exactly when the shader keeps it.
 */
function keepAllWithinM(spacingM: number, pixelAngle: number): number {
    return spacingM / (TREE_MIN_SPACING_PX * pixelAngle);
}

/**
 * How much more than the thinning can keep an order may have to submit
 * from `eye`, at most: (near / (near - moved))^2, with `moved` how far the
 * eye went since the order was made and `near` the larger of the nearest
 * tree's distance then and keepAllWithinM - moved. A tree that was nearer
 * than that scores under the threshold anyway; one farther off is at least
 * near - moved away now, so if it is kept now, it scored under the
 * threshold times this when the order was made. Infinite without an order, for a mesh grown since,
 * or once the eye has gone as far as `near`. `view`, here and below, is
 * `eye` seen from `tileGroup`, for a caller with many meshes of one tile.
 */
export function treeOrderSlack(
    mesh: THREE.InstancedMesh, tileGroup: THREE.Object3D, eye: THREE.Vector3, pixelAngle: number,
    view: TileView = ownView.set(tileGroup, eye),
): number {
    const order = mesh.userData.treeOrder as TreeOrder | undefined;
    const spacingM: number = mesh.userData.treeSpacingM ?? 0;
    if (order === undefined || spacingM <= 0 || pixelAngle <= 0) {
        return Infinity;
    }
    if (order.scores.length < (mesh.userData.treeTotal ?? mesh.count)) {
        // Grown since it was ordered: the new instances are not in the order.
        return Infinity;
    }
    const moved = view.eye.distanceTo(order.eye) * order.metresPerUnit;
    const near = Math.max(order.nearM, keepAllWithinM(spacingM, pixelAngle) - moved);
    if (moved >= near) {
        return Infinity;
    }
    const f = near / (near - moved);
    return f * f;
}

/**
 * Store `mesh`'s instances in the order they survive the thinning seen from
 * `eye` (scene frame), see TreeOrder. A permutation of every instance
 * attribute and one upload of each; the hash travels with its tree
 * (instanceHash), so the trees the shader keeps do not change.
 */
export function orderTreesFor(mesh: THREE.InstancedMesh, tileGroup: THREE.Object3D, eye: THREE.Vector3): void {
    const total: number = mesh.userData.treeTotal ?? mesh.count;
    const geometry = mesh.geometry;
    const hashAttr = geometry.getAttribute('instanceHash') as THREE.InstancedBufferAttribute | undefined;
    if (!hashAttr || total < 2) {
        return;
    }
    // Distances in the scene's frame, in metres, as the shader measures
    // them: the tile group's matrix scales its quantised units up.
    toTile.identity();
    for (let o: THREE.Object3D | null = mesh; o !== null && o !== tileGroup; o = o.parent) {
        toTile.premultiply(o.matrix);
    }
    toTile.premultiply(tileGroup.matrix);
    const local = ownView.set(tileGroup, eye).eye.clone();
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const hashes = hashAttr.array as Float32Array;
    const scores = new Float32Array(total);
    let nearM = Infinity;
    for (let i = 0; i < total; i++) {
        point.set(matrices[i * 16 + 12], matrices[i * 16 + 13], matrices[i * 16 + 14]).applyMatrix4(toTile);
        const d2 = point.distanceToSquared(eye);
        nearM = Math.min(nearM, Math.sqrt(d2));
        scores[i] = hashes[i] * d2;
    }
    const by = sortedByScore(scores);
    permuteInstances(mesh.instanceMatrix, by, 16);
    for (const name of ['instanceShade', 'instanceNormal', 'instanceSpecies', 'instanceHash']) {
        const attr = geometry.getAttribute(name) as THREE.InstancedBufferAttribute | undefined;
        if (attr) {
            permuteInstances(attr, by, attr.itemSize);
        }
    }
    const sorted = new Float32Array(total);
    for (let i = 0; i < total; i++) {
        sorted[i] = scores[by[i]];
    }
    const order: TreeOrder = { eye: local, metresPerUnit: tileGroup.matrix.getMaxScaleOnAxis(), nearM, scores: sorted };
    mesh.userData.treeOrder = order;
}

/**
 * The indices of `scores` (non-negative) in ascending order of score. Each
 * score's float bits (ordered like the scores themselves, for non-negative
 * floats) and its index packed into one exact double, sorted natively: a
 * comparator sort over a patch's thousands of instances took a few
 * milliseconds a patch.
 */
export function sortedByScore(scores: Float32Array): Uint32Array {
    const n = scores.length;
    const bits = new Uint32Array(scores.buffer, scores.byteOffset, n);
    const keys = new Float64Array(n);
    // 2^21 indices; bits * 2^21 + index stays under 2^53.
    for (let i = 0; i < n; i++) {
        keys[i] = bits[i] * 2097152 + i;
    }
    keys.sort();
    const by = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
        by[i] = keys[i] % 2097152;
    }
    return by;
}

function permuteInstances(attr: THREE.BufferAttribute, by: Uint32Array, size: number): void {
    const src = attr.array as Float32Array;
    const out = new Float32Array(by.length * size);
    for (let i = 0; i < by.length; i++) {
        const from = by[i] * size;
        for (let k = 0; k < size; k++) {
            out[i * size + k] = src[from + k];
        }
    }
    src.set(out);
    // The buffer may have room past these (see treeScatter.ts), and growth
    // may have asked for ranges of its own this frame: upload all of these.
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, out.length);
    attr.needsUpdate = true;
}

/**
 * Whether ordering `mesh` for `eye` is worth its upload: the shader drops
 * more than half the trees at the patch's far edge - most of a patch, as
 * the far part holds most of its ground - and the mesh has no order yet or
 * one with more slack than TREE_REORDER_SLACK. A patch the thinning hardly
 * touches keeps nearly everything either way.
 */
export function treeReorderWanted(
    mesh: THREE.InstancedMesh, tileGroup: THREE.Object3D, eye: THREE.Vector3, pixelAngle: number,
    view: TileView = ownView.set(tileGroup, eye),
): boolean {
    const spacingM: number = mesh.userData.treeSpacingM ?? 0;
    if (spacingM <= 0 || pixelAngle <= 0) {
        return false;
    }
    const pixelM = view.farM(view.sphereOf(mesh)) * pixelAngle;
    const spacingPx = spacingM / Math.max(pixelM, 1e-9);
    const keepFar = (spacingPx * spacingPx) / (TREE_MIN_SPACING_PX * TREE_MIN_SPACING_PX);
    return keepFar < 0.5 && treeOrderSlack(mesh, tileGroup, eye, pixelAngle, view) > TREE_REORDER_SLACK;
}

/**
 * How many of the first `count` of `scores` (ascending) are under `bound`.
 * `guess` is the likely answer, last frame's: right or nearly so, it saves
 * the search, whose every step reads another part of another patch's array -
 * over a forest the most expensive thing the terrain did in a frame.
 */
export function countUnder(scores: Float32Array, bound: number, guess: number, count = scores.length): number {
    // Everything before lo is under, nothing from hi on is.
    let lo = 0, hi = Math.min(count, scores.length);
    let at = Math.min(Math.max(guess, 0), hi);
    for (let step = 1; lo < hi && step <= 256; step *= 4) {
        if (at < hi && scores[at] < bound) {
            lo = at + 1;
            at = Math.min(hi, lo + step);
        } else if (at === lo || scores[at - 1] < bound) {
            return at;
        } else {
            hi = at - 1;
            at = Math.max(lo, hi - step);
        }
    }
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (scores[mid] < bound) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

/**
 * How many of a tree mesh's instances the screen-space thinning can keep
 * anywhere in it, seen from `eye` (scene frame) with `pixelAngle` ground
 * metres per pixel per metre of range, as a prefix of the stored instances.
 * The rest are never submitted - their vertex work otherwise, even for the
 * trees the shader drops. With an order (orderTreesFor), the trees scoring
 * under the threshold times the order's slack; without one, the ones under
 * the shader's keep fraction (treeKeepAt) at the mesh's near edge.
 * Without an eye, all of them. `tileGroup` is the tile the mesh belongs to
 * (see nearDistanceInTile).
 */
let treeRangeM = Infinity;

/**
 * The trees view range for every tree material's uTreeRangeM: one shared
 * uniform object, so a range change reaches every patch at once. 0 is
 * unlimited.
 */
export const TREE_RANGE_UNIFORM = { value: 0 };

/** The player's trees view range: trees thin out to none over its last stretch (TREE_RANGE_FADE). Infinity is off. */
export function setTreeRangeM(m: number): void {
    treeRangeM = m;
    TREE_RANGE_UNIFORM.value = Number.isFinite(m) ? m : 0;
}

/** Whether a patch whose near edge is `nearM` off is inside the player's trees view range. */
export function withinTreeRange(nearM: number): boolean {
    return nearM <= treeRangeM;
}

export function treeInstancesToDraw(
    mesh: THREE.InstancedMesh, tileGroup: THREE.Object3D, eye: THREE.Vector3 | undefined, pixelAngle: number,
    tileView?: TileView,
): number {
    const total: number = mesh.userData.treeTotal ?? mesh.count;
    const spacingM: number = mesh.userData.treeSpacingM ?? 0;
    if (eye === undefined) {
        return total;
    }
    const view = tileView ?? ownView.set(tileGroup, eye);
    const sphere = view.sphereOf(mesh);
    const nearM = view.nearM(sphere);
    if (nearM > treeRangeM) {
        return 0;
    }
    if (spacingM <= 0) {
        return total;
    }
    const sizeM: number | undefined = mesh.userData.treeSizeM;
    if (sizeM !== undefined && nearM * pixelAngle * TREE_MIN_SIZE_PX > sizeM) {
        return 0;
    }
    const order = mesh.userData.treeOrder as TreeOrder | undefined;
    if (order !== undefined) {
        const slack = treeOrderSlack(mesh, tileGroup, eye, pixelAngle, view);
        if (!Number.isFinite(slack)) {
            return total;
        }
        const threshold = keepAllWithinM(spacingM, pixelAngle);
        // A hair over, for the float rounding between here and the shader.
        return countUnder(order.scores, threshold * threshold * slack * 1.001, mesh.count);
    }
    const keep = treeKeepAt(nearM, spacingM, pixelAngle, grazeAt(nearM, view.heightM(sphere)));
    // Unordered, the instances sit in hash order (see treeScatter.ts), so
    // the ones the shader keeps anywhere in the patch are those under its
    // keep at the near edge.
    const hashes = mesh.geometry.getAttribute('instanceHash')?.array as Float32Array | undefined;
    return hashes !== undefined
        ? Math.min(total, countUnder(hashes, keep, mesh.count, total))
        : Math.min(total, Math.floor(keep * total));
}

/**
 * The share of a scatter the shader keeps `distanceM` from the camera, both
 * thinnings at once (see treeBillboardVP.ts): the screen-space one for
 * instances `spacingM` apart seen at an elevation whose sine is `graze`
 * (TREE_MIN_GRAZE), and the view range. A tree is kept while its hash is
 * under this.
 */
export function treeKeepAt(distanceM: number, spacingM: number, pixelAngle: number, graze = 1): number {
    const distKeep = treeRangeKeep(distanceM);
    const pixelM = distanceM * pixelAngle;
    if (pixelM <= 0 || spacingM <= 0) {
        return distKeep;
    }
    const spacingPx = spacingM / pixelM;
    const g = Math.min(1, Math.max(TREE_MIN_GRAZE, graze));
    return Math.min(1, distKeep, (spacingPx * spacingPx) * g / (TREE_MIN_SPACING_PX * TREE_MIN_SPACING_PX));
}

/**
 * The largest sine of the elevation (TREE_MIN_GRAZE) at which an eye can see
 * anything in a sphere whose near edge is `nearM` off: `heightM`, the height
 * between the eye and the sphere's farther vertical extreme
 * (TileView.heightM), over the near distance. 1 from inside it.
 */
export function grazeAt(nearM: number, heightM: number): number {
    return nearM <= 0 ? 1 : Math.min(1, heightM / nearM);
}

/**
 * An InstancedMesh over `matrices` (16 floats per instance). Three's own
 * constructor writes an identity matrix per instance with setMatrixAt, which
 * the caller then overwrites: for a tile's tens of thousands of trees and
 * rocks that doubled the main-thread cost of attaching them.
 */
export function instancedMeshOver(
    geometry: THREE.BufferGeometry, material: THREE.Material, matrices: Float32Array,
): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, 0);
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16);
    mesh.count = matrices.length / 16;
    return mesh;
}

/** Instance `s` of a zero-filled matrix array: uniform `scale`, then moved to (x, y, z). */
export function writeScaleTranslate(out: Float32Array, s: number, scale: number, x: number, y: number, z: number): void {
    const o = s * 16;
    out[o] = scale;
    out[o + 5] = scale;
    out[o + 10] = scale;
    out[o + 12] = x;
    out[o + 13] = y;
    out[o + 14] = z;
    out[o + 15] = 1;
}
