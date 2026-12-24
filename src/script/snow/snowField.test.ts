import assert from 'node:assert';
import { describe, it } from 'node:test';
import { tableCellM } from './snowField';
import { SNOW_CELL_M, SNOW_GRID } from './snowModel';

describe('the climate table', () => {
    it('holds all the ground in sight, and is fine for a low flight', () => {
        assert.strictEqual(tableCellM(110_000, SNOW_CELL_M), SNOW_CELL_M);
        for (const reach of [350_000, 660_000, 1_300_000, 2_700_000]) {
            assert.ok(tableCellM(reach, SNOW_CELL_M) * SNOW_GRID / 2 >= reach, `${reach}`);
        }
        assert.strictEqual(tableCellM(2e7, SNOW_CELL_M), 8 * SNOW_CELL_M, 'no wider than the earth is round');
    });

    it('does not go to and fro at the limit between two sizes', () => {
        const wide = tableCellM(341_000, SNOW_CELL_M);
        assert.strictEqual(wide, 2 * SNOW_CELL_M);
        assert.strictEqual(tableCellM(335_000, wide), wide);
        assert.strictEqual(tableCellM(200_000, wide), SNOW_CELL_M);
    });
});
