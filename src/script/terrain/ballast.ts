/**
 * The ballast bed (Schotterbett) a track lies on: a trapezoid prism along
 * every rail stroke, the track lifted onto its crown.
 *
 * The bake lays a track on its graded land, a few centimetres over it
 * (tools/bake/drapeStreets.ts RAIL_LIFT_M). The stroke is flat across and
 * straight between its points; the land is neither, so wherever it tilted
 * across the track or rose between two points it came up through it, and
 * the railway looked sunk into a ditch with ragged edges. A real track
 * stands about half a metre up on its ballast, with sloped flanks down to
 * the formation - built here from the strokes, so no re-bake is needed.
 *
 * Level crossings stay at the road's height: a point flagged
 * TRACK_FLAG_CROSSING is not lifted, and no prism is built over a segment
 * touching one.
 */
import * as THREE from 'three';
import { PtrTile, ROAD_CLASS_MASK, TRACK_FLAG_CROSSING, TRACK_FLAG_LONG_NEG, TRACK_FLAG_LONG_POS,
    TRACK_FLAG_NO_SLEEPERS, isRailClass } from './ptr';

/** How high the track stands on its ballast, metres. */
export const BALLAST_HEIGHT_M = 0.5;
/**
 * The crown sits this far under the track, metres. The track's own bed is
 * wider than the crown and hides it from above, so it only has to stay
 * under the rails of a neighbouring track that lies a little lower: at a
 * switch, 3 cm under its own track it covered the diverging rails.
 */
const CROWN_UNDER_M = 0.2;
/** Flank slope, metres sideways per metre down (1:1.5). */
const FLANK_RUN = 1.5;
/** How far the flanks are carried under the track's own height, into the land, metres. */
const FOOT_DEPTH_M = 0.4;
/** Each piece is carried this far past its ends, closing the joints on curves, metres. */
const JOINT_OVERLAP_M = 0.4;
/**
 * A piece shorter than this is not built. Where two strokes meet, points a
 * few centimetres apart make pieces whose direction is noise: one lying
 * across the track, carried JOINT_OVERLAP_M past both ends, stood over the
 * rails as a bar. Its neighbours, carried past their own ends, close the
 * gap. Metres.
 */
const MIN_PIECE_M = 2 * JOINT_OVERLAP_M;
/**
 * A piece is built only if it runs along the track: the cosine between it
 * and either end's across direction stays under this. Where the bake joins
 * two strokes, its triangles also have edges across the track a metre or
 * two long, and a crown on one stood over the rails as a bar.
 */
const MAX_ACROSS_COS = 0.5;
/**
 * Half a single track's crown: a 2.6 m sleeper and a 0.4 m shoulder,
 * metres. A track's strip is 2.5 m a side (half the 5 m track pitch) and
 * parallel tracks lie 4-5 m apart, so a crown the strip's width reached
 * over its neighbour and, where that track lay a little lower, buried its
 * rails. A crown is its strip less the same margin, so a strip of several
 * tracks, or one widened for a switch's long timbers, is still covered.
 * The strip itself keeps its width: the shader reads the number of tracks
 * and where its rails run from it.
 */
export const CROWN_HALF_M = 1.7;
const CROWN_MARGIN_M = 2.5 - CROWN_HALF_M;
/**
 * A track end this close beside another track (and this close in height)
 * joins it: a branch leaving a switch ends on the through track, or two
 * strokes of one track overlap where they meet. It gets no sloped end,
 * which would stand across the other track as a block, and it is brought
 * to the other's height, track and crown, closing a step between them.
 * Metres.
 */
const JOIN_SIDE_M = 1.0;
const JOIN_HEIGHT_M = 1.0;
/**
 * Spikes along a track are smoothed: a point standing more than
 * SPIKE_M off the line between its two neighbours, each within
 * SPIKE_REACH_M, is brought onto it, track and crown. The bake leaves
 * such spikes where two strokes of one track meet (both ends 20-30 cm over
 * their neighbours a metre away), and on the ballast they read as a bar
 * across the track. Ends meeting within JOINT_MERGE_M count as one point.
 * Metres.
 */
const SPIKE_M = 0.05;
const SPIKE_REACH_M = 5;
const JOINT_MERGE_M = 0.5;
/**
 * A diverging track with no sleepers of its own lies on the through track's
 * long timbers, so it is brought to that track's height: the bake grades
 * each track by itself, and the higher bed hid the other's timbers or rails.
 * Within CARRIED_SIDE_M of the through track and CARRIED_HEIGHT_M in height;
 * past the timbers the difference runs out at CARRIED_RAMP (rise over run).
 */
