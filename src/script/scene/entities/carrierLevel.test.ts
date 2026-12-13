import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { geodeticToWorld, makeEnuBasis, worldToGeodetic } from '../../terrain/geodesy';
import { KUZ_DECK_SLOPE, KUZ_LEVEL_QUAT, carrierRestRotation } from './carrierLevel';

const DEG = 180 / Math.PI;

/** The model's deck normal, as modelled (its deck plane rises along +x and -z). */
const DECK_NORMAL = new THREE.Vector3(-KUZ_DECK_SLOPE.perX, 1, -KUZ_DECK_SLOPE.perZ).normalize();

describe('carrierRestRotation', () => {
    it('turns the model\'s deck level at the scene origin', () => {
        const up = DECK_NORMAL.clone().applyQuaternion(KUZ_LEVEL_QUAT);
        assert.ok(up.angleTo(new THREE.Vector3(0, 1, 0)) * DEG < 1e-4);
    });

    it('stands the deck on the local vertical far from the origin, bow north', () => {
        // The Black Sea case: origin at an area's centre, the ship 500 km off it.
        const basis = makeEnuBasis(42.0, 36.0, 0);
        for (const [x, z] of [[-280_000, -330_000], [400_000, 50_000], [10_000, -2_000]]) {
            const q = carrierRestRotation(basis, x, z);
            const site = worldToGeodetic(basis, x, 0, z);
            const at = geodeticToWorld(basis, site.lat, site.lon, 0);
            const localUp = geodeticToWorld(basis, site.lat, site.lon, 100).sub(at).normalize();
            const north = geodeticToWorld(basis, site.lat + 0.001, site.lon, 0).sub(at).normalize();
            const deckUp = DECK_NORMAL.clone().applyQuaternion(q);
            const bow = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
            const lean = deckUp.angleTo(localUp) * DEG;
            const offNorth = bow.clone().projectOnPlane(localUp).angleTo(north.projectOnPlane(localUp)) * DEG;
            const sceneLean = localUp.angleTo(new THREE.Vector3(0, 1, 0)) * DEG;
            assert.ok(lean < 0.01, `(${x}, ${z}): deck ${lean.toFixed(4)} deg off the local vertical`);
            assert.ok(offNorth < 0.01, `(${x}, ${z}): bow ${offNorth.toFixed(4)} deg off north`);
            if (Math.hypot(x, z) > 100_000) assert.ok(sceneLean > 1, 'the scene\'s vertical is not the local one there');
        }
    });
});
