import assert from 'node:assert';
import { describe, it } from 'node:test';
import { HeightGrid, computeShade, daySuns, exposureOf, gridCoordinate, groundSun, sampleOn, shaderSuns } from './snowShade';

const WINTER = -20;

function grid(n: number, cell: number, height: (x: number, z: number) => number): HeightGrid {
    const g: HeightGrid = { n, cell, cx: 0, cz: 0, heights: new Float32Array(n * n) };
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) g.heights[j * n + i] = height(gridCoordinate(g, i), gridCoordinate(g, j));
    }
    return g;
}

describe('sun exposure', () => {
    it('is 1 on open level ground, whatever the place and date', () => {
        for (const [lat, dec] of [[43, WINTER], [0, 0], [-45, 23], [65, -20]]) {
            assert.ok(Math.abs(exposureOf([0, 1, 0], shaderSuns(daySuns(lat, dec))) - 1) < 1e-6);
        }
    });

    it('favours the slope facing the equator', () => {
        const s = Math.SQRT1_2;
        const north = shaderSuns(daySuns(43, WINTER)), south = shaderSuns(daySuns(-43, -WINTER));
        // World z runs south.
        assert.ok(exposureOf([0, s, s], north) > 1.6);
        assert.ok(exposureOf([0, s, -s], north) < 0.4);
        assert.ok(exposureOf([0, s, -s], south) > 1.6);
    });

    it('has no sun in the polar night', () => {
        assert.strictEqual(daySuns(80, -23).length, 0);
        assert.ok(shaderSuns([]).every(v => v === 0));
    });
});

describe("the ground's own sun", () => {
    const suns = daySuns(43, WINTER), beams = shaderSuns(suns);
    const of = (g: HeightGrid) => groundSun(g, beams, computeShade(g, suns));

    it('is 1 on a plain, and that of the slope on a slope', () => {
        assert.ok(of(grid(16, 120, () => 300)).every(v => Math.abs(v - 1) < 1e-5));
        // Falling away to the south.
        const south = of(grid(16, 120, (_x, z) => 500 - z / 5));
        const l = Math.hypot(1, 0.2);
        assert.ok(south.every(v => Math.abs(v - exposureOf([0, 1 / l, 0.2 / l], beams)) < 0.01));
    });

    it('changes little by little over a crest', () => {
        const g = grid(65, 120, (_x, z) => 400 - Math.abs(z) / 5), sun = of(g);
        const along = Array.from({ length: 200 }, (_, i) => sampleOn(g, sun, 0, -1000 + i * 10)!);
        assert.ok(Math.max(...along) - Math.min(...along) > 0.5, 'the two sides differ');
        assert.ok(along.every((v, i) => i === 0 || Math.abs(v - along[i - 1]) < 0.08), 'without a step');
    });
});

describe('terrain shade', () => {
    const suns = daySuns(43, WINTER);

    it('leaves a plain open', () => {
        assert.ok(computeShade(grid(24, 100, () => 50), suns).every(v => v === 255));
    });

    it('falls north of a ridge and not south of it', () => {
        const n = 65;
        const g = grid(n, 100, (_x, z) => Math.abs(z) < 150 ? 1000 : 0);
        const shade = computeShade(g, suns);
        const day = (row: number) => shade.slice((row * n + 32) * 4, (row * n + 32) * 4 + 4).reduce((a, b) => a + b, 0);
        assert.ok(day(26) < 300, `600 m north: ${day(26)}`);
        assert.strictEqual(day(38), 1020);
    });

    it('finds a ridge that only the outer grid holds', () => {
        const inner = grid(17, 100, () => 0);
        const outer = grid(65, 200, (_x, z) => z > 1200 && z < 1700 ? 1500 : 0);
        assert.ok(computeShade(inner, suns).every(v => v === 255));
        const shaded = computeShade(inner, suns, outer);
        assert.ok(shaded[(8 * 17 + 8) * 4 + 1] < 128);
    });
});
