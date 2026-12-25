import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { carrierSight, CarrierSight } from './carrierSight';
import { CarrierWalkSurface } from './carrierWalkSurface';

/** The Kuznetsov: what a camera at `eye` looking at `at` sees. */
function look(eye: [number, number, number], at: [number, number, number], pilot?: [number, number, number], covered = true): CarrierSight {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1e5);
    camera.position.set(...eye);
    camera.lookAt(...at);
    camera.updateMatrixWorld();
    const view = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    return { ...carrierSight(camera.position, view, covered, pilot && new THREE.Vector3(...pilot), { outside: true, hangar: true }) };
}

describe('carrierSight', () => {
    it('from the ready room, neither the sea nor the hangar shows', () => {
        assert.deepEqual(look([25, 10, 13], [31.5, 9.5, 13]), { outside: false, hangar: false });
    });

    it('towards the hangar door the hangar shows, but no lift doorway in the same wall', () => {
        assert.equal(look([22, 7, 2], [0, 6, 2]).hangar, true);
        assert.equal(look([22, 7, 2], [0, 6, 2]).outside, false);
        // The forward lift's doorway is ahead, but in the same wall as that door.
        assert.deepEqual(look([22, 7, 5], [18.4, 6, -5]), { outside: false, hangar: true });
    });

    it('in the hangar, the outside shows only with a lift doorway in view', () => {
        assert.deepEqual(look([5, 7, 0], [18, 6, -43]), { outside: true, hangar: true });
        assert.deepEqual(look([5, 7, 0], [-7, 6, 0]), { outside: false, hangar: true });
    });

    it('up the trunk to the way out, the outside shows', () => {
        assert.equal(look([28, 11, 20], [26, 14.5, 28.5]).outside, true);
    });

    it('sees everything on deck, on a lift, past the hull or with no deck overhead', () => {
        const all = { outside: true, hangar: true };
        assert.deepEqual(look([27, 16, 16], [27, 15, 8]), all);
        assert.deepEqual(look([22, 7, -43], [30, 6, -43]), all);
        assert.deepEqual(look([33, 9, 16], [27, 9, 8]), all);
        assert.deepEqual(look([27, 10, 16], [27, 9, 8], undefined, false), all);
        assert.deepEqual(look([27, 10, 16], [27, 9, 8], [22, 4.4, -43]), all);
    });

    it('sees the space the pilot is in, through the wall cut away between', () => {
        assert.equal(look([27, 10, 16], [27, 9, 8], [17, 4.4, 10]).hangar, true);
    });
});

describe('CarrierWalkSurface lines and cover', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const triangles: number[] = [];
    for (let i = 0; i < 300; i++) {
        const x = rnd() * 40, y = rnd() * 12, z = rnd() * 40;
        const wide = i % 10 === 0 ? 20 : 4;
        for (let k = 0; k < 3; k++) triangles.push(x + (rnd() - 0.5) * wide, y + (rnd() - 0.5) * wide / 2, z + (rnd() - 0.5) * wide);
    }
    const whole = new CarrierWalkSurface(triangles);
    const part = new CarrierWalkSurface(triangles.slice(0, 9 * 250));
    part.addMovingPart(triangles.slice(9 * 250), { x: 0, y: 0, z: 0 });
    const single: CarrierWalkSurface[] = [];
    for (let i = 0; i < triangles.length; i += 9) single.push(new CarrierWalkSurface(triangles.slice(i, i + 9)));
    const p = () => [rnd() * 44 - 2, rnd() * 14 - 1, rnd() * 44 - 2] as const;

    it('a line stops at the nearest face, as tested one by one', () => {
        let stopped = 0;
        for (let i = 0; i < 1500; i++) {
            const a = p(), b = p();
            const least = Math.min(...single.map(s => s.clearShare(...a, ...b)));
            assert.equal(whole.clearShare(...a, ...b), least);
            assert.equal(part.clearShare(...a, ...b), least);
            if (least < 1) stopped++;
        }
        assert.ok(stopped > 500 && stopped < 1500, `${stopped}`);
    });

    it('is covered wherever there is a ceiling above', () => {
        for (let i = 0; i < 3000; i++) {
            const [x, y, z] = p();
            assert.equal(whole.isCovered(x, z, y), Number.isFinite(whole.ceilingAbove(x, z, y)));
            assert.equal(part.isCovered(x, z, y), Number.isFinite(part.ceilingAbove(x, z, y)));
        }
    });
});
