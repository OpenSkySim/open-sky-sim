/**
 * Road bridge decks read back out of a tile's PBR1 triangles, and given
 * another width.
 *
 * The bake builds a deck as wide as its own OSM way, parapets inside that,
 * while the road arriving at it may be narrower, wider, or have given way to
 * the carriageway beside it (roadLayout.ts makeRoom). So the street net takes
 * the decks in as roads of their own and says how wide each is to be at its
 * two ends; here the baked vertices are moved to suit, the parapets standing
 * beside the road and not on it. Nothing is re-baked: the deck's shape is
 * known from how tools/bake/bridgeMesh.ts emits it, a four-vertex quad a face,
 * per stretch the top first (left, right, right, left, or the other way round
 * where the tile's axes turn it), then its sides and
 * parapets, and after the last stretch the end faces, piers and abutments.
 */

import { BridgeRole, PBR_ROAD_END_FLOATS, PbrTile, pbrRole } from './pbr';

type Vec = readonly [number, number, number];

/** What of a bridge sidecar the decks are read from. */
export type DeckTile = Pick<PbrTile, 'quantScale' | 'positions' | 'normals' | 'roadEnds'>;

/** Width of a parapet, and how far out the abutment's faces stand (tools/bake/bridgeMesh.ts). */
const PARAPET_WIDTH_M = 0.4;
const ABUTMENT_HALF_DEPTH_M = 1.5;
/** A parapet's top stands at least this far over the deck, metres. */
const PARAPET_LEAST_M = 0.6;
/** How far a quantised corner may be from where it is looked for, metres. */
const NEAR_M = 0.35;

interface DeckStation {
    centre: Vec;
    /** Unit, towards the left edge; along the end's line where the end is skewed. */
    left: Vec;
    /** From the centre to either edge along `left`, metres. */
    reach: number;
    /** Distance along the deck, metres. */
    s: number;
}

export interface Deck {
    stations: DeckStation[];
    /** Half the deck's baked width square across it, metres. */
    half: number;
    length: number;
    /** The tier of the line it carries (railBed.ts BED_TIERS). */
    tier: number;
    /** First vertex of each stretch's top, then the end of what belongs to the deck. */
    blocks: number[];
    /** Whether the left and right side are joined to a bridge beside it, and so stay where they are. */
    joined: [boolean, boolean];
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec, b: Vec, k: number): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const size = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
const apart = (a: Vec, b: Vec): number => size(sub(a, b));
const middle = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

function reader(tile: DeckTile): (v: number) => Vec {
    const { positions: P, quantScale: q } = tile;
    return v => [P[v * 3] * q, P[v * 3 + 1] * q, P[v * 3 + 2] * q];
}

/** The tile's road decks. None in a sidecar older than version 5, which does not say where they end. */
export function readDecks(tile: DeckTile, up: Vec): Deck[] {
    const ends = tile.roadEnds;
    if (!ends) {
        return [];
    }
    const at = reader(tile);
    const quads = Math.floor(tile.positions.length / 12);
    const roleOf = (quad: number) => pbrRole(tile.normals[quad * 16 + 3]);
    const endPoint = (i: number): Vec => [ends[i * PBR_ROAD_END_FLOATS], ends[i * PBR_ROAD_END_FLOATS + 1], ends[i * PBR_ROAD_END_FLOATS + 2]];
    const spans = Math.floor(ends.length / PBR_ROAD_END_FLOATS / 2);
    const taken = new Set<number>();
    const out: Deck[] = [];
    for (let quad = 0; quad < quads; quad++) {
        if (roleOf(quad) !== BridgeRole.Deck) {
            continue;
        }
        let span = -1, turned = false;
        for (let i = 0; i < spans && span < 0; i++) {
            for (const other of [false, true]) {
                if (!taken.has(i) && apart(middle(at(quad * 4), at(quad * 4 + (other ? 3 : 1))), endPoint(i * 2)) < NEAR_M) {
                    span = i;
                    turned = other;
                }
            }
        }
        if (span < 0) {
            continue;   // the slab between two bridges side by side
        }
        const chain = readChain(quad, turned, endPoint(span * 2 + 1), quads, roleOf, at);
        if (!chain) {
            continue;
        }
        taken.add(span);
        const deck = deckOf(chain, ends[span * 2 * PBR_ROAD_END_FLOATS + 3], at, up);
        if (deck) {
            out.push(deck);
        }
        quad = chain.tops[chain.tops.length - 1];
    }
    return out;
}

interface Chain {
    edges: Array<[Vec, Vec]>;
    tops: number[];
    /** One past its last quad. */
    end: number;
}

/** The deck starting with quad `first`, followed stretch by stretch to `last`. `turned`: its corners run left, left, right, right. */
function readChain(
    first: number, turned: boolean, last: Vec, quads: number, roleOf: (quad: number) => BridgeRole, at: (v: number) => Vec,
): Chain | undefined {
    const near = turned ? 3 : 1, far = turned ? 1 : 3;
    const chain: Chain = { edges: [[at(first * 4), at(first * 4 + near)]], tops: [], end: quads };
    let done = false;
    for (let quad = first; quad < quads; quad++) {
        if (roleOf(quad) === BridgeRole.Concrete) {
            continue;
        }
        const [l, r] = chain.edges[chain.edges.length - 1];
        if (done || roleOf(quad) !== BridgeRole.Deck
            || apart(at(quad * 4), l) > NEAR_M || apart(at(quad * 4 + near), r) > NEAR_M) {
            chain.end = quad;
            break;
        }
        const edge: [Vec, Vec] = [at(quad * 4 + far), at(quad * 4 + 2)];
        chain.edges.push(edge);
        chain.tops.push(quad);
        done = apart(middle(...edge), last) < NEAR_M;
    }
    return done ? chain : undefined;
}

