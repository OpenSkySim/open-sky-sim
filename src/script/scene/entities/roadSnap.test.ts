import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nearestSegment } from './roadSnap';

// A street along +x from 0 to 100, and a side street along +z at x = 50.
const segs = new Float32Array([
    0, 0, 0, 100, 0, 0,
    50, 0, 0, 50, 0, 100,
]);

describe('nearestSegment', () => {
    it('snaps onto the street and keeps the way the car is going', () => {
        const fwd = nearestSegment(segs, 20, 3, 1, 0, 12)!;
        assert.deepEqual([fwd.x, fwd.z, fwd.dx, fwd.dz], [20, 0, 1, 0]);
        const back = nearestSegment(segs, 20, 3, -1, 0, 12)!;
        assert.equal(back.dx, -1);
    });

    it('goes straight over a junction rather than turning off', () => {
        const hit = nearestSegment(segs, 50.5, 0.5, 1, 0, 12)!;
        assert.equal(hit.dx, 1);
    });

    it('carries on round a bend instead of holding the last piece\'s end', () => {
        // Along +x to 10, then bending 40 degrees left.
        const bend = new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 0, 10 + 7.66, 0, 6.43]);
        const hit = nearestSegment(bend, 10.2, 0, 1, 0, 12)!;
        assert.ok(hit.dz > 0.5, 'took the bend');
    });

    it('finds nothing past the end of the road', () => {
        assert.equal(nearestSegment(segs, 130, 0, 1, 0, 12), undefined);
    });
});
