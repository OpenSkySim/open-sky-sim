import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BALLAST_HEIGHT_M, CROWN_HALF_M, ballastGeometry, liftRails } from './ballast';
import { PtrTile, RoadClass, TRACK_FLAG_CROSSING, TRACK_FLAG_LONG_POS, TRACK_FLAG_NO_SLEEPERS } from './ptr';

const Q = 0.01;
const UP = [0, 1, 0] as const;

/** One straight stroke along +z of class `cls`, 10 m, both sides of each point a vertex. */
function straight(cls: number, flags: number[] = [0, 0, 0, 0]): PtrTile {
    const positions = Int16Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1000, 0, 0, 1000]);
    const directions = new Int8Array(16);
    for (let v = 0; v < 4; v++) {
        directions[v * 4] = v % 2 === 0 ? 127 : -127;
        directions[v * 4 + 3] = cls;
    }
    return {
        id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions, directions,
        halfWidths: Uint16Array.from([8, 8, 8, 8]), along: new Uint16Array(4),
        flags: Uint8Array.from(flags), indices: Uint16Array.from([0, 1, 2, 1, 3, 2]),
    };
}

/** A station throat: parallel tracks in strokes that meet in joints, with spikes, loose branches and through timbers. */
function yard(): PtrTile {
    let seed = 7;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const pos: number[] = [], dir: number[] = [], flags: number[] = [], half: number[] = [], idx: number[] = [];
    const point = (x: number, y: number, z: number, cls: number, flag: number) => {
        for (const side of [127, -127]) {
            pos.push(Math.round(x / Q), Math.round(y / Q), Math.round(z / Q));
            dir.push(side, 0, 0, cls);
            flags.push(flag);
            half.push(25);
        }
    };
    const stroke = (x: number, z0: number, z1: number, lean: number, cls: number, flag: number) => {
        const n = 6;
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            // Some points stand proud, and the last lie close together, where a spike is one.
            point(x + lean * t, 0.02 * x + (random() < 0.3 ? 0.3 : 0) * random(), z0 + (z1 - z0) * Math.sqrt(t), cls,
                random() < 0.05 ? TRACK_FLAG_CROSSING : flag);
            if (i > 0) {
                const v = pos.length / 3 - 4;
                idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
            }
        }
    };
    for (let k = 0; k < 40; k++) {
        const x = (k % 10) * 4.5 - 20, z = Math.floor(k / 10) * 60 - 120;
        stroke(x, z, z + 60 + (random() - 0.5) * 0.6, 0, RoadClass.Rail, k % 3 === 0 ? TRACK_FLAG_LONG_POS : 0);
        // A branch, most ending on or near the next track.
        stroke(x, z + 20, z + 45, 4.5 * (0.7 + 0.4 * random()), RoadClass.Rail, TRACK_FLAG_NO_SLEEPERS);
    }
    stroke(100, -100, 100, 3, RoadClass.Residential, 0);
    const n = flags.length;
    return {
        id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions: Int16Array.from(pos), directions: Int8Array.from(dir),
        halfWidths: Uint16Array.from(half), along: new Uint16Array(n), flags: Uint8Array.from(flags), indices: Uint16Array.from(idx),
    };
}

const digest = (a: ArrayLike<number>) => createHash('sha1').update(Array.from(a, x => Math.round(x * 100)).join()).digest('hex').slice(0, 16);

