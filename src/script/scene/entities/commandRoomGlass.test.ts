import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { takeMirror } from '../../render/sceneMirror';
import { CommandRoomGlass, GLASS_X, PANES, PANE_Y, imageInGlass } from './commandRoomGlass';

/** The ship somewhere at sea, turned and heeling a little. */
const ship = new THREE.Object3D();
ship.position.set(4000, 3, -9000);
ship.rotation.set(0.02, 1.1, -0.03);
ship.updateMatrixWorld(true);

function eyeAt(at: [number, number, number], to: [number, number, number]): THREE.PerspectiveCamera {
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 5000);
    ship.localToWorld(cam.position.set(...at));
    cam.lookAt(ship.localToWorld(new THREE.Vector3(...to)));
    cam.updateMatrixWorld(true);
    return cam;
}

describe('the command room\'s glass', () => {
    const [z0, z1] = PANES[1], middle: [number, number, number] = [GLASS_X, (PANE_Y[0] + PANE_Y[1]) / 2, (z0 + z1) / 2];

    it('shows a thing where the light from it would bounce to the eye', () => {
        const glass = new CommandRoomGlass(), eye = eyeAt([35, 9.7, 33], middle);
        glass.update(eye, ship);
        const mirror = takeMirror();
        assert.ok(mirror);
        const local = new THREE.Vector3(35, 9.7, 33);
        for (const [x, y, z] of [[34, 9.6, 34.5], [36.5, 13.1, 31], [33.4, 11, 36]]) {
            // Where the glass has to be looked at, to see (x, y, z) in it.
            const t = (GLASS_X - local.x) / (2 * GLASS_X - x - local.x);
            const onGlass = new THREE.Vector4(GLASS_X, local.y + (y - local.y) * t, local.z + (z - local.z) * t, 1).applyMatrix4(mirror.toPicture);
            // Where the mirrored view draws it.
            const drawn = ship.localToWorld(new THREE.Vector3(x, y, z)).project(mirror.camera);
            assert.ok(Math.abs(onGlass.x / onGlass.w - (drawn.x + 1) / 2) < 1e-6, `across ${x}`);
            assert.ok(Math.abs(onGlass.y / onGlass.w - (drawn.y + 1) / 2) < 1e-6, `up ${x}`);
            assert.ok(drawn.z > -1 && drawn.z < 1, 'in front of the glass: drawn');
        }
    });

    it('leaves out what stands behind the glass', () => {
        const glass = new CommandRoomGlass();
        glass.update(eyeAt([35, 9.7, 33], middle), ship);
        const mirror = takeMirror();
        assert.ok(mirror);
        const behind = ship.localToWorld(new THREE.Vector3(GLASS_X + 0.3, 11, 34)).project(mirror.camera);
        assert.ok(behind.z < -1);
    });

    it('costs nothing with no pane in view, or from outside the room', () => {
        const glass = new CommandRoomGlass();
        for (const eye of [eyeAt([36, 9.7, 33], [30, 9.7, 33]), eyeAt([20, 9.7, 33], middle), eyeAt([36, 20, 33], middle)]) {
            glass.update(eye, ship);
            assert.equal(glass.object.visible, false);
            assert.equal(takeMirror(), undefined);
        }
    });

    it('mirrors who is in the room, and nobody else', () => {
        const image = new THREE.Vector3();
        assert.ok(imageInGlass(34, 8, 34, image));
        assert.ok(Math.abs(image.x - GLASS_X - (GLASS_X - 34)) < 1e-9);
        assert.equal(imageInGlass(30, 8, 34, image), false);
        assert.equal(imageInGlass(38.75, 10, 34, image), false);
    });
});
