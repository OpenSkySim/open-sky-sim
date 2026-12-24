import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LAKE_TONE_FLAG, flagLakes } from './lakeLevel';

/** A strip of quads east from x0, `width` across, at the height of each cross-section. */
function strip(x0: number, stepM: number, width: number, heights: number[], base = 0) {
    const positions: number[] = [], indices: number[] = [];
    heights.forEach((h, i) => {
        positions.push(x0 + i * stepM, h, 0, x0 + i * stepM, h, width);
        if (i > 0) {
            const v = base + i * 2;
            indices.push(v - 2, v - 1, v, v, v - 1, v + 1);
        }
    });
    return { positions, indices };
}

const flags = (s: { positions: number[]; indices: number[] }, tone = 0) =>
    [...flagLakes(new Float64Array(s.positions), s.indices, new Uint8Array(s.positions.length / 3).fill(tone), 0.5)];

describe('lakes', () => {
    it('are level water above the sea', () => {
        assert.ok(flags(strip(0, 100, 200, [500, 500.1, 499.9])).every(t => t === LAKE_TONE_FLAG));
        assert.ok(flags(strip(0, 100, 200, [500, 500.1, 499.9]), 1).every(t => t === LAKE_TONE_FLAG + 1), 'the tone is kept');
    });

    it('are not the sea, nor a river', () => {
        assert.ok(flags(strip(0, 1000, 5000, [0, 0, 0])).every(t => t === 0));
        assert.ok(flags(strip(0, 200, 40, [500, 499.8, 499.6, 499.4, 499.2, 499, 498.8])).every(t => t === 0));
    });

    it('are found with a river running out of them', () => {
        // One piece of water: a lake 1.5 km by 600 m, then its outflow falling away.
        const t = flags(strip(0, 500, 600, [500, 500, 500, 500, 490, 480, 470]));
        assert.deepEqual(t.slice(0, 8), new Array(8).fill(LAKE_TONE_FLAG));
        assert.deepEqual(t.slice(8), new Array(6).fill(0));
    });

    it('take in their shallows, which have vertices of their own', () => {
        // Deep water, then a narrow shallow strip along its end that a brook leaves by.
        const deep = strip(0, 800, 600, [500, 500, 500]);
        const shallow = strip(1600, 50, 600, [500, 500, 490, 480], deep.positions.length / 3);
        const t = flags({ positions: [...deep.positions, ...shallow.positions], indices: [...deep.indices, ...shallow.indices] });
        assert.deepEqual(t.slice(0, 10), new Array(10).fill(LAKE_TONE_FLAG));
        assert.deepEqual(t.slice(10), new Array(4).fill(0));
    });

    it('may be a little uneven when they are the shape of a pond', () => {
        assert.ok(flags(strip(0, 100, 200, [335, 335.6, 335, 336.4])).every(t => t === LAKE_TONE_FLAG));
        assert.ok(flags(strip(0, 200, 40, [335, 335.6, 335, 336.4, 336])).every(t => t === 0), 'but not a reach of river');
    });

    it('hands back the same tones where there are none', () => {
        const tones = new Uint8Array(4);
        const s = strip(0, 100, 100, [0, 0]);
        assert.equal(flagLakes(new Float64Array(s.positions), s.indices, tones, 0.5), tones);
    });
});
