import * as THREE from 'three';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { solveLeg, stairShare, stairSpeedScale, stairStrideScale, STAIR_STRIDE_M } from './pilotStairs';
import { PILOT_WALK_STRIDE_M } from './pilotWalk';

describe('pilot on stairs (pilotStairs.ts)', () => {
    it('counts a ship\'s stair as a stair and a ramp as floor', () => {
        assert.equal(stairShare(0), 0);
        assert.equal(stairShare(0.1), 0);
        assert.equal(stairShare(0.7), 1);
        assert.equal(stairShare(-0.7), 1, 'going down too');
        assert.ok(stairShare(0.25) > 0 && stairShare(0.25) < 1);
    });

    it('slows the pace and shortens the stride to about a tread a step on a stair', () => {
        assert.equal(stairSpeedScale(0), 1);
        assert.ok(stairSpeedScale(1) < 0.5);
        assert.equal(stairStrideScale(0), 1);
        assert.ok(Math.abs(stairStrideScale(1) * PILOT_WALK_STRIDE_M - STAIR_STRIDE_M) < 1e-9);
    });

    describe('solveLeg', () => {
        const hip = new THREE.Vector3(0.1, 0.97, 0);
        const knee = new THREE.Vector3(0.1, 0.52, 0.1);
        const ankle = new THREE.Vector3(0.1, 0.08, 0);
        const l1 = knee.distanceTo(hip), l2 = ankle.distanceTo(knee);

        it('keeps the bone lengths and reaches a raised foot, the knee bent forward', () => {
            const target = new THREE.Vector3(0.1, 0.28, 0.15);
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, target, k, a));
            assert.ok(a.distanceTo(target) < 1e-6, 'reaches the tread');
            assert.ok(Math.abs(k.distanceTo(hip) - l1) < 1e-6, 'thigh length');
            assert.ok(Math.abs(a.distanceTo(k) - l2) < 1e-6, 'shin length');
            assert.ok(k.z > 0.1, `knee forward: ${k.z}`);
        });

        it('leaves the pose as it is when the target is where the foot already is', () => {
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, ankle, k, a));
            assert.ok(k.distanceTo(knee) < 1e-3, `knee: ${k.toArray()}`);
        });

        it('stops at a straight leg when the floor is out of reach', () => {
            const target = new THREE.Vector3(0.1, -1, 0);
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, target, k, a));
            assert.ok(a.distanceTo(hip) <= l1 + l2);
            assert.ok(a.y > -0.1);
        });
    });
});
