import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildingTriangles } from './buildingRoofs';
import { RoofForm } from './pbh';
import { sharedCorners, squareHouse } from './squareHouse';

const DEG = Math.PI / 180;
/** A 16.5 by 7.5 m house turned 12 degrees, its corners rounded to the sidecar's quarter metre. */
const HOUSE = ([[0, 0], [16.5, 0], [16.5, 7.5], [0, 7.5]] as const).map(([s, t]): [number, number] => {
    const c = Math.cos(12 * DEG), n = Math.sin(12 * DEG);
    return [Math.round((s * c - t * n) * 4) / 4, Math.round((s * n + t * c) * 4) / 4];
});
const NONE = new Set<number>();

/** The heights a gable roof on this outline meets the four corners at. */
function eaves(rings: Array<Array<[number, number]>>, ridgeAngle: number): number[] {
    const at = rings[0].map(() => NaN);
    buildingTriangles({ rings, baseM: 0, eaveM: 5, ridgeM: 8, form: RoofForm.Gabled, ridgeAngle, noWalls: true }, q => {
        for (let v = 0; v < 9; v += 3) {
            rings[0].forEach(([x, y], i) => {
                if (Math.hypot(q[v] - x, q[v + 1] - y) < 1e-3) {
                    at[i] = q[v + 2];
                }
            });
        }
    });
    return at;
}
const spread = (h: number[]) => Math.max(...h) - Math.min(...h);

describe('squareHouse', () => {
    it('levels the eaves of a rectangular house whose ridge was measured askew', () => {
        const ridge = 9.8 * DEG;
        assert.ok(spread(eaves([HOUSE], ridge)) > 0.3);
        const h = squareHouse([HOUSE], ridge, NONE);
        assert.ok(spread(eaves(h.rings, h.ridgeAngle)) < 1e-3);
        h.rings[0].forEach((p, i) => assert.ok(Math.hypot(p[0] - HOUSE[i][0], p[1] - HOUSE[i][1]) <= 0.3));
    });

    it('keeps which way a ridge runs and a skillion climbs', () => {
        for (const turn of [0, 90, 180, 270]) {
            const { ridgeAngle } = squareHouse([HOUSE], (turn + 15) * DEG, NONE);
            assert.ok(Math.abs(ridgeAngle / DEG - turn - 12) < 1, `${ridgeAngle / DEG}`);
        }
    });

    it('moves no corner a neighbour stands on', () => {
        const shared = sharedCorners(new Float32Array([...HOUSE.flat(), ...HOUSE[1], 40, 40]));
        assert.equal(shared.size, 1);
        assert.deepEqual(squareHouse([HOUSE], 0, shared).rings[0], HOUSE);
    });

    it('leaves an outline that is not square-cut alone', () => {
        const ring: Array<[number, number]> = [[0, 0], [12, 3], [9, 14], [-4, 8]];
        const h = squareHouse([ring], 0.3, NONE);
        assert.equal(h.ridgeAngle, 0.3);
        assert.deepEqual(h.rings[0], ring);
    });
});
