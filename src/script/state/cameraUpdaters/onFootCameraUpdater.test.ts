import * as THREE from 'three';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PlayerEntity } from '../../scene/entities/player';
import { ON_FOOT_AIM_HEIGHT_M, ON_FOOT_MIN_BEHIND_M, ON_FOOT_NEAR_M, OnFootCameraUpdater, OnFootSubject } from './onFootCameraUpdater';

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
    const updater = new OnFootCameraUpdater({} as PlayerEntity, camera, () => subject, () => 0,
        () => -Infinity, wallAt(wallZ));
    return { camera, subject, updater };
}

describe('on-foot camera', () => {
    it('sits behind and above the pilot in the open, with a near plane for close walls', () => {
        const { camera, updater } = rig(() => -100);
        updater.update(1 / 60);
        assert.ok(camera.position.z < -4 && camera.position.y > 1.8, camera.position.toArray().join());
        assert.equal(camera.near, ON_FOOT_NEAR_M);
    });

    it('stays a camera-width short of a wall behind the pilot, and comes back out gently', () => {
        let wall = -3;
        const { camera, updater } = rig(() => wall);
        updater.update(1 / 60);
        assert.ok(camera.position.z > -3 + 0.29, `short of the wall: ${camera.position.z}`);
        wall = -100;
        updater.update(1 / 60);
        const after = camera.position.z;
        assert.ok(after > -3.2, `not straight back out: ${after}`);
        for (let i = 0; i < 300; i++) updater.update(1 / 60);
        assert.ok(camera.position.z < -4, `back out in the end: ${camera.position.z}`);
    });

    it('drops level with the head under a low deckhead, staying under it', () => {
        const camera = new THREE.PerspectiveCamera(50, 1, 2, 1000);
        const subject: OnFootSubject = { position: new THREE.Vector3(0, 0, 0), heading: 0 };
        // A deckhead at 2.1 m over the whole floor: the clear share of a line up to it.
        const ceiling = (from: THREE.Vector3, to: THREE.Vector3) =>
            to.y <= 2.1 ? 1 : Math.max(0, (2.1 - from.y) / (to.y - from.y));
        const updater = new OnFootCameraUpdater({} as PlayerEntity, camera, () => subject, () => 0, () => -Infinity, ceiling);
        updater.update(1 / 60);
        assert.ok(camera.position.y < 2.1 - 0.29, `under the deckhead: ${camera.position.y}`);
        assert.ok(camera.position.z < -4, `well behind: ${camera.position.z}`);
    });

    it('stays a third-person view behind the pilot however close the wall (the wall is cut away)', () => {
        const { camera, subject, updater } = rig(() => -0.5);
        updater.update(1 / 60);
        const head = new THREE.Vector3(subject.position.x, subject.position.y + 1.7, subject.position.z);
        assert.ok(camera.position.distanceTo(head) >= ON_FOOT_MIN_BEHIND_M - 1e-6, camera.position.toArray().join());
        assert.ok(camera.position.z < -1.5, `behind: ${camera.position.z}`);
    });

    describe('finding a clear spot', () => {
        /** Walls as infinite planes: each a point on it and its normal into the room. */
        function walls(...planes: [THREE.Vector3, THREE.Vector3][]) {
            return (from: THREE.Vector3, to: THREE.Vector3) => {
                let share = 1;
                for (const [p, n] of planes) {
                    const a = from.clone().sub(p).dot(n), b = to.clone().sub(p).dot(n);
                    if (a >= 0 && b < 0) share = Math.min(share, a / (a - b));
                }
                return share;
            };
        }
        function rigWith(clear: (from: THREE.Vector3, to: THREE.Vector3) => number) {
            const camera = new THREE.PerspectiveCamera(50, 1, 2, 1000);
            const subject: OnFootSubject = { position: new THREE.Vector3(0, 0, 0), heading: 0 };
            let ms = 0;
            const updater = new OnFootCameraUpdater({} as PlayerEntity, camera, () => subject, () => -10,
                () => -Infinity, clear, () => ms);
            const run = (seconds: number) => {
                for (let t = 0; t < seconds; t += 1 / 60) { ms += 1000 / 60; updater.update(0); }
            };
            return { camera, subject, updater, run };
        }
        const head = new THREE.Vector3(0, 1.7, 0);

        it('swings aside, clear of the wall, with the pilot\'s back to it', () => {
            const { camera, run } = rigWith(walls([new THREE.Vector3(0, 0, -1.2), new THREE.Vector3(0, 0, 1)]));
            run(3);
            assert.ok(camera.position.z > -1.2 + 0.29, `short of the wall: ${camera.position.z}`);
            assert.ok(camera.position.distanceTo(head) > ON_FOOT_MIN_BEHIND_M + 0.5, `out clear: ${camera.position.toArray()}`);
            assert.ok(Math.abs(camera.position.x) > 1, `to the side: ${camera.position.x}`);
        });

        it('stays straight behind down a narrow corridor', () => {
            const { camera, run } = rigWith(walls(
                [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0)],
                [new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0, 0)]));
            run(2);
            assert.ok(Math.abs(camera.position.x) < 1e-6, `${camera.position.x}`);
            assert.ok(camera.position.z < -4, `${camera.position.z}`);
        });

        it('drops under a low deckhead rather than through it, and rises again past it', () => {
            let low = true;
            const { camera, run } = rigWith((from, to) =>
                !low || to.y <= 2.1 ? 1 : Math.max(0, (2.1 - from.y) / (to.y - from.y)));
            run(2);
            assert.ok(camera.position.y < 2.1 - 0.29 && camera.position.z < -4, camera.position.toArray().join());
            low = false;
            run(3);
            assert.ok(camera.position.y > 2.1, `back up: ${camera.position.y}`);
        });

        it('trails a turn, then settles behind; eases back out with frames given no time', () => {
            let wall = -2.5;
            const { camera, subject, run } = rigWith((from, to) => {
                if ((from.z - wall) * (to.z - wall) >= 0) return 1;
                return (wall - from.z) / (to.z - from.z);
            });
            run(1);
            assert.ok(camera.position.z > -2.5, 'in by the wall');
            wall = -100;
            run(3);
            assert.ok(camera.position.z < -4, `back out with update(0): ${camera.position.z}`);
            subject.heading = Math.PI / 2; // turned to face +X: behind is -X
            run(1 / 60);
            assert.ok(camera.position.x > -2, `not whipped round: ${camera.position.toArray()}`);
            run(3);
            assert.ok(camera.position.x < -4 && Math.abs(camera.position.z) < 0.2, `settled behind: ${camera.position.toArray()}`);
        });

        it('keeps the pilot in the middle of the view, behind, swung aside, dropped or orbited', () => {
            const middle = new THREE.Vector3(0, ON_FOOT_AIM_HEIGHT_M, 0);
            const centred = (camera: THREE.PerspectiveCamera, what: string) => {
                camera.updateMatrixWorld();
                const p = middle.clone().project(camera);
                assert.ok(Math.abs(p.x) < 1e-6 && Math.abs(p.y) < 1e-6, `${what}: ${p.x}, ${p.y}`);
            };
            const open = rigWith(() => 1);
            open.run(1);
            centred(open.camera, 'behind');
            const back = rigWith(walls([new THREE.Vector3(0, 0, -1.2), new THREE.Vector3(0, 0, 1)]));
            back.run(3);
            centred(back.camera, 'swung aside');
            const low = rigWith((from, to) => to.y <= 2.1 ? 1 : Math.max(0, (2.1 - from.y) / (to.y - from.y)));
            low.run(2);
            centred(low.camera, 'dropped');
            const orbit = rigWith(() => 1);
            orbit.updater.setOrbit(1, -0.6, 1);
            orbit.run(1);
            centred(orbit.camera, 'orbited');
        });

        it('orbits round the pilot by the numpad, by the same rules', () => {
            const { camera, updater, run } = rigWith(() => 1);
            updater.setOrbit(Math.PI, 0, 1);
            run(1);
            assert.ok(camera.position.z > 4, `in front: ${camera.position.z}`);
        });
    });
});
