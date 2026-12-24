import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { BuildingMeshes } from './buildingMeshes';

/** BuildingMeshes with `count` tiles waiting, and a worker that answers between frames. */
function waiting(count: number) {
    const buildings = new BuildingMeshes({ manifest: {}, baseUrl: '', material: new THREE.Material() } as never);
    const inside = buildings as unknown as {
        on: boolean; pending: unknown[]; building: number;
        builder: { working: boolean; build: () => Promise<unknown[]> };
        bind: () => void;
    };
    let bound = 0, most = 0;
    inside.on = true;
    inside.pending = Array.from({ length: count }, () => ({ meshes: { buildings: 'pending' }, tile: {} }));
    inside.builder = { working: true, build: () => Promise.resolve([]) };
    inside.bind = () => { bound++; };
    /** Frames until every tile is bound. */
    const frames = async (hold: boolean) => {
        let n = 0;
        for (; bound < count && n < 1000; n++) {
            buildings.buildPending(1000, hold);
            most = Math.max(most, inside.building);
            await new Promise(resolve => setImmediate(resolve));
        }
        return { frames: n, most };
    };
    return frames;
}

describe('BuildingMeshes.buildPending', () => {
    it('binds a tile a frame in flight', async () => {
        const { frames, most } = await waiting(40)(false);
        assert.ok(frames >= 40, `${frames} frames`);
        assert.equal(most, 2);
    });

    it('does not make the loading screen wait a frame for every tile', async () => {
        // It draws 12 frames a second: 90 villages took it 7 s.
        const { frames } = await waiting(90)(true);
        assert.ok(frames <= 8, `${frames} frames`);
    });
});
