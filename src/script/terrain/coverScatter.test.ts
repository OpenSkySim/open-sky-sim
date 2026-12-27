import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { scatterTileFromCover } from './coverScatter';
import { PtmTile } from './ptm';
import { PTX_NO_DATA, PTX_WATER } from './ptx';

const TREE = 1, GRASS = 3, BUILT = 255 - 200;

/** A 1000-unit square of two facets, x east and z south, under a 16-texel texture. */
function fixture(clsAt: (x: number, y: number) => number) {
    const size = 16;
    const texels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            texels.set([x, y, 7, clsAt(x, y)], (y * size + x) * 4);
        }
    }
    const h = 500;
    const tile = {
        landPositions: Int16Array.from([-h, 0, -h, -h, 0, h, h, 100, h, -h, 0, -h, h, 100, h, h, 100, -h]),
        landAttrs: new Uint8Array(24).fill(13), landNormals: new Int8Array(24),
    } as unknown as PtmTile;
    const cover = { east: { x: 1e-3, y: 0, z: 0 }, north: { x: 0, y: 0, z: -1e-3 }, k: 0, texels, size };
    return { tile, out: scatterTileFromCover(tile, cover) };
}

function areaOf(t: PtmTile): number {
    let sum = 0;
    const p = t.landPositions;
    for (let v = 0; v < p.length; v += 9) {
        sum += Math.abs((p[v + 3] - p[v]) * (p[v + 8] - p[v + 2]) - (p[v + 6] - p[v]) * (p[v + 5] - p[v + 2])) / 2;
    }
    return sum;
}

describe('scatterTileFromCover', () => {
    it('keeps all of the ground, split to the texture where the class changes and no further', () => {
        const count = (clsAt: (x: number, y: number) => number) => {
            const { tile, out } = fixture(clsAt);
            assert.ok(Math.abs(areaOf(out) / areaOf(tile) - 1) < 0.01);
            assert.equal(out.landPositions.length / 3, out.landAttrs.length / 4);
            return out.landAttrs.length / 12;
        };
        assert.equal(count(() => GRASS), 2);
        const corner = count((x, y) => x < 4 && y < 4 ? TREE : GRASS);
        const all = count((x, y) => (x >> 2) + (y >> 2) & 1 ? TREE : GRASS);
        assert.ok(corner > 2 && corner < all, `${corner} of ${all}`);
    });

    it('gives each facet the class and colour of the texel under it, on the slope', () => {
        const { out } = fixture(x => x < 8 ? TREE : GRASS);
        for (let v = 0; v < out.landAttrs.length; v += 12) {
            const p = out.landPositions.subarray(v / 12 * 9, v / 12 * 9 + 9);
            const x = (p[0] + p[3] + p[6]) / 3;
            assert.equal(out.landAttrs[v + 3], x < 0 ? TREE : GRASS);
            assert.ok(Math.abs(out.landAttrs[v] - (x / 1000 + 0.5) * 16) <= 1.1);
            assert.ok(Math.abs(p[1] - (p[0] + 500) / 10) <= 1);
        }
    });

    it('leaves out water, no data and ground nothing grows on', () => {
        const { out } = fixture((_, y) => y < 4 ? PTX_WATER : y < 8 ? PTX_NO_DATA : y < 12 ? BUILT : TREE);
        assert.ok(out.landAttrs.length > 0);
        for (let i = 3; i < out.landAttrs.length; i += 4) {
            assert.equal(out.landAttrs[i], TREE);
        }
    });
});
