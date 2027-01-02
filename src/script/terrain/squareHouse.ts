/**
 * Square houses get square roofs. A baked ridge direction is often a measured
 * one, a few degrees off the walls, and the outline's corners are rounded to
 * PBH_STEP_M: either leaves the eaves of a plain rectangular house climbing
 * from one corner to the next. Put right here, as the house is built.
 */

import { PBH_STEP_M } from './pbh';

type Point = readonly [number, number];

/** An outline is square-cut when this share of its length runs within SQUARE_TOL of two directions at right angles. */
const SQUARE_SHARE = 0.85;
const SQUARE_TOL = 5 * Math.PI / 180;
/** The furthest a corner may move to make a four-cornered outline a true rectangle, metres. */
const MAX_CORNER_SHIFT_M = 0.3;

const QUARTER = Math.PI / 2;
/** `a` less the nearest multiple of a quarter turn. */
const offQuarter = (a: number) => a - Math.round(a / QUARTER) * QUARTER;

/** The direction the walls of a square-cut outline run in (or at right angles to), or undefined for any other. */
export function wallAngle(ring: readonly Point[]): number | undefined {
    // Four times the angle folds the four directions of a rectangle into one.
    let c = 0, s = 0, total = 0;
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
        c += len * Math.cos(4 * angle);
        s += len * Math.sin(4 * angle);
        total += len;
        edges.push([len, angle]);
    }
    const walls = Math.atan2(s, c) / 4;
    let along = 0;
    for (const [len, angle] of edges) {
        if (Math.abs(offQuarter(angle - walls)) <= SQUARE_TOL) {
            along += len;
        }
    }
    return total > 0 && along >= SQUARE_SHARE * total ? walls : undefined;
}

/** The ridge direction turned the least that sets it along or across the walls. */
export function squaredRidge(ridgeAngle: number, walls: number): number {
    return ridgeAngle - offQuarter(ridgeAngle - walls);
}

/** A four-cornered outline as the true rectangle along `walls` nearest to it, or as it is when that is not near. */
export function squaredRing(ring: Array<[number, number]>, walls: number): Array<[number, number]> {
    if (ring.length !== 4) {
        return ring;
    }
    const dx = Math.cos(walls), dy = Math.sin(walls);
    const cu = (ring[0][0] + ring[1][0] + ring[2][0] + ring[3][0]) / 4;
    const cv = (ring[0][1] + ring[1][1] + ring[2][1] + ring[3][1]) / 4;
    const st = ring.map(([u, v]) => [(u - cu) * dx + (v - cv) * dy, -(u - cu) * dy + (v - cv) * dx]);
    const halfS = st.reduce((sum, p) => sum + Math.abs(p[0]), 0) / 4;
    const halfT = st.reduce((sum, p) => sum + Math.abs(p[1]), 0) / 4;
    const out: Array<[number, number]> = [];
    for (const [s, t] of st) {
        const s1 = Math.sign(s) * halfS, t1 = Math.sign(t) * halfT;
        if (Math.hypot(s1 - s, t1 - t) > MAX_CORNER_SHIFT_M) {
            return ring;
        }
        out.push([cu + s1 * dx - t1 * dy, cv + s1 * dy + t1 * dx]);
    }
    return out;
}

const cornerKey = (u: number, v: number) => Math.round(u / PBH_STEP_M) * 131072 + Math.round(v / PBH_STEP_M);

/** The corners more than one building of a tile stands on: moving one would open a gap in a terrace. */
export function sharedCorners(verts: Float32Array): Set<number> {
    const once = new Set<number>(), shared = new Set<number>();
    for (let i = 0; i + 1 < verts.length; i += 2) {
        const key = cornerKey(verts[i], verts[i + 1]);
        (once.has(key) ? shared : once).add(key);
    }
    return shared;
}

/** A house's outline and ridge direction, squared where it is square-cut; courtyards stay as they are. */
export function squareHouse(
    rings: Array<Array<[number, number]>>, ridgeAngle: number, shared: ReadonlySet<number>,
): { rings: Array<Array<[number, number]>>; ridgeAngle: number } {
    const outer = rings[0];
    const walls = outer && outer.length >= 4 ? wallAngle(outer) : undefined;
    if (walls === undefined) {
        return { rings, ridgeAngle };
    }
    const free = rings.length === 1 && !outer.some(([u, v]) => shared.has(cornerKey(u, v)));
    return {
        rings: free ? [squaredRing(outer, walls)] : rings,
        ridgeAngle: squaredRidge(ridgeAngle, walls),
    };
}
