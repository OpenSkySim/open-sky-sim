import assert from 'node:assert';
import { describe, it } from 'node:test';
import { DEFAULT_SEASON, formatDay, sanitizeSeason } from './season';

describe('season', () => {
    it('is off with nothing stored or something broken', () => {
        assert.deepStrictEqual(sanitizeSeason(undefined), DEFAULT_SEASON);
        assert.deepStrictEqual(sanitizeSeason({ on: 'yes', day: NaN }), DEFAULT_SEASON);
    });

    it('keeps the day in the year', () => {
        assert.deepStrictEqual(sanitizeSeason({ on: true, day: 400 }), { ...DEFAULT_SEASON, on: true, day: 365 });
        assert.deepStrictEqual(sanitizeSeason({ on: true, day: 0 }), { ...DEFAULT_SEASON, on: true, day: 1 });
    });

    it('names the day', () => {
        assert.strictEqual(formatDay(1), '1 January');
        assert.strictEqual(formatDay(60), '1 March');
        assert.strictEqual(formatDay(365), '31 December');
    });
});
