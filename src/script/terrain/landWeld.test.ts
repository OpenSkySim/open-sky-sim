import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { weldLand } from './landWeld';

/** A bumpy grid as the bake writes it: per-facet normals, colours that blend, a hard-edged field in the middle. */
function soup(cells: number) {
    const n = cells * cells * 6;
    const positions = new Int16Array(n * 3);
    const normals = new Int8Array(n * 4);
    const attrs = new Uint8Array(n * 4);
    const sizes = new Uint16Array(n);
    let v = 0;
    for (let y = 0; y < cells; y++) {
        for (let x = 0; x < cells; x++) {
            const field = x > cells / 3 && x < cells / 2;
            for (const tri of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]]) {
                const facet = v / 3;
                for (const [dx, dy] of tri) {
                    const px = x + dx, py = y + dy;
                    positions.set([px * 100, (px * 7 + py * 13) % 50, py * 100], v * 3);
                    normals.set([facet * 37 % 90, 100, facet * 11 % 70, 0], v * 4);
                    attrs.set(field ? [200, 180, 20, 4] : [px * 5 % 256, py * 3 % 256, 40, 13], v * 4);
                    sizes[v++] = field ? 40000 : 0;
                }
            }
        }
    }
    return { positions, normals, attrs, sizes, n };
}

describe('weldLand', () => {
    for (const leaderLast of [false, true]) {
        it(`draws every triangle as the soup did, led by its ${leaderLast ? 'last' : 'first'} corner`, () => {
            const s = soup(40);
            const w = weldLand(s.positions, s.normals, s.attrs, s.sizes, leaderLast);
            const corner = (v: number) => [...s.positions.subarray(v * 3, v * 3 + 3), ...s.attrs.subarray(v * 4, v * 4 + 4), s.sizes[v]].join();
            const facing = (v: number) => s.normals.subarray(v * 4, v * 4 + 3).join();
            for (let t = 0; t < s.n; t += 3) {
                const drawn = [0, 1, 2].map(k => w.source[w.indices[t + k]]);
                assert.equal(facing(drawn[leaderLast ? 2 : 0]), facing(t), `normal of ${t / 3}`);
                const want = [0, 1, 2].map(k => corner(t + k));
                const got = drawn.map(corner);
                const turn = want.indexOf(got[0]);
                assert.deepEqual(got, [0, 1, 2].map(k => want[(turn + k) % 3]), `corners and winding of ${t / 3}`);
            }
        });
    }

    it('keeps about one vertex a triangle', () => {
        const s = soup(60);
        const w = weldLand(s.positions, s.normals, s.attrs, s.sizes);
        assert.ok(w.vertices < s.n / 3 * 1.15, `${w.vertices} for ${s.n / 3} triangles`);
    });
});