const CARRIED_SIDE_M = 8;
const CARRIED_HEIGHT_M = 1.0;
const CARRIED_RAMP = 0.015;

function railVertex(tile: PtrTile, v: number): boolean {
    return isRailClass(tile.directions[v * 4 + 3] & ROAD_CLASS_MASK);
}

function liftedVertex(tile: PtrTile, v: number): boolean {
    return railVertex(tile, v) && (tile.flags[v] & TRACK_FLAG_CROSSING) === 0;
}

/**
 * The along-track pieces of the rail triangles `indices` (crossings aside),
 * once each; how many meet at each point, keyed by position (a point only
 * one reaches is a free end); and the free ends that join another track,
 * with how far over it they lie along `U`, metres; and how far each point
 * is to be moved along `U` (shift), metres, closing joints and spikes.
 */
function railNetwork(tile: PtrTile, indices: Uint16Array | Uint32Array, U: THREE.Vector3) {
    const s = tile.quantScale;
    const p = tile.positions;
    const seen = new Set<string>();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), along = new THREE.Vector3();
    // Kept, both ways: a station's points are asked for by the hundred thousand.
    const keys: string[] = [];
    const places = new Map<string, readonly [number, number, number]>();
    const keyOf = (v: number) => {
        let key = keys[v];
        if (key === undefined) {
            const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
            keys[v] = key = `${x},${y},${z}`;
            places.set(key, [x * s, y * s, z * s]);
        }
        return key;
    };
    const posOf = (key: string, out: THREE.Vector3) => out.fromArray(places.get(key)!);
    // The along-track pieces, once each, and how many meet at each point:
    // a point only one reaches is a free end, which slopes down rather than
    // standing open and is not carried past.
    const dirs = tile.directions;
    // Whether u-v runs along the track rather than across it at either end.
    const runsAlong = (u: number, v: number) => {
        along.set(p[v * 3] - p[u * 3], p[v * 3 + 1] - p[u * 3 + 1], p[v * 3 + 2] - p[u * 3 + 2]);
        along.addScaledVector(U, -along.dot(U)).normalize();
        for (const w of [u, v]) {
            const x = dirs[w * 4], y = dirs[w * 4 + 1], z = dirs[w * 4 + 2];
            const n = Math.hypot(x, y, z);
            if (n > 0 && Math.abs(along.x * x + along.y * y + along.z * z) / n > MAX_ACROSS_COS) {
                return false;
            }
        }
        return true;
    };
    const pieces: [number, number][] = [];
    const degree = new Map<string, number>();
    for (let i = 0; i + 2 < indices.length; i += 3) {
        for (const [u, v] of [[indices[i], indices[i + 1]], [indices[i + 1], indices[i + 2]], [indices[i + 2], indices[i]]]) {
            if (!liftedVertex(tile, u) || !liftedVertex(tile, v)) {
                continue;
            }
            const ku = keyOf(u), kv = keyOf(v);
            if (ku === kv) {
                continue; // across the stroke, not along it
            }
            const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
            if (seen.has(key) || !runsAlong(u, v)) {
                continue;
            }
            seen.add(key);
            pieces.push([u, v]);
            degree.set(ku, (degree.get(ku) ?? 0) + 1);
            degree.set(kv, (degree.get(kv) ?? 0) + 1);
        }
    }
    // Free ends that join another track: how far over it they lie, metres
    // (under it, negative).
    const joinRise = new Map<string, number>();
    const q = new THREE.Vector3(), d = new THREE.Vector3(), e = new THREE.Vector3();
    const ends = pieces.map(([u, v]) => [places.get(keyOf(u))!, places.get(keyOf(v))!] as const);
    // Past this on any axis a piece is out of reach of a join, sideways or in height.
    const reach = JOIN_SIDE_M + JOIN_HEIGHT_M;
    const apart = (x: number, u: number, v: number) => x < Math.min(u, v) - reach || x > Math.max(u, v) + reach;
    for (const [key, n] of degree) {
        if (n !== 1) {
            continue;
        }
        posOf(key, q);
        let best = Infinity, rise = 0;
        for (let i = 0; i < pieces.length; i++) {
            const [from, to] = ends[i];
            if (apart(q.x, from[0], to[0]) || apart(q.z, from[2], to[2]) || apart(q.y, from[1], to[1])) {
                continue;
            }
            const [u, v] = pieces[i];
            if (keyOf(u) === key || keyOf(v) === key) {
                continue;
            }
            a.fromArray(from);
            b.fromArray(to);
            e.subVectors(b, a);
            const f = Math.max(0, Math.min(1, d.subVectors(q, a).dot(e) / Math.max(e.lengthSq(), 1e-9)));
            d.subVectors(q, a.addScaledVector(e, f));
            const h = d.dot(U);
            const sideways = d.addScaledVector(U, -h).length();
            if (sideways < best && Math.abs(h) < JOIN_HEIGHT_M) {
                best = sideways;
                rise = h;
            }
        }
        if (best < JOIN_SIDE_M) {
            joinRise.set(key, rise);
        }
    }
    // How far each point is moved along U, metres: a joined end onto the
    // track it joins, a spike onto the line of its neighbours.
    const shift = new Map<string, number>();
    for (const [key, rise] of joinRise) {
        shift.set(key, -rise);
    }
    // Points, ends meeting at a joint merged into one.
    const node = new Map<string, string>();
    const free = [...degree].filter(([, n]) => n === 1).map(([k]) => k);
    for (let i = 0; i < free.length; i++) {
        posOf(free[i], a);
        for (let j = i + 1; j < free.length; j++) {
            if (!node.has(free[j]) && a.distanceTo(posOf(free[j], b)) < JOINT_MERGE_M) {
                node.set(free[j], node.get(free[i]) ?? free[i]);
            }
        }
    }
    const nodeOf = (k: string) => node.get(k) ?? k;
    const members = new Map<string, string[]>();
    for (const k of degree.keys()) {
        const n = nodeOf(k);
        members.set(n, [...(members.get(n) ?? []), k]);
    }
    const neighbours = new Map<string, Set<string>>();
    for (const [u, v] of pieces) {
        const nu = nodeOf(keyOf(u)), nv = nodeOf(keyOf(v));
        if (nu !== nv) {
            neighbours.set(nu, (neighbours.get(nu) ?? new Set()).add(nv));
            neighbours.set(nv, (neighbours.get(nv) ?? new Set()).add(nu));
        }
    }
    const c = new THREE.Vector3();
    for (const [n, near] of neighbours) {
        if (near.size !== 2) {
            continue;
        }
        posOf(n, q);
        const [n1, n2] = [...near];
        posOf(n1, a);
        posOf(n2, b);
        const plan = (x: THREE.Vector3) => {
            c.subVectors(x, q);
            return c.addScaledVector(U, -c.dot(U)).length();
        };
        const d1 = plan(a), d2 = plan(b);
        if (d1 > SPIKE_REACH_M || d2 > SPIKE_REACH_M || d1 + d2 < 1e-3) {
            continue;
        }
        const line = (a.dot(U) * d2 + b.dot(U) * d1) / (d1 + d2);
        const off = line - q.dot(U);
        if (Math.abs(off) > SPIKE_M) {
            for (const k of members.get(n) ?? [n]) {
                shift.set(k, off);
            }
        }
    }
    carryOnTimbers(tile, pieces, U, keyOf, nodeOf, members, neighbours, shift);
    return { pieces, degree, joinRise, shift, keyOf };
}

