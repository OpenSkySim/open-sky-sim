import * as THREE from 'three';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlayerEntity } from '../../scene/entities/player';
import { ON_FOOT_NEAR_M, OnFootCameraUpdater, OnFootSubject } from './onFootCameraUpdater';

/** A wall across the world at z = `wallZ`, nothing else: the clear share of a line up to it. */
function wallAt(wallZ: () => number) {
    return (from: THREE.Vector3, to: THREE.Vector3) => {
        const z = wallZ();
        if ((from.z - z) * (to.z - z) >= 0) return 1;
        return (z - from.z) / (to.z - from.z);
    };
}

function rig(wallZ: () => number) {
    const camera = new THREE.PerspectiveCamera(50, 1, 2, 1000);
    // Facing +z: the camera is behind, at -z.
    const subject: OnFootSubject = { position: new THREE.Vector3(0, 0, 0), heading: 0 };
    let close = false;
    const updater = new OnFootCameraUpdater({} as PlayerEntity, camera, () => subject, () => 0,
        () => -Infinity, wallAt(wallZ), c => { close = c; });
    return { camera, subject, updater, closeUp: () => close };
}

describe('on-foot camera', () => {
    it('sits behind and above the pilot in the open, with a near plane for close walls', () => {
        const { camera, updater } = rig(() => -100);
        updater.update(1 / 60);
        assert.ok(camera.position.z < -4 && camera.position.y > 1.8, camera.position.toArray().join());
        assert.equal(camera.near, ON_FOOT_NEAR_M);
    });

    it('stays a camera-width short of a wall behind the pilot, and comes back out gently', () => {
        let wall = -2;
        const { camera, updater } = rig(() => wall);
        updater.update(1 / 60);
        assert.ok(camera.position.z > -2 + 0.29, `short of the wall: ${camera.position.z}`);
        wall = -100;
        updater.update(1 / 60);
        const after = camera.position.z;
        assert.ok(after > -2.2, `not straight back out: ${after}`);
        for (let i = 0; i < 300; i++) updater.update(1 / 60);
        assert.ok(camera.position.z < -4, `back out in the end: ${camera.position.z}`);
    });

    it('hides the pilot when a wall pushes the camera into them', () => {
        const { updater, closeUp } = rig(() => -0.5);
        updater.update(1 / 60);
        assert.equal(closeUp(), true);
        const open = rig(() => -100);
        open.updater.update(1 / 60);
        assert.equal(open.closeUp(), false);
    });
});
