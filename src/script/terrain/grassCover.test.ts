import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildOnGrass, grassCoverOf } from './grassCover';
import { layPatches } from './scatterPatches';
import { PatchSpec, generateInstances } from './treeGenerate';

/** Green ground 400 m square with a 200 m square of `cls` laid over its west half's south, in axes turned by `turn`. */
function tile(cls: number, turn: (x: number, y: number, z: number) => number[] = (x, y, z) => [x, y, z]) {
    const pos: number[] = [], attrs: number[] = [];
    const square = (x0: number, z0: number, size: number, y: number, c: number) => {
        for (const [a, b, d] of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]]) {
            for (const [i, j] of [a, b, d]) {
                pos.push(...turn((x0 + i * size) * 2, y * 2, (z0 + j * size) * 2));
                attrs.push(60, 130, 50, c);
            }
        }
    };
    square(0, 0, 400, 0, 13);
    square(0, 0, 200, 1, cls);
    return { landPositions: new Int16Array(pos), landAttrs: new Uint8Array(attrs), quantScale: 0.5 };
}

/** Where plants come up on a tile. */
function plants(t: ReturnType<typeof tile>): number[][] {
    const cover = grassCoverOf(t);
    const out: number[][] = [];
    for (const p of layPatches(t, 1, 1).patches) {
        const spec: PatchSpec = {
            positions: t.landPositions, attrs: t.landAttrs, quantScale: t.quantScale, tris: p.tris, cdf: p.cdf, count: p.count,
            offset: p.offset, seed: p.seed, tropicality: 0, veg: true, rocks: true,
        };
        generateInstances(spec, 0, p.count, (rock, x, y, z) => { if (!rock) out.push([x, y, z]); },
            undefined, undefined, Infinity, cover && buildOnGrass(cover));
    }
    return out;
}

describe('grass laid over the ground', () => {
    it('keeps the ground\'s plants from coming up through it, and only there', () => {
        const inside = (ps: number[][]) => ps.filter(([x, , z]) => x < 200 && z < 200).length;
        const meadow = plants(tile(3));
        assert.equal(inside(meadow), 0);
        assert.ok(meadow.length > 1000, `${meadow.length} plants beside it`);
        assert.ok(inside(plants(tile(4))) > 100, 'a field is not grass');
    });

    it('works where the tile\'s up is another axis', () => {
        for (const turn of [(x: number, y: number, z: number) => [y, x, z], (x: number, y: number, z: number) => [x, z, y]]) {
            const on = buildOnGrass(grassCoverOf(tile(3, turn))!);
            assert.equal(on(...turn(100, 0, 100) as [number, number, number]), true);
            assert.equal(on(...turn(300, 0, 100) as [number, number, number]), false);
        }
    });

    it('costs a coarse tile, hundreds of kilometres across, no more than a leaf', () => {
        const coarse = { ...tile(3), quantScale: 200 };
        const t0 = performance.now();
        const on = buildOnGrass(grassCoverOf(coarse)!);
        assert.ok(performance.now() - t0 < 50);
        assert.equal(on(100 * 400, 0, 100 * 400), true);
        assert.equal(on(300 * 400, 0, 100 * 400), false);
    });

    it('is nothing on a tile without grass', () => {
        assert.equal(grassCoverOf(tile(4)), undefined);
    });
});
