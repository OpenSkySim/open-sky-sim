/**
 * The Ulyanovsk's ready room walks (assets/ulyanovsk.glb, built by
 * tools/build_ulyanovsk.py), with the walk controller the game uses: from the
 * hangar up the stair shaft into the room, and from the ready room start up
 * the trunk into the island and out of its door onto the flight deck. And her
 * three lifts and their doors, moved as the game moves them.
 */
import './ulyanovskSession.test-setup';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ACTIVE_CARRIER } from '../../state/activeCarrier';
import { KUZ_HANGAR_FLOOR_Y, KUZ_READY_ROOM_START, kuzIndoors, kuzLampShare } from './carrierParkedAircraft';
import { follow, glbTriangles, itWalksOnAndOffLifts, shipWithMachinery } from './carrierLiftWalk.test-setup';
import { KUZ_DECK_AT_LIFT_Y, isCarrierMovingNode } from './carrierMachinery';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { KUZ_SEATS, seatStandSpot } from './pilotSeats';
import { PilotWalkController } from './pilotWalkController';

const GLB = 'assets/ulyanovsk.glb';

describe('Ulyanovsk ready room walk (assets/ulyanovsk.glb)', () => {
    const surface = new CarrierWalkSurface(glbTriangles(GLB));
    const pilot = () => new PilotWalkController({
        groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
        blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
    });

    it('runs as the Ulyanovsk', () => {
        assert.equal(ACTIVE_CARRIER, 'ulyanovsk');
    });

    it('stands on the hangar floor, the ready room floor and the flight deck', () => {
        assert.ok(Math.abs(surface.floorAt(0, 25, 4.6) - 4.5) < 0.01, 'hangar');
        assert.ok(Math.abs(surface.floorAt(23, 18.5, 8.1) - 8) < 0.01, 'ready room');
        assert.ok(Math.abs(surface.floorAt(0, 0, 14) - 13.5) < 0.05, 'flight deck');
    });

    // Through the personnel door in the hangar's starboard wall (z 24.4..25.6),
    // up the shaft's stair forward, onto its head landing and in through the
    // room's inboard door.
    const UP_FROM_HANGAR: [number, number][] = [
        [16, 25], [18.85, 25],               // through the door onto the landing
        [18.85, 19.2],                       // up the stair to the landing at its head
        [21.0, 19.2],                        // through the room's door
    ];

    it('walks from the hangar up the stair into the ready room', () => {
        const c = pilot();
        c.place(12, 25, Math.PI / 2, 4.5);
        assert.ok(follow(c, UP_FROM_HANGAR, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `in the ready room: y ${c.y}`);
    });

    it('walks back down to the hangar', () => {
        const c = pilot();
        c.place(21.0, 19.2, -Math.PI / 2, 8);
        const route = [...UP_FROM_HANGAR].reverse().slice(1).concat([[12, 25]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.5) < 0.01, `on the hangar floor: y ${c.y}`);
    });

    // From the start, through the starboard door into the trunk, up its stair
    // forward into the island, and inboard out of the island's door.
    const UP_TO_DECK: [number, number][] = [
        [27.35, 19.1],                       // through the trunk door
        [27.35, 10.7],                       // up the stair to the corridor at its head
        [21.5, 10.7],                        // out of the island's door onto the deck
    ];

    it('walks from the ready room start up through the island onto the flight deck', () => {
        const c = pilot();
        const s = KUZ_READY_ROOM_START;
        c.place(s.x, s.z, s.heading, s.y);
        assert.ok(Math.abs(c.y - 8) < 0.01, `starts on the ready room floor: y ${c.y}`);
        let outAt = '';
        let indoors = true;
        assert.ok(follow(c, UP_TO_DECK, 120, p => {
            const now = kuzIndoors(p.x, p.y, p.z);
            if (indoors && !now) outAt = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`;
            indoors = now;
        }), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 13.5) < 0.08, `on the flight deck: y ${c.y}`);
        assert.ok(!indoors && outAt !== '', 'out under the sky');
    });

    it('walks back in from the deck and down to the ready room', () => {
        const c = pilot();
        c.place(21.5, 10.7, Math.PI / 2, 13.5);
        const route = [...UP_TO_DECK].reverse().slice(1).concat([[25.4, 19.1]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `back in the ready room: y ${c.y}`);
    });

    it('has a stand spot on the floor in front of every chair', () => {
        assert.equal(KUZ_SEATS.length, 16);
        for (const seat of KUZ_SEATS) {
            const s = seatStandSpot(seat);
            assert.ok(Math.abs(surface.floorAt(s.x, s.z, 8.3) - 8) < 0.01, `in front of ${seat.x}, ${seat.z}`);
        }
    });
});

describe('Ulyanovsk lifts and lift doors (assets/ulyanovsk.glb)', () => {
    /** Each lift: a spot in the hangar inside its opening, and one out on the platform. */
    const LIFTS = [
        { lift: 'fwd', z: -20, inX: 14, outX: 28 },
        { lift: 'aft', z: 70, inX: 14, outX: 28 },
        { lift: 'port', z: 113, inX: -17, outX: -32 },
    ] as const;

    const ship = () => shipWithMachinery(GLB);

    it('raises all three lifts from the hangar floor to the deck, nothing in the way', () => {
        const { machinery, surface, settle } = ship();
        const fixed = new CarrierWalkSurface(glbTriangles(GLB, n => !isCarrierMovingNode(n)));
        for (const { lift, z, outX } of LIFTS) {
            assert.ok(Math.abs(surface.floorAt(outX, z, 5) - KUZ_HANGAR_FLOOR_Y) < 0.05, `${lift} built down`);
            for (const dx of [-7, 0, 7]) for (const dz of [-6, 0, 6]) {
                const under = fixed.floorAt(outX + dx, z + dz, KUZ_DECK_AT_LIFT_Y + 1);
                assert.ok(!(under > KUZ_HANGAR_FLOOR_Y + 0.1), `${lift}: the ship at y ${under} in its path, ${dx}, ${dz}`);
            }
            assert.ok(machinery.toggle(`lift_${lift}`));
        }
        settle();
        for (const { lift, z, outX } of LIFTS) {
            assert.ok(Math.abs(surface.floorAt(outX, z, 15) - KUZ_DECK_AT_LIFT_Y) < 0.05, `${lift} up at the deck`);
        }
    });

    it('lets a pilot out onto each lowered lift, and shuts them in with its door', () => {
        const { machinery, surface, settle } = ship();
        const out = (l: typeof LIFTS[number]) => {
            const c = new PilotWalkController({
                groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
                blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
            });
            c.place(l.inX, l.z, 0, KUZ_HANGAR_FLOOR_Y);
            return follow(c, [[l.outX, l.z]], 40);
        };
        for (const l of LIFTS) assert.ok(out(l), `${l.lift}: out through the open door`);
        for (const l of LIFTS) machinery.toggle(`door_${l.lift}`);
        settle();
        for (const l of LIFTS) assert.ok(!out(l), `${l.lift}: stopped by the shut door`);
    });

    it('is daylit out on the port lift, lamp-lit inside its door', () => {
        assert.equal(kuzLampShare(-20, KUZ_HANGAR_FLOOR_Y, 113), 1);
        assert.equal(kuzLampShare(-30, KUZ_HANGAR_FLOOR_Y, 113), 0);
    });

    // Doorways as built (tools/build_ulyanovsk.py LIFTS 'door'), platforms along their inboard edge.
    itWalksOnAndOffLifts(GLB, [
        { lift: 'fwd', inX: 14, outX: 28, door: [-27.6, -11.75], platform: [-32.0, -8.4] },
        { lift: 'aft', inX: 14, outX: 28, door: [62.65, 78.2], platform: [58.6, 82.6] },
        { lift: 'port', inX: -17, outX: -32, door: [106.3, 120.15], platform: [103.2, 125.0] },
    ]);
});
