import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildBridgeMesh, IDENTITY_FRAME } from '../../../tools/bake/bridgeMesh';
import { BridgePlan } from '../../../tools/bake/bridges';
import { DeckTile, readDecks, widenDecks } from './bridgeDecks';
import { PbrTile, decodePbr, encodePbr } from './pbr';
import { ALONG_STEP_M, PtrTile, ROAD_SIDE_BIT, RoadClass } from './ptr';
import { ROAD_PAINT_LANES_SHIFT, layRoads } from './roadLayout';

const Q = 0.05;
const UP = [0, 1, 0] as const;
const ID = { z: 12, x: 0, y: 0 };

/** A deck along x from x0 to x1 at z = 0, top at y = 5, as the bake builds it. */
function bridge(x0: number, x1: number, width: number, extra: Partial<BridgePlan> = {}): PbrTile {
    const stations = [x0, (x0 + x1) / 2, x1].map(x => ({ s: x - x0, x, z: 0, groundY: 0, deckY: 5, inWater: false }));
    const plan: BridgePlan = {
        structure: 'beam', deckWidthM: width, deckThicknessM: 1, stations, lengthM: x1 - x0, abutmentLiftM: [5, 5], buried: 0,
        piers: [{ x: (x0 + x1) / 2, z: 0, topY: 4, baseY: -1, widthM: 3, heading: Math.PI / 2 }], ...extra,
    };
    const mesh = buildBridgeMesh(plan, IDENTITY_FRAME);
    return decodePbr(encodePbr({
        id: ID, quantScale: Q, positions: mesh.positions, normals: mesh.normals, roles: mesh.roles, indices: mesh.indices,
        roadEnds: Float32Array.from([x0, 5, 0, 3, x0 + 1, 5, 0, x1, 5, 0, 3, x1 - 1, 5, 0]),
    }));
}

/** Straight roads along x at z = 0 and y = 5. */
function roads(list: Array<{ x0: number; x1: number; width: number }>): PtrTile {
    const pos: number[] = [], dir: number[] = [], half: number[] = [], along: number[] = [], idx: number[] = [];
    for (const { x0, x1, width } of list) {
        const v = half.length;
        for (const x of [x0, x1]) {
            for (const s of [1, -1]) {
                pos.push(x / Q, 5 / Q, 0);
                dir.push(0, 0, -127 * s, RoadClass.Tertiary | (s < 0 ? ROAD_SIDE_BIT : 0));
                half.push(width * 5);
                along.push(Math.round((x - x0) / ALONG_STEP_M));
            }
        }
        idx.push(v, v + 1, v + 3, v, v + 3, v + 2);
    }
    return {
        id: ID, quantScale: Q, positions: Int16Array.from(pos), directions: Int8Array.from(dir), halfWidths: Uint16Array.from(half),
        along: Uint16Array.from(along), flags: new Uint8Array(half.length), indices: Uint16Array.from(idx),
    };
}

/** The farthest z either way of the vertices near x, at least `minY` up. */
function edges(tile: DeckTile, positions: Int16Array, x: number, minY = -Infinity): [number, number] {
    let lo = Infinity, hi = -Infinity;
    for (let v = 0; v < positions.length; v += 3) {
        if (Math.abs(tile.positions[v] * Q - x) < 0.1 && tile.positions[v + 1] * Q > minY) {
            lo = Math.min(lo, positions[v + 2] * Q);
            hi = Math.max(hi, positions[v + 2] * Q);
        }
    }
    return [lo, hi];
}

const near = (a: number, b: number, by = 0.11) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

