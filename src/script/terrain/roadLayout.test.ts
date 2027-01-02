import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ALONG_STEP_M, PtrTile, ROAD_SIDE_BIT, RoadClass } from './ptr';
import { LaidRoads, ROAD_PAINT_LANES_SHIFT, ROAD_PAINT_OPEN_NEG, ROAD_PAINT_OPEN_POS, lanesOf, layRoads } from './roadLayout';

const Q = 0.05;
const UP = [0, 1, 0] as const;

interface Road {
    cls: number;
    width: number;
    /** x, z and height. */
    pts: Array<[number, number, number?]>;
}

/** Strips as drapeRoads.ts emits them, up being y. */
function sidecar(roads: Road[]): PtrTile {
    const pos: number[] = [], dir: number[] = [], half: number[] = [], along: number[] = [], idx: number[] = [];
    for (const { cls, width, pts } of roads) {
        let run = 0;
        pts.forEach(([x, z, y = 0], i) => {
            const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
            const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
            // up x tangent
            const px = (b[1] - a[1]) / l, pz = -(b[0] - a[0]) / l;
            if (i > 0) {
                run += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
                const v = half.length;
                idx.push(v - 2, v - 1, v + 1, v - 2, v + 1, v);
            }
            for (const s of [1, -1]) {
                pos.push(Math.round(x / Q), Math.round(y / Q), Math.round(z / Q));
                dir.push(Math.round(px * s * 127), 0, Math.round(pz * s * 127), cls | (s < 0 ? ROAD_SIDE_BIT : 0));
                half.push(Math.round(width * 5));
                along.push(Math.round(run / ALONG_STEP_M));
            }
        });
    }
    return {
        id: { z: 12, x: 0, y: 0 }, quantScale: Q, positions: Int16Array.from(pos), directions: Int8Array.from(dir),
        halfWidths: Uint16Array.from(half), along: Uint16Array.from(along), flags: new Uint8Array(half.length), indices: Uint16Array.from(idx),
    };
}

function drawnAt(laid: LaidRoads, v: number): [number, number] {
    const { positions: P, directions: D, halfWidths: H } = laid.tile;
    return [P[v * 3] * Q + D[v * 4] / 127 * H[v] * 0.1, P[v * 3 + 2] * Q + D[v * 4 + 2] / 127 * H[v] * 0.1];
}

/** How many of the triangles of `indices` cover (x, z). */
function covers(laid: LaidRoads, indices: ArrayLike<number>, x: number, z: number): number {
    let n = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map(k => drawnAt(laid, indices[i + k]));
        const side = (p: number[], q: number[]) => (q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0]);
        const s = [side(a, b), side(b, c), side(c, a)];
        if (s.every(v => v > 1e-9) || s.every(v => v < -1e-9)) {
            n++;
        }
    }
    return n;
}

const paintNear = (laid: LaidRoads, x: number, z: number, r: number) => {
    const out: number[] = [];
    for (const i of [...laid.major, ...laid.minor]) {
        const p = laid.tile.positions;
        if (Math.hypot(p[i * 3] * Q - x, p[i * 3 + 2] * Q - z) < r) {
            out.push(laid.paint[i]);
        }
    }
    return out;
};

const lay = (roads: Road[]) => layRoads(sidecar(roads), UP)!;

