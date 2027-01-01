import * as THREE from 'three';
import assert from 'node:assert';
import { describe, it } from 'node:test';
import { RECLINE_LIMBS, counterLean, reclineQuaternion } from './pilotRecline';
import { PILOT_BONES } from './pilotBody';

const LEAN = Math.PI / 6;

describe('pilot recline', () => {
    it('leans the head end aft and the feet end forward', () => {
        const lean = reclineQuaternion(LEAN);
        assert.ok(new THREE.Vector3(0, 1, 0).applyQuaternion(lean).z < -0.49);
        assert.ok(new THREE.Vector3(0, -1, 0).applyQuaternion(lean).z > 0.49);
    });

    it('leaves a limb pointing as it did, hung from where its joint went', () => {
        const hip = new THREE.Vector3(0.1, -0.72, -0.05);
        const knee = new THREE.Vector3(0.13, -0.62, 0.36);
        const position = knee.clone();
        const quaternion = new THREE.Quaternion();
        counterLean(position, quaternion, hip, LEAN);
        const lean = reclineQuaternion(LEAN);
        const thigh = position.applyQuaternion(lean).sub(hip.clone().applyQuaternion(lean));
        assert.ok(thigh.distanceTo(knee.clone().sub(hip)) < 1e-9);
        assert.ok(quaternion.premultiply(lean).angleTo(new THREE.Quaternion()) < 1e-6);
    });

    it('names bones the figure has', () => {
        for (const [part, joint] of Object.entries(RECLINE_LIMBS)) {
            assert.ok((PILOT_BONES as readonly string[]).includes(part), part);
            assert.ok((PILOT_BONES as readonly string[]).includes(joint), joint);
        }
    });
});
