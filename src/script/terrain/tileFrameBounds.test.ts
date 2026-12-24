import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { TileView, nearDistanceInTile, offScreen, skipHiddenMatricesUnder, skipMatrixWhileHidden, sphereInTile } from './tileFrameBounds';

/** A tile turned, scaled and placed as baked ones are, with one part in it. */
function tile(x: number) {
    const group = new THREE.Group();
    group.position.set(30_000 + x, -400, -72_000);
    group.quaternion.setFromEuler(new THREE.Euler(0.3, 0.1, -0.2));
    group.scale.setScalar(0.137);
    group.updateMatrix();
    group.matrixAutoUpdate = false;
    const part = new THREE.Mesh(new THREE.SphereGeometry(900, 8, 6));
    part.position.set(4_000, 350, -9_000);
    group.add(part);
    return { group, part };
}

describe('TileView', () => {
    it('measures what the matrix product per part measured', () => {
        const view = new TileView();
        for (let i = 0; i < 40; i++) {
            const { group, part } = tile(i * 500);
            const eye = new THREE.Vector3(Math.sin(i) * 60_000, 200 + i * 400, Math.cos(i * 1.7) * 90_000);
            view.set(group, eye);
            const local = view.sphereOf(part);
            const scene = sphereInTile(part, group, new THREE.Sphere());
            const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-4, `${a} and ${b}`);
            close(view.nearM(local), nearDistanceInTile(part, group, eye));
            close(view.farM(local), scene.center.distanceTo(eye) + scene.radius);
            close(view.heightM(local), Math.max(
                Math.abs(eye.y - (scene.center.y - scene.radius)), Math.abs(eye.y - (scene.center.y + scene.radius))));
        }
    });

    it('is no distance away from inside', () => {
        const { group, part } = tile(0);
        const view = new TileView().set(group, sphereInTile(part, group, new THREE.Sphere()).center);
        assert.equal(view.nearM(view.sphereOf(part)), 0);
    });
});

describe('skipMatrixWhileHidden', () => {
    it('leaves a hidden object behind and catches it up when it shows, though nothing moved since', () => {
        const root = new THREE.Group();
        const part = new THREE.Mesh();
        part.matrixAutoUpdate = false;
        skipMatrixWhileHidden(part);
        root.add(part);
        part.visible = false;
        root.position.set(5, 0, 0);
        root.updateMatrixWorld();
        assert.equal(part.matrixWorld.elements[12], 0);
        root.updateMatrixWorld();
        part.visible = true;
        root.updateMatrixWorld();
        assert.equal(part.matrixWorld.elements[12], 5);
    });
});

describe('offScreen', () => {
    const camera = new THREE.PerspectiveCamera(50, 1.8, 1, 1e6);
    const lookFrom = (eye: THREE.Vector3, yaw: number, pitch: number) => {
        camera.position.copy(eye);
        camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
        camera.updateMatrixWorld();
        return new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    };

    it('never drops a part with a triangle on screen, and drops most that have none', () => {
        const { group, part } = tile(0);
        part.geometry = new THREE.PlaneGeometry(9_000, 9_000, 12, 12).rotateX(-Math.PI / 2).toNonIndexed();
        part.updateMatrix();
        const scene = new THREE.Matrix4().multiplyMatrices(group.matrix, part.matrix);
        const centre = sphereInTile(part, group, new THREE.Sphere()).center;
        const position = part.geometry.getAttribute('position');
        const v = new THREE.Vector4();
        let dropped = 0, off = 0, on = 0;
        for (let i = 0; i < 600; i++) {
            const eye = new THREE.Vector3(Math.sin(i * 2.3), 0.05 + (i % 7) / 8, Math.cos(i * 1.7))
                .multiplyScalar(200 + (i % 11) * 150).add(centre);
            const clip = lookFrom(eye, i * 0.7, Math.sin(i) * 0.6);
            let shows = false;
            for (let t = 0; t < position.count && !shows; t += 3) {
                let all = 31;
                for (let k = 0; k < 3; k++) {
                    v.set(position.getX(t + k), position.getY(t + k), position.getZ(t + k), 1).applyMatrix4(scene).applyMatrix4(clip);
                    all &= (v.x < -v.w ? 1 : 0) | (v.x > v.w ? 2 : 0) | (v.y < -v.w ? 4 : 0) | (v.y > v.w ? 8 : 0) | (v.w <= 0 ? 16 : 0);
                }
                shows = all === 0;
            }
            const gone = offScreen(part, group, clip);
            assert.ok(!(shows && gone), `view ${i} lost a tile it shows`);
            if (shows) { on++; } else { off++; }
            if (gone) { dropped++; }
        }
        assert.ok(on > 50 && off > 50, `${on} on, ${off} off`);
        assert.ok(dropped > off * 0.7, `${dropped} of ${off}`);
    });

    it('measures the part again when its vertices move', () => {
        const { group, part } = tile(0);
        const centre = sphereInTile(part, group, new THREE.Sphere()).center;
        const clip = lookFrom(centre.clone().add(new THREE.Vector3(0, 0, -5_000)), 0, 0);
        assert.ok(offScreen(part, group, clip), 'behind the camera');
        const position = part.geometry.getAttribute('position') as THREE.BufferAttribute;
        const inFront = centre.clone().add(new THREE.Vector3(0, 0, -9_000)).applyMatrix4(group.matrix.clone().invert()).sub(part.position);
        position.setXYZ(0, inFront.x, inFront.y, inFront.z);
        position.needsUpdate = true;
        assert.ok(!offScreen(part, group, clip));
    });
});

describe('skipHiddenMatricesUnder', () => {
    function tree() {
        const root = new THREE.Group();
        const { group, part } = tile(0);
        const leaf = new THREE.Object3D();
        leaf.position.set(3, 4, 5);
        part.add(leaf);
        root.add(group);
        return { root, group, part, leaf };
    }

    it('puts shown objects where three would, and hidden ones once shown again', () => {
        const ours = tree(), plain = tree();
        skipHiddenMatricesUnder(ours.root);
        const same = (what: string) => (['root', 'group', 'part', 'leaf'] as const).forEach(k =>
            assert.deepEqual(ours[k].matrixWorld.elements, plain[k].matrixWorld.elements, `${what}: ${k}`));
        const both = (f: (t: ReturnType<typeof tree>) => void) => [ours, plain].forEach(t => { f(t); t.root.updateMatrixWorld(); });
        both(() => { });
        same('at first');
        const before = ours.leaf.matrixWorld.clone();
        both(t => { t.part.visible = false; t.root.position.x += 700; });
        assert.deepEqual(ours.leaf.matrixWorld.elements, before.elements, 'left alone while hidden');
        both(t => { t.part.visible = true; });
        same('shown again');
        both(t => { t.leaf.position.y += 9; });
        same('moved alone');
    });
});
