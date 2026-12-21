import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { Faction } from '../../weapons/combatant';
import { defaultFm2Config } from '../fm2/fm2AircraftConfig';
import { CombatSim } from './combatSim';
import { PowerLineColliders, SerializedPowerTile } from './powerLineColliders';
import { serializeWorld } from './serializedWorld';
import { SimControlInputs } from './simTypes';
import { AC, AC_STRIDE } from './simSnapshotCodec';

/** Flying into power lines: the wires and masts the terrain sends (PowerMeshes) are solid. */

const INPUT: SimControlInputs = {
    pitch: 0, roll: 0, yaw: 0, throttle: 0.5, landingGearDeployed: false, flapsExtended: false,
    airbrakesExtended: false, hookDeployed: false, wheelBrakesApplied: false, pitchLimiterMode: 0,
    limitersEnabled: true, wantForceVectors: false, firing: false,
};

/** A box airframe, 12 m span, 2 m tall, 14 m long (nose at +Z). */
function boxMesh() {
    const tris: number[] = [];
    const v = (x: number, y: number, z: number) => [x * 6, y, z * 7];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => tris.push(...a, ...b, ...c, ...a, ...c, ...d);
    quad(v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1));
    quad(v(-1, 1, -1), v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1));
    quad(v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), v(1, -1, -1));
    quad(v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1));
    quad(v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1));
    quad(v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), v(1, -1, 1));
    return { triangles: tris, aabb: { min: [-6, -1, -7] as [number, number, number], max: [6, 1, 7] as [number, number, number] } };
}

/**
 * A line across the flight path at z = 300: wires from x = -200 to 200 every
 * metre from `fromY` to `toY` (the aircraft sinks on the way there), and a
 * mast at x = `mastX`.
 */
function tile(fromY: number, toY: number, mastX: number): SerializedPowerTile {
    const wires: number[] = [];
    for (let y = fromY; y <= toY; y++) {
        wires.push(-200, y, 300, 200, y, 300);
    }
    return { key: '12/1/1', masts: new Float32Array([mastX, 0, 300, 2.5, 30]), wires: new Float32Array(wires) };
}

/** An aircraft at 100 m flying +Z at 100 m/s for four seconds, through x = 0. */
function fly(power?: SerializedPowerTile): boolean {
    const sim = new CombatSim();
    sim.setWorld(serializeWorld([], [], [{
        center: new THREE.Vector3(0, 0, 0), heading: 0, halfLength: 1000, halfWidth: 30,
    }], [], [], []));
    if (power) {
        sim.applyPowerLines({ add: [power], remove: [] });
    }
    sim.addAircraft({
        id: 'a', faction: Faction.PLAYER, control: 'external', model: 'fm2', aircraftConfig: defaultFm2Config,
        hitRadius: 10, maxHealth: 100, collision: boxMesh(),
        spawn: { position: [0, 100, 0], quaternion: [0, 0, 0, 1], velocity: [0, 0, 100], landed: false, throttle: 0.5, airborne: true },
        enabled: true,
    });
    let crashed = false;
    for (let i = 0; i < 4 * 60 && !crashed; i++) {
        sim.step(1 / 60, { a: INPUT });
        const snap = sim.encodeSnapshotInto(undefined, undefined);
        const k = snap.ids.indexOf('a');
        crashed = snap.aircraft[k * AC_STRIDE + AC.crashed] !== 0;
    }
    return crashed;
}

describe('power-line collisions', () => {
    it('a wire across the flight path at the aircraft\'s height brings it down', () => {
        assert.equal(fly(tile(50, 100, 150)), true);
    });

    it('a wire well below it does not', () => {
        assert.equal(fly(tile(10, 30, 150)), false);
        assert.equal(fly(), false);
    });

    it('a mast in its path brings it down', () => {
        assert.equal(fly({ ...tile(0, 0, 0), masts: new Float32Array([0, 0, 300, 0.3, 120]), wires: new Float32Array(0) }), true);
    });

    it('a tile dropped is no longer solid', () => {
        const c = new PowerLineColliders();
        c.apply({ add: [tile(100, 100, 0)], remove: [] });
        let n = 0;
        c.near(0, 300, 10, () => { n++; }, () => { n++; });
        assert.equal(n, 2);
        c.apply({ add: [], remove: ['12/1/1'] });
        n = 0;
        c.near(0, 300, 10, () => { n++; }, () => { n++; });
        assert.equal(n, 0);
        assert.equal(c.size, 0);
    });
});
