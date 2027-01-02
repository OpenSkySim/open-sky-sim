import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TITLE_FOCAL, TITLE_HORIZON_Y, TITLE_IMAGE_H, TITLE_IMAGE_W, projectToImage, viewSlopes } from './titleCamera';
import { TitleSkySim, jetTriangles, trailStrip } from './titleSky';

/** A repeatable random source (mulberry32). */
function seeded(seed: number): () => number {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

describe('TitleSkySim', () => {
    it('opens with trails already in the sky', () => {
        const sim = new TitleSkySim(seeded(1));
        for (const jet of sim.jets) {
            assert.ok(jet.trail.length > 100, `${jet.trail.length} points`);
        }
    });

    it('keeps the jets far away, above the horizon and mostly in the picture', () => {
        for (let seed = 1; seed <= 8; seed++) {
            const sim = new TitleSkySim(seeded(seed));
            let inside = 0;
            let total = 0;
            for (let i = 0; i < 60 * 90; i++) {
                sim.step();
                for (const jet of sim.jets) {
                    const [x, y] = projectToImage(jet.p);
                    assert.ok(jet.p[2] > 7, `seed ${seed}: ${jet.p[2]} km away`);
                    assert.ok(y < TITLE_IMAGE_H * 0.53, `seed ${seed}: below the horizon`);
                    total++;
                    inside += x > 0 && x < TITLE_IMAGE_W && y > 0 ? 1 : 0;
                }
            }
            assert.ok(inside / total > 0.8, `seed ${seed}: in the picture ${inside / total}`);
        }
    });

    it('turns all the time, and drops old trail', () => {
        const sim = new TitleSkySim(seeded(3));
        const before = sim.jets.map(j => j.dir);
        let turned = 0;
        for (let i = 0; i < 60 * 40; i++) {
            sim.step();
            turned += sim.jets.reduce((sum, j) => sum + Math.hypot(...j.turn) / 60, 0);
        }
        assert.ok(turned / before.length > Math.PI, `${turned / before.length} rad each`);
        for (const jet of sim.jets) {
            assert.ok(jet.trail.length < 220);
        }
    });

    it('gives whole triangles, with a look for every trail vertex', () => {
        const sim = new TitleSkySim(seeded(4));
        assert.equal(jetTriangles(sim, 0.01).length % 9, 0);
        const { positions, looks } = trailStrip(sim, sim.time);
        assert.ok(positions.length > 0 && positions.length % 9 === 0);
        assert.equal(looks.length, positions.length);
        assert.ok([...positions, ...looks].every(Number.isFinite));
    });
});

describe('the title camera', () => {
    it('shows the picture whole at its own shape and crops it evenly at others', () => {
        const f = TITLE_FOCAL * TITLE_IMAGE_W;
        const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
        const [left, right, top, bottom] = viewSlopes(TITLE_IMAGE_W, TITLE_IMAGE_H);
        close(left, -TITLE_IMAGE_W / 2 / f);
        close(right, TITLE_IMAGE_W / 2 / f);
        close(top, TITLE_HORIZON_Y / f);
        close(bottom, (TITLE_HORIZON_Y - TITLE_IMAGE_H) / f);
        const tall = viewSlopes(400, 800);
        close(tall[2], top);
        close(tall[3], bottom);
        assert.ok(tall[0] > left && tall[0] === -tall[1]);
    });
});
