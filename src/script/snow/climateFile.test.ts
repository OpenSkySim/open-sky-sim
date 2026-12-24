import assert from 'node:assert';
import { describe, it } from 'node:test';
import { loadClimate } from './climateFile';

describe('loading the climate file', () => {
    it('tries again after a failure, waiting longer each time', async t => {
        t.mock.method(console, 'warn', () => undefined);
        const waits: number[] = [];
        let tries = 0;
        await loadClimate(async () => {
            if (++tries < 8) throw new Error('offline');
        }, async seconds => { waits.push(seconds); });
        assert.strictEqual(tries, 8);
        assert.deepStrictEqual(waits, [2, 4, 8, 16, 32, 60, 60]);
    });
});