type RailNetwork = ReturnType<typeof railNetwork>;

/**
 * The network of all of `tile`'s rails, for liftRails and ballastGeometry to
 * share: in a big station it is most of the time either takes.
 */
export function tileRailNetwork(tile: PtrTile, up: readonly [number, number, number]): RailNetwork {
    return railNetwork(tile, tile.indices, new THREE.Vector3(up[0], up[1], up[2]).normalize());
}

/** Adds to `shift` what brings each track without sleepers onto the timbers it lies on (see CARRIED_SIDE_M). */
function carryOnTimbers(
    tile: PtrTile, pieces: readonly [number, number][], U: THREE.Vector3,
    keyOf: (v: number) => string, nodeOf: (key: string) => string,
    members: ReadonlyMap<string, string[]>, neighbours: ReadonlyMap<string, ReadonlySet<string>>,
    shift: Map<string, number>,
): void {
    const s = tile.quantScale, p = tile.positions;
    const long = TRACK_FLAG_LONG_POS | TRACK_FLAG_LONG_NEG;
    const timbered = pieces.filter(([u, v]) => (tile.flags[u] & long) !== 0 && (tile.flags[v] & long) !== 0);
    if (timbered.length === 0) {
        return;
    }
    // Scalars, not vectors: a station throat pairs a thousand points with as many pieces, at load.
    const seg = new Float64Array(timbered.length * 9);
    timbered.forEach(([u, v], i) => {
        const o = i * 9;
        for (let k = 0; k < 3; k++) {
            seg[o + k] = p[u * 3 + k] * s;
            seg[o + 3 + k] = (p[v * 3 + k] - p[u * 3 + k]) * s;
        }
        seg[o + 6] = Math.max(1e-9, seg[o + 3] ** 2 + seg[o + 4] ** 2 + seg[o + 5] ** 2);
        seg[o + 7] = Math.sqrt(seg[o + 6]) + CARRIED_SIDE_M + CARRIED_HEIGHT_M;
        // The piece's own ends as moved: a spike on the through track is gone by now.
        seg[o + 8] = ((shift.get(keyOf(u)) ?? 0) + (shift.get(keyOf(v)) ?? 0)) / 2;
    });
    const carried = new Map<string, number>();
    for (const v of new Set(pieces.flat())) {
        if ((tile.flags[v] & TRACK_FLAG_NO_SLEEPERS) === 0 || carried.has(nodeOf(keyOf(v)))) {
            continue;
        }
        const x = p[v * 3] * s, y = p[v * 3 + 1] * s, z = p[v * 3 + 2] * s;
        let best = CARRIED_SIDE_M, off: number | undefined;
        for (let o = 0; o < seg.length; o += 9) {
            const ax = x - seg[o], ay = y - seg[o + 1], az = z - seg[o + 2];
            if (Math.abs(ax) > seg[o + 7] || Math.abs(ay) > seg[o + 7] || Math.abs(az) > seg[o + 7]) {
                continue;
            }
            const f = Math.max(0, Math.min(1, (ax * seg[o + 3] + ay * seg[o + 4] + az * seg[o + 5]) / seg[o + 6]));
            const dx = ax - f * seg[o + 3], dy = ay - f * seg[o + 4], dz = az - f * seg[o + 5];
            const h = dx * U.x + dy * U.y + dz * U.z;
            const side = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - h * h));
            if (side < best && Math.abs(h) < CARRIED_HEIGHT_M) {
                best = side;
                off = seg[o + 8] - h;
            }
        }
        if (off !== undefined) {
            carried.set(nodeOf(keyOf(v)), off);
        }
    }
    // Run the difference out along the track, so its end is no step.
    const at = (n: string) => n.split(',').map(c => Number(c) * s);
    const ramp = new Map(carried);
    const open = [...carried.keys()];
    while (open.length > 0) {
        const n = open.pop()!;
        const from = ramp.get(n)!, a = at(n);
        for (const m of neighbours.get(n) ?? []) {
            const b = at(m);
            const left = Math.abs(from) - CARRIED_RAMP * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
            if (!carried.has(m) && left > Math.abs(ramp.get(m) ?? 0) + 1e-6) {
                ramp.set(m, Math.sign(from) * left);
                open.push(m);
            }
        }
    }
    for (const [n, off] of ramp) {
        for (const k of members.get(n) ?? [n]) {
            shift.set(k, carried.has(n) ? off : (shift.get(k) ?? 0) + off);
        }
    }
}

