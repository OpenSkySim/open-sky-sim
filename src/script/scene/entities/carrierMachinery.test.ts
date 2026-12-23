import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import {
    CarrierMachinery, KUZ_DOOR_ROLL_M, KUZ_LIFT_RISE_M, KUZ_LIFT_TRAVEL_S, carrierMachineOfNode, isCarrierMovingNode,
} from './carrierMachinery';
import { CarrierWalkSurface } from './carrierWalkSurface';

/** A flat quad x0..x1, z0..z1 at height y, as two triangles. */
function floor(x0: number, x1: number, z0: number, z1: number, y: number): number[] {
    return [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1];
}

/** A wall in the plane x = x, from z0..z1 and y0..y1. */
function wallX(x: number, z0: number, z1: number, y0: number, y1: number): number[] {
    return [x, y0, z0, x, y1, z0, x, y1, z1, x, y0, z0, x, y1, z1, x, y0, z1];
}

function node(name: string): THREE.Object3D {
    const o = new THREE.Object3D();
    o.name = name;
    return o;
}

/** Run the machinery long enough for anything under way to arrive. */
function settle(m: CarrierMachinery): void {
    for (let i = 0; i < 20 * 60; i++) m.update(1 / 60);
}

/** `seconds` of play at 60 frames a second. */
function run(m: CarrierMachinery, seconds: number): void {
    for (let i = 0; i < Math.round(seconds * 60); i++) m.update(1 / 60);
}

describe('carrier machinery', () => {
    it('knows its nodes, and what a click on each moves', () => {
        assert.equal(carrierMachineOfNode('lift_fwd'), 'lift_fwd');
        assert.equal(carrierMachineOfNode('lift_aft_1'), 'lift_aft');
        assert.equal(carrierMachineOfNode('hdoor_fwd_bay'), 'door_fwd');
        assert.equal(carrierMachineOfNode('hdoor_aft_bay_2'), 'door_aft');
        assert.equal(carrierMachineOfNode('hctl_aft_lift'), 'lift_aft');
        assert.equal(carrierMachineOfNode('hctl_fwd_door'), 'door_fwd');
        assert.equal(carrierMachineOfNode('hangar'), undefined);
        assert.equal(carrierMachineOfNode('ready_room'), undefined);
        assert.ok(isCarrierMovingNode('lift_fwd') && isCarrierMovingNode('hdoor_aft_bay'));
        assert.ok(!isCarrierMovingNode('hctl_fwd_lift') && !isCarrierMovingNode('hangar'));
    });

    it('takes a clicked lift up to the deck and down again, its node with it', () => {
        const lift = node('lift_fwd');
        const m = new CarrierMachinery([lift, node('lift_aft'), node('hangar')]);
        m.update(0);
        assert.equal(lift.position.y, 0);
        assert.ok(m.toggle('lift_fwd'));
        run(m, KUZ_LIFT_TRAVEL_S / 2);
        assert.ok(m.moving('lift_fwd'));
        assert.ok(Math.abs(lift.position.y - KUZ_LIFT_RISE_M / 2) < 1e-6, 'half way at half time');
        settle(m);
        assert.ok(!m.moving('lift_fwd'));
        assert.ok(Math.abs(lift.position.y - KUZ_LIFT_RISE_M) < 1e-6);
        m.toggle('lift_fwd');
        settle(m);
        assert.ok(Math.abs(lift.position.y) < 1e-6);
    });

    it('runs on the clock it is given', () => {
        const slow = new CarrierMachinery([node('lift_fwd')], d => Math.min(d, 0.1)), sim = new CarrierMachinery([node('lift_fwd')]);
        for (const m of [slow, sim]) m.toggle('lift_fwd');
        for (let i = 0; i < 30; i++) {
            slow.update(0.5);
            sim.update(0.1);
        }
        assert.ok(slow.position('lift_fwd') > 0);
        assert.equal(slow.position('lift_fwd'), sim.position('lift_fwd'));
    });

    it('shuts a door by rolling its bay in front of the opening, and opens it again', () => {
        const fwd = node('hdoor_fwd_bay');
        const aft = node('hdoor_aft_bay');
        const m = new CarrierMachinery([fwd, aft]);
        m.toggle('door_fwd');
        m.toggle('door_aft');
        settle(m);
        assert.ok(Math.abs(fwd.position.z + KUZ_DOOR_ROLL_M) < 1e-6, 'the forward bay rolls forward, onto its opening');
        assert.ok(Math.abs(aft.position.z - KUZ_DOOR_ROLL_M) < 1e-6, 'the aft bay rolls aft');
        m.toggle('door_aft');
        settle(m);
        assert.ok(Math.abs(aft.position.z) < 1e-6);
    });

    it('holds a door while something stands in its way, and shuts it after', () => {
        const bay = new THREE.Mesh(new THREE.BoxGeometry(1, 7, 24).translate(17.7, 7.7, 0));
        bay.name = 'hdoor_aft_bay';
        const m = new CarrierMachinery([bay]);
        let there = true;
        m.doorBlocked = door => there && door.z + door.halfLength > 20;
        m.toggle('door_aft');
        settle(m);
        assert.ok(bay.position.z > 7.5 && bay.position.z <= 8, `held at ${bay.position.z}`);
        there = false;
        settle(m);
        assert.ok(!m.moving('door_aft'));
    });

    it('turns back when clicked on the way', () => {
        const lift = node('lift_aft');
        const m = new CarrierMachinery([lift]);
        m.toggle('lift_aft');
        run(m, KUZ_LIFT_TRAVEL_S / 4);
        m.toggle('lift_aft');
        settle(m);
        assert.ok(Math.abs(lift.position.y) < 1e-6);
    });

    it('leaves a lift the hangar spawn holds to it, and keeps it where it was let go', () => {
        const lift = node('lift_fwd');
        const m = new CarrierMachinery([lift]);
        m.holdLift('lift_fwd', 4);
        assert.ok(!m.toggle('lift_fwd'), 'no click while held');
        run(m, 1);
        assert.ok(Math.abs(lift.position.y - 4) < 1e-6);
        m.holdLift('lift_fwd', KUZ_LIFT_RISE_M);
        run(m, 1);
        m.holdLift('lift_fwd', undefined);
        settle(m);
        assert.ok(Math.abs(lift.position.y - KUZ_LIFT_RISE_M) < 1e-6, 'stays up once let go');
        assert.ok(m.toggle('lift_fwd'));
        settle(m);
        assert.ok(Math.abs(lift.position.y) < 1e-6);
    });
});