describe('layRoads', () => {
    it('cuts a side street back to the junction and leaves the main road whole', () => {
        const laid = lay([
            { cls: RoadClass.Primary, width: 7, pts: [[-100, 0], [0, 0], [100, 0]] },
            { cls: RoadClass.Residential, width: 5, pts: [[0, 0], [0, 100]] },
        ]);
        // The main road's middle: its own strip over the junction's surface, no side street.
        assert.ok(covers(laid, laid.major, 1.3, 0.4) >= 1);
        assert.equal(covers(laid, laid.minor, 0.4, 1.1), 0, 'the side street ends at the junction');
        // Asphalt all the way up the side street, one layer of it, and the corner rounded.
        for (let z = 3.8; z < 60; z += 0.37) {
            assert.equal(covers(laid, laid.major, 0.3, z) + covers(laid, laid.minor, 0.3, z), 1, `at ${z} m`);
        }
        assert.ok(covers(laid, laid.major, 3.2, 4.2) > 0, 'no rounded corner');
    });

    it('opens the edge line on the side the street joins only', () => {
        const laid = lay([
            { cls: RoadClass.Primary, width: 7, pts: [[-100, 0], [100, 0]] },
            { cls: RoadClass.Residential, width: 5, pts: [[0, 0], [0, 100]] },
        ]);
        const open = new Set([...laid.paint].map(p => p & (ROAD_PAINT_OPEN_POS | ROAD_PAINT_OPEN_NEG)));
        assert.equal(open.has(ROAD_PAINT_OPEN_POS | ROAD_PAINT_OPEN_NEG), false);
        assert.equal(open.size, 2);
        // Its positive side is up x (+x) = -z, and the street comes from +z.
        assert.ok(open.has(ROAD_PAINT_OPEN_NEG));
        assert.ok(paintNear(laid, 100, 0, 1).every(p => p === 2 << ROAD_PAINT_LANES_SHIFT));
    });

    it('paints nothing where two equal roads cross', () => {
        const laid = lay([
            { cls: RoadClass.Tertiary, width: 7, pts: [[-100, 0], [100, 0]] },
            { cls: RoadClass.Tertiary, width: 7, pts: [[0, -100], [0, 100]] },
        ]);
        assert.ok(paintNear(laid, 0, 0, 3.4).every(p => p === 0));
        assert.equal(covers(laid, laid.minor, 0.3, 0.4), 1);
    });

    it('carries an end that stops short onto the road it joins', () => {
        const laid = lay([
            { cls: RoadClass.Residential, width: 5, pts: [[-100, 0], [100, 0]] },
            { cls: RoadClass.Residential, width: 5, pts: [[0, 2.8], [0, 100]] },
        ]);
        for (let z = 0.1; z < 50; z += 0.31) {
            assert.ok(covers(laid, laid.minor, 0.3, z) > 0, `a gap at ${z} m`);
        }
    });

    it('widens the narrower of two roads gradually to the other', () => {
        const laid = lay([
            { cls: RoadClass.Secondary, width: 9, pts: [[-200, 0], [0, 0]] },
            { cls: RoadClass.Secondary, width: 6, pts: [[0, 0], [200, 0]] },
        ]);
        const halves: Array<[number, number]> = [];
        for (const v of laid.major) {
            halves.push([laid.tile.positions[v * 3] * Q, laid.tile.halfWidths[v] / 10]);
        }
        halves.sort((a, b) => a[0] - b[0]);
        assert.equal(halves[0][1], 4.5);
        assert.equal(halves[halves.length - 1][1], 3);
        for (let i = 1; i < halves.length; i++) {
            const step = Math.abs(halves[i][1] - halves[i - 1][1]);
            assert.ok(step <= 0.05 + 0.2 * (halves[i][0] - halves[i - 1][0]), `a step of ${step} m at ${halves[i][0]} m`);
        }
    });

    it('makes room between twin carriageways too wide for their spacing', () => {
        const laid = lay([
            { cls: RoadClass.Primary, width: 10, pts: [[-200, 0], [200, 0]] },
            { cls: RoadClass.Primary, width: 10, pts: [[200, 8], [-200, 8]] },
        ]);
        for (let z = -2; z < 10; z += 0.31) {
            assert.ok(covers(laid, laid.major, 3, z) <= 1, `two layers at ${z} m`);
        }
    });

    it('does not join a road passing well above another', () => {
        const laid = lay([
            { cls: RoadClass.Primary, width: 7, pts: [[-100, 0, 0], [100, 0, 0]] },
            { cls: RoadClass.Primary, width: 7, pts: [[0, -100, 8], [0, 100, 8]] },
        ]);
        assert.equal(laid.major.length, 12);
    });

    it('keeps to the upper point of a step in the land', () => {
        const laid = lay([{ cls: RoadClass.Residential, width: 5, pts: [[0, 0, 0], [50, 0, 0], [50.1, 0, 1], [100, 0, 1]] }]);
        for (const v of laid.minor) {
            const x = laid.tile.positions[v * 3] * Q, y = laid.tile.positions[v * 3 + 1] * Q;
            assert.ok(x < 49 || y > 0.9, `${y} m at ${x} m`);
        }
    });

    it('runs a paved path under a road without changing the road', () => {
        const road: Road = { cls: RoadClass.Primary, width: 7, pts: [[-100, 0], [100, 0]] };
        const alone = lay([road]);
        const laid = lay([
            road,
            { cls: RoadClass.Path, width: 2, pts: [[0, -50], [0, 50]] },
            { cls: RoadClass.Path, width: 2, pts: [[-100, 4], [100, 4]] },
        ]);
        assert.equal(laid.major.length, alone.major.length);
        assert.deepEqual(paintNear(laid, 0, 0, 200).filter(p => p !== 0).length, paintNear(alone, 0, 0, 200).length);
        assert.ok(covers(laid, laid.minor, 0.3, 30.2) === 1 && covers(laid, laid.minor, 0.3, 0.4) === 1);
        assert.ok(lay([{ cls: RoadClass.Path, width: 2, pts: [[0, 0], [50, 0]] }]).minor.length > 0, 'paths alone');
    });

    it('leaves the baked vertices as they are, and the track to others', () => {
        const tile = sidecar([
            { cls: RoadClass.Residential, width: 5, pts: [[0, 0], [100, 0]] },
            { cls: RoadClass.Rail, width: 5, pts: [[0, 50], [100, 50]] },
        ]);
        const laid = layRoads(tile, UP)!;
        assert.deepEqual(laid.tile.positions.subarray(0, tile.positions.length), tile.positions);
        assert.equal(laid.minor.length, 6);
        assert.equal(laid.major.length, 0);
        assert.equal(layRoads(sidecar([{ cls: RoadClass.Rail, width: 5, pts: [[0, 0], [9, 0]] }]), UP), undefined);
    });
});

