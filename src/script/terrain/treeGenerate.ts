/**
 * The instances of a scatter patch (treeScatter.ts), generated in hash order:
 * the part of ScatterCell.materialize that touches no scene, so
 * scatterWorker.ts can do it off the main thread.
 */

import { ROCK_SHAPE_COUNT } from '../scene/vegetation/stoneSprites';
import { Species } from '../scene/vegetation/treeSprites';
import { STONE_SCALE_JITTER, STONE_SCALE_MIN, greenSplit, growsOnGreen } from './stones';
import {
    BUSH_SCALE, HEATH_CLASS, MANGROVE_CLASS, SHRUB_CLASS, SHRUB_SCALE, forestSpecies, loneTreeSpecies, spacingOf,
} from './treeBillboards';

/** What a patch's instances are generated from. */
export interface PatchSpec {
    /** Land triangles, nine coordinates each in quanta of `quantScale` metres, and twelve attribute bytes. */
    positions: ArrayLike<number>;
    attrs: Uint8Array;
    quantScale: number;
    /** The patch's triangles among them; without it, all of them. */
    tris?: Uint32Array;
    /** Expected instances up to and including each of the patch's triangles, ascending. */
    cdf: Float64Array;
    count: number;
    offset: number;
    seed: number;
    tropicality: number;
    /** Whether plants and rocks are wanted: each needs its atlas. */
    veg: boolean;
    rocks: boolean;
}

export type EmitInstance = (
    rock: boolean, x: number, y: number, z: number, scale: number, kind: number, nx: number, ny: number, nz: number,
    r: number, g: number, b: number, a: number, hash: number,
) => void;

/**
 * Emit instances [from, to) of a patch, but for the `excluded` ones; returns
 * where it got to, short of `to` once `deadlineMs` has passed. Where
 * `lowOnly`, trees are shrubs; open ground under `onGrass` grows only its rocks.
 */
