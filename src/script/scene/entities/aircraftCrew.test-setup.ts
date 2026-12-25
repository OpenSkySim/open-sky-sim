/**
 * The crew who work on the aircraft, held to a carrier's own model: shared by
 * the two carriers' walk tests (each runs as its own ship).
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ANGLED_DECK_END_STATION_M, LANDING_AREA_HALF_WIDTH_M, TAKEOFF_POSITIONS, angledDeckCoords } from './carrierDeckLayout';
import { glbTriangles } from './carrierLiftWalk.test-setup';
import { isCarrierMovingNode } from './carrierMachinery';
import { KUZ_HANGAR_SPAWN_SLOT, KUZ_PARKED_AIRCRAFT } from './carrierParkedAircraft';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { AIRCRAFT_CREW_POSTS, crewPostInView } from './shipCrew';

/** Half the widest wings that take off here, and some room. */
const LANE_CLEAR_M = 8.5;

function fromLine(x: number, z: number, a: { x: number; z: number }, b: { x: number; z: number }): number {
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - a.x - t * dx, z - a.z - t * dz);
}

export function itHasAircraftCrew(glb: string): void {
    // Without the lifts and doors: nobody stands on what moves.
    const surface = new CarrierWalkSurface(glbTriangles(glb, n => !isCarrierMovingNode(n)));
    const deck = AIRCRAFT_CREW_POSTS.filter(p => p.room === 'deck'), hangar = AIRCRAFT_CREW_POSTS.filter(p => p.room === 'hangar');

    it('has crew for the aircraft on clear floor, on the flight deck and in the hangar', () => {
        assert.ok(deck.length >= 8 && hangar.length >= 5);
        for (const p of AIRCRAFT_CREW_POSTS) {
            const at = `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`, y = surface.floorAt(p.x, p.z, p.y + 0.5);
            assert.ok(Math.abs(y - p.y) < 0.5, `${at}: floor at ${y.toFixed(2)}`);
            for (let k = 0; k < 8; k++) {
                const a = k * Math.PI / 4;
                assert.ok(!surface.blocked(p.x, p.z, p.x + 0.5 * Math.sin(a), p.z + 0.5 * Math.cos(a), y), `${at}: clear`);
            }
            for (const o of AIRCRAFT_CREW_POSTS) if (o !== p && o.room === p.room) assert.ok(Math.hypot(o.x - p.x, o.z - p.z) > 0.9, `${at}: apart`);
        }
    });

    it('keeps them off the take-off lanes, the landing area and the hangar spawn\'s way out', () => {
        for (const { x, z } of deck) {
            for (const { lane } of TAKEOFF_POSITIONS) {
                for (let i = 1; i < lane.length; i++) assert.ok(fromLine(x, z, lane[i - 1], lane[i]) > LANE_CLEAR_M, `${x.toFixed(1)}, ${z.toFixed(1)}: in a lane`);
            }
            const { station, offset } = angledDeckCoords(x, z);
            assert.ok(station > ANGLED_DECK_END_STATION_M || Math.abs(offset) > LANDING_AREA_HALF_WIDTH_M + 2, `${x.toFixed(1)}, ${z.toFixed(1)}: landing area`);
        }
        const spawn = KUZ_PARKED_AIRCRAFT[KUZ_HANGAR_SPAWN_SLOT];
        for (const { x, z } of hangar) assert.ok(z > spawn.z + 14 || Math.abs(x - spawn.x) > LANE_CLEAR_M, `${x}, ${z}: in the way out`);
    });

    it('dresses them for the deck, and bare-headed in the hangar', () => {
        assert.deepEqual([...new Set(deck.map(p => p.look.dress))].sort(), ['jacket', 'jacket_camo', 'overalls', 'overalls_dark', 'overalls_helmet']);
        assert.ok(deck.every(p => !p.look.capOff && p.look.outdoors));
        assert.ok(hangar.every(p => p.look.capOff && !p.look.outdoors) && hangar.some(p => p.look.dress === 'jacket_camo'));
    });

    it('shows those on deck from the deck and the air, those in the hangar from the hangar', () => {
        const seen = (x: number, y: number, z: number) => new Set(AIRCRAFT_CREW_POSTS.filter(p => crewPostInView(p, x, y, z)).map(p => p.room));
        assert.deepEqual([...seen(0, deck[0].y, -40)], ['deck']);
        assert.deepEqual([...seen(0, 60, -40)], ['deck']);
        assert.deepEqual([...seen(0, hangar[0].y + 2, 50)], ['hangar']);
        assert.equal(seen(0, 300, 0).size, 0);
    });
}
