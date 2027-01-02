/**
 * A leaf's streets laid out as one connected net, with what the road shader
 * needs to paint them.
 *
 * The bake drapes every OSM way as a strip of its own, square at both ends,
 * so where ways meet the strips only lie on top of each other: a side street
 * ends in the middle of the main road, a way of another width butts against
 * the last one in a step, and an end moved by the bake's simplification stops
 * short of the road it joins. One grey hides most of that; painted lines, which
 * would run on across every junction, hide none of it. Here, from the decoded
 * sidecar and with no re-bake:
 *
 *  - ends and crossings are gathered into nodes, and an end that stops short
 *    is carried to the road it joins;
 *  - at a node the road that runs on (Node.through) stays whole, and every
 *    other arm is cut back to the junction's own surface: a fan with rounded
 *    corners between the arms' cut edges, sharing their vertices, so there is
 *    neither gap nor overlap;
 *  - where the road changes width, the narrower side widens towards the node
 *    over TAPER_PER_M metres a metre;
 *  - a road bridge's deck is a road of the net as well (bridgeDecks.ts): it
 *    takes the width of the roads it joins, and their paint runs on over it;
 *  - every vertex says how many lanes its road has and which edge lines a
 *    junction interrupts (ROAD_PAINT_*). The junction surfaces carry no paint.
 *
 * Only the finest level is drawn this way. Farther off the baked strips are
 * drawn as they were (roadLod.ts), where a junction is a pixel or two.
 *
 * The work is done in plan: u and v square to the tile's vertical, u x v = up,
 * so a strip's positive side (up x tangent, drapeRoads.ts) is on the left of
 * its direction. Height rides along.
 */

import {
    ALONG_STEP_M, ALONG_WRAP_M, PtrTile, ROAD_CLASS_MASK, ROAD_MAJOR_MAX_CLASS, ROAD_SIDE_BIT,
    RoadClass, isRailClass,
} from './ptr';
import { RoadLand, RoadLandTile } from './roadLand';
import { Place, TileSides } from './roadBorder';
import { Deck, DeckTile, readDecks, widenDecks } from './bridgeDecks';

/** Paint byte: no edge line on the positive side, the side without ROAD_SIDE_BIT. */
export const ROAD_PAINT_OPEN_POS = 1;
/** Paint byte: no edge line on the negative side. */
export const ROAD_PAINT_OPEN_NEG = 2;
/** Paint byte: the lane count from this bit up; 0 is bare asphalt. */
export const ROAD_PAINT_LANES_SHIFT = 2;
const MAX_LANES = 8;

const LANE_WIDTH_M = 3.5;
/** Lanes a narrowed road has no room for at this width are not painted, metres. */
const LEAST_LANE_WIDTH_M = 2.5;
/** A road narrower than this gets no paint, metres. */
const MIN_PAINTED_WIDTH_M = 3;
/** A deck narrower than this either side carries a path, and one up to the second where only paths lead to it, metres. */
const PATH_DECK_HALF_M = 2;
const PATH_DECK_MAX_HALF_M = 6.5;
/** The narrowest road with a line down its middle, metres. */
const MIN_TWO_LANE_WIDTH_M = 4.8;
/** A closed way no longer than this is a roundabout: one way round, no middle line, metres. */
const ROUNDABOUT_MAX_M = 260;

/** An end this close to another road's centreline joins it, metres. */
const JOIN_M = 3;
/** So does one that runs at another road and stops this near its asphalt, metres, */
const JOIN_SHORT_M = 2;
/** as long as it does not run along with it: a carriageway ending beside its twin, at a bridge. */
const JOIN_ACROSS_COS = 0.85;
/** Junction points this close together are one node, metres. */
const NODE_M = 2.5;
/** Roads further apart in height than this do not meet, metres. */
const JOIN_MAX_DH_M = 1.5;
/** An end right on another road may stand off it by this much: a step in the land under one of them. */
const JOIN_ON_MAX_DH_M = 3;
/** Two arms at least this straight, as a cosine, can be one road running through. */
const THROUGH_COS = -0.7;
/** A greater road this much narrower than one it meets is a ramp off it, and does not stop it running through. */
const RAMP_SHARE = 0.6;
/** The farthest a road is cut back from a node, metres. */
const MAX_TRIM_M = 45;
/** Radius of a junction's rounded corners by RoadClass of the lesser road, metres. */
const CORNER_RADIUS_M: readonly number[] = [12, 12, 10, 9, 8, 6, 5];
/** The longest run a rounded corner takes of either edge, metres. */
const MAX_CORNER_RUN_M = 14;
const CORNER_STEPS = 4;
/** Length of a change of width, metres a metre of half-width, and its bounds. */
const TAPER_PER_M = 14;
const TAPER_MIN_M = 8;
const TAPER_MAX_M = 60;
const TAPER_STEPS = 3;
/** The most a road's half-width changes over a metre where there is no room for a full taper. */
const MAX_TAPER_SLOPE = 0.2;
/** How far from where one road leaves another the two still count as splitting, metres. */
const MERGE_M = 150;
/** How many roads in a row a narrowing is carried on through. */
const LIMIT_PASSES = 4;
/** A stretch between two junctions shorter than this is part of them: no paint, metres. */
const MIN_PAINTED_RUN_M = 9;
/** How often a road is measured against the ones running along with it, metres. */
const LIMIT_STEP_M = 20;
/** Two roads run along with each other when at least this parallel, as a cosine. */
const BESIDE_COS = 0.94;
/** The narrowest a road is drawn for the sake of one beside it, as a share of its width. */
const MIN_BESIDE_SHARE = 0.55;
/** A road's end this close to the tile's border is where the border cut it, metres. */
const BORDER_M = 1;
/** Two cut ends whose lines are this far apart, metres, are one road mapped twice; from the second on they are two. */
const ONE_ROAD_M: readonly [number, number] = [0.75, 1.75];
/** How far a strip's edge is carried on to a border it meets at a slant, metres a metre of width, at most. */
const MAX_SKEW = 1.5;
/** An end cut by the border is not joined to another road this near that road's own cut end, metres. */
const BORDER_JOIN_M = 5;
/** The most a bend's outside corner is drawn out to keep the road's width. */
const MAX_MITER = 1.5;
const CELL_M = 48;
/** How far a road's edges are kept over the land, metres, and the most one is lifted for it. */
const LAND_CLEAR_M = 0.3;
const MAX_EDGE_LIFT_M = 2;
/** How often along a road its edges are looked at, metres, and how far under one may be. */
const LAND_STEP_M = 4;
const LAND_SLACK_M = 0.1;

/** How far a deck's road floats over its top, metres: as the track does on a rail deck (TRACK_LIFT_M). */
const DECK_LIFT_M = 0.2;
/** A road's end this far off a deck's, along it, is brought to it: short of it, or on under it, metres. */
const DECK_GAP_M = 15;
const DECK_UNDER_M = 15;
/** ... if it is no further than this beside the deck's own line, metres, and a share of the gap more: the road may bend. */
const DECK_BESIDE_M = 1.5;
const DECK_BESIDE_SHARE = 0.15;
/** A road floats higher over the land than over a deck; it comes down to it within this, metres. */
const DECK_RAMP_M = 12;
/** The least and most a deck is drawn for the sake of the road, as shares of its baked width. */
const DECK_LEAST_SHARE = 0.55;
const DECK_MOST_SHARE = 1.6;
/** How far a junction at a deck's end reaches onto the deck, metres. */
const DECK_TRIM_M = 3;
/** The class of a deck no road says it of, by its tier (railBed.ts BED_TIERS). */
const TIER_CLASS: readonly number[] = [RoadClass.Residential, RoadClass.Motorway, RoadClass.Primary, RoadClass.Tertiary];

interface Point {
    u: number;
    v: number;
    h: number;
}

interface Stroke {
    pts: Point[];
    /** Distance along to each point, metres. */
    s: number[];
    length: number;
    half: number;
    cls: number;
    closed: boolean;
    lanes: number;
    /** Stretches not drawn: under a junction's surface. */
    cuts: Array<[number, number]>;
    /** Stretches with an edge line open (ROAD_PAINT_OPEN_*). */
    open: Array<[number, number, number]>;
    /** Widths other than its own: `half` at `at`, its own again `run` metres on (signed). */
    tapers: Array<{ at: number; run: number; half: number }>;
    /** Direction across at an end that meets another strip square on: the shared bisector. */
    startCross?: Cross;
    endCross?: Cross;
    /** Where nodes lie along it. */
    nodes: number[];
    /** The most its half-width may be at evenly spaced places, beside a road running along with it. */
    limits?: Float64Array;
    /** Roads that leave it, and ones it leaves itself, with where on it: it keeps its width, or makes all the room. */
    keepsTo: Array<{ stroke: Stroke; at: number }>;
    givesWay: Array<{ stroke: Stroke; at: number }>;
    /** On a bridge: half its road's width at the deck's two ends, metres, even in between. */
    deck?: [number, number];
    /** Half its width at its start and end where the tile's border cuts it there: the next tile has the same. */
    border: [number | undefined, number | undefined];
    /** At such an end, how far on along the road the border runs for a metre to its left. */
    skew: [number, number];
}

/** A strip's offset direction and how far out it goes for its half-width (a mitre). */
interface Cross {
    u: number;
    v: number;
    out: number;
}