/**
 * A copy of `tile` whose rail points (crossings aside) stand
 * BALLAST_HEIGHT_M along `up` (unit, the tile's axes): the track on its
 * ballast. A track end on another track (railNetwork) is brought to that
 * one's height, closing the step a joint between two strokes can have. The tile itself is shared through the cache and left as it is.
 */
export function liftRails(
    tile: PtrTile, up: readonly [number, number, number], network: RailNetwork = tileRailNetwork(tile, up),
): PtrTile {
    const positions = new Int16Array(tile.positions);
    const { shift, keyOf } = network;
    let any = false;
    for (let v = 0; v < positions.length / 3; v++) {
        if (liftedVertex(tile, v)) {
            // An end joining another track is brought to its height, a spike onto its neighbours' line.
            const k = (BALLAST_HEIGHT_M + (shift.get(keyOf(v)) ?? 0)) / tile.quantScale;
            for (let a = 0; a < 3; a++) {
                const q = Math.round(positions[v * 3 + a] + up[a] * k);
                positions[v * 3 + a] = Math.max(-32768, Math.min(32767, q));
            }
            any = true;
        }
    }
    return any ? { ...tile, positions } : tile;
}

/**
 * The ballast under the rail strokes of `tile` (not lifted: the track's
 * own height), in the stroke's units (quanta), or undefined with none.
 * `indices` are the rail triangles; `network` is tileRailNetwork, where
 * they are all of the tile's. Each along-track piece of the
 * centreline gets a crown and two flanks.
 */
