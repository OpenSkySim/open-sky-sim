import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { areaFeatherRad, bakedInsideRadiusM } from './atmosphereShellModelBuilder';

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