interface Arm {
    stroke: Stroke;
    at: number;
    /** +1 leaves the node up the stroke, -1 down it. */
    sign: 1 | -1;
    /** Metres to the next node, or the stroke's end. */
    reach: number;
    du: number;
    dv: number;
    angle: number;
    trim: number;
    /** How far the corners on its left and right need of it, metres. */
    left: number;
    right: number;
}

interface Node extends Point {
    on: Array<{ stroke: Stroke; at: number }>;
}

export interface LaidRoads {
    /** The tile with the laid vertices after its own; `indices` still the baked strips'. */
    tile: PtrTile;
    /** Paint byte per vertex, zero on the baked ones. */
    paint: Uint8Array;
    /** Triangles to draw at full detail, least road first so that the greater lies on top. */
    major: Uint32Array;
    minor: Uint32Array;
    /** The bridge sidecar's vertices with its road decks as wide as their roads (widenDecks). */
    deckPositions?: Int16Array;
}

/** Lanes painted on a road of class `cls`, `widthM` wide; 0 for no paint at all. */
export function lanesOf(cls: number, widthM: number): number {
    if (widthM < MIN_PAINTED_WIDTH_M || cls >= RoadClass.Service) {
        return 0;
    }
    if (widthM < MIN_TWO_LANE_WIDTH_M) {
        return 1;
    }
    if (cls >= RoadClass.Tertiary) {
        return cls >= RoadClass.Unclassified ? 2 : Math.min(4, Math.max(2, Math.floor(widthM / LANE_WIDTH_M + 0.1)));
    }
    // The bake's widths for roads with no lanes tagged (FALLBACK_WIDTH_M).
    if ((cls === RoadClass.Primary && Math.abs(widthM - 12) < 0.05) || (cls === RoadClass.Secondary && Math.abs(widthM - 9) < 0.05)) {
        return 2;
    }
    return Math.min(MAX_LANES, Math.max(2, Math.floor(widthM / LANE_WIDTH_M + 0.1)));
}

/** What else of the tile the roads are fitted to, where there is any. */
export interface LaySurroundings {
    /** Its bridge sidecar: the road decks are part of the net. */
    bridges?: DeckTile;
    /** Its land: no edge of a road is drawn under it. */
    land?: RoadLandTile;
    /** Its borders: a road is as wide there as the next tile has it. */
    sides?: TileSides;
    /** The tiles its decks reach into, and where their middles are from its own. */
    beyond?: ReadonlyArray<{ tile: PtrTile; offset: Place }>;
}

/**
 * `tile`'s roads laid out as above, or undefined when it has none. `up` is the local vertical in the
 * tile's axes, unit length.
 */
export function layRoads(tile: PtrTile, up: readonly [number, number, number], { bridges, land, sides, beyond }: LaySurroundings = {}): LaidRoads | undefined {
    const plan = planOf(up);
    const all = readStrokes(tile, plan);
    if (all.length === 0) {
        return undefined;
    }
    const strokes = all.filter(s => s.cls !== RoadClass.Path);
    // The paths lie under the roads as they are: what meets a road ends or crosses below it.
    const paths = all.filter(s => s.cls === RoadClass.Path);
    if (sides) {
        holdBorders(strokes, sides, plan);
    }
    const decks = bridges ? readDecks(bridges, up) : [];
    const deckStrokes = decks.map(deck => deckStroke(deck, plan));
    const footbridges = deckStrokes.filter(deck => isFootbridge(deck, strokes, paths));
    for (const deck of footbridges) {
        deck.cls = RoadClass.Path;
        deck.lanes = 0;
    }
    paths.push(...meetDecks(footbridges, paths), ...footbridges);
    const onDecks = deckStrokes.filter(deck => !footbridges.includes(deck));
    const links = meetDecks(onDecks, strokes);
    strokes.push(...links, ...onDecks);
    closeGaps(strokes);
    const grid = new SegmentGrid(strokes);
    const unknown = classDecks(onDecks, grid);
    const landings = beyond ? landDecks(onDecks, unknown, beyond, plan) : [];
    const nodes = findNodes(strokes, grid);
    const junctions = nodes.map(junctionAt);
    markMerges(junctions);
    for (const stroke of strokes) {
        makeRoom(stroke, grid);
    }
    evenLimits(strokes, junctions);
    for (const deck of onDecks) {
        // Beside another bridge it gives way as a road does, but evenly from end to end.
        deck.deck = [halfAt(deck, 0), halfAt(deck, deck.length)];
        deck.limits = undefined;
    }
    junctions.forEach(joinNode);
    fitDecks(junctions, landings);
    const mesh = new Mesh(land && new RoadLand(land, plan.e1, plan.e2, plan.up));
    for (const junction of junctions) {
        layNode(junction, mesh);
    }
    // Of two roads of one class the one that gives way lies under the other.
    for (const path of paths) {
        emitStroke(path, mesh);
    }
    for (const stroke of [...strokes].sort((a, b) => b.givesWay.length - a.givesWay.length)) {
        emitStroke(stroke, mesh);
    }
    const laid = mesh.finish(tile, plan);
    if (bridges && decks.length > 0) {
        laid.deckPositions = widenDecks(bridges, decks, deckStrokes.map(deck => deck.deck!), up);
    }
    return laid;
}

// --- bridges ---------------------------------------------------------------

function deckStroke(deck: Deck, { e1, e2, up }: Plan): Stroke {
    const pts = deck.stations.map(({ centre: [x, y, z] }) => ({
        u: x * e1[0] + y * e1[1] + z * e1[2],
        v: x * e2[0] + y * e2[1] + z * e2[2],
        h: x * up[0] + y * up[1] + z * up[2] + DECK_LIFT_M,
    }));
    const stroke = makeStroke(pts, deck.half, TIER_CLASS[deck.tier] ?? RoadClass.Tertiary)!;
    stroke.closed = false;
    stroke.deck = [deck.half, deck.half];
    return stroke;
}

/** Whether a deck is a path's: no road's is so narrow, and one a little wider has only paths at its ends. */
function isFootbridge(deck: Stroke, roads: readonly Stroke[], paths: readonly Stroke[]): boolean {
    const at = (list: readonly Stroke[]) => [false, true].some(atEnd => roadAtDeck(deck, atEnd, list) !== undefined);
    return deck.half < PATH_DECK_HALF_M || (deck.half < PATH_DECK_MAX_HALF_M && at(paths) && !at(roads));
}

/**
 * Bring the road that runs onto a deck to the deck's very end. The bake may
 * have run the deck on over the road (an abutment clear of the road beside
 * it), or have left the road short of it. A road that is at another deck's
 * end already stays there: the pieces answered link it to this one as well.
 */
function meetDecks(decks: readonly Stroke[], strokes: readonly Stroke[]): Stroke[] {
    const links: Stroke[] = [];
    const deckEnds = decks.flatMap(deck => [deck.pts[0], deck.pts[deck.pts.length - 1]]);
    const isMet = (p: Point) => deckEnds.some(e => distance(e, p) < 1 && Math.abs(e.h - p.h) < JOIN_ON_MAX_DH_M);
    // As the roads were, before any of them is moved.
    const met = new Map(strokes.map(s => [s, [isMet(s.pts[0]), isMet(s.pts[s.pts.length - 1])]]));
    for (const deck of decks) {
        for (const atDeckEnd of [false, true]) {
            const link = meetDeckEnd(deck, atDeckEnd, strokes, met);
            if (link) {
                links.push(link);
            }
        }
    }
    return links;
}

/** A deck's end and the direction off it. */
function deckEnd(deck: Stroke, atDeckEnd: boolean): { end: Point; ou: number; ov: number } {
    const n = deck.pts.length;
    const end = deck.pts[atDeckEnd ? n - 1 : 0], inner = deck.pts[atDeckEnd ? n - 2 : 1];
    const l = distance(end, inner);
    return { end, ou: (end.u - inner.u) / l, ov: (end.v - inner.v) / l };
}

/** The road that runs onto a deck's end, and how far off the deck it stops. `inPlan`: whatever their heights. */
function roadAtDeck(
    deck: Stroke, atDeckEnd: boolean, strokes: readonly Stroke[], inPlan = false,
): { stroke: Stroke; atEnd: boolean; along: number } | undefined {
    const { end, ou, ov } = deckEnd(deck, atDeckEnd);
    let best: { stroke: Stroke; atEnd: boolean; along: number } | undefined;
    for (const stroke of strokes) {
        for (const atEnd of [false, true]) {
            const m = stroke.pts.length;
            const p = stroke.pts[atEnd ? m - 1 : 0], q = stroke.pts[atEnd ? m - 2 : 1];
            const along = (p.u - end.u) * ou + (p.v - end.v) * ov;
            const beside = Math.abs((p.u - end.u) * ov - (p.v - end.v) * ou);
            if (stroke.closed || along > DECK_GAP_M || along < -DECK_UNDER_M || beside > DECK_BESIDE_M + DECK_BESIDE_SHARE * Math.max(0, along)
                || (!inPlan && Math.abs(p.h - end.h) > JOIN_ON_MAX_DH_M)) {
                continue;
            }
            // It has to come in along the deck, not cross in front of it.
            const cos = ((q.u - p.u) * ou + (q.v - p.v) * ov) / distance(p, q);
            if (cos > JOIN_ACROSS_COS && (!best || Math.abs(along) < Math.abs(best.along))) {
                best = { stroke, atEnd, along };
            }
        }
    }
    return best;
}