export function ballastGeometry(
    tile: PtrTile, indices: Uint16Array, up: readonly [number, number, number], network?: RailNetwork,
): THREE.BufferGeometry | undefined {
    const s = tile.quantScale;
    const p = tile.positions;
    const U = new THREE.Vector3(up[0], up[1], up[2]).normalize();
    const out: number[] = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const along = new THREE.Vector3(), side = new THREE.Vector3();
    const corner = (base: THREE.Vector3, across: number, rise: number) => {
        out.push(
            (base.x + side.x * across + U.x * rise) / s,
            (base.y + side.y * across + U.y * rise) / s,
            (base.z + side.z * across + U.z * rise) / s,
        );
    };
    // A strip between two cross-section points, each with its own offset
    // and rise at either end (a stroke widens and narrows through a switch).
    const quad2 = (base0: THREE.Vector3, base1: THREE.Vector3,
        x0a: number, x0b: number, r0a: number, r0b: number,
        x1a: number, x1b: number, r1a: number, r1b: number) => {
        corner(base0, x0a, r0a); corner(base1, x0b, r0b); corner(base1, x1b, r1b);
        corner(base0, x0a, r0a); corner(base1, x1b, r1b); corner(base0, x1a, r1a);
    };
    const crown = BALLAST_HEIGHT_M - CROWN_UNDER_M;
    const foot = -FOOT_DEPTH_M;
    const flank = (crown - foot) * FLANK_RUN;
    const { pieces, degree, joinRise, shift, keyOf } = network ?? railNetwork(tile, indices, U);
    const tip = new THREE.Vector3();

    // A free end at `end`, the piece running away from it along -`out`: the
    // crown slopes down to the foot past it, closing the prism.
    const endSlope = (end: THREE.Vector3, h: number, outward: number) => {
        tip.copy(end).addScaledVector(along, outward * flank);
        corner(end, -h, crown); corner(end, h, crown); corner(tip, h + flank, foot);
        corner(end, -h, crown); corner(tip, h + flank, foot); corner(tip, -h - flank, foot);
        corner(end, h, crown); corner(end, h + flank, foot); corner(tip, h + flank, foot);
        corner(end, -h, crown); corner(tip, -h - flank, foot); corner(end, -h - flank, foot);
    };
    for (const [u, v] of pieces) {
        a.set(p[u * 3] * s, p[u * 3 + 1] * s, p[u * 3 + 2] * s);
        b.set(p[v * 3] * s, p[v * 3 + 1] * s, p[v * 3 + 2] * s);
        along.subVectors(b, a);
        along.addScaledVector(U, -along.dot(U));
        const len = along.length();
        if (len < MIN_PIECE_M) {
            continue;
        }
        along.divideScalar(len);
        side.crossVectors(U, along).normalize();
        const riseA = joinRise.get(keyOf(u)), riseB = joinRise.get(keyOf(v));
        const freeA = degree.get(keyOf(u)) === 1 && riseA === undefined;
        const freeB = degree.get(keyOf(v)) === 1 && riseB === undefined;
        if (!freeA && riseA === undefined) a.addScaledVector(along, -JOINT_OVERLAP_M);
        if (!freeB && riseB === undefined) b.addScaledVector(along, JOINT_OVERLAP_M);
        // The crown follows its track: a joined end to the other track, a spike onto its line.
        const ca = crown + (shift.get(keyOf(u)) ?? 0), cb = crown + (shift.get(keyOf(v)) ?? 0);
        const ha = Math.max(tile.halfWidths[u] * 0.1 - CROWN_MARGIN_M, CROWN_HALF_M);
        const hb = Math.max(tile.halfWidths[v] * 0.1 - CROWN_MARGIN_M, CROWN_HALF_M);
        quad2(a, b, -ha, -hb, ca, cb, ha, hb, ca, cb);
        quad2(a, b, ha, hb, ca, cb, ha + flank, hb + flank, foot, foot);
        quad2(a, b, -ha - flank, -hb - flank, foot, foot, -ha, -hb, ca, cb);
        if (freeA) endSlope(a, ha, -1);
        if (freeB) endSlope(b, hb, 1);
    }
    if (out.length === 0) {
        return undefined;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
    g.computeVertexNormals();
    return g;
}