export function generateInstances(
    spec: PatchSpec, from: number, to: number, emit: EmitInstance,
    excluded?: (x: number, z: number, y: number) => boolean, lowOnly?: (x: number, z: number) => boolean,
    deadlineMs = Infinity, onGrass?: (x: number, y: number, z: number) => boolean,
): number {
    const { positions: pos, attrs, quantScale: q, cdf, tropicality } = spec;
    const total = cdf.length > 0 ? cdf[cdf.length - 1] : 0;
    let i = from;
    for (; i < to; i++) {
        if (((i - from) & 255) === 255 && performance.now() >= deadlineMs) {
            break;
        }
        const u = fract(radicalInverse(i) + spec.offset) * total;
        const k = upperBound(cdf, u);
        const lo = k > 0 ? cdf[k - 1] : 0;
        const r1 = Math.min(Math.max((u - lo) / Math.max(cdf[k] - lo, 1e-12), 0), 1);
        // Per-instance random numbers: one integer hash of the
        // instance, salted per use - a sine hash each was most of the cost.
        const s = Math.imul(i + 1, 0x9e3779b1) ^ spec.seed;
        const r2 = rand(s, 1);
        const t = spec.tris ? spec.tris[k] : k;
        const v = t * 9;
        const ax = pos[v] * q, ay = pos[v + 1] * q, az = pos[v + 2] * q;
        const bx = pos[v + 3] * q, by = pos[v + 4] * q, bz = pos[v + 5] * q;
        const cx = pos[v + 6] * q, cy = pos[v + 7] * q, cz = pos[v + 8] * q;
        // Uniform in the triangle (Osada et al.).
        const sr1 = Math.sqrt(r1);
        const wa = 1 - sr1, wb = sr1 * (1 - r2), wc = sr1 * r2;
        const x = wa * ax + wb * bx + wc * cx;
        const y = wa * ay + wb * by + wc * cy;
        const z = wa * az + wb * bz + wc * cz;
        if (excluded?.(x, z, y)) {
            continue;
        }
        const a = t * 12;
        const cls = attrs[a + 3];
        const tr = attrs[a] / 255, tg = attrs[a + 1] / 255, tb = attrs[a + 2] / 255;
        const pick = rand(s, 2);
        let species = -1;
        let shape = -1;
        if (spacingOf(cls) > 0) {
            // Heath: mostly heather-sized shrubs, one clump in four a
            // gorse or broom bush.
            species = cls === SHRUB_CLASS ? Species.SHRUB
                : cls === HEATH_CLASS ? (pick < 0.25 ? Species.BUSH : Species.SHRUB)
                    : cls === MANGROVE_CLASS ? Species.MANGROVE
                        : forestSpecies(pick, rand(s, 8), tropicality);
        } else {
            const { pGreen, pTreeGivenGreen, pBushGivenNotTree } = greenSplit(tr, tg, tb);
            if (growsOnGreen(cls) && rand(s, 3) < pGreen) {
                if (onGrass?.(x, y, z)) {
                    continue;
                }
                // A tree, else a bush or a plain shrub: a gradient from
                // bare ground through scrub to the odd lone tree.
                species = rand(s, 4) < pTreeGivenGreen
                    ? loneTreeSpecies(pick, rand(s, 8), tropicality)
                    : rand(s, 5) < pBushGivenNotTree ? Species.BUSH : Species.SHRUB;
            } else {
                shape = Math.min(Math.floor(pick * ROCK_SHAPE_COUNT), ROCK_SHAPE_COUNT - 1);
            }
        }
        // Under a power line nothing grows past POWER_CLEARANCE_MAX_M: a shrub is about 3 m.
        if (species >= 0 && species !== Species.SHRUB && lowOnly?.(x, z)) {
            species = Species.SHRUB;
        }
        // Facet normal, pointing up (tile axes: +X east, +Y up, +Z south).
        let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const nSign = (ny < 0 ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1);
        nx *= nSign; ny *= nSign; nz *= nSign;
        const hash = (i + 0.5) / spec.count;
        const jitter = rand(s, 6);
        const shade = rand(s, 7);
        if (species >= 0 && spec.veg) {
            // A little scale jitter reads as size variation without
            // per-species geometry.
            const scale = (0.85 + jitter * 0.3)
                * (species === Species.SHRUB ? SHRUB_SCALE : species === Species.BUSH ? BUSH_SCALE : 1);
            // a = lighter/darker variation; the shader mixes the ground
            // colour 50:50 with the palette green.
            emit(false, x, y, z, scale, species, nx, ny, nz, tr, tg, tb, (0.3 + shade * 0.3) * 0.72, hash);
        } else if (shape >= 0 && spec.rocks) {
            emit(true, x, y, z, STONE_SCALE_MIN + jitter * STONE_SCALE_JITTER, shape, nx, ny, nz, tr, tg, tb,
                (0.35 + shade * 0.35) * 0.9, hash);
        }
    }
    return i;
}

/** The base-2 radical inverse of `i`: its bits mirrored about the binary point, in [0, 1). */
export function radicalInverse(i: number): number {
    let b = i >>> 0;
    b = ((b & 0x55555555) << 1) | ((b >>> 1) & 0x55555555);
    b = ((b & 0x33333333) << 2) | ((b >>> 2) & 0x33333333);
    b = ((b & 0x0f0f0f0f) << 4) | ((b >>> 4) & 0x0f0f0f0f);
    b = ((b & 0x00ff00ff) << 8) | ((b >>> 8) & 0x00ff00ff);
    b = (b << 16) | (b >>> 16);
    return (b >>> 0) / 4294967296;
}

/** A uniform number in [0, 1) from instance hash `s` and a per-use `salt` (a murmur3 finaliser). */
function rand(s: number, salt: number): number {
    let h = (s ^ Math.imul(salt, 0x85ebca6b)) >>> 0;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function fract(x: number): number {
    return x - Math.floor(x);
}

/** The first index of `cdf` (ascending) above `u`, clamped to the last. */
function upperBound(cdf: Float64Array, u: number): number {
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cdf[mid] > u) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    return lo;
}