describe('bridge decks', () => {
    it('reads a deck out of the triangles the bake wrote', () => {
        const [deck, ...rest] = readDecks(bridge(-30, 30, 10), UP);
        assert.equal(rest.length, 0);
        near(deck.length, 60);
        near(deck.half, 5);
        assert.deepEqual(deck.joined, [false, false]);
    });

    it('moves edges, parapets and abutments, and leaves the pier', () => {
        const tile = bridge(-30, 30, 10);
        const out = widenDecks(tile, readDecks(tile, UP), [[3, 4]], UP);
        for (const [x, half] of [[-30, 3.4], [30, 4.4], [-31.5, 3.4], [28.5, 4.4]]) {
            const [lo, hi] = edges(tile, out, x);
            near(lo, -half);
            near(hi, half);
        }
        for (let v = 0; v < out.length; v += 3) {
            if (Math.abs(tile.positions[v] * Q) < 1.6 && Math.abs(tile.positions[v + 2] * Q) < 1.6) {
                assert.equal(out[v + 2], tile.positions[v + 2]);
            }
        }
    });

    it('leaves the side joined to a bridge beside it', () => {
        const tile = bridge(-30, 30, 10, { openSides: [{ side: 1, s0: 0, s1: 60 }] });
        const [deck] = readDecks(tile, UP);
        assert.equal(deck.joined.filter(Boolean).length, 1);
        const [lo, hi] = edges(tile, widenDecks(tile, [deck], [[3, 3]], UP), -30);
        const [kept, moved] = deck.joined[0] === (deck.stations[0].left[2] > 0) ? [hi, lo] : [lo, hi];
        near(Math.abs(kept), 5);
        near(Math.abs(moved), 3.4);
    });

    it('gives a deck the width of its roads and carries their paint across', () => {
        const tile = bridge(-30, 30, 10);
        const laid = layRoads(roads([{ x0: -100, x1: -30, width: 7 }, { x0: 30, x1: 100, width: 7 }]), UP, { bridges: tile })!;
        const [lo, hi] = edges(tile, laid.deckPositions!, -30, 4.5);
        near(lo, -3.9);
        near(hi, 3.9);
        const { positions: P, halfWidths: H } = laid.tile;
        const onDeck = [...laid.minor, ...laid.major].filter(v => Math.abs(P[v * 3] * Q) < 30.1 && laid.paint[v] > 0
            && P[v * 3 + 1] * Q > 5.1);
        assert.deepEqual([...new Set(onDeck.map(v => Math.round(P[v * 3] * Q)))].sort((p, q) => p - q), [-30, -18, 18, 30]);
        for (const v of onDeck) {
            near(H[v] / 10, 3.5);
            assert.equal(laid.paint[v] >> ROAD_PAINT_LANES_SHIFT, 2);
        }
    });

    it('brings a road that stops short, or runs on under the deck, to its end', () => {
        for (const x1 of [-42, -30, -20]) {
            const laid = layRoads(roads([{ x0: -100, x1, width: 7 }, { x0: 30, x1: 100, width: 7 }]), UP, { bridges: bridge(-30, 30, 10) })!;
            const P = laid.tile.positions, I = [...laid.minor];
            const over = (x: number) => {
                let n = 0;
                for (let i = 0; i < I.length; i += 6) {
                    const [a, b] = [P[I[i] * 3] * Q, P[I[i + 5] * 3] * Q];
                    n += x > Math.min(a, b) && x < Math.max(a, b) ? 1 : 0;
                }
                return n;
            };
            // One strip all the way, neither a gap nor two on top of each other.
            assert.deepEqual([-60, -43, -36, -31, -29, -25, -10].map(over), [1, 1, 1, 1, 1, 1, 1], `road to ${x1}`);
        }
    });

    it('says nothing of bridges where the sidecar does not', () => {
        const old = { ...bridge(-30, 30, 10), roadEnds: undefined };
        assert.equal(layRoads(roads([{ x0: -100, x1: -30, width: 7 }]), UP, { bridges: old })!.deckPositions, undefined);
    });

    it('gives a deck that ends in the next tile the width of the road there', () => {
        const tile = bridge(-30, 30, 10);
        // The next tile's middle is 1000 m east, and its land lies elsewhere.
        const next = roads([{ x0: -970, x1: -900, width: 7 }]);
        const laid = layRoads(roads([{ x0: -100, x1: -30, width: 9 }]), UP, { bridges: tile, beyond: [{ tile: next, offset: [1000, 40, 0] }] })!;
        const half = (x: number) => {
            const [lo, hi] = edges(tile, laid.deckPositions!, x, 4.5);
            return (hi - lo) / 2;
        };
        assert.ok(half(-30) - half(30) > 0.8 && half(-30) - half(30) < 1.2, `${half(-30)} and ${half(30)}`);
    });
});