function meetDeckEnd(
    deck: Stroke, atDeckEnd: boolean, strokes: readonly Stroke[], met: ReadonlyMap<Stroke, readonly boolean[]>,
): Stroke | undefined {
    const best = roadAtDeck(deck, atDeckEnd, strokes);
    if (!best || Math.abs(best.along) < 0.3) {
        return undefined;
    }
    const { end, ou, ov } = deckEnd(deck, atDeckEnd);
    const { stroke, atEnd, along } = best;
    if (met.get(stroke)![atEnd ? 1 : 0]) {
        const from = stroke.pts[atEnd ? stroke.pts.length - 1 : 0];
        return along > 0 ? makeStroke([{ ...from }, { ...end }], stroke.half, stroke.cls) : undefined;
    }
    const pts = atEnd ? stroke.pts : [...stroke.pts].reverse();
    // What of it lies on the deck goes; the rest runs on to the deck's end.
    const kept = along > 0 ? pts : pts.filter(p => (p.u - end.u) * ou + (p.v - end.v) * ov > 0.3);
    if (kept.length === 0) {
        return undefined;
    }
    const joined = [...kept, { ...end, h: Math.max(end.h, pts[pts.length - 1].h) }];
    if (!atEnd) {
        joined.reverse();
    }
    const next = makeStroke(joined, stroke.half, stroke.cls);
    if (next) {
        Object.assign(stroke, { pts: next.pts, s: next.s, length: next.length });
        stroke.border[atEnd ? 1 : 0] = undefined;   // it ends at the deck now
    }
    return undefined;
}

/** A deck's end in another tile, and the road that meets it there. */
interface Landing {
    deck: Stroke;
    end: 0 | 1;
    road: Stroke;
}

/** The roads the tile's decks come down to over its border, which those tiles lay out themselves. */
function landDecks(
    decks: readonly Stroke[], unknown: readonly Stroke[], beyond: NonNullable<LaySurroundings['beyond']>, plan: Plan,
): Landing[] {
    const roads = beyond.flatMap(({ tile, offset }) => readStrokes(tile, plan, offset)).filter(s => s.cls !== RoadClass.Path);
    const out: Landing[] = [];
    for (const deck of decks) {
        for (const end of [0, 1] as const) {
            const road = roadAtDeck(deck, end === 1, roads, true)?.stroke;
            if (road) {
                out.push({ deck, end, road });
                if (unknown.includes(deck)) {
                    deck.cls = road.cls;
                }
            }
        }
    }
    return out;
}

/** A deck's class is that of the road it joins; the sidecar only knows its tier. Answers with those that join none. */
function classDecks(decks: readonly Stroke[], grid: SegmentGrid): Stroke[] {
    let open = [...decks];
    // Deck after deck, a long bridge's middle hears of it from its ends.
    for (let pass = 0; pass < 4 && open.length > 0; pass++) {
        const still: Stroke[] = [];
        for (const deck of open) {
            const roads = [false, true].map(atEnd => joinOf(deck, atEnd, grid)?.stroke)
                .filter((s): s is Stroke => s !== undefined && !open.includes(s));
            if (roads.length === 0) {
                still.push(deck);
                continue;
            }
            const like = roads.reduce((a, b) => Math.abs(a.half - deck.half) <= Math.abs(b.half - deck.half) ? a : b);
            deck.cls = like.cls;
            deck.lanes = lanesOf(deck.cls, deck.half * 2);
        }
        open = still;
    }
    return open;
}

/** Each deck as wide at its ends as the road running onto it there. */
function fitDecks(junctions: readonly Junction[], landings: readonly Landing[]): void {
    const lanes = new Map<Stroke, number[]>();
    const fit = (deck: Stroke, road: number) => Math.min(deck.half * DECK_MOST_SHARE, Math.max(deck.half * DECK_LEAST_SHARE, road));
    for (const { deck, end, road } of landings) {
        deck.deck![end] = fit(deck, road.half);
        lanes.set(deck, [...(lanes.get(deck) ?? []), road.lanes]);
    }
    for (const { through } of junctions) {
        if (!through) {
            continue;
        }
        const [a, b] = through;
        for (const [arm, other] of [[a, b], [b, a]] as const) {
            const { stroke, at } = arm;
            const end = at < NODE_M ? 0 : at > stroke.length - NODE_M ? 1 : undefined;
            if (!stroke.deck || end === undefined || other.stroke === stroke) {
                continue;
            }
            if (other.stroke.deck) {
                // Two spans in a row, each its own width: they meet at the wider.
                const wide = Math.max(stroke.half, other.stroke.half);
                stroke.deck[end] = Math.min(wide, stroke.half * DECK_MOST_SHARE);
                continue;
            }
            const road = halfAt(other.stroke, other.at);
            const half = fit(stroke, road);
            stroke.deck[end] = half;
            if (Math.abs(half - road) > 0.05) {
                taper(other, half);
            }
            lanes.set(stroke, [...(lanes.get(stroke) ?? []), other.stroke.lanes]);
        }
    }
    for (const [deck, counts] of lanes) {
        deck.lanes = Math.min(...counts);
    }
}

// --- reading ---------------------------------------------------------------

interface Plan {
    e1: readonly [number, number, number];
    e2: readonly [number, number, number];
    up: readonly [number, number, number];
}

function planOf(up: readonly [number, number, number]): Plan {
    const [x, y, z] = up;
    // Any axis well off the vertical, made square to it.
    const a = Math.abs(x) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = a[0] * x + a[1] * y + a[2] * z;
    const e = [a[0] - d * x, a[1] - d * y, a[2] - d * z];
    const l = Math.hypot(e[0], e[1], e[2]);
    const e1: [number, number, number] = [e[0] / l, e[1] / l, e[2] / l];
    const e2: [number, number, number] = [y * e1[2] - z * e1[1], z * e1[0] - x * e1[2], x * e1[1] - y * e1[0]];
    return { e1, e2, up };
}

/** The road strips as centrelines: runs of quads that share a vertex pair. */
function readStrokes(tile: PtrTile, plan: Plan, [ox, oy, oz]: Place = [0, 0, 0]): Stroke[] {
    const { indices: I, positions: P, directions: D, halfWidths: H, quantScale: q } = tile;
    const next = new Map<number, number>();
    const hasPrev = new Set<number>();
    for (let i = 0; i + 5 < I.length; i += 6) {
        // drapeRoads.ts quad: l0, l0 + 1, l1 + 1, l0, l1 + 1, l1.
        const from = I[i], to = I[i + 5];
        if (I[i + 1] !== from + 1 || I[i + 2] !== to + 1 || isRailClass(D[from * 4 + 3] & ROAD_CLASS_MASK)) {
            continue;
        }
        next.set(from, to);
        hasPrev.add(to);
    }
    const { e1, e2, up } = plan;
    const at = (v: number): Point => {
        const x = P[v * 3] * q + ox, y = P[v * 3 + 1] * q + oy, z = P[v * 3 + 2] * q + oz;
        return {
            u: x * e1[0] + y * e1[1] + z * e1[2],
            v: x * e2[0] + y * e2[1] + z * e2[2],
            h: x * up[0] + y * up[1] + z * up[2],
        };
    };
    const out: Stroke[] = [];
    for (const start of next.keys()) {
        if (hasPrev.has(start)) {
            continue;
        }
        const pts = [at(start)];
        for (let v = next.get(start); v !== undefined; v = next.get(v)) {
            const p = at(v);
            const last = pts[pts.length - 1];
            if (distance(p, last) > 0.2) {
                pts.push(p);
            } else {
                // A step in the land, drawn by two points in one place: the
                // upper one, or the road to the next point runs underground.
                last.h = Math.max(last.h, p.h);
            }
        }
        const stroke = makeStroke(pts, H[start] * 0.1, D[start * 4 + 3] & ROAD_CLASS_MASK);
        if (stroke) {
            out.push(stroke);
        }
    }
    return out;
}

function makeStroke(pts: Point[], half: number, cls: number): Stroke | undefined {
    const s = [0];
    for (let i = 1; i < pts.length; i++) {
        s.push(s[i - 1] + distance(pts[i], pts[i - 1]));
    }
    const length = s[s.length - 1];
    if (length < 0.5) {
        return undefined;
    }
    const closed = length > 10 && distance(pts[0], pts[pts.length - 1]) < 0.5;
    const lanes = lanesOf(cls, half * 2);
    return {
        pts, s, length, half, cls, closed,
        lanes: closed && length <= ROUNDABOUT_MAX_M ? Math.min(lanes, 1) : lanes,
        cuts: [], open: [], tapers: [], nodes: [], keepsTo: [], givesWay: [], border: [undefined, undefined], skew: [0, 0],
    };
}

const distance = (a: Point, b: Point): number => Math.hypot(a.u - b.u, a.v - b.v);

