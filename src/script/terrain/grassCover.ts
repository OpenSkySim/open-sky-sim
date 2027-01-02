/**
 * Whether a point of a tile stands on mapped grass, for the scatter.
 *
 * A leaf's land-use polygons are triangles of their own, laid over ground
 * that runs on underneath them (tools/bake/buildTile.ts). The grass itself
 * grows nothing (stones.ts growsOnGreen), but the ground under it does not
 * know it is covered: its shrubs and lone trees came up through the meadow.
 */

import type { PtmTile } from './ptm';

// TerrainClass.Grass, spelled out: a `const enum` is undefined under the tsx test runner.
const GRASS_CLASS = 3;
/**
 * A grid cell in quanta: 64 a side over all an Int16 holds, whatever the tile's
 * size. In metres, one facet of a coarse tile filled millions of cells.
 */
const CELL_Q = 1024;
const CELLS = 65536 / CELL_Q;

/** A tile's grass triangles, nine coordinates each in quanta of `quantScale` metres. */
export interface GrassCover {
    quantScale: number;
    positions: Int16Array;
}

export type OnGrass = (x: number, y: number, z: number) => boolean;

/** The grass laid on a tile's land; undefined without any. */
export function grassCoverOf(tile: Pick<PtmTile, 'landPositions' | 'landAttrs' | 'quantScale'>): GrassCover | undefined {
    const { landPositions, landAttrs, quantScale } = tile;
    let n = 0;
    for (let a = 3; a < landAttrs.length; a += 12) {
        n += landAttrs[a] === GRASS_CLASS ? 1 : 0;
    }
    if (n === 0) {
        return undefined;
    }
    const positions = new Int16Array(n * 9);
    for (let t = 0, out = 0; t * 12 < landAttrs.length; t++) {
        if (landAttrs[t * 12 + 3] === GRASS_CLASS) {
            for (let c = 0; c < 9; c++) {
                positions[out++] = landPositions[t * 9 + c];
            }
        }
    }
    return { quantScale, positions };
}

/** The test for `cover`; points in the tile's own axes, metres. */
export function buildOnGrass(cover: GrassCover): OnGrass {
    const { positions: p, quantScale: q } = cover;
    // Seen along the axis nearest the tile's up: far from the bake's origin that is not y.
    const facing = [0, 0, 0];
    for (let v = 0; v < p.length; v += 9) {
        const ax = p[v + 3] - p[v], ay = p[v + 4] - p[v + 1], az = p[v + 5] - p[v + 2];
        const bx = p[v + 6] - p[v], by = p[v + 7] - p[v + 1], bz = p[v + 8] - p[v + 2];
        facing[0] += Math.abs(ay * bz - az * by);
        facing[1] += Math.abs(az * bx - ax * bz);
        facing[2] += Math.abs(ax * by - ay * bx);
    }
    const up = facing.indexOf(Math.max(...facing));
    const U = up === 0 ? 1 : 0, V = up === 2 ? 1 : 2;

    const grid = new Map<number, number[]>();
    const key = (cu: number, cv: number) => cu * CELLS + cv;
    const cell = (quanta: number) => Math.floor((quanta + 32768) / CELL_Q);
    for (let v = 0; v < p.length; v += 9) {
        const us = [p[v + U], p[v + 3 + U], p[v + 6 + U]], vs = [p[v + V], p[v + 3 + V], p[v + 6 + V]];
        for (let cu = cell(Math.min(...us)); cu <= cell(Math.max(...us)); cu++) {
            for (let cv = cell(Math.min(...vs)); cv <= cell(Math.max(...vs)); cv++) {
                const list = grid.get(key(cu, cv));
                if (list) {
                    list.push(v);
                } else {
                    grid.set(key(cu, cv), [v]);
                }
            }
        }
    }
    return (x, y, z) => {
        const at = [x, y, z];
        const u = at[U] / q, w = at[V] / q;
        const list = grid.get(key(cell(u), cell(w)));
        if (!list) {
            return false;
        }
        const side = (a: number, b: number) =>
            (p[b + U] - p[a + U]) * (w - p[a + V]) - (p[b + V] - p[a + V]) * (u - p[a + U]);
        for (const v of list) {
            const s0 = side(v, v + 3), s1 = side(v + 3, v + 6), s2 = side(v + 6, v);
            if ((s0 >= 0 && s1 >= 0 && s2 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0)) {
                return true;
            }
        }
        return false;
    };
}