function deckOf(chain: Chain, tier: number, at: (v: number) => Vec, up: Vec): Deck | undefined {
    const stations: DeckStation[] = [];
    let s = 0;
    for (const [l, r] of chain.edges) {
        const centre = middle(l, r), across = sub(l, r), width = size(across);
        if (width < 1) {
            return undefined;
        }
        const last = stations[stations.length - 1];
        if (last) {
            const step = sub(centre, last.centre);
            s += size(add(step, up, -dot(step, up)));
        }
        stations.push({ centre, left: [across[0] / width, across[1] / width, across[2] / width], reach: width / 2, s });
    }
    if (s < 1) {
        return undefined;
    }
    const along = directionAt(stations, 0, up);
    const { left, reach } = stations[0];
    const skew = dot(left, along);
    const deck: Deck = {
        stations, tier, length: s, half: reach * Math.sqrt(Math.max(0, 1 - skew * skew)),
        blocks: [...chain.tops, chain.end].map(quad => quad * 4), joined: [false, false],
    };
    chain.tops.forEach((_, k) => {
        const walled = [false, false];
        for (let v = deck.blocks[k]; v < deck.blocks[k + 1]; v += 4) {
            // A parapet's top: all four corners over the deck, two at each station.
            const corners = [0, 1, 2, 3].map(i => cornerAt(at(v + i), deck, [k, k + 1], up));
            if (corners.every(c => c !== undefined && c.over > PARAPET_LEAST_M)
                && corners.some(c => c!.station === k) && corners.some(c => c!.station === k + 1)) {
                walled[corners[0]!.off > 0 ? 0 : 1] = true;
            }
        }
        for (const side of [0, 1] as const) {
            deck.joined[side] ||= !walled[side];
        }
    });
    return deck;
}

/** Unit, level: the way the deck runs at station `i`. */
function directionAt(stations: readonly DeckStation[], i: number, up: Vec): Vec {
    const d = sub(stations[Math.min(stations.length - 1, i + 1)].centre, stations[Math.max(0, i - 1)].centre);
    const level = add(d, up, -dot(d, up));
    const l = size(level) || 1;
    return [level[0] / l, level[1] / l, level[2] / l];
}

/** Which of `candidates` a point stands on the cross-section of: how far off its centre and over its top. */
function cornerAt(p: Vec, deck: Deck, candidates: readonly number[], up: Vec): { station: number; off: number; over: number } | undefined {
    let best: { station: number; off: number; over: number } | undefined, bestD = NEAR_M;
    for (const station of candidates) {
        const { centre, left } = deck.stations[station];
        const d = sub(p, centre);
        const over = dot(d, up), off = dot(d, left);
        const rest = size(add(add(d, up, -over), left, -off));
        if (rest < bestD) {
            best = { station, off, over };
            bestD = rest;
        }
    }
    return best;
}

/**
 * The sidecar's positions with each deck as wide between its parapets as the
 * road on it: `halves[i]` is half that width at the ends of `decks[i]`, metres,
 * even in between.
 */
export function widenDecks(
    tile: DeckTile, decks: readonly Deck[], halves: ReadonlyArray<readonly [number, number]>, up: Vec,
): Int16Array {
    const out = tile.positions.slice();
    const at = reader(tile);
    decks.forEach((deck, d) => {
        const { stations, blocks, joined } = deck;
        const last = stations.length - 1;
        const [h0, h1] = halves[d];
        const grow = stations.map(st => h0 + ((h1 - h0) * st.s) / deck.length + PARAPET_WIDTH_M - deck.half);
        const move = (v: number, station: number, off: number) => {
            if (joined[off > 0 ? 0 : 1]) {
                return;
            }
            const { left, reach } = stations[station];
            const by = (grow[station] * reach * Math.sign(off)) / deck.half;
            for (let k = 0; k < 3; k++) {
                const x = Math.round(out[v * 3 + k] + (left[k] * by) / tile.quantScale);
                out[v * 3 + k] = Math.max(-32768, Math.min(32767, x));
            }
        };
        for (let k = 0; k + 1 < blocks.length; k++) {
            const ending = k + 2 === blocks.length;
            for (let v = blocks[k]; v < blocks[k + 1]; v++) {
                const p = at(v);
                const corner = cornerAt(p, deck, ending ? [k, k + 1, 0] : [k, k + 1], up);
                if (corner) {
                    // A pier under a station stands well inside the edges.
                    if (Math.abs(corner.off) > 0.6 * stations[corner.station].reach) {
                        move(v, corner.station, corner.off);
                    }
                } else if (ending) {
                    moveAbutment(p, v);
                }
            }
        }
        function moveAbutment(p: Vec, v: number): void {
            for (const end of [0, last]) {
                const along = directionAt(stations, end, up);
                for (const sign of [1, -1]) {
                    const corner = cornerAt(add(p, along, sign * ABUTMENT_HALF_DEPTH_M), deck, [end], up);
                    if (corner && Math.abs(Math.abs(corner.off) - stations[end].reach) < NEAR_M) {
                        move(v, end, corner.off);
                        return;
                    }
                }
            }
        }
    });
    return out;
}
