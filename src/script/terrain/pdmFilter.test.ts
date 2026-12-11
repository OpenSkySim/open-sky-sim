import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodePdm, encodePdmUncompressed } from './demTile';
import { decodePdm2, encodePdm2, isPdm2 } from './pdmFilter';

/** A rough ridge with a void, a cliff and noise: every predictor branch. */
function terrain(size: number): Float32Array {
    const h = new Float32Array(size * size);
    let seed = 1;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            h[y * size + x] = 300 + 80 * Math.sin(x / 7) * Math.cos(y / 5)
                + (x > size / 2 ? 900 : 0) + rand() * 3;
        }
    }
    h[3 * size + 4] = Number.NaN;
    h[size * size - 1] = Number.NaN;
    return h;
}

describe('pdmFilter', () => {
    it('round-trips PDM1 bit for bit without a step', () => {
        const pdm1 = encodePdmUncompressed(terrain(33), 33, 7.5);
        const pdm2 = encodePdm2(pdm1);
        assert.ok(isPdm2(pdm2));
        assert.deepEqual(decodePdm2(pdm2), pdm1);
    });

    it('keeps every height within half the step, and voids as voids', () => {
        const size = 33;
        const pdm1 = encodePdmUncompressed(terrain(size), size, 0);
        const exact = decodePdm(pdm1);
        const step = 0.1;
        const coarse = decodePdm(encodePdm2(pdm1, step));
        assert.equal(coarse.geometricErrorM, exact.geometricErrorM);
        assert.ok(coarse.quantScale <= step && coarse.quantScale >= exact.quantScale);
        for (let i = 0; i < size * size; i++) {
            if (Number.isNaN(exact.heights[i])) {
                assert.ok(Number.isNaN(coarse.heights[i]), `void lost at ${i}`);
            } else {
                assert.ok(Math.abs(coarse.heights[i] - exact.heights[i]) <= step / 2 + 1e-3, `i=${i}`);
            }
        }
    });

    it('leaves a tile coarser than the step exact', () => {
        const size = 9;
        const h = new Float32Array(size * size);
        h[0] = 60000; // spread so wide one quantisation step is ~0.9 m
        const pdm1 = encodePdmUncompressed(h, size, 0);
        assert.deepEqual(decodePdm2(encodePdm2(pdm1, 0.1)), pdm1);
    });
});
