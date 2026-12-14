import * as THREE from 'three';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ARM_LIMITS, ClipPoseKeeper, LEG_LIMITS, limitLimb } from './pilotJoints';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
const near = (a: THREE.Vector3, b: THREE.Vector3, eps = 1e-6) => a.distanceTo(b) < eps;

describe('pilot joints (pilotJoints.ts)', () => {
    it('leaves a natural stride as it is', () => {
        const thigh = v(0, -0.9, 0.4), shin = v(0, -1, -0.2);
        const [u, l] = [thigh.clone(), shin.clone()];
        assert.equal(limitLimb(u, l, 1, LEG_LIMITS), false);
        assert.ok(near(u, thigh) && near(l, shin));
    });

    it('never lets a thigh swing up over the hip, and keeps the knee\'s fold', () => {
        const u = v(0, 1, 0.2), l = v(0, 0.2, -1); // the leg pointing up, as the bug left it
        assert.equal(limitLimb(u, l, 1, LEG_LIMITS), true);
        const flex = Math.atan2(u.z, -u.y);
        assert.ok(flex <= LEG_LIMITS.flexMax + 1e-6, `flex ${flex}`);
        assert.ok(u.y < 0.5, `thigh not up: ${u.toArray()}`);
    });

    it('straightens a knee bent forward, and an elbow bent back', () => {
        const u = v(0, -1, 0), knee = v(0, -1, 0.5);
        assert.equal(limitLimb(u, knee, 1, LEG_LIMITS), true);
        assert.ok(near(knee, u), `straight: ${knee.toArray()}`);
        const a = v(0, -1, 0), elbow = v(0, -1, -0.5);
        assert.equal(limitLimb(a, elbow, -1, ARM_LIMITS), true);
        assert.ok(near(elbow, a), `straight: ${elbow.toArray()}`);
    });

    it('lets a knee fold back and an elbow forward, but not past the fold', () => {
        const u = v(0, -1, 0), shin = v(0, 0.95, -0.3); // folded right back onto the thigh
        assert.equal(limitLimb(u, shin, 1, LEG_LIMITS), true);
        assert.ok(Math.abs(Math.acos(u.dot(shin)) - LEG_LIMITS.bendMax) < 1e-6);
        assert.ok(shin.z < 0, 'still folded back');
        const a = v(0, -1, 0), fore = v(0, -0.3, 1);
        assert.equal(limitLimb(a, fore, 1, ARM_LIMITS), false, 'an elbow at a right angle forward is fine');
    });

    it('keeps a leg from crossing far over the other or out to the side', () => {
        const across = v(-0.8, -0.6, 0); // left leg (+X side) swung over to the right
        const l = across.clone();
        limitLimb(across, l, 1, LEG_LIMITS);
        assert.ok(Math.asin(across.x) >= LEG_LIMITS.outMin - 1e-6, `${across.x}`);
        const outward = v(-1, -0.1, 0); // right leg (-X side) out level
        limitLimb(outward, outward.clone(), -1, LEG_LIMITS);
        assert.ok(Math.asin(-outward.x) <= LEG_LIMITS.outMax + 1e-6, `${outward.x}`);
    });

    describe('ClipPoseKeeper', () => {
        it('bends from the clips\' pose each frame, whether or not the mixer wrote the part', () => {
            const part = new THREE.Object3D();
            const keeper = new ClipPoseKeeper([part]);
            const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3);
            for (let frame = 0; frame < 5; frame++) {
                // The mixer writes nothing: the clip pose is the same every frame.
                keeper.begin();
                part.quaternion.premultiply(turn);
                keeper.end();
            }
            assert.ok(Math.abs(part.quaternion.angleTo(new THREE.Quaternion()) - 0.3) < 1e-6, 'one bend, not five');

            // The mixer writes a new pose: that is the one bent from.
            const clip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5);
            part.quaternion.copy(clip);
            keeper.begin();
            assert.ok(part.quaternion.angleTo(clip) < 1e-6);
            keeper.end();
        });
    });
});
