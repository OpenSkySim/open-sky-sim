/**
 * How a tile's scatter splits into patches, and what each may grow: the part
 * of planScatter (treeScatter.ts) that touches no scene, so scatterWorker.ts
 * can do it off the main thread.
 */

import * as THREE from 'three';
import { PtmTile } from './ptm';
import {
    CLUTTER_SPACING_M2, GREEN_DENSITY_BOOST, OPEN_GROUND_CLASSES, STONE_HEIGHT_M, STONE_SCALE_JITTER, STONE_SCALE_MIN,
    TOTAL_CLUTTER_SAFETY_CAP, greenSplit, growsOnGreen,
} from './stones';
import { TOTAL_TREE_SAFETY_CAP, TREE_HEIGHT_M, grownSizeM, hash01, spacingOf, treeSpacingM } from './treeBillboards';

/** The tallest tree instance scale: jitter up to 1.15. */
const TREE_MAX_SCALE = 1.15;
/** The tallest a rock is drawn, grown included: under TREE_MIN_SIZE_PX none of a patch's are. */
export const ROCK_SIZE_M = grownSizeM(STONE_HEIGHT_M, STONE_SCALE_MIN + STONE_SCALE_JITTER);

/** One patch: what a ScatterCell is made of. */
export interface ScatterPatch {
    /** The patch's eligible triangles, by index into the tile's land. */
    tris: Uint32Array;
    /** Expected instances up to and including each of `tris`, ascending. */
    cdf: Float64Array;
    count: number;
    offset: number;
    seed: number;
    /** Bounds of everything the patch can grow, in the tile's metres. */
    centre: [number, number, number];
    radius: number;
    rockSpacingM: number;
    hasVeg: boolean;
}

export interface PatchLayout {
    /** Nothing of the tile grows anything. */
    empty: boolean;
    /** Metres between the vegetation, for the screen-space thinning. */
    vegSpacingM: number;
    patches: ScatterPatch[];
}

/**
 * Which triangles grow what and how many at `densityScale` (the user's
 * density setting), split into `cellsPerSide` squared patches by triangle
 * centroid. Forest and scrub classes scatter at their spacingOf, open ground
 * at CLUTTER_SPACING_M2 boosted by how green it is (see stones.ts), each
 * family capped at its safety cap by thinning every triangle alike.
 */
