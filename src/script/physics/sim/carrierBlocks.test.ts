import * as THREE from 'three';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { blockContact, CarrierBlock, outlineFromAbove } from './carrierBlocks';

/** A cross from above: a fuselage 16 m long, a wing out to 7 m. */
const outline = outlineFromAbove({
    triangles: [-1, 0, -8, 1, 0, -8, 0, 0, 8, -7, 0, -1, 7, 0, -1, 0, 0, 1],
    aabb: { min: [-7, -1, -8] as [number, number, number], max: [7, 2, 8] as [number, number, number] },
});
const block: CarrierBlock = { x: 0, y: 0, z: 0, heading: 0, halfWidth: 1, halfLength: 5, height: 4 };
const ahead = new THREE.Quaternion();

describe('an aircraft against a block on the hangar floor', () => {
    it('is pushed out the short way', () => {
        const c = blockContact({ x: 7.5, y: 1, z: 1 }, ahead, outline, block);
        assert.ok(c && c.x > 0.7, JSON.stringify(c));
        const nose = blockContact({ x: 0, y: 1, z: -12.5 }, ahead, outline, block);
        assert.ok(nose && nose.z < -0.9 && Math.abs(nose.depth - 0.5) < 0.05, JSON.stringify(nose));
    });

    it('is clear past the wingtip, ahead of the wing and above it', () => {
        assert.equal(blockContact({ x: 8.1, y: 1, z: 1 }, ahead, outline, block), undefined);
        assert.equal(blockContact({ x: 6, y: 1, z: -11 }, ahead, outline, block), undefined);
        assert.equal(blockContact({ x: 0, y: 6, z: 0 }, ahead, outline, block), undefined);
    });
});
