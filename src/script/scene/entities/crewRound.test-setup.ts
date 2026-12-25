/** Each carrier's walking crew (shipCrew.ts), taken along their rounds in her own model: shared by the two carriers' walk tests. */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ANGLED_DECK_END_STATION_M, LANDING_AREA_HALF_WIDTH_M, TAKEOFF_POSITIONS, angledDeckCoords } from './carrierDeckLayout';
import { glbTriangles } from './carrierLiftWalk.test-setup';
import { isCarrierMovingNode } from './carrierMachinery';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { CrewWalk } from './crewRound';
import { ALL_CREW_POSTS } from './shipCrew';

const DT = 1 / 30;
/** Shoulders to a wall or another's (m). */
const ROOM_M = 0.24, APART_M = 0.7;

export function itHasWalkingCrew(glb: string, least: number): void {
    const surface = new CarrierWalkSurface(glbTriangles(glb, n => !isCarrierMovingNode(n)));
    const walkers = ALL_CREW_POSTS.filter(p => p.round);

    it('has crew who walk their rounds, there and back, on the floor and through no wall, no post and no lane', () => {
        assert.ok(walkers.length >= least, `${walkers.length}`);
        for (const p of walkers) {
            const w = new CrewWalk(p, p.round!, 0), { to } = p.round!;
            const y0 = surface.floorAt(p.x, p.z, p.y + 0.5);
            let y = y0, there = false, back = false;
            for (let t = 0; t < 400 && !back; t += DT) {
                const { x, z, heading, speed } = w;
                w.update(DT);
                const at = `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: at ${w.x.toFixed(2)}, ${w.z.toFixed(2)}`;
                assert.ok(Math.hypot(w.x - x, w.z - z) <= 1.3 * DT + 1e-6 && Math.abs(w.speed - speed) < 0.3, `${at}: no jump`);
                assert.ok(Math.abs(Math.atan2(Math.sin(w.heading - heading), Math.cos(w.heading - heading))) < 3.3 * DT, `${at}: no whirl`);
                const floor = surface.floorAt(w.x, w.z, y + 0.4);
                assert.ok(Math.abs(floor - y) < 0.35 && Math.abs(floor - y0) < 0.6, `${at}: floor ${floor.toFixed(2)}`);
                y = floor;
                if (w.walking) {
                    assert.ok(!surface.blocked(x, z, w.x, w.z, y), `${at}: through a wall`);
                    // Room for the shoulders, but in a round door, narrow at the feet, and up to the bench at either end.
                    const close = Math.min(Math.hypot(w.x - p.x, w.z - p.z), Math.hypot(w.x - to.x, w.z - to.z)) < 0.7;
                    const coaming = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].some(d => Array.from({ length: 12 }, (_, k) => k * Math.PI / 6)
                        .some(a => surface.floorAt(w.x + d * Math.sin(a), w.z + d * Math.cos(a), y + 0.3) > y0 + 0.2));
                    for (let k = 0; k < 8 && !close && !(coaming && p.room !== 'deck'); k++) {
                        const a = k * Math.PI / 4;
                        assert.ok(!surface.blocked(w.x, w.z, w.x + ROOM_M * Math.sin(a), w.z + ROOM_M * Math.cos(a), y), `${at}: a wall`);
                    }
                    for (const o of ALL_CREW_POSTS) {
                        if (o === p || Math.abs(o.y - p.y) > 1) continue;
                        assert.ok(Math.hypot(o.x - w.x, o.z - w.z) > APART_M, `${at}: into the one at ${o.x.toFixed(1)}, ${o.z.toFixed(1)}`);
                    }
                    if (p.room === 'deck') {
                        for (const { lane } of TAKEOFF_POSITIONS) for (let i = 1; i < lane.length; i++) {
                            const [a, b] = [lane[i - 1], lane[i]], dx = b.x - a.x, dz = b.z - a.z;
                            const s = Math.max(0, Math.min(1, ((w.x - a.x) * dx + (w.z - a.z) * dz) / (dx * dx + dz * dz)));
                            assert.ok(Math.hypot(w.x - a.x - s * dx, w.z - a.z - s * dz) > 8.5, `${at}: in a lane`);
                        }
                        const { station, offset } = angledDeckCoords(w.x, w.z);
                        assert.ok(station > ANGLED_DECK_END_STATION_M || Math.abs(offset) > LANDING_AREA_HALF_WIDTH_M + 1, `${at}: landing area`);
                    }
                }
                if (!w.walking && w.away) { there = true; assert.ok(Math.hypot(w.x - to.x, w.z - to.z) < 0.05, `${at}: at the other end`); }
                if (there && !w.walking && !w.away) back = Math.hypot(w.x - p.x, w.z - p.z) < 0.05;
            }
            assert.ok(there && back, `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: ${there ? 'never back' : 'never there'}, at ${w.x.toFixed(2)}, ${w.z.toFixed(2)}`);
        }
    });

    it('has them stop for someone in front of them, and go on when they are gone', () => {
        for (const p of walkers) {
            const w = new CrewWalk(p, { ...p.round!, stayS: [1, 1] }, 0);
            while (!w.walking || w.speed < 0.8) w.update(DT);
            const someone = { x: w.x + 0.9 * Math.sin(w.heading), z: w.z + 0.9 * Math.cos(w.heading) };
            for (let t = 0; t < 5; t += DT) w.update(DT, [someone]);
            assert.equal(w.speed, 0);
            assert.ok(Math.hypot(w.x - someone.x, w.z - someone.z) > 0.5);
            for (let t = 0; t < 1; t += DT) w.update(DT);
            assert.ok(w.speed > 0.3);
        }
    });

    it('keeps walkers on the same deck from walking through each other', () => {
        const all = walkers.map((p, i) => ({ p, w: new CrewWalk(p, p.round!, (i * 0.37) % 1) }));
        for (let t = 0; t < 900; t += 0.1) {
            all.forEach(({ p, w }, i) => w.update(0.1, all.slice(0, i).filter(o => o.w.walking && Math.abs(o.p.y - p.y) < 1).map(o => o.w)));
            for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) {
                const [a, b] = [all[i], all[j]];
                if (Math.abs(a.p.y - b.p.y) < 1) assert.ok(Math.hypot(a.w.x - b.w.x, a.w.z - b.w.z) > 0.5, `${a.p.room} and ${b.p.room} at ${a.w.x.toFixed(1)}, ${a.w.z.toFixed(1)}`);
            }
        }
    });
}