/** The segment (its first point's number) `at` metres along lies in. */
function segmentAt(stroke: Stroke, at: number): number {
    let lo = 0, hi = stroke.s.length - 2;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (stroke.s[mid] <= at) {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    return lo;
}

function pointAt(stroke: Stroke, at: number): Point {
    const i = segmentAt(stroke, at);
    const a = stroke.pts[i], b = stroke.pts[i + 1];
    const t = Math.min(1, Math.max(0, (at - stroke.s[i]) / (stroke.s[i + 1] - stroke.s[i])));
    return { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, h: a.h + (b.h - a.h) * t };
}

/** Across a stroke at `at`: the left normal, drawn out on the bisector at a bend. */
function crossAt(stroke: Stroke, at: number): Cross {
    const { pts, s } = stroke;
    const eps = 1e-3;
    if (at < eps && stroke.startCross) {
        return stroke.startCross;
    }
    if (at > stroke.length - eps && stroke.endCross) {
        return stroke.endCross;
    }
    const i = segmentAt(stroke, at);
    const dir = (k: number) => {
        const a = pts[k], b = pts[k + 1], l = s[k + 1] - s[k];
        return [(b.u - a.u) / l, (b.v - a.v) / l] as const;
    };
    const [u, v] = dir(i);
    const onNext = at > s[i + 1] - eps && i + 2 < pts.length;
    const onThis = at < s[i] + eps && i > 0;
    if (onNext || onThis) {
        const [u2, v2] = dir(onNext ? i + 1 : i - 1);
        return bisector(u, v, u2, v2);
    }
    return { u: -v, v: u, out: 1 };
}

/** Across a bend between two directions of travel. */
function bisector(u1: number, v1: number, u2: number, v2: number): Cross {
    const u = u1 + u2, v = v1 + v2;
    const l = Math.hypot(u, v);
    if (l < 0.2) {
        return { u: -v1, v: u1, out: 1 };
    }
    // Half the sum's length is the cosine of half the turn.
    return { u: -v / l, v: u / l, out: Math.min(MAX_MITER, 2 / l) };
}

// --- borders ---------------------------------------------------------------

/**
 * Settle how wide each road is where the tile's border cuts it, from nothing
 * but the roads cut there: the next tile has the same ones and comes to the
 * same widths. As makeRoom, but both give way in proportion, whatever leads up to it.
 */
function holdBorders(strokes: readonly Stroke[], sides: TileSides, { e1, e2 }: Plan): void {
    const flat = ([x, y, z]: Place) => ({ u: x * e1[0] + y * e1[1] + z * e1[2], v: x * e2[0] + y * e2[1] + z * e2[2] });
    for (const side of sides) {
        const [a, m, b] = side.map(flat);
        const l = Math.hypot(b.u - a.u, b.v - a.v);
        const du = (b.u - a.u) / l, dv = (b.v - a.v) / l;
        const across = (p: { u: number; v: number }) => (p.u - a.u) * dv - (p.v - a.v) * du;
        const bulge = across(m);
        const cut: Array<{ stroke: Stroke; end: 0 | 1; p: Point; du: number; dv: number }> = [];
        for (const stroke of strokes) {
            for (const end of [0, 1] as const) {
                const { end: p, ou, ov } = deckEnd(stroke, end === 1);
                const t = ((p.u - a.u) * du + (p.v - a.v) * dv) / l;
                if (!stroke.closed && t > -0.001 && t < 1.001 && Math.abs(across(p) - 4 * t * (1 - t) * bulge) < BORDER_M) {
                    cut.push({ stroke, end, p, du: ou, dv: ov });
                }
            }
        }
        for (const one of cut) {
            const { half } = one.stroke;
            let held = half;
            for (const other of cut) {
                if (other.stroke === one.stroke || Math.abs(one.du * other.du + one.dv * other.dv) < BESIDE_COS
                    || Math.abs(one.p.h - other.p.h) > JOIN_ON_MAX_DH_M) {
                    continue;
                }
                const d = Math.abs((one.p.u - other.p.u) * other.dv - (one.p.v - other.p.v) * other.du);
                const both = half + other.stroke.half;
                if (d < both) {
                    const room = Math.max(MIN_BESIDE_SHARE * half, (d * half) / both);
                    const two = Math.min(1, Math.max(0, (d - ONE_ROAD_M[0]) / (ONE_ROAD_M[1] - ONE_ROAD_M[0])));
                    held = Math.min(held, half + (room - half) * two);
                }
            }
            one.stroke.border[one.end] = held;
            // Left of the stroke's own direction, which at its start is the other way than out of the tile.
            const way = one.end === 1 ? 1 : -1;
            const tu = one.du * way, tv = one.dv * way;
            const t = ((one.p.u - a.u) * du + (one.p.v - a.v) * dv) / l;
            const slope = (4 * (1 - 2 * t) * bulge) / l;
            const bu = du + slope * dv, bv = dv - slope * du;
            const left = bv * tu - bu * tv;
            const on = bu * tu + bv * tv;
            one.stroke.skew[one.end] = Math.abs(on) < MAX_SKEW * Math.abs(left) ? on / left : Math.sign(on * left) * MAX_SKEW;
        }
    }
}

/** What the border holds an arm's road to right at the node, if it is cut there. */
function heldAt({ stroke, at }: Arm): number | undefined {
    return at === 0 ? stroke.border[0] : at === stroke.length ? stroke.border[1] : undefined;
}

/**
 * Twin carriageways are mapped as two ways, and their widths are often too
 * much for the space between them. Each gives way in proportion.
 */
function makeRoom(stroke: Stroke, grid: SegmentGrid): void {
    const n = Math.max(1, Math.ceil(stroke.length / LIMIT_STEP_M));
    let limits: Float64Array | undefined;
    for (let k = 0; k <= n; k++) {
        const at = (stroke.length * k) / n;
        const splits = (list: Stroke['keepsTo'], other: Stroke) => list.some(m => m.stroke === other && Math.abs(m.at - at) < MERGE_M);
        const p = pointAt(stroke, at);
        const i = segmentAt(stroke, at);
        const l = stroke.s[i + 1] - stroke.s[i];
        const tu = (stroke.pts[i + 1].u - stroke.pts[i].u) / l, tv = (stroke.pts[i + 1].v - stroke.pts[i].v) / l;
        let limit = stroke.half;
        grid.near(p, p, stroke.half + WIDEST_HALF_M, id => {
            const { stroke: other, i: j } = grid.owner[id];
            if (other === stroke) {
                return;
            }
            const a = other.pts[j], b = other.pts[j + 1];
            const m = other.s[j + 1] - other.s[j];
            const du = (b.u - a.u) / m, dv = (b.v - a.v) / m;
            const along = (p.u - a.u) * du + (p.v - a.v) * dv;
            // One over the other they are not beside each other either.
            if (Math.abs(du * tu + dv * tv) < BESIDE_COS || along < 0 || along > m
                || Math.abs(a.h + ((b.h - a.h) * along) / m - p.h) > JOIN_ON_MAX_DH_M) {
                return;
            }
            const d = Math.abs((p.u - a.u) * dv - (p.v - a.v) * du);
            const both = stroke.half + other.half;
            // On one line they are one road mapped twice, or about to merge.
            if (d < both && d > 1 && !splits(stroke.keepsTo, other)) {
                const room = splits(stroke.givesWay, other) ? d - other.half : (d * stroke.half) / both;
                limit = Math.min(limit, Math.max(MIN_BESIDE_SHARE * stroke.half, room));
            }
        });
        if (limit < stroke.half - 0.05) {
            limits ??= new Float64Array(n + 1).fill(stroke.half);
            limits[k] = limit;
        }
    }
    stroke.limits = limits;
}

/** Where a road leaves another that runs on, the one leaving makes the room. */
function markMerges(junctions: readonly Junction[]): void {
    for (const { arms, through } of junctions) {
        if (!through) {
            continue;
        }
        for (const side of arms) {
            for (const main of through) {
                if (!through.includes(side) && side.stroke !== main.stroke) {
                    main.stroke.keepsTo.push({ stroke: side.stroke, at: main.at });
                    side.stroke.givesWay.push({ stroke: main.stroke, at: side.at });
                }
            }
        }
    }
}

/** Narrow gently, not from one measured place to the next, and on past the end of the way into the next one. */
function evenLimits(strokes: readonly Stroke[], junctions: readonly Junction[]): void {
    strokes.forEach(holdLimits);
    const ease = ({ limits, length }: Stroke) => {
        if (!limits) {
            return;
        }
        const rise = length / (limits.length - 1) / TAPER_PER_M;
        for (let k = 1; k < limits.length; k++) {
            limits[k] = Math.min(limits[k], limits[k - 1] + rise);
        }
        for (let k = limits.length - 2; k >= 0; k--) {
            limits[k] = Math.min(limits[k], limits[k + 1] + rise);
        }
    };
    const isEnd = ({ stroke, at }: Arm) => at === 0 || at === stroke.length;
    const joins = junctions.flatMap(({ through }) => through && through[0].stroke !== through[1].stroke && through.every(isEnd) ? [through] : []);
    strokes.forEach(ease);
    for (let pass = 0; pass < LIMIT_PASSES; pass++) {
        for (const [a, b] of joins) {
            for (const [from, to] of [[a, b], [b, a]]) {
                const limit = limitAt(from);
                if (limit < limitAt(to) - 0.05) {
                    const { stroke } = to;
                    stroke.limits ??= noLimits(stroke);
                    stroke.limits[to.at === 0 ? 0 : stroke.limits.length - 1] = limit;
                    ease(stroke);
                }
            }
        }
    }
    strokes.forEach(holdLimits);
}

function noLimits({ length, half }: Stroke): Float64Array {
    return new Float64Array(Math.max(1, Math.ceil(length / LIMIT_STEP_M)) + 1).fill(half);
}

/** Limits that come to just what the border holds a road to, no faster than a road may change its width. */
function holdLimits(stroke: Stroke): void {
    stroke.border.forEach((held, end) => {
        if (held === undefined || (!stroke.limits && held > stroke.half - 0.01)) {
            return;
        }
        const limits = stroke.limits ??= noLimits(stroke);
        const last = limits.length - 1;
        for (let k = 0; k <= last; k++) {
            limits[end === 0 ? k : last - k] = Math.max(limits[end === 0 ? k : last - k], held - (k / last) * stroke.length * MAX_TAPER_SLOPE);
        }
        limits[end === 0 ? 0 : last] = held;
    });
}

/** The most an arm's road may be at its end. */
function limitAt({ stroke, at }: Arm): number {
    return stroke.limits ? stroke.limits[at === 0 ? 0 : stroke.limits.length - 1] : stroke.half;
}

/** The widest half a road is looked for beside another one, metres. */
const WIDEST_HALF_M = 14;

/** A stroke's half-width at `at`, its changes of width worked in. */
function halfAt(stroke: Stroke, at: number): number {
    if (stroke.deck && !stroke.limits) {
        const [a, b] = stroke.deck;
        return a + (b - a) * Math.min(1, Math.max(0, at / stroke.length));
    }
    let half = stroke.half;
    for (const t of stroke.tapers) {
        const x = (at - t.at) / t.run;
        if (x >= -1e-6 && x < 1) {
            const k = 1 - Math.max(0, x);
            half += (t.half - stroke.half) * k * k * (3 - 2 * k);
        }
    }
    if (stroke.limits) {
        const x = Math.min(1, Math.max(0, at / stroke.length)) * (stroke.limits.length - 1);
        const i = Math.min(stroke.limits.length - 2, Math.floor(x));
        const limit = stroke.limits[i] + (stroke.limits[i + 1] - stroke.limits[i]) * (x - i);
        if (limit < stroke.half - 0.01) {
            half = Math.min(half, limit);
        }
    }
    return Math.max(0.5, half);
}

// --- nodes -----------------------------------------------------------------

/** Segments by the cells they touch, for nearest and crossing tests. */
class SegmentGrid {
    private readonly cells = new Map<number, number[]>();
    /** Per segment: its stroke and its first point's number. */
    readonly owner: Array<{ stroke: Stroke; i: number }> = [];

    constructor(strokes: readonly Stroke[]) {
        for (const stroke of strokes) {
            for (let i = 0; i + 1 < stroke.pts.length; i++) {
                const id = this.owner.length;
                this.owner.push({ stroke, i });
                this.each(stroke.pts[i], stroke.pts[i + 1], 0, key => {
                    const list = this.cells.get(key);
                    if (list) {
                        list.push(id);
                    } else {
                        this.cells.set(key, [id]);
                    }
                });
            }
        }
    }

    /** Every segment near the box around a and b, some more than once. */
    near(a: Point, b: Point, margin: number, visit: (id: number) => void): void {
        this.each(a, b, margin, key => this.cells.get(key)?.forEach(visit));
    }

    private each(a: Point, b: Point, margin: number, visit: (key: number) => void): void {
        const u0 = Math.floor((Math.min(a.u, b.u) - margin) / CELL_M), u1 = Math.floor((Math.max(a.u, b.u) + margin) / CELL_M);
        const v0 = Math.floor((Math.min(a.v, b.v) - margin) / CELL_M), v1 = Math.floor((Math.max(a.v, b.v) + margin) / CELL_M);
        for (let v = v0; v <= v1; v++) {
            for (let u = u0; u <= u1; u++) {
                visit((v + 32768) * 65536 + u + 32768);
            }
        }
    }
}

interface Hit {
    stroke: Stroke;
    at: number;
    p: Point;
    d: number;
}

/** The nearest place on another road to one of `stroke`'s ends, if it is near enough to join. */
function joinOf(stroke: Stroke, atEnd: boolean, grid: SegmentGrid): Hit | undefined {
    const end = stroke.pts[atEnd ? stroke.pts.length - 1 : 0];
    const inner = stroke.pts[atEnd ? stroke.pts.length - 2 : 1];
    const last = distance(end, inner);
    let hit: Hit | undefined;
    grid.near(end, end, WIDEST_HALF_M + JOIN_SHORT_M, id => {
        const { stroke: other, i } = grid.owner[id];
        if (other === stroke) {
            return;
        }
        const a = other.pts[i], b = other.pts[i + 1];
        const l = other.s[i + 1] - other.s[i];
        const t = Math.min(1, Math.max(0, ((end.u - a.u) * (b.u - a.u) + (end.v - a.v) * (b.v - a.v)) / (l * l)));
        const p = { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, h: a.h + (b.h - a.h) * t };
        const d = distance(p, end);
        const at = other.s[i] + l * t;
        if (stroke.border[atEnd ? 1 : 0] !== undefined
            && ((other.border[0] !== undefined && at < BORDER_JOIN_M) || (other.border[1] !== undefined && at > other.length - BORDER_JOIN_M))) {
            return;   // side by side over the border, each goes on in the next tile
        }
        if (other.deck && !stroke.deck && at > NODE_M && at < other.length - NODE_M) {
            return;   // a deck is joined at its ends: there is a parapet along it
        }
        if (d >= (hit?.d ?? Infinity) || d > Math.max(JOIN_M, other.half + JOIN_SHORT_M)
            || Math.abs(p.h - end.h) > (d < NODE_M ? JOIN_ON_MAX_DH_M : JOIN_MAX_DH_M)) {
            return;
        }
        const cos = ((end.u - inner.u) * (b.u - a.u) + (end.v - inner.v) * (b.v - a.v)) / (last * l);
        if (d <= JOIN_M || Math.abs(cos) < JOIN_ACROSS_COS) {
            hit = { stroke: other, at, p, d };
        }
    });
    return hit;
}

/** Carry every end that stops short of the road it joins onto that road's centreline. */
function closeGaps(strokes: readonly Stroke[]): void {
    const grid = new SegmentGrid(strokes);
    const moves: Array<() => void> = [];
    for (const stroke of strokes) {
        for (const atEnd of [false, true]) {
            const hit = stroke.closed || stroke.deck ? undefined : joinOf(stroke, atEnd, grid);
            if (hit && hit.d > 0.05) {
                moves.push(() => moveEnd(stroke, atEnd, hit.p, hit.d));
            }
        }
    }
    // Measured first, moved after: the grid holds the roads as they were.
    moves.forEach(move => move());
}

function findNodes(strokes: readonly Stroke[], grid: SegmentGrid): Node[] {
    const nodes: Node[] = [];
    const byCell = new Map<number, Node[]>();
    const cell = (p: Point, du = 0, dv = 0) => (Math.floor(p.v / NODE_M) + dv + 1048576) * 2097152 + Math.floor(p.u / NODE_M) + du + 1048576;
    const nodeAt = (p: Point): Node => {
        let best: Node | undefined, bestD = NODE_M;
        for (let dv = -1; dv <= 1; dv++) {
            for (let du = -1; du <= 1; du++) {
                for (const n of byCell.get(cell(p, du, dv)) ?? []) {
                    const d = distance(n, p);
                    if (d < bestD && Math.abs(n.h - p.h) < JOIN_MAX_DH_M) {
                        best = n;
                        bestD = d;
                    }
                }
            }
        }
        if (!best) {
            best = { ...p, on: [] };
            nodes.push(best);
            const list = byCell.get(cell(p));
            if (list) {
                list.push(best);
            } else {
                byCell.set(cell(p), [best]);
            }
        }
        // Over the higher of the roads' land, not through it.
        best.h = Math.max(best.h, p.h);
        return best;
    };
    const join = (node: Node, stroke: Stroke, at: number) => {
        // Close enough to an end is the end.
        const snapped = at < NODE_M ? 0 : at > stroke.length - NODE_M ? stroke.length : at;
        node.h = Math.max(node.h, pointAt(stroke, snapped).h);
        if (!node.on.some(o => o.stroke === stroke && Math.abs(o.at - snapped) < 2 * NODE_M)) {
            node.on.push({ stroke, at: snapped });
        }
    };

    for (const stroke of strokes) {
        for (const atEnd of [false, true]) {
            const hit = joinOf(stroke, atEnd, grid);
            if (hit) {
                const node = nodeAt(hit.p);
                join(node, hit.stroke, hit.at);
                join(node, stroke, atEnd ? stroke.length : 0);
            }
        }
        // A roundabout's own seam, where some other road joins it there too.
        if (stroke.closed) {
            const node = nodeAt(stroke.pts[0]);
            for (const at of [0, stroke.length]) {
                if (!node.on.some(o => o.stroke === stroke && Math.abs(o.at - at) < NODE_M)) {
                    node.on.push({ stroke, at });
                }
            }
        }
    }

    for (let id = 0; id < grid.owner.length; id++) {
        const { stroke, i } = grid.owner[id];
        const a = stroke.pts[i], b = stroke.pts[i + 1];
        const seen = new Set<number>();
        grid.near(a, b, 0, other => {
            if (other <= id || seen.has(other)) {
                return;
            }
            seen.add(other);
            const { stroke: s2, i: j } = grid.owner[other];
            if ((s2 === stroke && Math.abs(i - j) < 2) || stroke.deck || s2.deck) {
                return;
            }
            const c = s2.pts[j], d = s2.pts[j + 1];
            const ru = b.u - a.u, rv = b.v - a.v, qu = d.u - c.u, qv = d.v - c.v;
            const det = ru * qv - rv * qu;
            if (Math.abs(det) < 1e-6) {
                return;
            }
            const t = ((c.u - a.u) * qv - (c.v - a.v) * qu) / det;
            const w = ((c.u - a.u) * rv - (c.v - a.v) * ru) / det;
            if (t < 0 || t > 1 || w < 0 || w > 1) {
                return;
            }
            const h1 = a.h + (b.h - a.h) * t, h2 = c.h + (d.h - c.h) * w;
            if (Math.abs(h1 - h2) > JOIN_MAX_DH_M) {
                return;
            }
            const node = nodeAt({ u: a.u + ru * t, v: a.v + rv * t, h: Math.max(h1, h2) });
            join(node, stroke, stroke.s[i] + (stroke.s[i + 1] - stroke.s[i]) * t);
            join(node, s2, s2.s[j] + (s2.s[j + 1] - s2.s[j]) * w);
        });
    }

    for (const node of nodes) {
        for (const { stroke, at } of node.on) {
            stroke.nodes.push(at);
        }
    }
    for (const stroke of strokes) {
        stroke.nodes.sort((a, b) => a - b);
    }
    return nodes;
}

/** Move an end onto the road it joins, by `d` metres. */
function moveEnd(stroke: Stroke, atEnd: boolean, p: Point, d: number): void {
    const i = atEnd ? stroke.pts.length - 1 : 0;
    const inner = stroke.pts[atEnd ? i - 1 : 1];
    // A last piece shorter than the move would turn back on itself.
    if (distance(inner, stroke.pts[i]) < d * 1.5 && stroke.pts.length === 2) {
        return;
    }
    if (distance(inner, p) < 0.2) {
        return;
    }
    stroke.pts[i] = { ...p, h: Math.max(p.h, stroke.pts[i].h) };
    for (let k = 1; k < stroke.pts.length; k++) {
        stroke.s[k] = stroke.s[k - 1] + distance(stroke.pts[k], stroke.pts[k - 1]);
    }
    stroke.length = stroke.s[stroke.s.length - 1];
}

// --- junctions -------------------------------------------------------------

function armsOf(node: Node): Arm[] {
    const arms: Arm[] = [];
    for (const { stroke, at } of node.on) {
        for (const sign of [1, -1] as const) {
            const room = sign > 0 ? stroke.length - at : at;
            if (room < 1) {
                continue;
            }
            let reach = room;
            for (const other of stroke.nodes) {
                const d = (other - at) * sign;
                if (d > 1 && d < reach) {
                    reach = d;
                }
            }
            const look = Math.min(reach, Math.max(6, stroke.half * 1.5));
            const p = pointAt(stroke, at + sign * look);
            const l = Math.hypot(p.u - node.u, p.v - node.v);
            if (l < 0.3) {
                continue;
            }
            const du = (p.u - node.u) / l, dv = (p.v - node.v) / l;
            arms.push({ stroke, at, sign, reach, du, dv, angle: Math.atan2(dv, du), trim: 0, left: 0, right: 0 });
        }
    }
    return arms.sort((a, b) => a.angle - b.angle);
}

/** Whether road a outranks b: by class, then by width. */
function outranks(a: Stroke, b: Stroke): boolean {
    return a.cls !== b.cls ? a.cls < b.cls : a.half > b.half + 0.6;
}

/** The two arms that are one road running through, if there is one. */
function throughPair(arms: readonly Arm[]): [Arm, Arm] | undefined {
    if (arms.length === 2) {
        return [arms[0], arms[1]];
    }
    const pairs: Array<{ pair: [Arm, Arm]; least: Stroke; score: number }> = [];
    for (let i = 0; i < arms.length; i++) {
        for (let j = i + 1; j < arms.length; j++) {
            const a = arms[i], b = arms[j];
            const cos = a.du * b.du + a.dv * b.dv;
            // A way mapped through the node bends as it likes (a roundabout).
            const same = a.stroke === b.stroke;
            if (cos > (same ? THROUGH_COS + 0.4 : THROUGH_COS)) {
                continue;
            }
            const least = outranks(a.stroke, b.stroke) ? b.stroke : a.stroke;
            pairs.push({ pair: [a, b], least, score: least.cls * 10 + cos - (same ? 1 : 0) });
        }
    }
    pairs.sort((a, b) => a.score - b.score);
    // Where a ramp leaves, it may be the straighter of the two: the greater road is the one that runs on.
    const best = pairs.find(({ pair, least }) => !arms.some(a => !pair.includes(a)
        && outranks(a.stroke, least) && a.stroke.half > RAMP_SHARE * least.half));
    if (!best) {
        return undefined;
    }
    // Two equal roads crossing: neither runs through.
    const rival = pairs.some(p => p !== best && !p.pair.some(a => best.pair.includes(a)) && !outranks(best.least, p.least));
    return rival ? undefined : best.pair;
}

/** A point on an arm's edge, `at` metres out; side +1 is the left looking out of the node. */
function edgeAt(arm: Arm, at: number, side: 1 | -1): Point {
    const s = arm.at + arm.sign * at;
    const p = pointAt(arm.stroke, s);
    const c = crossAt(arm.stroke, s);
    const w = halfAt(arm.stroke, s) * c.out * side * arm.sign;
    return { u: p.u + c.u * w, v: p.v + c.v * w, h: p.h };
}

interface Junction {
    node: Node;
    arms: Arm[];
    through?: [Arm, Arm];
}

/** A node's arms, and the road that runs through it. */
function junctionAt(node: Node): Junction {
    const arms = armsOf(node);
    return { node, arms, through: arms.length < 2 ? undefined : throughPair(arms) };
}

/** Settle the widths a node's arms agree on there. */
function joinNode({ node, arms, through }: Junction): void {
    if (through) {
        joinThrough(through, node);
    }
    // A side road wider than the road it joins narrows to it.
    const main = through && Math.min(through[0].stroke.half, through[1].stroke.half);
    if (main !== undefined) {
        for (const arm of arms) {
            if (!through!.includes(arm) && !arm.stroke.deck && arm.stroke.half > main + 0.3) {
                taper(arm, main);
            }
        }
    }
}

function layNode({ node, arms, through }: Junction, mesh: Mesh): void {
    if (arms.length < 3) {
        return;
    }
    const n = arms.length;
    const gaps: Array<{ a: Arm; b: Arm; angle: number; bare: boolean }> = [];
    for (let i = 0; i < n; i++) {
        const a = arms[i], b = arms[(i + 1) % n];
        let angle = b.angle - a.angle;
        if (angle <= 0) {
            angle += 2 * Math.PI;
        }
        // Nothing joins on this side of the road running through: its own edge is the edge.
        const bare = through !== undefined && through.includes(a) && through.includes(b);
        gaps.push({ a, b, angle, bare });
        if (bare || angle > BACK_ANGLE) {
            continue;
        }
        const ha = halfAt(a.stroke, a.at), hb = halfAt(b.stroke, b.at);
        const sin = Math.max(0.05, Math.sin(angle)), cos = Math.cos(angle);
        const radius = CORNER_RADIUS_M[Math.min(CORNER_RADIUS_M.length - 1, Math.max(a.stroke.cls, b.stroke.cls))];
        const run = Math.min(MAX_CORNER_RUN_M, radius / Math.tan(angle / 2));
        a.left = Math.max(0, (hb + ha * cos) / sin) + run;
        b.right = Math.max(0, (ha + hb * cos) / sin) + run;
    }
    for (const arm of arms) {
        // Two junctions on one road share what is between them.
        const isLast = Math.abs(arm.at + arm.sign * arm.reach - (arm.sign > 0 ? arm.stroke.length : 0)) < 0.01
            && !arm.stroke.nodes.some(s => Math.abs(s - (arm.at + arm.sign * arm.reach)) < 0.01);
        const room = Math.min(arm.stroke.deck ? DECK_TRIM_M : MAX_TRIM_M, isLast ? arm.reach - 0.3 : arm.reach / 2);
        arm.left = Math.min(arm.left, room);
        arm.right = Math.min(arm.right, room);
        arm.trim = Math.max(0, arm.left, arm.right);
    }

    // The surface: a fan about the node, the arms' cut edges and the rounded
    // corners between them. Under a road running through it is only seen
    // beside it, and is drawn first.
    const cls = Math.min(...arms.map(a => a.stroke.cls));
    const tone = through ? through[0].stroke.cls : cls;
    const surface = mesh.layer(tone, true);
    const centre = mesh.bare(node, tone);
    for (const { a, b, angle, bare } of gaps) {
        const isThrough = through?.includes(a) ?? false;
        if (!isThrough && a.trim > 0) {
            // Across the arm's own cut, on the very vertices its strip ends on.
            const [left, right] = mesh.cut(a, tone);
            surface.push(centre, right, left);
        }
        if (bare) {
            continue;
        }
        const edge: Point[] = [];
        if (angle > BACK_ANGLE) {
            edge.push(edgeAt(a, a.trim, 1), edgeAt(a, 0, 1), edgeAt(b, 0, -1), edgeAt(b, b.trim, -1));
        } else {
            walkEdge(a, a.trim, a.left, 1, edge);
            roundCorner(edgeAt(a, a.left, 1), a, edgeAt(b, b.right, -1), b, edge);
            const back: Point[] = [];
            walkEdge(b, b.trim, b.right, -1, back);
            edge.push(...back.reverse());
        }
        const first = !isThrough && a.trim > 0 ? mesh.cut(a, tone)[0] : undefined;
        const last = !(through?.includes(b) ?? false) && b.trim > 0 ? mesh.cut(b, tone)[1] : undefined;
        let prev = first ?? mesh.bare(edge[0], tone);
        for (let k = 1; k < edge.length; k++) {
            const v = k === edge.length - 1 && last !== undefined ? last : mesh.bare(edge[k], tone);
            surface.push(centre, prev, v);
            prev = v;
        }
        if (isThrough) {
            openEdge(a, a.left, 1);
        }
        if (through?.includes(b)) {
            openEdge(b, b.right, -1);
        }
    }
    for (const arm of arms) {
        if (!through?.includes(arm) && arm.trim > 0) {
            const end = arm.at + arm.sign * arm.trim;
            arm.stroke.cuts.push([Math.min(arm.at, end), Math.max(arm.at, end)]);
        }
    }
}

/** Past this between two arms there is no corner between them, only the back of the junction. */
const BACK_ANGLE = (165 / 180) * Math.PI;

/** An arm's edge from `from` in to `to`, at every bend of its centreline between. */
function walkEdge(arm: Arm, from: number, to: number, side: 1 | -1, out: Point[]): void {
    if (from - to < 0.3) {
        return;   // the corner starts right on the cut
    }
    out.push(edgeAt(arm, from, side));
    const { s } = arm.stroke;
    const inner: number[] = [];
    for (const at of s) {
        const d = (at - arm.at) * arm.sign;
        if (d > to + 0.1 && d < from - 0.1) {
            inner.push(d);
        }
    }
    inner.sort((a, b) => b - a);
    for (const d of inner) {
        out.push(edgeAt(arm, d, side));
    }
}

/** The kerb from p on arm a's left edge round to q on b's right edge, both ends included. */
function roundCorner(p: Point, a: Arm, q: Point, b: Arm, out: Point[]): void {
    const ta = tangentAt(a, a.left), tb = tangentAt(b, b.right);
    // Where the two edges, carried on towards the node, meet.
    const det = ta.u * tb.v - ta.v * tb.u;
    let cu = (p.u + q.u) / 2, cv = (p.v + q.v) / 2;
    if (Math.abs(det) > 0.1) {
        const k = ((q.u - p.u) * tb.v - (q.v - p.v) * tb.u) / det;
        const m = ((q.u - p.u) * ta.v - (q.v - p.v) * ta.u) / det;
        // Inwards along both, or the corner is not between them.
        if (k < 0 && m < 0) {
            cu = p.u + ta.u * k;
            cv = p.v + ta.v * k;
        }
    }
    out.push(p);
    for (let i = 1; i < CORNER_STEPS; i++) {
        const t = i / CORNER_STEPS, r = 1 - t;
        out.push({
            u: r * r * p.u + 2 * r * t * cu + t * t * q.u,
            v: r * r * p.v + 2 * r * t * cv + t * t * q.v,
            h: r * p.h + t * q.h,
        });
    }
    out.push(q);
}

/** An arm's direction out of the node, `at` metres out. */
function tangentAt(arm: Arm, at: number): { u: number; v: number } {
    const s = Math.min(arm.stroke.length, Math.max(0, arm.at + arm.sign * at));
    const i = segmentAt(arm.stroke, s);
    const a = arm.stroke.pts[i], b = arm.stroke.pts[i + 1];
    const l = arm.stroke.s[i + 1] - arm.stroke.s[i];
    return { u: (b.u - a.u) / l * arm.sign, v: (b.v - a.v) / l * arm.sign };
}

/** No edge line on an arm's side (+1 left, looking out) for its first `run` metres. */
function openEdge(arm: Arm, run: number, side: 1 | -1): void {
    const end = arm.at + arm.sign * run;
    arm.stroke.open.push([
        Math.min(arm.at, end), Math.max(arm.at, end),
        side * arm.sign > 0 ? ROAD_PAINT_OPEN_POS : ROAD_PAINT_OPEN_NEG,
    ]);
}

/** Two arms as one road: one width where they meet, and strips ending on one line. */
function joinThrough([a, b]: [Arm, Arm], node: Node): void {
    if (a.stroke === b.stroke && a.at === b.at) {
        return;   // the way runs through the node itself
    }
    // The narrower one widens to the other, as far as that is let and as its length allows;
    // what is left the wider one comes down.
    let wide = Math.max(a.stroke.half, b.stroke.half);
    for (const arm of [a, b]) {
        const limit = arm.stroke.limits ? limitAt(arm) : Infinity;
        if (limit < arm.stroke.half - 0.05) {
            wide = Math.min(wide, limit);
        }
    }
    for (const arm of [a, b]) {
        wide = Math.min(wide, arm.stroke.half + arm.reach * MAX_TAPER_SLOPE);
    }
    wide = heldAt(a) ?? heldAt(b) ?? wide;
    // A deck follows the road, not the road the deck: fitDecks.
    const onDeck = [a, b].find(arm => arm.stroke.deck);
    for (const arm of [a, b]) {
        if (!onDeck && Math.abs(arm.stroke.half - wide) > 0.05) {
            taper(arm, wide);
        }
    }
    const ta = tangentAt(a, 0), tb = tangentAt(b, 0);
    for (const arm of [a, b]) {
        const atEnd = arm.at > arm.stroke.length / 2;
        if (arm.at !== 0 && arm.at !== arm.stroke.length) {
            continue;
        }
        // The road's direction through the node as this stroke runs.
        const into = arm === a ? tb : ta, out = arm === a ? ta : tb;
        const cross = bisector(-into.u * arm.sign, -into.v * arm.sign, out.u * arm.sign, out.v * arm.sign);
        if (atEnd) {
            arm.stroke.endCross = cross;
        } else {
            arm.stroke.startCross = cross;
        }
        if (arm.stroke.deck) {
            continue;   // it stays on its deck
        }
        const i = atEnd ? arm.stroke.pts.length - 1 : 0;
        const own = arm.stroke.pts[i].h;
        arm.stroke.pts[i] = { u: node.u, v: node.v, h: node.h };
        if (onDeck && (onDeck.at === 0 || onDeck.at === onDeck.stroke.length)) {
            // At the deck's end in plan, but no lower than it was over its own land.
            const { u, v, h } = pointAt(onDeck.stroke, onDeck.at);
            arm.stroke.pts[i] = { u, v, h: Math.max(h, own) };
            rampDeck(onDeck.stroke, onDeck.at > 0, Math.max(h, own));
        }
    }
}

/** Lift a deck's road to height `h` at one end, down to the deck again within DECK_RAMP_M. */
function rampDeck(deck: Stroke, atEnd: boolean, h: number): void {
    const run = Math.min(DECK_RAMP_M, deck.length / 2);
    const at = atEnd ? deck.length - run : run;
    const i = segmentAt(deck, at);
    if (at - deck.s[i] > 0.2 && deck.s[i + 1] - at > 0.2) {
        const p = pointAt(deck, at);
        deck.pts.splice(i + 1, 0, p);
        deck.s.splice(i + 1, 0, at);
    }
    const end = deck.pts[atEnd ? deck.pts.length - 1 : 0];
    end.h = Math.max(end.h, h);
}

/** Bring an arm to `half` at the node, over a length to suit. */
function taper(arm: Arm, half: number): void {
    if (heldAt(arm) !== undefined) {
        return;
    }
    const want = Math.max(TAPER_MIN_M, Math.min(TAPER_MAX_M, Math.abs(half - arm.stroke.half) * TAPER_PER_M));
    // At most to the next node, whose own arms have their own width, and
    // back to its own width by the tile's edge, where the next tile has it.
    const run = Math.min(want, arm.reach);
    if (run > 1) {
        arm.stroke.tapers.push({ at: arm.at, run: run * arm.sign, half });
    }
}

// --- output ----------------------------------------------------------------

/** Vertices as the stroke shader takes them, triangles by layer. */
class Mesh {
    /** Per vertex: u, v, h, cross u, cross v, half, along. */
    private readonly data: number[] = [];
    private readonly meta: number[] = [];
    private readonly paint: number[] = [];
    /** By class, junction surfaces before strips. */
    private readonly layers = new Map<number, number[]>();
    private readonly cutPairs = new Map<Arm, [number, number]>();

    constructor(private readonly land: RoadLand | undefined) {}

    /** `h`, or as high as a road there has to be to lie on the land. */
    over(u: number, v: number, h: number): number {
        const least = this.land ? this.land.at(u, v) + LAND_CLEAR_M : h;
        return Math.min(h + MAX_EDGE_LIFT_M, Math.max(h, least));
    }

    /** The heights of a strip's two edges at a point, the positive side's first. */
    edges(stroke: Stroke, at: number): [number, number] {
        const p = pointAt(stroke, at), c = crossAt(stroke, at);
        const w = stroke.deck ? 0 : halfAt(stroke, at) * c.out;
        return stroke.deck ? [p.h, p.h] : [this.over(p.u + c.u * w, p.v + c.v * w, p.h), this.over(p.u - c.u * w, p.v - c.v * w, p.h)];
    }

    /** The stops between two of a strip's where the land would come through an edge drawn straight. */
    landStops(stroke: Stroke, from: number, to: number, out: number[]): void {
        if (!this.land || stroke.deck || to - from < 2 * LAND_STEP_M) {
            return;
        }
        const a = this.edges(stroke, from), b = this.edges(stroke, to);
        const n = Math.ceil((to - from) / LAND_STEP_M);
        let worst = LAND_SLACK_M, where = -1;
        for (let k = 1; k < n; k++) {
            const t = k / n, at = from + (to - from) * t;
            const e = this.edges(stroke, at);
            const under = Math.max(e[0] - (a[0] + (b[0] - a[0]) * t), e[1] - (a[1] + (b[1] - a[1]) * t));
            if (under > worst) {
                worst = under;
                where = at;
            }
        }
        if (where >= 0) {
            out.push(where);
            this.landStops(stroke, from, where, out);
            this.landStops(stroke, where, to, out);
        }
    }

    layer(cls: number, surface: boolean): number[] {
        const key = cls * 2 + (surface ? 1 : 0);
        let list = this.layers.get(key);
        if (!list) {
            this.layers.set(key, list = []);
        }
        return list;
    }

    /** One unpainted vertex just there, on a surface of class `cls`. */
    bare(p: Point, cls: number): number {
        return this.vertex({ ...p, h: this.over(p.u, p.v, p.h) }, 1, 0, 0, 0, cls, 0);
    }

    vertex(p: Point, cu: number, cv: number, half: number, along: number, meta: number, paint: number): number {
        this.data.push(p.u, p.v, p.h, cu, cv, half, along);
        this.meta.push(meta);
        this.paint.push(paint);
        return this.meta.length - 1;
    }

    /** Both sides of a strip at a point: the positive one, then the negative. */
    pair(stroke: Stroke, at: number, along: number, paint: number, cls = stroke.cls): number {
        const p = pointAt(stroke, at), c = crossAt(stroke, at);
        const half = halfAt(stroke, at) * c.out;
        const [left, right] = this.edges(stroke, at);
        const v = this.vertex({ ...p, h: left }, c.u, c.v, half, along, cls, paint);
        this.vertex({ ...p, h: right }, -c.u, -c.v, half, along, cls | ROAD_SIDE_BIT, paint);
        return v;
    }

    /**
     * Where a road meets the border at a slant its strip, ending square, leaves
     * a corner of this tile bare on one side: the next tile's strip lies there,
     * but under this one's land. A triangle carries that edge on to the border.
     */
    corner(stroke: Stroke, end: 0 | 1, along: number, paint: number, out: number[]): void {
        const held = stroke.border[end], skew = stroke.skew[end];
        if (held === undefined || Math.abs(skew) * held < 0.1) {
            return;
        }
        const at = end === 0 ? 0 : stroke.length;
        const way = end === 0 ? -1 : 1;
        const side = skew * way > 0 ? 1 : -1;
        const c = crossAt(stroke, at);
        const { ou, ov } = deckEnd(stroke, end === 1);
        const p = pointAt(stroke, at), reach = Math.abs(skew) * held;
        const far = { u: p.u + ou * reach, v: p.v + ov * reach, h: p.h };
        const w = held * c.out * side;
        const h = this.over(far.u + c.u * w, far.v + c.v * w, p.h);
        const v = this.pair(stroke, at, along, paint);
        const tip = this.vertex({ ...far, h }, c.u * side, c.v * side, held * c.out, along + reach * way, side > 0 ? stroke.cls : stroke.cls | ROAD_SIDE_BIT, paint);
        out.push(...(end === 1 ? [v, v + 1, tip] : [tip, v + 1, v]));
    }

    /** The unpainted pair a cut arm ends on: its left and right looking out of the node. */
    cut(arm: Arm, cls: number): [number, number] {
        let pair = this.cutPairs.get(arm);
        if (!pair) {
            const v = this.pair(arm.stroke, arm.at + arm.sign * arm.trim, 0, 0, cls);
            pair = arm.sign > 0 ? [v, v + 1] : [v + 1, v];
            this.cutPairs.set(arm, pair);
        }
        return pair;
    }

    finish(tile: PtrTile, { e1, e2, up }: Plan): LaidRoads {
        const old = tile.positions.length / 3;
        const added = this.meta.length;
        const total = old + added;
        const positions = new Int16Array(total * 3);
        const directions = new Int8Array(total * 4);
        const halfWidths = new Uint16Array(total);
        const along = new Uint16Array(total);
        const flags = new Uint8Array(total);
        const paint = new Uint8Array(total);
        positions.set(tile.positions);
        directions.set(tile.directions);
        halfWidths.set(tile.halfWidths);
        along.set(tile.along);
        flags.set(tile.flags);
        const q = tile.quantScale;
        const D = this.data;
        for (let i = 0, o = 0; i < added; i++, o += 7) {
            const v = old + i;
            // Not to the edge lines' precision, but to the baked strips'.
            for (let k = 0; k < 3; k++) {
                const x = Math.round((D[o] * e1[k] + D[o + 1] * e2[k] + D[o + 2] * up[k]) / q);
                positions[v * 3 + k] = Math.max(-32768, Math.min(32767, x));
                directions[v * 4 + k] = Math.round((D[o + 3] * e1[k] + D[o + 4] * e2[k]) * 127);
            }
            directions[v * 4 + 3] = this.meta[i];
            halfWidths[v] = Math.round(D[o + 5] * 10);
            along[v] = Math.min(65535, Math.round(D[o + 6] / ALONG_STEP_M));
            paint[v] = this.paint[i];
        }
        const major: number[] = [], minor: number[] = [];
        for (const key of [...this.layers.keys()].sort((a, b) => b - a)) {
            const out = key >> 1 <= ROAD_MAJOR_MAX_CLASS ? major : minor;
            for (const v of this.layers.get(key)!) {
                out.push(old + v);
            }
        }
        return {
            tile: { ...tile, positions, directions, halfWidths, along, flags },
            paint, major: Uint32Array.from(major), minor: Uint32Array.from(minor),
        };
    }
}

function emitStroke(stroke: Stroke, mesh: Mesh): void {
    const out = mesh.layer(stroke.cls, false);
    // Counted at the border as well, so that the next tile has as many.
    const usual = 2 * Math.min(halfAt(stroke, stroke.length / 2), ...stroke.border.map(held => held ?? Infinity));
    const lanes = usual < stroke.half * 2 - 0.1
        ? Math.min(stroke.lanes, Math.max(1, Math.floor(usual / LEAST_LANE_WIDTH_M))) : stroke.lanes;
    // Every place something changes along the strip.
    const stops = [...stroke.s];
    for (const [a, b] of [...stroke.cuts, ...stroke.open]) {
        stops.push(a, b);
    }
    for (const t of stroke.tapers) {
        for (let k = 0; k <= TAPER_STEPS; k++) {
            stops.push(t.at + (t.run * k) / TAPER_STEPS);
        }
    }
    // Dashes are counted from the border, in the next tile as well, so that they run on over it.
    const lead = stroke.border[0] === undefined && stroke.border[1] !== undefined
        ? ALONG_WRAP_M - (stroke.length % ALONG_WRAP_M) : 0;
    for (let k = 1; k * ALONG_WRAP_M - lead < stroke.length; k++) {
        stops.push(k * ALONG_WRAP_M - lead);
    }
    if (stroke.limits) {
        for (let k = 1; k + 1 < stroke.limits.length; k++) {
            stops.push((stroke.length * k) / (stroke.limits.length - 1));
        }
    }
    stops.sort((a, b) => a - b);
    const more: number[] = [];
    for (let k = 1; k < stops.length; k++) {
        mesh.landStops(stroke, Math.max(0, stops[k - 1]), Math.min(stroke.length, stops[k]), more);
    }
    stops.push(...more);
    stops.sort((a, b) => a - b);
    // What the junctions leave of it.
    const runs: Array<[number, number]> = [];
    let clear = 0;
    for (const [a, b] of [...stroke.cuts].sort((p, q) => p[0] - q[0])) {
        runs.push([clear, a]);
        clear = Math.max(clear, b);
    }
    runs.push([clear, stroke.length]);
    let run = 0;
    const within = (list: ReadonlyArray<readonly number[]>, at: number) => list.filter(([a, b]) => at > a && at < b);
    let prev = -1, prevPaint = -1, prevWrap = -1;
    let from = Math.max(0, stops[0]);
    for (const stop of stops) {
        const to = Math.min(stroke.length, stop);
        // Two stops a hand's breadth apart are one, but not where a cut ends:
        // the junction's surface begins on that very line.
        if (to - from < 0.05) {
            continue;
        }
        const mid = (from + to) / 2;
        while (run + 1 < runs.length && mid > runs[run][1]) {
            run++;
        }
        if (within(stroke.cuts, mid).length > 0) {
            prev = -1;
            from = to;
            continue;
        }
        const [start, end] = runs[run];
        // Cut short by the border it goes on in the next tile.
        const painted = end - start >= MIN_PAINTED_RUN_M || stroke.cuts.length === 0
            || (start === 0 && stroke.border[0] !== undefined) || (end === stroke.length && stroke.border[1] !== undefined);
        let paint = painted ? lanes << ROAD_PAINT_LANES_SHIFT : 0;
        if (paint !== 0) {
            for (const [, , bits] of within(stroke.open, mid)) {
                paint |= bits;
            }
        }
        const wrap = Math.floor((mid + lead) / ALONG_WRAP_M);
        const base = wrap * ALONG_WRAP_M - lead;
        // A strip goes on while nothing about it changes; paint must not fade
        // from one state to the next, so a change starts on vertices of its own.
        const a = prev >= 0 && paint === prevPaint && wrap === prevWrap ? prev : mesh.pair(stroke, from, from - base, paint);
        const b = mesh.pair(stroke, to, to - base, paint);
        out.push(a, a + 1, b + 1, a, b + 1, b);
        if (from < 0.05) {
            mesh.corner(stroke, 0, ALONG_WRAP_M, paint, out);
        }
        if (to > stroke.length - 0.05) {
            // Counted on from the last whole wrap, where the border is.
            mesh.corner(stroke, 1, stroke.border[0] === undefined ? 0 : to - base, paint, out);
        }
        prev = b;
        prevPaint = paint;
        prevWrap = wrap;
        from = to;
    }
}