describe('lanesOf', () => {
    it('counts lanes of 3.5 m, and knows the widths the bake falls back to', () => {
        assert.equal(lanesOf(RoadClass.Motorway, 10.5), 3);
        assert.equal(lanesOf(RoadClass.Primary, 12), 2);
        assert.equal(lanesOf(RoadClass.Secondary, 9), 2);
        assert.equal(lanesOf(RoadClass.Residential, 11), 2);
        assert.equal(lanesOf(RoadClass.Residential, 3.5), 1);
        assert.equal(lanesOf(RoadClass.Residential, 2.5), 0);
        assert.equal(lanesOf(RoadClass.Service, 5), 0); // a car park's aisles have no lane lines
    });

    /** Half-widths of the strips at x, paint or no paint. */
    const halvesAt = (laid: LaidRoads, x: number) => {
        const { positions: P, halfWidths: H } = laid.tile, I = [...laid.major, ...laid.minor], out: number[] = [];
        for (let i = 0; i + 5 < I.length; i += 3) {
            const [a, b] = [I[i], I[i + 5]];
            const xa = P[a * 3] * Q, xb = P[b * 3] * Q;
            if (I[i + 1] === a + 1 && I[i + 2] === b + 1 && I[i + 3] === a && x > Math.min(xa, xb) && x < Math.max(xa, xb)) {
                out.push((H[a] + (H[b] - H[a]) * (x - xa) / (xb - xa)) / 10);
            }
        }
        return out;
    };

    it('keeps the main road whole and as wide where a straighter ramp leaves it', () => {
        const laid = lay([
            { cls: RoadClass.Motorway, width: 10.6, pts: [[-300, 0], [0, 0]] },
            { cls: RoadClass.Motorway, width: 10.6, pts: [[0, 0], [200, 24], [300, 36]] },
            { cls: RoadClass.Motorway, width: 3.6, pts: [[0, 0], [200, -10], [300, -40]] },
        ]);
        for (const x of [-60, -20, -3, 3, 20, 60, 120]) {
            assert.ok(halvesAt(laid, x).some(h => Math.abs(h - 5.3) < 0.1), `at ${x}: ${halvesAt(laid, x)}`);
        }
    });

    it('narrows gradually beside a twin, and on past the end of the way', () => {
        const laid = lay([
            { cls: RoadClass.Primary, width: 10.6, pts: [[-300, 0], [0, 0]] },
            { cls: RoadClass.Primary, width: 10.6, pts: [[0, 0], [300, 0]] },
            { cls: RoadClass.Primary, width: 10.6, pts: [[300, 7], [2, 7]] },
        ]);
        const main = (x: number) => Math.max(...halvesAt(laid, x));
        for (let x = -200.3; x < 60; x += 4) {
            assert.ok(Math.abs(main(x + 3.5) - main(x)) < 0.6, `${x}: ${main(x)} to ${main(x + 3.5)}`);
        }
        assert.ok(main(-2) < 5.1, `${main(-2)}`);   // begun before the twin does
        assert.ok(main(40) < 3.6, `${main(40)}`);
        assert.ok(main(-200.3) > 5.2);
    });

    it('lifts the uphill edge clear of sloping land and leaves the other', () => {
        // Land falling 0.3 m a metre along z, the road's centreline 0.5 m over it.
        const S = 400, at = (x: number, z: number) => [x / Q, (-0.3 * z) / Q, z / Q];
        const land = { quantScale: Q, positions: Int16Array.from([
            ...at(-S, -S), ...at(S, -S), ...at(S, S), ...at(-S, -S), ...at(S, S), ...at(-S, S),
        ]) };
        const tile = sidecar([{ cls: RoadClass.Primary, width: 7, pts: [[-100, 0, 0.5], [100, 0, 0.5]] }]);
        const { tile: laid, major } = layRoads(tile, UP, { land })!;
        for (const v of major) {
            const z = laid.positions[v * 3 + 2] * Q + (laid.directions[v * 4 + 2] / 127) * laid.halfWidths[v] * 0.1;
            const y = laid.positions[v * 3 + 1] * Q;
            assert.ok(Math.abs(y - (z < 0 ? 3.5 * 0.3 + 0.3 : 0.5)) < 0.06, `${y} at ${z}`);
        }
    });

    it('has a road as wide at the border as the next tile, whatever each does to it inside', () => {
        // Two carriageways 7 m apart cross x = 0; on one side alone a road runs in between them and leaves again.
        const sides = [[[0, 0, -500], [0, 0, 0], [0, 0, 500]]] as const;
        const twin = (from: number, to: number): Road[] => [0, 7].map(z => ({ cls: RoadClass.Primary, width: 10.6, pts: [[from, z], [to, z]] }));
        const west = layRoads(sidecar(twin(-300, 0)), UP, { sides })!;
        const east = layRoads(sidecar([
            ...twin(0, 300),
            { cls: RoadClass.Primary, width: 10.6, pts: [[4, -4], [200, -4]] },
        ]), UP, { sides })!;
        const atBorder = (laid: LaidRoads, x: number) => halvesAt(laid, x).filter(h => h > 0).sort();
        const [a, b] = [atBorder(west, -0.05), atBorder(east, 0.05)];
        assert.equal(a.length, 2);
        assert.equal(b.length, 2);
        a.forEach((h, i) => assert.ok(Math.abs(h - b[i]) < 0.1 && Math.abs(h - 3.5) < 0.1, `${a} and ${b}`));
    });

    it('paints the last few metres before a border', () => {
        const roads: Road[] = [
            { cls: RoadClass.Residential, width: 6, pts: [[-100, 0], [0, 0]] },
            { cls: RoadClass.Residential, width: 6, pts: [[-14, -60], [-14, 0], [-14, 60]] },
        ];
        const side = [[0, 0, -500], [0, 0, 0], [0, 0, 500]] as const;
        const last = (laid: LaidRoads) => paintNear(laid, 0, 0, 0.5);
        assert.ok(last(layRoads(sidecar(roads), UP, { sides: [side] })!).some(p => p >> ROAD_PAINT_LANES_SHIFT === 2));
    });

    it('covers a slanting road right up to the border, whichever way it runs', () => {
        const side = [[0, 0, -500], [0, 0, 0], [0, 0, 500]] as const;
        for (const pts of [[[-100, -100], [0, 0]], [[0, 0], [-100, -100]], [[-100, 100], [0, 0]], [[100, 60], [0, 0]], [[0, 0], [100, -60]]] as const) {
            const laid = layRoads(sidecar([{ cls: RoadClass.Primary, width: 8, pts: pts.map(p => [...p] as [number, number]) }]), UP, { sides: [side] })!;
            const [fx, fz] = [pts[0][0] + pts[1][0], pts[0][1] + pts[1][1]];
            const l = Math.hypot(fx, fz);
            for (let z = -9; z <= 9; z += 0.7) {
                const x = Math.sign(fx) * 0.2;
                const across = Math.abs(x * fz - z * fx) / l;
                if (across < 3.8) {
                    assert.ok(covers(laid, laid.major, x, z) >= 1, `bare at ${x}, ${z} for ${pts}`);
                } else if (across > 4.2) {
                    assert.equal(covers(laid, laid.major, x, z), 0, `too wide at ${x}, ${z} for ${pts}`);
                }
            }
        }
    });
});