describe('a moving part of the walk surface', () => {
    // A hangar floor (y 0) under a deck (y 10) with a hole at x 10..20; the
    // lift fills the hole, baked down at the hangar floor.
    function shipWithLift(): { surface: CarrierWalkSurface; offset: { x: number; y: number; z: number } } {
        const surface = new CarrierWalkSurface([
            ...floor(0, 30, 0, 20, 0),
            ...floor(0, 10, 0, 20, 10),
            ...floor(20, 30, 0, 20, 10),
        ]);
        const offset = { x: 0, y: 0, z: 0 };
        surface.addMovingPart(floor(10, 20, 0, 20, 0.05), offset);
        return { surface, offset };
    }

    it('is stood on where it is now', () => {
        const { surface, offset } = shipWithLift();
        assert.ok(Math.abs(surface.floorAt(15, 10, 0) - 0.05) < 1e-6, 'on the lift, down in the hangar');
        offset.y = 9.95;
        assert.ok(Number.isNaN(surface.floorAt(15, 10, 0)) || surface.floorAt(15, 10, 0) < 0.1,
            'under the raised lift: the hangar floor at most');
        assert.ok(Math.abs(surface.floorAt(15, 10, 9.9) - 10) < 1e-6, 'on the lift, raised to the deck');
    });

    it('carries a pilot standing on it up with it', () => {
        const { surface, offset } = shipWithLift();
        let y = surface.floorAt(15, 10, 0);
        for (let k = 1; k <= 100; k++) {
            offset.y = 9.95 * k / 100;
            y = surface.floorAt(15, 10, y);
        }
        assert.ok(Math.abs(y - 10) < 1e-6);
    });

    it('stops a pilot where a shut door now stands', () => {
        const surface = new CarrierWalkSurface(floor(0, 30, 0, 30, 0));
        const offset = { x: 0, y: 0, z: 0 };
        // The door, open: in the plane x 15 from z 20..28, clear of the way at z 10.
        surface.addMovingPart(wallX(15, 20, 28, 0, 6), offset);
        assert.ok(!surface.blocked(14, 10, 16, 10, 0), 'open');
        offset.z = -12;
        assert.ok(surface.blocked(14, 10, 16, 10, 0), 'shut');
    });
});

