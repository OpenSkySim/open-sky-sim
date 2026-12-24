import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { areaFeatherRad, bakedInsideRadiusM, shellQuadDepth, shellQuadEdge } from './atmosphereShellModelBuilder';

const RAD = Math.PI / 180;
const box = (west: number, south: number, east: number, north: number) =>
    new THREE.Vector4(west * RAD, south * RAD, east * RAD, north * RAD);

/** The Azov area's box, whose north edge runs 24 km above Primorsko-Akhtarsk. */
const AZOV = box(32.168, 41.001, 45.703, 46.274);
const AKHTARSK = { lat: 46.0606 * RAD, lon: 38.2252 * RAD };

describe('areaFeatherRad', () => {
    it('is narrow near the ground', () => {
        assert.ok(areaFeatherRad(10) * 6_378_137 <= 1000 + 1e-6);
        assert.ok(areaFeatherRad(-50) * 6_378_137 <= 1000 + 1e-6);
    });

    it('widens with height up to half a degree', () => {
        assert.ok(areaFeatherRad(5_000) > areaFeatherRad(500));
        assert.equal(areaFeatherRad(1_000_000), 0.5 * RAD);
    });
});

describe('bakedInsideRadiusM', () => {
    it('counts ground 24 km inside an edge as baked from low down', () => {
        // The full 55 km blend left this 0: the map's land was laid over the
        // real terrain here at about half strength.
        const inside = bakedInsideRadiusM(AKHTARSK.lat, AKHTARSK.lon, [AZOV], 1, 10);
        assert.ok(inside > 15_000, `inside ${inside}`);
    });

    it('keeps the wide blend from high up', () => {
        assert.equal(bakedInsideRadiusM(AKHTARSK.lat, AKHTARSK.lon, [AZOV], 1, 100_000), 0);
    });

    it('is 0 outside every area', () => {
        assert.equal(bakedInsideRadiusM(47 * RAD, AKHTARSK.lon, [AZOV], 1, 10), 0);
    });
});

describe('where the shell is drawn low down', () => {
    const FAR = 550_000, INSIDE = 40_000;
    const view = (pitchDeg: number, rollDeg: number) => {
        const camera = new THREE.PerspectiveCamera(60, 2, 0.5, FAR);
        camera.rotation.set(pitchDeg * RAD, 0.7, rollDeg * RAD, 'YXZ');
        camera.updateMatrixWorld();
        return camera;
    };
    const UP = new THREE.Vector3(0, 1, 0);

    it('covers every pixel of ground past the inside radius', () => {
        const edge = new THREE.Vector3(), ray = new THREE.Vector3();
        let left = 0;
        for (const pitch of [-80, -30, -5, 0, 5, 30, 80]) {
            for (const roll of [0, 20, 90, 180, -130]) {
                const camera = view(pitch, roll);
                const depth = shellQuadDepth(INSIDE, camera.projectionMatrixInverse, FAR);
                // A ramp that stands 300 m over the camera.
                shellQuadEdge(camera.projectionMatrixInverse, new THREE.Matrix3().setFromMatrix4(camera.matrixWorld), UP, INSIDE, 300, edge);
                for (let x = -1; x <= 1; x += 0.1) {
                    for (let y = -1; y <= 1; y += 0.1) {
                        const drawn = x * edge.x + y * edge.y <= edge.z + 1e-6;
                        left += drawn ? 0 : 1;
                        ray.set(x, y, -1).applyMatrix4(camera.projectionMatrixInverse).normalize();
                        const viewW = -ray.z * INSIDE;
                        assert.ok(depth < Math.log2(1 + viewW) / Math.log2(1 + FAR), 'depth in front of the ground there');
                        const rise = ray.applyMatrix4(new THREE.Matrix4().extractRotation(camera.matrixWorld)).y * INSIDE;
                        assert.ok(drawn || rise > 302 + 0.002 * INSIDE, `pitch ${pitch} roll ${roll} at ${x}, ${y}: ${rise} m up`);
                    }
                }
            }
        }
        assert.ok(left > 2_000, 'and leaves sky out');
    });

    it('covers the whole view when nothing is known to be inside', () => {
        const camera = view(0, 0);
        assert.equal(shellQuadDepth(0, camera.projectionMatrixInverse, FAR), 0);
        const edge = shellQuadEdge(camera.projectionMatrixInverse, new THREE.Matrix3().setFromMatrix4(camera.matrixWorld), UP, 0, 0, new THREE.Vector3());
        assert.deepEqual(edge.toArray(), [0, 1, 2]);
    });
});