describe('ballast', () => {
    // Taken from the code as it was before the network was worked out once and
    // its points' keys kept (2026-12-24): faster, it has to say the same.
    it('lifts and beds a station throat as it always has', () => {
        const t = yard();
        const up = [0.1, 0.99, -0.05] as const;
        const lifted = liftRails(t, up);
        assert.equal(digest(lifted.positions), 'cdc22f01fa5f6849');
        const bed = ballastGeometry(t, t.indices, up)!.getAttribute('position').array;
        assert.equal(`${bed.length} ${digest(bed)}`, '26370 524148af9acfd84b');
    });

    it('lifts rail points onto the crown, not crossings and not roads', () => {
        const rail = liftRails(straight(RoadClass.Rail), UP);
        assert.equal(rail.positions[1] * Q, BALLAST_HEIGHT_M);
        const crossing = liftRails(straight(RoadClass.Rail, [TRACK_FLAG_CROSSING, TRACK_FLAG_CROSSING, 0, 0]), UP);
        assert.equal(crossing.positions[1], 0);
        assert.equal(crossing.positions[7] * Q, BALLAST_HEIGHT_M);
        const road = straight(RoadClass.Residential);
        assert.equal(liftRails(road, UP), road);
    });

    it('builds a crown under the lifted track and flanks into the land', () => {
        const t = straight(RoadClass.Rail);
        const g = ballastGeometry(t, t.indices, UP)!;
        const pos = g.getAttribute('position').array;
        const ys: number[] = [];
        for (let i = 1; i < pos.length; i += 3) ys.push(pos[i] * Q);
        assert.equal(pos.length / 9, 6 + 8, 'one piece: crown, two flanks and two sloped ends');
        assert.ok(Math.max(...ys) < BALLAST_HEIGHT_M && Math.max(...ys) > BALLAST_HEIGHT_M - 0.25);
        assert.ok(Math.min(...ys) < 0, 'the foot is under the land');
    });

    it('brings a track without sleepers to the height of the timbers it lies on, and ramps out past them', () => {
        // The through track at height 0, z 0..20, timbered; beside it, 2 m
        // off and 0.3 m up, a diverging one that runs on alone to z = 60.
        const pos: number[] = [], dir: number[] = [], flags: number[] = [], idx: number[] = [];
        const stroke = (x: number, y: number, zs: number[], flagAt: (z: number) => number) => {
            zs.forEach((z, i) => {
                const v = pos.length / 3;
                for (const side of [127, -127]) {
                    pos.push(x / Q, y / Q, z / Q);
                    dir.push(side, 0, 0, RoadClass.Rail);
                    flags.push(flagAt(z));
                }
                if (i > 0) idx.push(v - 2, v - 1, v, v - 1, v + 1, v);
            });
        };
        stroke(0, 0, [0, 10, 20], () => TRACK_FLAG_LONG_POS);
        stroke(2, 0.3, [2, 10, 18, 28, 60], z => (z < 20 ? TRACK_FLAG_NO_SLEEPERS : 0));
        const n = flags.length;
        const lifted = liftRails({
            id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions: Int16Array.from(pos), directions: Int8Array.from(dir),
            halfWidths: new Uint16Array(n).fill(25), along: new Uint16Array(n), flags: Uint8Array.from(flags), indices: Uint16Array.from(idx),
        }, UP);
        const heights = Array.from({ length: n / 2 }, (_, i) => Math.round((lifted.positions[i * 6 + 1] * Q - BALLAST_HEIGHT_M) * 100) / 100);
        assert.deepEqual(heights, [0, 0, 0, 0, 0, 0, 0.15, 0.3]);
    });

    it('keeps a crown off its neighbour, and the strip its width for the rails', () => {
        const crownHalf = (half: number) => {
            const t = { ...straight(RoadClass.Rail), halfWidths: Uint16Array.from([half, half, half, half]) };
            assert.deepEqual(Array.from(liftRails(t, UP).halfWidths), [half, half, half, half]);
            const pos = ballastGeometry(t, t.indices, UP)!.getAttribute('position').array;
            let x = 0;
            for (let i = 0; i < pos.length; i += 3) {
                if (pos[i + 1] * Q > BALLAST_HEIGHT_M - 0.25) x = Math.max(x, Math.abs(pos[i] * Q));
            }
            return x;
        };
        assert.ok(Math.abs(crownHalf(25) - CROWN_HALF_M) < 1e-3, 'one track: sleeper and shoulder');
        assert.ok(Math.abs(crownHalf(74) - 6.6) < 1e-3, 'a wide strip is covered but for the margin');
    });

    it('joins a branch ending on another track: no sloped end, crown under its rails', () => {
        // A through track along +z at x=0, and a branch along +x ending on it, 0.1 m higher.
        const positions = Int16Array.from([
            0, 0, 0, 0, 0, 0, 0, 0, 2000, 0, 0, 2000,
            1000, 10, 1000, 1000, 10, 1000, 30, 10, 1000, 30, 10, 1000]);
        const directions = new Int8Array(32);
        for (let v = 0; v < 8; v++) directions[v * 4 + 3] = RoadClass.Rail;
        const t: PtrTile = {
            id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions, directions,
            halfWidths: new Uint16Array(8).fill(25), along: new Uint16Array(8), flags: new Uint8Array(8),
            indices: Uint16Array.from([0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6]),
        };
        const pos = ballastGeometry(t, t.indices, UP)!.getAttribute('position').array;
        assert.equal(pos.length / 9, 2 * 6 + 2 * 4 + 4, 'two pieces, one sloped end each but the joined one');
        let topNearThrough = -Infinity;
        for (let i = 0; i < pos.length; i += 3) {
            if (Math.abs(pos[i] * Q) < 1 && Math.abs(pos[i + 2] * Q - 10) < 3) topNearThrough = Math.max(topNearThrough, pos[i + 1] * Q);
        }
        assert.ok(topNearThrough < BALLAST_HEIGHT_M, `crown over the through track at ${topNearThrough}`);
        const lifted = liftRails(t, UP);
        assert.ok(Math.abs(lifted.positions[19] * Q - BALLAST_HEIGHT_M) < 0.011, 'the branch end comes down to the through track');
        assert.ok(Math.abs(lifted.positions[1] * Q - BALLAST_HEIGHT_M) < 0.011, 'the through track stays');
        assert.ok(Math.abs(lifted.positions[13] * Q - BALLAST_HEIGHT_M - 0.1) < 0.011, 'the branch beyond the joint keeps its own height');
    });

    it('builds no piece over a few centimetres between two points, which would lie any way', () => {
        // Along +z, a 3 cm step sideways at z=10 between two 10 m pieces.
        const positions = Int16Array.from([
            0, 0, 0, 0, 0, 0, 0, 0, 1000, 0, 0, 1000,
            3, 0, 1000, 3, 0, 1000, 3, 0, 2000, 3, 0, 2000]);
        const directions = new Int8Array(32);
        for (let v = 0; v < 8; v++) directions[v * 4 + 3] = RoadClass.Rail;
        const t: PtrTile = {
            id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions, directions,
            halfWidths: new Uint16Array(8).fill(25), along: new Uint16Array(8), flags: new Uint8Array(8),
            indices: Uint16Array.from([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6, 5, 7, 6]),
        };
        const pos = ballastGeometry(t, t.indices, UP)!.getAttribute('position').array;
        assert.equal(pos.length / 9, 2 * 6 + 2 * 4, 'the two long pieces and their sloped ends, nothing across');
    });

    it('builds no piece across the track, where the bake joins two strokes', () => {
        // Two points of one stroke along +z, and an edge from the first to a
        // point 2 m across it, as a joining triangle has.
        const t = straight(RoadClass.Rail);
        const positions = Int16Array.from([...t.positions, 200, 0, 0, 200, 0, 0]);
        const directions = Int8Array.from([...t.directions, 127, 0, 0, RoadClass.Rail, -127, 0, 0, RoadClass.Rail]);
        const j: PtrTile = {
            ...t, positions, directions,
            halfWidths: new Uint16Array(6).fill(8), along: new Uint16Array(6), flags: new Uint8Array(6),
            indices: Uint16Array.from([0, 1, 2, 1, 3, 2, 0, 4, 1]),
        };
        const pos = ballastGeometry(j, j.indices, UP)!.getAttribute('position').array;
        assert.equal(pos.length / 9, 6 + 8, 'the one piece along the track, none across');
    });

    it('smooths a spike where two strokes of one track meet, track and crown', () => {
        // One track along +z as two strokes meeting at z=10, both ends 0.25 m
        // over their neighbours a metre away.
        const positions = Int16Array.from([
            0, 0, 900, 0, 0, 900, 0, 25, 1000, 0, 25, 1000,
            0, 25, 1000, 0, 25, 1000, 0, 0, 1100, 0, 0, 1100]);
        const directions = new Int8Array(32);
        for (let v = 0; v < 8; v++) {
            directions[v * 4] = v % 2 === 0 ? 127 : -127;
            directions[v * 4 + 3] = RoadClass.Rail;
        }
        const t: PtrTile = {
            id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions, directions,
            halfWidths: new Uint16Array(8).fill(25), along: new Uint16Array(8), flags: new Uint8Array(8),
            indices: Uint16Array.from([0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6]),
        };
        const lifted = liftRails(t, UP);
        assert.ok(Math.abs(lifted.positions[7] * Q - BALLAST_HEIGHT_M) < 0.011, `joint track at ${lifted.positions[7] * Q}`);
        assert.ok(Math.abs(lifted.positions[13] * Q - BALLAST_HEIGHT_M) < 0.011, 'both ends of the joint');
        const pos = ballastGeometry(t, t.indices, UP)!.getAttribute('position').array;
        let top = -Infinity;
        for (let i = 1; i < pos.length; i += 3) top = Math.max(top, pos[i] * Q);
        assert.ok(top < BALLAST_HEIGHT_M, `crown peaks at ${top}`);
    });

    it('leaves roads and crossings without ballast', () => {
        const road = straight(RoadClass.Residential);
        assert.equal(ballastGeometry(road, road.indices, UP), undefined);
        const c = straight(RoadClass.Rail, [TRACK_FLAG_CROSSING, TRACK_FLAG_CROSSING, 0, 0]);
        assert.equal(ballastGeometry(c, c.indices, UP), undefined);
    });
});
