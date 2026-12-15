import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import {
    CarrierMachinery, KUZ_DOOR_SLIDE_M, KUZ_LIFT_RISE_M, KUZ_LIFT_TRAVEL_S, carrierMachineOfNode, isCarrierMovingNode,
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

describe('carrier machinery', () => {
    it('knows its nodes, and what a click on each moves', () => {
        assert.equal(carrierMachineOfNode('lift_fwd'), 'lift_fwd');
        assert.equal(carrierMachineOfNode('lift_aft_1'), 'lift_aft');
        assert.equal(carrierMachineOfNode('hdoor_fwd_a'), 'door_fwd');
        assert.equal(carrierMachineOfNode('hdoor_aft_b'), 'door_aft');
        assert.equal(carrierMachineOfNode('hctl_aft_lift'), 'lift_aft');
        assert.equal(carrierMachineOfNode('hctl_fwd_door'), 'door_fwd');
        assert.equal(carrierMachineOfNode('hangar'), undefined);
        assert.equal(carrierMachineOfNode('ready_room'), undefined);
        assert.ok(isCarrierMovingNode('lift_fwd') && isCarrierMovingNode('hdoor_aft_a'));
        assert.ok(!isCarrierMovingNode('hctl_fwd_lift') && !isCarrierMovingNode('hangar'));
    });

    it('takes a clicked lift up to the deck and down again, its node with it', () => {
        const lift = node('lift_fwd');
        const m = new CarrierMachinery([lift, node('lift_aft'), node('hangar')]);
        m.update(0);
        assert.equal(lift.position.y, 0);
        assert.ok(m.toggle('lift_fwd'));
        m.update(KUZ_LIFT_TRAVEL_S / 2);
        assert.ok(m.moving('lift_fwd'));
        assert.ok(Math.abs(lift.position.y - KUZ_LIFT_RISE_M / 2) < 1e-6, 'half way at half time');
        settle(m);
        assert.ok(!m.moving('lift_fwd'));
        assert.ok(Math.abs(lift.position.y - KUZ_LIFT_RISE_M) < 1e-6);
        m.toggle('lift_fwd');
        settle(m);
        assert.ok(Math.abs(lift.position.y) < 1e-6);
    });

    it('shuts a door by sliding both leaves together, and opens it again', () => {
        const a = node('hdoor_aft_a');
        const b = node('hdoor_aft_b');
        const m = new CarrierMachinery([a, b]);
        m.toggle('door_aft');
        settle(m);
        assert.ok(Math.abs(a.position.z - KUZ_DOOR_SLIDE_M) < 1e-6, 'the forward leaf moves aft');
        assert.ok(Math.abs(b.position.z + KUZ_DOOR_SLIDE_M) < 1e-6, 'the aft leaf moves forward');
        m.toggle('door_aft');
        settle(m);
        assert.ok(Math.abs(a.position.z) < 1e-6 && Math.abs(b.position.z) < 1e-6);
    });

    it('turns back when clicked on the way', () => {
        const lift = node('lift_aft');
        const m = new CarrierMachinery([lift]);
        m.toggle('lift_aft');
        m.update(KUZ_LIFT_TRAVEL_S / 4);
        m.toggle('lift_aft');
        settle(m);
        assert.ok(Math.abs(lift.position.y) < 1e-6);
    });

    it('leaves a lift the hangar spawn holds to it, and keeps it where it was let go', () => {
        const lift = node('lift_fwd');
        const m = new CarrierMachinery([lift]);
        m.holdLift('lift_fwd', 4);
        assert.ok(!m.toggle('lift_fwd'), 'no click while held');
        m.update(1);
        assert.ok(Math.abs(lift.position.y - 4) < 1e-6);
        m.holdLift('lift_fwd', KUZ_LIFT_RISE_M);
        m.update(1);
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

    it('stops a pilot where a shut door leaf now stands', () => {
        const surface = new CarrierWalkSurface(floor(0, 30, 0, 30, 0));
        const offset = { x: 0, y: 0, z: 0 };
        // The leaf, open: in the plane x 15 from z 20..28, clear of the way at z 10.
        surface.addMovingPart(wallX(15, 20, 28, 0, 6), offset);
        assert.ok(!surface.blocked(14, 10, 16, 10, 0), 'open');
        offset.z = -12;
        assert.ok(surface.blocked(14, 10, 16, 10, 0), 'shut');
    });
});

describe('the fire bay curtains', () => {
    it('answer a click on any leaf, and count as moving', () => {
        assert.equal(carrierMachineOfNode('hcurtain_fwd_0'), 'curtain_fwd');
        assert.equal(carrierMachineOfNode('hcurtain_aft_3_1'), 'curtain_aft');
        assert.ok(isCarrierMovingNode('hcurtain_aft_2'));
    });

    it('open by sliding every leaf onto the one at the end away from the lift, and shut again', () => {
        const leaves = [0, 1, 2, 3].map(k => node(`hcurtain_aft_${k}`));
        const fwdLeaf = node('hcurtain_fwd_3');
        const m = new CarrierMachinery([...leaves, fwdLeaf]);
        m.toggle('curtain_aft');
        m.toggle('curtain_fwd');
        settle(m);
        // The aft bay's opening is aft of it: its leaves stack forward (-z), k leaf widths each.
        leaves.forEach((leaf, k) => assert.ok(Math.abs(leaf.position.z + 5.2 * k) < 1e-6, `aft leaf ${k}`));
        assert.ok(Math.abs(fwdLeaf.position.z - 5.2 * 3) < 1e-6, 'the forward bay stacks aft');
        m.toggle('curtain_aft');
        settle(m);
        leaves.forEach(leaf => assert.ok(Math.abs(leaf.position.z) < 1e-6));
    });
});
