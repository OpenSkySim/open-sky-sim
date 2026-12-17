import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeWaterIntoAlpha } from './earthMap';

describe('mergeWaterIntoAlpha', () => {
    it('puts the mask grey into alpha and leaves the colour alone', () => {
        // Two pixels: green land, green sea (the Sea of Azov's own colour).
        const rgba = new Uint8ClampedArray([54, 68, 32, 255, 3, 20, 4, 255]);
        const mask = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
        mergeWaterIntoAlpha(rgba, mask);
        assert.deepEqual([...rgba], [54, 68, 32, 0, 3, 20, 4, 255]);
    });

    it('refuses a mask of another size', () => {
        assert.throws(() => mergeWaterIntoAlpha(new Uint8Array(8), new Uint8Array(4)));
    });
});
