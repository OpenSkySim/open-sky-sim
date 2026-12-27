import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { curvedValue,
    newSurfaceInputs, readSurfaceInputs, spinAngle, SURFACE_INPUT_FLOATS, surfaceValue, writeSurfaceInputs,
} from './surfaceInputs';

describe('spinAngle', () => {
    it('turns at the given rate, signed, within one turn', () => {
        assert.ok(Math.abs(spinAngle(2, 0.5) - 1) < 1e-12);
        assert.ok(Math.abs(spinAngle(-2, 0.5) + 1) < 1e-12);
        const a = spinAngle(12, 1000);
        assert.ok(Math.abs(a) < 2 * Math.PI);
    });

    it('is not driven by the pilot inputs', () => {
        assert.equal(surfaceValue(newSurfaceInputs(), 'spin', 1), 0);
    });
});

describe('doors', () => {
    it('open the canopy and doors on their own channel, not with the wing fold', () => {
        const open = { ...newSurfaceInputs(), doors: 1 };
        assert.equal(surfaceValue(open, 'doors', -1), -1);
        assert.equal(surfaceValue(open, 'fold', 1), 0);
        assert.equal(surfaceValue({ ...newSurfaceInputs(), fold: 1 }, 'doors', 1), 0);
    });

    it('survive the packed record a replay is posed from', () => {
        const from = { pitch: 1, roll: 2, yaw: 3, flaps: 4, slats: 5, airbrake: 6, sweep: 7, fold: 8, doors: 9, strutNose: 10, strutLeft: 11, strutRight: 12 };
        assert.equal(Object.keys(from).length, SURFACE_INPUT_FLOATS);
        const d = new Float32Array(SURFACE_INPUT_FLOATS);
        writeSurfaceInputs(from, d, 0);
        const back = newSurfaceInputs();
        readSurfaceInputs(d, 0, d, 0, 0, back);
        assert.deepEqual(back, from);
    });
});

describe('curvedValue', () => {
    it('follows the samples between shut and open, keeping the sign', () => {
        assert.equal(curvedValue(0.5, [0, 0.8, 1]), 0.8);
        assert.ok(Math.abs(curvedValue(-0.25, [0, 0.8, 1]) + 0.4) < 1e-9);
        assert.equal(curvedValue(1, [0, 0.8, 1]), 1);
    });

    it('leaves a surface without a curve alone', () => {
        assert.equal(curvedValue(0.3, undefined), 0.3);
    });
});
