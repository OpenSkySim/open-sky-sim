/**
 * The Ulyanovsk's ready room walks (assets/ulyanovsk.glb, built by
 * tools/build_ulyanovsk.py), with the walk controller the game uses: from the
 * hangar up the stair shaft into the room, and from the ready room start up
 * the trunk into the island and out of the door in its stern onto the flight
 * deck. The room is the Kuznetsov's, and is held to it. And her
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
import { READY_ROOM_SHIFT } from './carrierDeckLayout';
import { READY_ROOM_CLOCK } from './carrierReadyRoomClock';
import { CREW_HALF_DEPTH_M, CREW_HALF_WIDTH_M, KUZ_CREW_SPOTS } from './pilotCrew';
import { CREW_CLOTHES, SHIP_CREW_POSTS, crewPostInView } from './shipCrew';
import { itHasAircraftCrew } from './aircraftCrew.test-setup';
import { itHasWalkingCrew } from './crewRound.test-setup';
import { SUIT_COLOURS } from './pilotLook';
import { KUZ_SEATS, sameSeat, seatStandSpot } from './pilotSeats';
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
        assert.ok(Math.abs(surface.floorAt(29.5, 28.5, 8.1) - 8) < 0.01, 'ready room');
        assert.ok(Math.abs(surface.floorAt(0, 0, 14) - 13.5) < 0.05, 'flight deck');
        assert.ok(Math.abs(surface.floorAt(29.35, 41.5, 14) - 13.5) < 0.02, 'inside the island\'s stern door');
        assert.ok(Math.abs(surface.floorAt(29.35, 45, 14) - 13.5) < 0.02, 'the deck outside it');
        // The round doors' coamings, stepped over: 0.25 m up.
        assert.ok(Math.abs(surface.floorAt(18.08, 33.35, 4.5) - 4.75) < 0.02, 'hangar door');
        assert.ok(Math.abs(surface.floorAt(22.75, 24.5, 8) - 8.25) < 0.02, 'ready room door');
        assert.ok(Math.abs(surface.floorAt(29.35, 31.58, 8) - 8.25) < 0.02, 'trunk door');
        assert.ok(Math.abs(surface.floorAt(29.35, 42.52, 13.5) - 13.75) < 0.02, 'island door');
    });

    it('has a flight deck that faces the sky, for the sun to light it', () => {
        const t = glbTriangles(GLB, n => n === 'carrier_deck');
        let up = 0, down = 0;
        for (let i = 0; i < t.length; i += 9) {
            // Twice the triangle's area seen from above, by its winding: positive facing up.
            const a = (t[i + 5] - t[i + 2]) * (t[i + 6] - t[i]) - (t[i + 3] - t[i]) * (t[i + 8] - t[i + 2]);
            if (a > 0) up += a / 2; else down -= a / 2;
        }
        assert.ok(up > 15000, `${up.toFixed(0)} m2 facing up`);
        assert.ok(down < up * 0.01, `${down.toFixed(0)} m2 facing down`);
    });

    it('has the Kuznetsov\'s ready room, face for face', () => {
        /** The triangles wholly in the room (hers: x 23.95..32, y 8..10.6, z 7.8..18), in the Kuznetsov's place. */
        const room = (glb: string, dx: number, dz: number) => {
            const t = glbTriangles(glb), out: string[] = [];
            for (let i = 0; i < t.length; i += 9) {
                const v = [0, 3, 6].map(k => [t[i + k] - dx, t[i + k + 1], t[i + k + 2] - dz]);
                if (v.every(([x, y, z]) => x > 23.94 && x < 32.01 && y > 7.99 && y < 10.61 && z > 7.79 && z < 18.01)) {
                    out.push(v.map(p => p.map(c => (Math.round(c * 100) / 100 + 0).toFixed(2)).join(',')).sort().join(' '));
                }
            }
            return out.sort();
        };
        const hers = room(GLB, READY_ROOM_SHIFT.x, READY_ROOM_SHIFT.z), kuz = room('assets/kuz.glb', 0, 0);
        assert.ok(kuz.length > 1000, `${kuz.length} faces`);
        assert.ok(Math.abs(hers.length - kuz.length) <= kuz.length * 0.002, `${hers.length} faces, the Kuznetsov's ${kuz.length}`);
        // Corners on a half centimetre may round either way.
        const has = new Set(hers);
        const missing = kuz.filter(f => !has.has(f)).length;
        assert.ok(missing < kuz.length * 0.15, `${missing} of ${kuz.length} faces differ`);
    });

    it('has the clock\'s hands on its face', () => {
        const t = glbTriangles(GLB);
        const c = READY_ROOM_CLOCK;
        let face = 0;
        for (let i = 0; i < t.length; i += 9) {
            if ([0, 3, 6].every(k => Math.hypot(t[i + k] - c.x, t[i + k + 1] - c.y) < 0.19 && Math.abs(t[i + k + 2] - c.z) < 0.011)) face++;
        }
        assert.ok(face >= 20, `${face} faces`);
    });

    // Through the round door in the hangar's starboard wall, along the passage to the
    // stack of ladders, up the first, round by the passage beside it and in at the
    // ready room's aft door.
    const UP_FROM_HANGAR: [number, number][] = [
        [16, 33.35], [29.35, 33.35],
        [29.35, 37.7], [31.1, 38.6],
        [31.1, 33.2], [29.35, 33.0],
        [29.35, 30.3], [27.0, 30.1],
    ];

    it('walks from the hangar up the stair into the ready room', () => {
        const c = pilot();
        c.place(12, 33.35, Math.PI / 2, 4.5);
        assert.ok(follow(c, UP_FROM_HANGAR, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `in the ready room: y ${c.y}`);
    });

    it('walks back down to the hangar', () => {
        const c = pilot();
        c.place(27.0, 30.1, Math.PI / 2, 8);
        const route = [...UP_FROM_HANGAR].reverse().slice(1).concat([[12, 33.35]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.5) < 0.01, `on the hangar floor: y ${c.y}`);
    });

    // From the start, across behind the chairs to the aft door and straight up the
    // ladder aft of it; round by the gallery deck's passage to the foot of the next,
    // right over it, up into the island, and straight on out of the door in its stern.
    const UP_TO_DECK: [number, number][] = [
        [29.35, 30.0], [29.35, 33.5],
        [29.35, 37.6], [27.65, 37.6],
        [27.65, 34.7], [29.35, 34.65],
        [29.35, 41.5], [29.35, 45.0],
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
        assert.ok(!indoors && Math.abs(c.z - 45) < 0.3, `out under the sky, aft of the island: ${outAt}`);
    });

    // The rooms of tools/ulyanovsk_decks.py: into each from the passage of its deck, and what floor it is on.
    const ROOMS: { name: string; deck: 'hangar' | 'ready room' | 'gallery'; into: [number, number][] }[] = [
        { name: 'workshop', deck: 'hangar', into: [[22.8, 33.35], [22.8, 31.05]] },
        { name: 'stores', deck: 'hangar', into: [[29.6, 33.35], [29.6, 31.05]] },
        { name: 'engine shop', deck: 'hangar', into: [[22.8, 33.35], [22.8, 35.65]] },
        { name: 'pump room', deck: 'hangar', into: [[27.65, 33.35], [27.65, 39.7]] },
        { name: 'flight gear', deck: 'ready room', into: [[18.9, 28.4], [21.0, 28.4]] },
        { name: 'mess', deck: 'ready room', into: [[18.9, 35.8], [21.0, 35.8], [26.0, 36.0]] },
        { name: 'cabins', deck: 'ready room', into: [[18.9, 43.6], [21.3, 43.6], [25.0, 43.6]] },
        { name: 'command room', deck: 'ready room', into: [[18.95, 40.15], [28.6, 40.1], [34.3, 40.0], [36.05, 38.8], [36.05, 26.6]] },
        { name: 'flight operations', deck: 'gallery', into: [[27.65, 26.0], [25.4, 26.0]] },
        { name: 'bunk room', deck: 'gallery', into: [[27.65, 34.0], [25.0, 34.0]] },
        { name: 'wardroom', deck: 'gallery', into: [[27.65, 42.5], [25.2, 42.5]] },
        { name: 'chart room', deck: 'gallery', into: [[27.65, 26.8], [30.2, 26.8]] },
        { name: 'radio room', deck: 'gallery', into: [[27.65, 43.0], [30.2, 43.0]] },
    ];
    const DECKS = {
        // From the hangar's side of its door, the foot of the stair, in the passage.
        hangar: { y: 4.5, start: [16.5, 33.35], way: [[19.05, 33.35], [21, 33.35]] },
        // From the ready room's door in the corridor, to the passage aft off it.
        'ready room': { y: 8, start: [21.5, 24.5], way: [[19.05, 24.5], [19.05, 26.5]] },
        // From the ready room up the ladder in the niche aft of it, and out into the passage.
        gallery: { y: 10.9, start: [29.35, 30], way: [[29.35, 33.5], [29.35, 37.6], [27.65, 37.6]] },
    } as const;

    for (const { name, deck, into } of ROOMS) {
        it(`walks into the ${name} on the ${deck} deck, and back`, () => {
            const { y, start, way } = DECKS[deck];
            const route = [...way.map(p => [...p] as [number, number])];
            route.push(...into);
            const c = pilot();
            c.place(start[0], start[1], 0, deck === 'hangar' ? 4.5 : 8);
            assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
            assert.ok(Math.abs(c.y - y) < 0.03, `on its floor: y ${c.y}`);
            assert.ok(kuzIndoors(c.x, c.y, c.z) && kuzLampShare(c.x, c.y, c.z) === 1, 'under the lamps');
            const back = [...route].reverse().slice(1).concat([[start[0], start[1]]]);
            assert.ok(follow(c, back, 120), `back: stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        });
    }

    it('goes from the hangar through every deck out onto the flight deck', () => {
        const c = pilot();
        c.place(16.5, 33.35, 0, 4.5);
        const levels: number[] = [];
        const route: [number, number][] = [...UP_FROM_HANGAR, ...UP_TO_DECK];
        assert.ok(follow(c, route, 200, p => {
            for (const y of [4.5, 8, 10.9, 13.5]) if (Math.abs(p.y - y) < 0.01 && !levels.includes(y)) levels.push(y);
        }), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.deepEqual(levels, [4.5, 8, 10.9, 13.5]);
    });

    // The ladders (ulyanovsk_decks.py LADDERS): the middle, the foot and the top, and the decks they join.
    const LADDERS = [
        { x: 29.35, z0: 35.2, z1: 36.95, y0: 4.5, y1: 8 },
        { x: 29.35, z0: 35.2, z1: 36.7, y0: 8, y1: 10.9 },
        { x: 29.35, z0: 35.2, z1: 36.575, y0: 10.9, y1: 13.5 },
    ];

    it('climbs each steep ladder up and down, a little off its middle too, no faster than a climb', () => {
        for (const l of LADDERS) {
            const way = Math.sign(l.z1 - l.z0);
            for (const off of [-0.2, 0, 0.2]) {
                const c = pilot();
                c.place(l.x + off, l.z0 - way * 0.5, way > 0 ? 0 : Math.PI, l.y0);
                let last = c.y, steepest = 0, frames = 0;
                const seen = (p: PilotWalkController) => {
                    steepest = Math.max(steepest, Math.abs(p.grade));
                    if (Math.abs(p.y - last) > 1e-6) last = p.y;
                    if (p.y > l.y0 + 0.01 && p.y < l.y1 - 0.01) frames++;
                };
                const at = () => `ladder ${l.x}, ${off} off: at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`;
                assert.ok(follow(c, [[l.x + off, l.z1 + way * 0.5]], 30, seen) && Math.abs(c.y - l.y1) < 0.02, `up ${at()}`);
                assert.ok(steepest > 1.7, `steep: ${steepest.toFixed(2)}`);
                assert.ok(frames / 60 > 2, `${(frames / 60).toFixed(1)} s on it`);
                assert.ok(follow(c, [[l.x + off, l.z0 - way * 0.5]], 30, seen) && Math.abs(c.y - l.y0) < 0.02, `down ${at()}`);
            }
        }
    });

    it('has no wall between a ladder niche and its passage', () => {
        // Along each niche's open sides, from the passage across them, clear of the ladder itself.
        for (const x of [28.9, 29.35, 29.8]) assert.ok(!surface.blocked(x, 34.0, x, 34.5, 4.5), `hangar deck, x ${x}`);
        for (const x of [28.9, 29.35, 29.8]) for (const z of [34.0, 38.1]) assert.ok(!surface.blocked(x, z, x, z + 0.4, 8), `ready room deck, x ${x}, z ${z}`);
        // No pillar left at the corners where two open sides meet: straight across each, either way.
        for (const [x, z, y] of [[28.475, 34.225, 4.5], [30.225, 34.225, 8], [30.225, 38.275, 8]]) {
            assert.ok(!surface.blocked(x - 0.3, z, x + 0.3, z, y) && !surface.blocked(x, z - 0.3, x, z + 0.3, y), `deck ${y}: a pillar at ${x}, ${z}`);
            assert.ok(Math.abs(surface.floorAt(x, z, y + 0.3) - y) < 0.02, `deck ${y}: a floor at ${x}, ${z}`);
        }
        for (const z of [34.6, 34.9, 37.4, 37.9]) {
            for (const y of [4.5, 10.9]) assert.ok(!surface.blocked(28.2, z, 28.8, z, y), `deck ${y}, z ${z}`);
            assert.ok(!surface.blocked(30.0, z, 30.5, z, 8), `ready room deck, z ${z}`);
        }
    });

    it('has ladders twice as wide as one of the crew, clear between the stringers all the way up', () => {
        for (const l of LADDERS) for (const s of [-1, 1]) {
            const x = l.x + s * (2 * CREW_HALF_WIDTH_M - 0.02);
            for (const t of [0.2, 0.5, 0.8]) {
                const z = l.z0 + t * (l.z1 - l.z0), y = l.y0 + t * (l.y1 - l.y0);
                assert.ok(Math.abs(surface.floorAt(x, z, y + 0.4) - surface.floorAt(l.x, z, y + 0.4)) < 0.01, `ladder to ${l.y1}: a tread at x ${x.toFixed(2)}`);
            }
        }
    });

    it('keeps a pilot out of each hatch but at the top of its ladder', () => {
        for (const l of LADDERS) {
            const way = Math.sign(l.z1 - l.z0);
            const mid = l.z1 - way * 0.6;
            // Chained at the back too, or the next ladder stands there: nothing but up it.
            if (LADDERS.some(o => o.y0 === l.y1)) assert.ok(surface.floorAt(l.x, l.z0 + 0.05, l.y1 + 0.3) > l.y1 + 0.2, `ladder to ${l.y1}: the next one over it`);
            else assert.ok(surface.blocked(l.x, l.z0 - way * 0.6, l.x, l.z0 + way * 1.0, l.y1), `ladder to ${l.y1}: chained at the back`);
            for (const s of [-1, 1]) assert.ok(surface.blocked(l.x + s * 0.8, mid, l.x + s * 0.5, mid, l.y1), `ladder ${l.x}: chained at the side`);
        }
    });

    it('has no way through the walls of the new rooms, nor up onto their furniture', () => {
        // Everywhere a pilot can get to from the hangar, a step at a time: on a deck, on a stair, or on a door's coaming.
        const STEP = 0.2;
        const seen = new Set<string>();
        const todo: [number, number, number][] = [[18.8, 33.3, 4.5]];
        const odd: string[] = [];
        while (todo.length) {
            const [x, z, y] = todo.pop()!;
            const key = `${Math.round(x / STEP)},${Math.round(z / STEP)},${Math.round(y / 0.5)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const stair = LADDERS.some(l => Math.abs(x - l.x) < 0.75 && z > Math.min(l.z0, l.z1) - 0.05 && z < Math.max(l.z0, l.z1) + 0.05);
            const over = Math.min(...[4.5, 8, 10.9, 13.5].map(d => y - d).filter(d => d > -0.01));
            if (!stair && over > 0.4) odd.push(`${x.toFixed(1)}, ${y.toFixed(2)}, ${z.toFixed(1)}`);
            if (x < 18.1 || x > 39.25 || z < 21.95 || z > 48.95) { if (y < 13 && x > 18.1) odd.push(`out at ${x.toFixed(1)}, ${y.toFixed(2)}, ${z.toFixed(1)}`); continue; }
            for (const [dx, dz] of [[STEP, 0], [-STEP, 0], [0, STEP], [0, -STEP]]) {
                const h = surface.floorAt(x + dx, z + dz, y);
                if (!Number.isFinite(h) || h - y > 0.4 || surface.blocked(x, z, x + dx, z + dz, y)) continue;
                todo.push([x + dx, z + dz, h]);
            }
        }
        assert.deepEqual(odd.slice(0, 5), [], `${odd.length} of ${seen.size}`);
        assert.ok(seen.size > 5000, `${seen.size} spots`);
    });

    it('has the other pilots in the ready room, on open floor or in a seat, and none in the way up to the deck', () => {
        assert.equal(KUZ_CREW_SPOTS.length, 4);
        assert.equal(KUZ_CREW_SPOTS.filter(s => s.seated).length, 1);
        for (const spot of KUZ_CREW_SPOTS) {
            const at = `${spot.x.toFixed(2)}, ${spot.z.toFixed(2)}`;
            assert.ok(spot.x > 22.9 && spot.x < 30.95 && spot.z > 21.3 && spot.z < 31.5, `${at}: in the room`);
            if (spot.seated) {
                assert.ok(KUZ_SEATS.some(seat => sameSeat(spot, seat)), `${at}: a seat`);
                continue;
            }
            assert.ok(Math.abs(surface.floorAt(spot.x, spot.z, spot.y + 0.3) - spot.y) < 0.05, `${at}: on the floor`);
            for (let k = 0; k < 8; k++) {
                const a = k * Math.PI / 4;
                assert.ok(!surface.blocked(spot.x, spot.z, spot.x + 0.4 * Math.sin(a), spot.z + 0.4 * Math.cos(a), spot.y), `${at}: room to stand`);
            }
        }
        const obstacles = KUZ_CREW_SPOTS.map(s => ({ x: s.x, z: s.z, heading: s.heading, halfWidth: CREW_HALF_WIDTH_M, halfLength: CREW_HALF_DEPTH_M }));
        const s = KUZ_READY_ROOM_START;
        // Straight for the aft door, and a little to either side of that line, as a player steers.
        for (const off of [-0.3, 0, 0.3]) {
            const c = new PilotWalkController({
                groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
                blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
                obstacles,
            });
            c.place(s.x, s.z, s.heading, s.y);
            assert.ok(follow(c, [[27.45, 30.0 + off], ...UP_TO_DECK], 120), `${off} m off: stuck at ${c.x.toFixed(2)}, ${c.z.toFixed(2)}`);
        }
    });

    describe('the crew for the aircraft', () => itHasAircraftCrew(GLB));
    describe('the crew who walk', () => itHasWalkingCrew(GLB, 11, ['4.5-8', '8-10.9']));

    describe('the ship\'s company in the new rooms', () => {
        const rooms: Record<string, string> = {
            workshop: 'workshop', stores: 'stores', engine_shop: 'engine shop', pump_room: 'pump room', gear: 'flight gear', mess: 'mess',
            cabins: 'cabins', command_room: 'command room', flight_ops: 'flight operations', bunk_room: 'bunk room', wardroom: 'wardroom', chart_room: 'chart room', radio_room: 'radio room',
        };

        it('has someone in every room, on its deck, and nobody in a pilot\'s suit', () => {
            assert.deepEqual([...new Set(SHIP_CREW_POSTS.map(p => rooms[p.room]))].sort(), ROOMS.map(r => r.name).sort());
            for (const p of SHIP_CREW_POSTS) {
                assert.equal(p.deckY ?? p.y, DECKS[ROOMS.find(r => r.name === rooms[p.room])!.deck].y, p.room);
                assert.ok(!SUIT_COLOURS.includes(p.look.suit) && Object.values(CREW_CLOTHES).some(c => c === p.look.suit), p.room);
                assert.ok(p.look.dress && p.look.capOff, `${p.room}: in uniform, no cap on indoors`);
            }
        });

        it('stands them on open floor, or sits them on a seat, apart from each other', () => {
            for (const p of SHIP_CREW_POSTS) {
                const at = `${p.room} ${p.x}, ${p.z}`;
                if (p.seated) {
                    // The seat's middle, 0.1 m ahead of the hips; 0.52 m up, as the figure sits.
                    const seat = surface.floorAt(p.x + 0.1 * Math.sin(p.heading), p.z + 0.1 * Math.cos(p.heading), p.y + 0.6);
                    assert.ok(Math.abs(seat - (p.y + 0.52)) < 0.01, `${at}: a seat at ${(seat - p.y).toFixed(2)}`);
                } else {
                    assert.ok(Math.abs(surface.floorAt(p.x, p.z, p.y + 0.3) - p.y) < 0.02, `${at}: on the floor`);
                    for (let k = 0; k < 8; k++) {
                        const a = k * Math.PI / 4;
                        assert.ok(!surface.blocked(p.x, p.z, p.x + 0.12 * Math.sin(a), p.z + 0.12 * Math.cos(a), p.y), `${at}: clear`);
                    }
                }
                for (const o of SHIP_CREW_POSTS) if (o !== p && o.y === p.y) assert.ok(Math.hypot(o.x - p.x, o.z - p.z) > 0.9, `${at}: apart`);
            }
        });

        it('leaves the way into every room free', () => {
            const obstacles = SHIP_CREW_POSTS.map(s => ({ x: s.x, z: s.z, heading: s.heading, halfWidth: CREW_HALF_WIDTH_M, halfLength: CREW_HALF_DEPTH_M, y: s.y }));
            for (const { name, deck, into } of ROOMS) {
                const { y } = DECKS[deck];
                const c = new PilotWalkController({
                    groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
                    blocked: (x0, z0, x1, z1, h) => surface.blocked(x0, z0, x1, z1, h),
                    obstacles: obstacles.filter(o => o.y === y),
                });
                c.place(into[0][0], into[0][1], 0, y);
                assert.ok(follow(c, into, 60), `${name}: stuck at ${c.x.toFixed(2)}, ${c.z.toFixed(2)}`);
            }
        });

        it('shows them to someone on their own deck only', () => {
            const at = (x: number, y: number, z: number) => new Set(SHIP_CREW_POSTS.filter(p => crewPostInView(p, x, y, z)).map(p => p.deckY ?? p.y));
            assert.deepEqual([...at(22, 4.5, 33.35)], [4.5]);
            assert.deepEqual([...at(19, 8, 30)], [8]);
            assert.deepEqual([...at(27.6, 10.9, 34)], [10.9]);
            assert.equal(at(0, 13.5, 0).size, 0);
        });
    });

    it('walks back in from the deck and down to the ready room', () => {
        const c = pilot();
        c.place(29.35, 45, Math.PI, 13.5);
        const route = [...UP_TO_DECK].reverse().slice(1).concat([[27.0, 30.1]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `back in the ready room: y ${c.y}`);
    });

    it('goes through the round doors a little off their middle, as a player steers', () => {
        for (const off of [-0.3, 0.3]) {
            for (const [from, to, y] of [[[15, 33.35 + off], [18.85, 33.35 + off], 4.5], [[29.35 + off, 45], [29.35 + off, 41], 13.5]] as const) {
                const c = pilot();
                c.place(from[0], from[1], Math.atan2(to[0] - from[0], to[1] - from[1]), y);
                assert.ok(follow(c, [[to[0], to[1]]], 20), `off ${off}: stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
            }
        }
    });

    it('has the stern door\'s leaf standing outside, beside the doorway', () => {
        assert.ok(surface.blocked(30.48, 43.2, 30.48, 42.65, 13.5), 'against the stern, to starboard');
        const inside = glbTriangles(GLB, n => n === 'ready_room');
        // In the lobby nothing stands along its starboard wall any more (x 30.15), from the hatch to the door.
        for (let i = 0; i < inside.length; i += 9) {
            const [x, y, z] = [0, 1, 2].map(k => (inside[i + k] + inside[i + 3 + k] + inside[i + 6 + k]) / 3);
            assert.ok(!(x > 29.9 && x < 30.12 && y > 13.8 && y < 15.5 && z > 41 && z < 42.4), `something at ${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}`);
        }
    });

    it('has no way out of the island where the old door was', () => {
        assert.ok(surface.blocked(21.5, 10.7, 24, 10.7, 13.5));
    });

    it('has a stand spot on the floor in front of every chair', () => {
        assert.equal(KUZ_SEATS.length, 20);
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
