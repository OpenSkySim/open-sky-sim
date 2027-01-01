import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { arrestorHookQuaternion } from './arrestorCables';

const down = new THREE.Vector3(0, -0.756, -0.654).normalize();
const stowed = new THREE.Vector3(0, -0.018, -1).normalize();

// The hook's own +Y (its underside once turned) and its arm, seen from the aircraft.
function inBody(heading: number, bank: number, deploy: number) {
    const aircraft = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, heading, bank, 'YXZ'));
    const q = arrestorHookQuaternion(aircraft, down, stowed, deploy, new THREE.Quaternion());
    q.premultiply(aircraft.invert());
    return [new THREE.Vector3(0, 0, 1).applyQuaternion(q), new THREE.Vector3(0, 1, 0).applyQuaternion(q)];
}

test('the hook keeps the same side down on every heading and bank', () => {
    for (const deploy of [0, 0.5, 1]) {
        const [arm, side] = inBody(0, 0, deploy);
        assert.ok(side.y < 0, `underside points down at deploy ${deploy}`);
        for (const [heading, bank] of [[1.5, 0], [3.1, 0], [-2, 0.8], [0.4, -2.5]]) {
            const [a, s] = inBody(heading, bank, deploy);
            assert.ok(a.distanceTo(arm) < 1e-6 && s.distanceTo(side) < 1e-6, `heading ${heading}, bank ${bank}`);
        }
    }
});

test('the arm swings from the stowed line to the lowered one', () => {
    assert.ok(inBody(1, 0, 0)[0].distanceTo(stowed) < 1e-6);
    assert.ok(inBody(1, 0, 1)[0].distanceTo(down) < 1e-6);
});
