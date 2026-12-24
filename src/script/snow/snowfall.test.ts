import assert from 'node:assert';
import { describe, it } from 'node:test';
import { FALL_CELL_M, SnowfallMap, cloudSnow } from './snowfall';

describe('falling snow', () => {
    it('comes from thick cover, not from fair-weather clouds or gaps', () => {
        assert.strictEqual(cloudSnow(0, 0.9), 0);
        assert.strictEqual(cloudSnow(0.3, 0.9), 0, 'a lone cloud');
        assert.strictEqual(cloudSnow(0.8, 0.15), 0, 'a gap in the cover');
        assert.ok(cloudSnow(0.95, 0.5) > 0.95);
    });

    it('builds up by the hour', () => {
        const map = new SnowfallMap(() => 1);
        for (let i = 0; i < 60; i++) map.update(0, 0, 60);
        assert.ok(Math.abs(map.sample(map.fallen, 300, -700) - 0.03) < 1e-4);
    });

    it('lies where it fell as the camera moves on', () => {
        const east = (x: number) => x > 0 ? 1 : 0;
        const map = new SnowfallMap(east);
        map.update(0, 0, 3600);
        for (let x = 0; x <= 30_000; x += 1000) map.update(x, 0, 0);
        assert.ok(map.cx >= 30_000 - 5 * FALL_CELL_M);
        assert.ok(Math.abs(map.sample(map.fallen, 20_000, 0) - 0.03) < 1e-4);
        assert.strictEqual(map.sample(map.fallen, -20_000, 0), 0);
        // Ground that came onto the map has had its share too: no edge to fly over.
        assert.ok(Math.abs(map.sample(map.fallen, 85_000, 0) - 0.03) < 1e-4);
    });

    it('thins out to the sides seen from far off, and is as much snow', () => {
        const map = new SnowfallMap((x, z) => Math.hypot(x, z) < 8000 ? 1 : 0);
        map.update(0, 0, 0);
        const veil = map.veil(), sum = (m: Float32Array) => m.reduce((a, b) => a + b, 0);
        assert.ok(Math.abs(sum(veil) - sum(map.rate)) < 1e-2);
        const steepest = (m: Float32Array) => Math.max(...Array.from(m, (v, k) => Math.abs(v - (m[k + 1] ?? v))));
        assert.ok(steepest(veil) < 0.5 * steepest(map.rate));
    });

    it('is left behind once the clouds are gone', () => {
        let clouds = 1;
        const map = new SnowfallMap(() => clouds);
        map.update(0, 0, 3600);
        clouds = 0;
        for (let x = 0; x <= 300_000; x += 1000) map.update(x, 0, 0);
        assert.strictEqual(map.sample(map.fallen, 300_000, 0), 0);
        assert.strictEqual(map.sample(map.fallen, 9e6, 0), 0, 'nor past the edge');
    });

    it('counts from when the clouds came back for ground new to the map', () => {
        let clouds = 1;
        const map = new SnowfallMap(() => clouds);
        map.update(0, 0, 3600);
        clouds = 0;
        for (let i = 0; i < 200; i++) map.update(0, 0, 0);
        assert.ok(Math.abs(map.sample(map.fallen, 0, 0) - 0.03) < 1e-4, 'what fell before stays');
        clouds = 1;
        for (let i = 0; i < 200; i++) map.update(0, 0, 0);
        map.update(0, 0, 1200);
        for (let x = 0; x <= 30_000; x += 1000) map.update(x, 0, 0);
        assert.ok(Math.abs(map.sample(map.fallen, 20_000, 0) - 0.04) < 1e-4, 'under both snowfalls');
        assert.ok(Math.abs(map.sample(map.fallen, 90_000, 0) - 0.01) < 1e-4, 'new to the map');
        map.update(9e6, 0, 0);
        assert.ok(Math.abs(map.sample(map.fallen, 9e6, 0) - 0.01) < 1e-4, 'after a jump');
    });

    it('stays through a change of frame, and goes with the date', () => {
        const map = new SnowfallMap(() => 1);
        map.update(0, 0, 3600);
        map.moveTo(-50_000, 20_000);
        assert.ok(Math.abs(map.sample(map.fallen, -50_000, 20_000) - 0.03) < 1e-4);
        map.clear();
        assert.strictEqual(map.sample(map.fallen, -50_000, 20_000), 0);
    });
});
