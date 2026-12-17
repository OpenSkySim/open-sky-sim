import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bleedTransparent } from './spriteAtlas';

/** A w×h RGBA buffer, all transparent white, with the given opaque pixels. */
function image(w: number, h: number, opaque: [number, number, [number, number, number]][]): Uint8Array {
    const rgba = new Uint8Array(w * h * 4).fill(255);
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4 + 3] = 0;
    }
    for (const [x, y, [r, g, b]] of opaque) {
        rgba.set([r, g, b, 255], (y * w + x) * 4);
    }
    return rgba;
}

const px = (rgba: Uint8Array, w: number, x: number, y: number) => Array.from(rgba.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

describe('bleedTransparent', () => {
    it('gives transparent pixels the nearest visible colour, keeping them transparent', () => {
        const rgba = image(8, 8, [[1, 1, [50, 40, 30]], [6, 6, [0, 200, 0]]]);
        bleedTransparent(rgba, 8, 8, 8);
        assert.deepEqual(px(rgba, 8, 2, 1), [50, 40, 30, 0]);
        assert.deepEqual(px(rgba, 8, 5, 6), [0, 200, 0, 0]);
        assert.deepEqual(px(rgba, 8, 1, 1), [50, 40, 30, 255]);
    });

    it('never bleeds across an atlas cell edge', () => {
        const rgba = image(8, 4, [[0, 0, [10, 20, 30]]]);
        bleedTransparent(rgba, 8, 4, 4);
        assert.deepEqual(px(rgba, 8, 3, 3), [10, 20, 30, 0]);
        // The right-hand cell has no visible pixel, so it keeps its own colour.
        assert.deepEqual(px(rgba, 8, 4, 0), [255, 255, 255, 0]);
    });
});