export function layPatches(
    tile: Pick<PtmTile, 'landPositions' | 'landAttrs' | 'quantScale'>, densityScale: number, cellsPerSide: number,
): PatchLayout {
    const CELLS = cellsPerSide;
    const triCount = tile.landAttrs.length / 12;
    const weight = new Float64Array(triCount);
    const rockWeight = new Float64Array(triCount);
    const area = new Float64Array(triCount);
    const forest = new Uint8Array(triCount);
    let forestSum = 0, clutterSum = 0;
    const pos = tile.landPositions;
    const q = tile.quantScale;
    for (let t = 0; t < triCount; t++) {
        const a = t * 12;
        const cls = tile.landAttrs[a + 3];
        const spacing = spacingOf(cls);
        const open = OPEN_GROUND_CLASSES.has(cls);
        if (spacing === 0 && !open) {
            continue;
        }
        const v = t * 9;
        const abx = (pos[v + 3] - pos[v]) * q, aby = (pos[v + 4] - pos[v + 1]) * q, abz = (pos[v + 5] - pos[v + 2]) * q;
        const acx = (pos[v + 6] - pos[v]) * q, acy = (pos[v + 7] - pos[v + 1]) * q, acz = (pos[v + 8] - pos[v + 2]) * q;
        const crx = aby * acz - abz * acy, cry = abz * acx - abx * acz, crz = abx * acy - aby * acx;
        area[t] = 0.5 * Math.sqrt(crx * crx + cry * cry + crz * crz);
        if (spacing > 0) {
            weight[t] = area[t] / spacing * densityScale;
            forest[t] = 1;
            forestSum += weight[t];
        } else {
            const { pGreen } = greenSplit(tile.landAttrs[a] / 255, tile.landAttrs[a + 1] / 255, tile.landAttrs[a + 2] / 255);
            const all = area[t] / CLUTTER_SPACING_M2 * densityScale * (1 + pGreen * GREEN_DENSITY_BOOST);
            rockWeight[t] = all * (1 - pGreen);
            weight[t] = growsOnGreen(cls) ? all : rockWeight[t];
            clutterSum += weight[t];
        }
    }
    // The caps grow with the user's density so the slider still changes
    // dense tiles instead of all clamping to the same count.
    const forestCap = TOTAL_TREE_SAFETY_CAP * Math.max(1, densityScale);
    const clutterCap = TOTAL_CLUTTER_SAFETY_CAP * Math.max(1, densityScale);
    const forestScale = forestSum > forestCap ? forestCap / forestSum : 1;
    const clutterScale = clutterSum > clutterCap ? clutterCap / clutterSum : 1;

    // Patches over the bounding box of the scattering triangles' centroids.
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const centroidX = new Float64Array(triCount);
    const centroidZ = new Float64Array(triCount);
    for (let t = 0; t < triCount; t++) {
        if (weight[t] <= 0) {
            continue;
        }
        const scale = forest[t] ? forestScale : clutterScale;
        weight[t] *= scale;
        rockWeight[t] *= scale;
        const v = t * 9;
        centroidX[t] = (pos[v] + pos[v + 3] + pos[v + 6]) * q / 3;
        centroidZ[t] = (pos[v + 2] + pos[v + 5] + pos[v + 8]) * q / 3;
        minX = Math.min(minX, centroidX[t]);
        maxX = Math.max(maxX, centroidX[t]);
        minZ = Math.min(minZ, centroidZ[t]);
        maxZ = Math.max(maxZ, centroidZ[t]);
    }
    if (minX > maxX) {
        return { empty: true, vegSpacingM: 0, patches: [] };
    }
    const sx = CELLS / Math.max(maxX - minX, 1e-6), sz = CELLS / Math.max(maxZ - minZ, 1e-6);
    const cellOf = new Int32Array(triCount).fill(-1);
    const sizes = new Uint32Array(CELLS * CELLS);
    for (let t = 0; t < triCount; t++) {
        if (weight[t] <= 0) {
            continue;
        }
        const c = Math.min(CELLS - 1, Math.floor((centroidX[t] - minX) * sx))
            + CELLS * Math.min(CELLS - 1, Math.floor((centroidZ[t] - minZ) * sz));
        cellOf[t] = c;
        sizes[c]++;
    }
    const vegHeightM = grownSizeM(TREE_HEIGHT_M, TREE_MAX_SCALE);
    const patches: ScatterPatch[] = [];
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    const sphere = new THREE.Sphere();
    // Each patch's triangles, in mesh order: a counting sort by patch.
    const start = new Uint32Array(CELLS * CELLS + 1);
    for (let c = 0; c < CELLS * CELLS; c++) {
        start[c + 1] = start[c] + sizes[c];
    }
    const byCell = new Uint32Array(start[CELLS * CELLS]);
    const cursor = start.slice(0, CELLS * CELLS);
    for (let t = 0; t < triCount; t++) {
        if (cellOf[t] >= 0) {
            byCell[cursor[cellOf[t]]++] = t;
        }
    }
    for (let c = 0; c < CELLS * CELLS; c++) {
        if (sizes[c] === 0) {
            continue;
        }
        const tris = new Uint32Array(sizes[c]);
        const cdf = new Float64Array(sizes[c]);
        let n = 0, sum = 0, rockSum = 0, openArea = 0, vegSum = 0;
        box.makeEmpty();
        for (let j = start[c]; j < start[c + 1]; j++) {
            const t = byCell[j];
            sum += weight[t];
            rockSum += rockWeight[t];
            vegSum += weight[t] - rockWeight[t];
            if (!forest[t]) {
                openArea += area[t];
            }
            tris[n] = t;
            cdf[n++] = sum;
            for (let k = 0; k < 3; k++) {
                box.expandByPoint(p.set(pos[t * 9 + k * 3] * q, pos[t * 9 + k * 3 + 1] * q, pos[t * 9 + k * 3 + 2] * q));
            }
        }
        const seed = c * 97.13 + 13.7;
        const whole = Math.floor(sum);
        const count = whole + (hash01(seed) < sum - whole ? 1 : 0);
        if (count === 0) {
            continue;
        }
        box.max.y += vegSum > 0 ? vegHeightM : ROCK_SIZE_M;
        const { center, radius } = box.getBoundingSphere(sphere);
        patches.push({
            tris, cdf, count, offset: hash01(seed + 0.37), seed: Math.floor(hash01(seed + 0.71) * 0x7fffffff),
            centre: [center.x, center.y, center.z], radius,
            rockSpacingM: rockSum > 0 ? Math.sqrt(openArea / rockSum) : 0, hasVeg: vegSum > 0,
        });
    }
    return {
        empty: false,
        // The safety cap thins a dense forest out: the screen-space thinning
        // has to know the spacing it left, or it thins the far trees out
        // again for spacing they no longer have.
        vegSpacingM: treeSpacingM(densityScale) / Math.sqrt(forestScale),
        patches,
    };
}
