/** Each carrier's walking crew (shipCrew.ts), taken along their rounds in her own model: shared by the two carriers' walk tests. */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ANGLED_DECK_END_STATION_M, LANDING_AREA_HALF_WIDTH_M, TAKEOFF_POSITIONS, angledDeckCoords } from './carrierDeckLayout';
import { glbTriangles } from './carrierLiftWalk.test-setup';
import { isCarrierMovingNode } from './carrierMachinery';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { crewWalks } from './crewRound';
import { KUZ_CREW_SPOTS } from './pilotCrew';
import { ALL_CREW_POSTS, CrewPost } from './shipCrew';

const DT = 1 / 30;
/** Shoulders to a wall or another's (m). */
const ROOM_M = 0.24, APART_M = 0.7;

export function itHasWalkingCrew(glb: string, least: number, climbs: string[], sizes = [1, 2, 3]): void {
    const surface = new CarrierWalkSurface(glbTriangles(glb, n => !isCarrierMovingNode(n)));
    const walkers = ALL_CREW_POSTS.filter(p => p.round);
    const afoot = (posts: readonly CrewPost[]) => crewWalks(posts.map(p => p)).map((w, i) => { w!.y = surface.floorAt(posts[i].x, posts[i].z, posts[i].y + 0.5); return w!; });

    const floorAt = (x: number, z: number, y: number) => surface.floorAt(x, z, y);
    // Everyone who stands or sits, the pilots too.
    const standing = [...ALL_CREW_POSTS.filter(p => !p.round), ...KUZ_CREW_SPOTS];

    it('has crew who walk their rounds, on the floor, through no wall, nobody and no lane', () => {
        assert.ok(walkers.length >= least, `${walkers.length}`);
        const wrong: string[] = [];
        const decks = new Set<string>();
        const parties = walkers.filter(p => p.party![0] === p).map(p => p.party!);
        assert.deepEqual([...new Set(parties.map(m => m.length))].sort(), sizes);
        for (const party of parties) for (const [mine, p] of party.entries()) try {
            const all = afoot(party), w = all[mine];
            const places = [p, ...p.round!.legs.map(l => l.to)], seen = [0], levels = new Set<number>();
            // Once round: every place in its turn.
            for (let t = 0; t < 600 && !(seen.length > places.length); t += DT) {
                const { x, y, z, heading, speed } = w;
                for (const m of all) m.update(DT, floorAt, [], all);
                const at = `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: at ${w.x.toFixed(2)}, ${w.y.toFixed(2)}, ${w.z.toFixed(2)}`;
                assert.ok(Math.hypot(w.x - x, w.z - z) <= 1.3 * DT + 1e-6 && Math.abs(w.speed - speed) < 0.3, `${at}: no jump`);
                assert.ok(Math.abs(Math.atan2(Math.sin(w.heading - heading), Math.cos(w.heading - heading))) < 3.3 * DT, `${at}: no whirl`);
                assert.ok(Math.abs(w.y - y) < 0.3 && Math.abs(surface.floorAt(w.x, w.z, w.y) - w.y) < 0.01, `${at}: on the floor`);
                if (Math.abs(w.grade) < 0.05) for (const l of [4.5, 8, 10.9, 13.7]) if (Math.abs(w.y - l) < 0.35) levels.add(l);
                if (!w.walking) {
                    if (w.at !== seen[seen.length - 1]) {
                        seen.push(w.at);
                        assert.ok(Math.hypot(w.x - places[w.at].x, w.z - places[w.at].z) < 0.05, `${at}: at stop ${w.at}`);
                        for (const o of standing) if (Math.abs(o.y - w.y) < 1) assert.ok(Math.hypot(o.x - w.x, o.z - w.z) > 0.9, `${at}: on ${o.x}, ${o.z}'s place`);
                    }
                    continue;
                }
                assert.ok(!surface.blocked(x, z, w.x, w.z, y), `${at}: through a wall`);
                for (const o of standing) if (Math.abs(o.y - w.y) < 1) assert.ok(Math.hypot(o.x - w.x, o.z - w.z) > APART_M, `${at}: into the one at ${o.x.toFixed(1)}, ${o.z.toFixed(1)}`);
                // Room for the shoulders, but up to a bench where they stop, on a ladder, and in a round door, narrow at the feet.
                const close = places.some(o => Math.hypot(w.x - o.x, w.z - o.z) < 0.7) || Math.abs(w.grade) > 0.1;
                const coaming = p.room !== 'deck' && [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].some(d => Array.from({ length: 12 }, (_, k) => k * Math.PI / 6)
                    .some(a => { const h = surface.floorAt(w.x + d * Math.sin(a), w.z + d * Math.cos(a), w.y + 0.3) - w.y; return Math.abs(h) > 0.1; }));
                for (let k = 0; k < 8 && !close && !coaming && Math.abs(surface.floorAt(w.x, w.z, w.y) - y) < 0.01; k++) {
                    const a = k * Math.PI / 4;
                    assert.ok(!surface.blocked(w.x, w.z, w.x + ROOM_M * Math.sin(a), w.z + ROOM_M * Math.cos(a), w.y), `${at}: a wall`);
                }
                if (p.room !== 'deck') continue;
                for (const { lane } of TAKEOFF_POSITIONS) for (let i = 1; i < lane.length; i++) {
                    const [a, b] = [lane[i - 1], lane[i]], dx = b.x - a.x, dz = b.z - a.z;
                    const s = Math.max(0, Math.min(1, ((w.x - a.x) * dx + (w.z - a.z) * dz) / (dx * dx + dz * dz)));
                    assert.ok(Math.hypot(w.x - a.x - s * dx, w.z - a.z - s * dz) > 8.5, `${at}: in a lane`);
                }
                const { station, offset } = angledDeckCoords(w.x, w.z);
                assert.ok(station > ANGLED_DECK_END_STATION_M || Math.abs(offset) > LANDING_AREA_HALF_WIDTH_M + 1, `${at}: landing area`);
            }
            assert.deepEqual(seen, [...places.keys(), 0], `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: stops, at ${w.x.toFixed(2)}, ${w.y.toFixed(2)}, ${w.z.toFixed(2)}`);
            if (levels.size > 1) decks.add([...levels].sort((a, b) => a - b).join('-'));
        } catch (e) {
            wrong.push((e as Error).message.split('\n')[0]);
        }
        assert.deepEqual(wrong, []);
        assert.deepEqual([...decks].sort(), climbs);
    });

    it('has them stop for someone in front of them, and go on when they are gone', () => {
        for (const p of walkers) {
            if (p.party![0] !== p) continue;
            const [w] = afoot([p]);
            while (!w.walking || w.speed < 0.8) w.update(DT, floorAt);
            const someone = { x: w.x + 0.9 * Math.sin(w.heading), z: w.z + 0.9 * Math.cos(w.heading) };
            for (let t = 0; t < 5; t += DT) w.update(DT, floorAt, [someone]);
            assert.equal(w.speed, 0);
            assert.ok(Math.hypot(w.x - someone.x, w.z - someone.z) > 0.5, `${p.room}: up against them`);
            for (let t = 0; t < 2; t += DT) w.update(DT, floorAt);
            assert.ok(w.speed > 0.3, `${p.room}: ${w.speed} at ${w.x.toFixed(2)}, ${w.y.toFixed(2)}, ${w.z.toFixed(2)}`);
        }
    });

    it('has nobody meet in the passages or on the ladders, and nobody kept waiting for good', () => {
        const all = afoot(walkers);
        const rounds = all.map(() => 0), was = all.map(() => 0), idle = all.map(() => 0);
        const near = new Set<string>();
        let longest = 0;
        for (let t = 0; t < 900; t += 0.1) {
            all.forEach((w, i) => {
                w.update(0.1, floorAt, [], all);
                if (w.at === 0 && was[i] !== 0) rounds[i]++;
                was[i] = w.at;
                idle[i] = w.walking ? 0 : idle[i] + 0.1;
                longest = Math.max(longest, idle[i]);
            });
            for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) {
                const a = all[i], b = all[j];
                if (Math.abs(a.y - b.y) < 1.2 && Math.hypot(a.x - b.x, a.z - b.z) < 0.6) near.add(`${walkers[i].room} ${i} and ${walkers[j].room} ${j}, for ${a.at} and ${b.at}, at ${a.x.toFixed(0)}, ${a.y.toFixed(0)}, ${a.z.toFixed(0)}`);
            }
        }
        assert.deepEqual([...near], []);
        assert.ok(Math.min(...rounds) >= 2, `rounds: ${walkers.map((p, i) => `${p.room} ${rounds[i]}`).join(', ')}`);
        assert.ok(longest < 150, `${longest.toFixed(0)} s in one place`);
    });
}
