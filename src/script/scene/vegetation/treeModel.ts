/**
 * Procedural 3D tree models for the billboard sprites (see treeSprites.ts).
 *
 * A tree is grown once, as a small 3D model in metres, and treeSprites.ts
 * projects it at each baked view elevation. Growing it in 3D rather than
 * drawing a silhouette per view is what keeps the views consistent with one
 * another and gives the sprites their structure: branches fork off a trunk
 * and run up into the crown, the crown is a mass of leaf clusters with gaps
 * through which the branches show, and looking down on it from 75 or 90
 * degrees shows its real plan shape (a palm's star of fronds, a fir's whorls)
 * rather than a squashed side view.
 *
 * A model is three kinds of primitive, all painted back to front:
 * - `Seg`: a tapered bark cylinder (trunk, limb, twig, stilt root).
 * - `Leaf`: a leaf cluster, an ellipsoid (flattened for needle pads and sprays).
 * - `Frond`: a palm frond, a feathered strip along an arching spine.
 *
 * Every generator is a pure function of its parameters and seed, so a
 * species' tree is the same on every run. Units are metres, +Y up, the tree
 * standing at the origin; the sprite frame is 10 m wide and 14 m tall (the
 * runtime quad, see treeBillboardVP.ts), and treeSprites.ts shrinks a model
 * that would not fit.
 */

export type V3 = [number, number, number];

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const length = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: V3): V3 => scale(a, 1 / (length(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (x: number, lo: number, hi: number): number => Math.min(Math.max(x, lo), hi);

/** Deterministic PRNG (mulberry32): a species' tree is fixed by its seed, not re-rolled per run. */
export function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A tapered bark cylinder from `a` (radius `ra`) to `b` (radius `rb`). */
export interface Seg { a: V3; b: V3; ra: number; rb: number }
/** A leaf cluster: an ellipsoid of horizontal radius `r` and vertical radius `r * flat`. */
export interface Leaf { p: V3; r: number; flat: number }
/** A palm frond: leaflets either side of an arching spine, `halfWidths[i]` metres out at `spine[i]`. */
export interface Frond { spine: V3[]; halfWidths: number[] }

export interface TreeModel {
    segs: Seg[];
    leaves: Leaf[];
    fronds: Frond[];
    /** Bark colour, '#rrggbb'. Must stay clearly saturated: the shader tells bark from foliage by it. */
    bark: string;
    /** Centre and (horizontal, vertical) radii of the crown, for its leaves' light and self-shadowing. */
    crownCentre: V3;
    crownRadii: [number, number];
}

/** 0 at the crown envelope's centre, 1 on its surface. */
type Envelope = (p: V3) => number;

function emptyModel(bark: string, crownCentre: V3, crownRadii: [number, number]): TreeModel {
    return { segs: [], leaves: [], fronds: [], bark, crownCentre, crownRadii };
}

function ellipsoid(c: V3, rh: number, rv: number): Envelope {
    return p => Math.hypot((p[0] - c[0]) / rh, (p[1] - c[1]) / rv, (p[2] - c[2]) / rh);
}

/** Rotate `v` about unit axis `k` by `angle` (Rodrigues). */
function rotate(v: V3, k: V3, angle: number): V3 {
    const c = Math.cos(angle), s = Math.sin(angle);
    return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
}

function perpendicular(d: V3): V3 {
    return normalize(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
}

function direction(azimuth: number, fromVerticalRad: number): V3 {
    return [Math.sin(fromVerticalRad) * Math.cos(azimuth), Math.cos(fromVerticalRad), Math.sin(fromVerticalRad) * Math.sin(azimuth)];
}

/**
 * Grow a limb from `p` along `d` in `step`-metre steps until the envelope
 * reaches `stop` or `maxLen` is used up, bending toward `tropism` and
 * wandering a little: returns its polyline.
 */
function grow(p: V3, d: V3, env: Envelope, stop: number, maxLen: number, step: number, tropism: V3, bend: number, r: () => number): V3[] {
    const pts: V3[] = [p];
    let q = p, dir = d, l = 0;
    while (l < maxLen) {
        dir = normalize(add(dir, add(scale(tropism, bend), [(r() - 0.5) * 0.25, (r() - 0.5) * 0.15, (r() - 0.5) * 0.25])));
        q = add(q, scale(dir, step));
        l += step;
        pts.push(q);
        if (env(q) >= stop) {
            break;
        }
    }
    return pts;
}

/** A polyline as bark segments, tapering from r0 to r1. */
function addBranch(m: TreeModel, pts: V3[], r0: number, r1: number): void {
    const n = pts.length - 1;
    for (let i = 0; i < n; i++) {
        m.segs.push({ a: pts[i], b: pts[i + 1], ra: lerp(r0, r1, i / n), rb: lerp(r0, r1, (i + 1) / n) });
    }
}

/** A quadratic arc from a to b, its middle pushed by `lift`. */
function arc(a: V3, b: V3, lift: V3, steps: number): V3[] {
    const mid = add(scale(add(a, b), 0.5), lift);
    const pts: V3[] = [];
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        pts.push(add(add(scale(a, (1 - t) * (1 - t)), scale(mid, 2 * t * (1 - t))), scale(b, t * t)));
    }
    return pts;
}

export interface BroadleafParams {
    seed: number;
    bark: string;
    trunkR: number;
    /** Height the lowest limbs leave the trunk. */
    crownBase: number;
    /** Crown ellipsoid: centre height, horizontal and vertical radii. */
    crownY: number;
    rh: number;
    rv: number;
    /** Main limbs, spiralling up the trunk. */
    limbs: number;
    /** Limb angle from vertical, degrees, at the lowest and the highest limb. */
    limbAngle: [number, number];
    leafR: [number, number];
    /** Leaf clusters in all: twig tips first, the rest filling the crown's outer shell. */
    leafCount: number;
    /** Openings left in the crown, for sky and branches to show through. */
    holes: number;
    /** Separate stems from one root (a bush or shrub clump), 1 for a tree. */
    stems?: number;
    /** Stilt roots arching down from the lower trunk (mangrove). */
    stiltRoots?: number;
}

/**
 * A broadleaf: a trunk into an ellipsoid crown, main limbs spiralling up it,
 * secondaries off their outer halves, a leaf cluster on every twig tip and
 * the crown's shell filled in around them - except a few holes.
 */
export function broadleaf(P: BroadleafParams): TreeModel {
    const r = rng(P.seed);
    const C: V3 = [0, P.crownY, 0];
    const env = ellipsoid(C, P.rh, P.rv);
    const m = emptyModel(P.bark, C, [P.rh, P.rv]);
    const stems = P.stems ?? 1;
    const stemK = 1 / Math.sqrt(stems);
    const tips: V3[] = [];
    for (let s = 0; s < stems; s++) {
        const lean: V3 = stems > 1
            ? [Math.cos(s * 2.4 + 0.5) * 0.35, 1, Math.sin(s * 2.4 + 0.5) * 0.35]
            : [(r() - 0.5) * 0.08, 1, (r() - 0.5) * 0.08];
        const trunkTop = stems > 1 ? P.crownY : P.crownY + P.rv * 0.25;
        const trunk = grow([0, 0, 0], normalize(lean), p => (p[1] >= trunkTop ? 1 : 0), 1, trunkTop * 1.5, 0.6, [0, 1, 0], 0.05, r);
        addBranch(m, trunk, P.trunkR * stemK, P.trunkR * 0.35 * stemK);
        const limbs = Math.max(2, Math.round(P.limbs * stemK));
        const firstLimb = stems > 1 ? 0.45 : clamp(P.crownBase / trunkTop, 0, 0.9);
        for (let i = 0; i < limbs; i++) {
            const u = (i + 0.5) / limbs;
            const at = trunk[Math.min(trunk.length - 1, Math.floor(lerp(trunk.length * firstLimb, trunk.length - 1, u * 0.92)))];
            const az = i * 2.39996 + s * 1.3 + r() * 0.5;
            const d = direction(az, lerp(P.limbAngle[0], P.limbAngle[1], u) * Math.PI / 180);
            const limb = grow(at, d, env, 0.82, 8, 0.5, [0, 1, 0], 0.06, r);
            const limbR = P.trunkR * 0.5 * stemK;
            addBranch(m, limb, limbR, limbR * 0.35);
            tips.push(limb[limb.length - 1]);
            for (let k = 0; k < 3; k++) {
                const j = Math.floor(limb.length * lerp(0.35, 0.8, k / 2));
                if (j >= limb.length - 1) {
                    continue;
                }
                const along = normalize(sub(limb[j + 1], limb[j]));
                const sd = rotate(rotate(along, perpendicular(along), 0.6 + r() * 0.3), along, r() * Math.PI * 2);
                const twig = grow(limb[j], sd, env, 0.95, 3.5, 0.45, [0, 1, 0], 0.08, r);
                addBranch(m, twig, limbR * 0.45, limbR * 0.15);
                tips.push(twig[twig.length - 1]);
            }
        }
    }
    for (const tip of tips) {
        m.leaves.push({ p: tip, r: lerp(P.leafR[0], P.leafR[1], r()), flat: 1 });
    }
    const holes: V3[] = [];
    for (let h = 0; h < P.holes; h++) {
        const az = r() * Math.PI * 2, el = lerp(-0.6, 0.5, r());
        holes.push([Math.cos(az) * Math.cos(el) * P.rh * 0.75, P.crownY + Math.sin(el) * P.rv * 0.75, Math.sin(az) * Math.cos(el) * P.rh * 0.75]);
    }
    for (let tries = 0; m.leaves.length < P.leafCount && tries < P.leafCount * 20; tries++) {
        const q: V3 = [(r() * 2 - 1) * P.rh, P.crownY + (r() * 2 - 1) * P.rv, (r() * 2 - 1) * P.rh];
        const k = env(q);
        if (k > 0.92 || k < 0.45 || q[1] < 0.5 || holes.some(h => length(sub(q, h)) < P.rh * 0.32)) {
            continue;
        }
        m.leaves.push({ p: q, r: lerp(P.leafR[0], P.leafR[1], r()), flat: 1 });
    }
    for (let i = 0; i < (P.stiltRoots ?? 0); i++) {
        // Prop roots: out from the lower trunk and down in an arch to the mud.
        const az = (i / (P.stiltRoots ?? 1)) * Math.PI * 2 + r() * 0.5;
        const from: V3 = [0, 1.2 + r() * 1.4, 0];
        const reach = 1.6 + r() * 1.4;
        const to: V3 = [Math.cos(az) * reach, 0, Math.sin(az) * reach];
        addBranch(m, arc(from, to, [Math.cos(az) * reach * 0.25, 0.9, Math.sin(az) * reach * 0.25], 4), P.trunkR * 0.35, P.trunkR * 0.25);
    }
    return m;
}

/**
 * A broadleaf in winter: every leaf cluster gives way to a spray of twigs,
 * running out from the crown's inside to where the leaves were.
 */
export function leafless(model: TreeModel, seed: number): TreeModel {
    const r = rng(seed);
    const segs = [...model.segs];
    for (const l of model.leaves) {
        const out = normalize(sub(l.p, model.crownCentre));
        const from = add(l.p, scale(out, -l.r * 0.9));
        for (let k = 0; k < 2; k++) {
            // Each twig forks half way and runs out to two fine tips.
            const d = normalize(add(out, [(r() - 0.5) * 1.5, (r() - 0.25) * 1.4, (r() - 0.5) * 1.5]));
            const fork = add(from, scale(d, l.r * (0.7 + r() * 0.3)));
            segs.push({ a: from, b: fork, ra: 0.04, rb: 0.022 });
            for (let t = 0; t < 2; t++) {
                const e = normalize(add(d, [(r() - 0.5) * 1.1, (r() - 0.35) * 0.9, (r() - 0.5) * 1.1]));
                segs.push({ a: fork, b: add(fork, scale(e, l.r * (0.6 + r() * 0.6))), ra: 0.022, rb: 0.006 });
            }
        }
    }
    return { ...model, segs, leaves: [], fronds: [] };
}

/** Scots pine: a tall bare reddish trunk with dead stubs, long crooked limbs, flat needle pads at their ends. */
export function scotsPine(seed: number): TreeModel {
    const r = rng(seed);
    const height = 13.6, crownBase = 8.2;
    const C: V3 = [0, 11.2, 0];
    const env = ellipsoid(C, 3.9, 2.5);
    const m = emptyModel('#8a5434', C, [3.9, 2.5]);
    const trunk = grow([0, 0, 0], [0.03, 1, 0], p => (p[1] >= height - 0.8 ? 1 : 0), 1, 20, 0.7, [0, 1, 0], 0.02, r);
    for (const p of trunk) {
        if (p[1] > 7) {
            p[0] += Math.sin(p[1] * 0.9) * 0.12;
        }
    }
    addBranch(m, trunk, 0.24, 0.08);
    for (let i = 0; i < 5; i++) {
        const p = trunk[Math.floor(lerp(trunk.length * 0.3, trunk.length * 0.58, i / 4))];
        const az = r() * Math.PI * 2;
        addBranch(m, [p, add(p, scale([Math.cos(az), -0.1, Math.sin(az)], 0.5 + r() * 0.5))], 0.05, 0.03);
    }
    const firstLimb = Math.max(0, trunk.findIndex(p => p[1] >= crownBase));
    const limbs = 9;
    for (let i = 0; i < limbs; i++) {
        const u = i / (limbs - 1);
        const p = trunk[Math.floor(lerp(firstLimb, trunk.length - 2, u))];
        const limb = grow(p, direction(i * 2.39996 + r() * 0.6, lerp(80, 50, u) * Math.PI / 180), env, 0.85, 6, 0.45, [0, 1, 0], 0.1, r);
        addBranch(m, limb, 0.11, 0.04);
        const tip = limb[limb.length - 1];
        for (let k = 0; k < 6; k++) {
            m.leaves.push({ p: add(tip, [(r() - 0.5) * 1.8, (r() - 0.2) * 0.7, (r() - 0.5) * 1.8]), r: 0.65 + r() * 0.3, flat: 0.55 });
        }
        for (const along of [0.6, 0.8]) {
            m.leaves.push({ p: add(limb[Math.floor(limb.length * along)], [0, 0.3, 0]), r: 0.6 + r() * 0.2, flat: 0.55 });
        }
    }
    const top = trunk[trunk.length - 1];
    for (let k = 0; k < 3; k++) {
        m.leaves.push({ p: add(top, [(r() - 0.5) * 1.0, r() * 0.4, (r() - 0.5) * 1.0]), r: 0.7, flat: 0.6 });
    }
    return m;
}

/** Spruce/fir: a straight trunk to the tip, whorls of slightly drooping branches clothed in needle sprays. */
export function fir(seed: number): TreeModel {
    const r = rng(seed);
    const height = 13.8, base = 1.0, baseR = 3.0;
    const coneR = (y: number) => baseR * clamp((height - y) / (height - base), 0, 1);
    const m = emptyModel('#5e4430', [0, (height + base) / 2, 0], [baseR, (height - base) / 2]);
    addBranch(m, [[0, 0, 0], [0, height * 0.5, 0], [0, height, 0]], 0.22, 0.04);
    for (let y = base; y < height - 0.6; y += 0.62) {
        const az0 = r() * Math.PI;
        const R = coneR(y) * (0.85 + r() * 0.25);
        for (let i = 0; i < 5; i++) {
            const az = az0 + (i / 5) * Math.PI * 2 + (r() - 0.5) * 0.4;
            const out: V3 = [Math.cos(az), 0, Math.sin(az)];
            const tip = add([0, y - R * 0.18, 0], scale(out, R));
            addBranch(m, [[0, y, 0], add([0, y + 0.05, 0], scale(out, R * 0.55)), tip], 0.06, 0.02);
            const sprays = Math.max(1, Math.round(R / 0.75));
            for (let k = 0; k < sprays; k++) {
                const u = (k + 0.7) / sprays;
                m.leaves.push({ p: [tip[0] * u, lerp(y + 0.05, tip[1], u * u), tip[2] * u], r: lerp(0.55, 0.42, u) + r() * 0.1, flat: 0.5 });
            }
        }
    }
    m.leaves.push({ p: [0, height - 0.35, 0], r: 0.3, flat: 1.4 });
    return m;
}

export interface UmbrellaParams {
    seed: number;
    bark: string;
    trunkR: number;
    /** Where the trunk splits into its limbs. */
    forkY: number;
    /** Height of the crown's underside, and its radius. */
    crownY: number;
    crownR: number;
    /** Limbs out of the fork, each ending in a clump of leaves. */
    limbs: number;
    /** Clump half-extent (horizontal, vertical), leaves per clump and their radius. */
    clump: [number, number];
    clumpLeaves: number;
    leafR: [number, number];
    leafFlat: number;
    /** Plank buttress roots flaring at the trunk's foot (rainforest giants). */
    buttresses?: number;
}

/**
 * A tree whose trunk forks into a few long limbs that carry the crown as
 * separate clumps spread over a wide, shallow umbrella: a savanna acacia
 * (thin flat clumps) or a rainforest emergent (big rounded clumps on a tall
 * pale trunk with buttress roots).
 */
export function umbrella(P: UmbrellaParams): TreeModel {
    const r = rng(P.seed);
    const C: V3 = [0, P.crownY + P.clump[1], 0];
    const m = emptyModel(P.bark, C, [P.crownR + P.clump[0] * 0.5, P.clump[1] * 2]);
    const fork: V3 = [(r() - 0.5) * 0.3, P.forkY, (r() - 0.5) * 0.3];
    addBranch(m, arc([0, 0, 0], fork, [(r() - 0.5) * 0.4, 0, (r() - 0.5) * 0.4], 5), P.trunkR, P.trunkR * 0.7);
    for (let i = 0; i < (P.buttresses ?? 0); i++) {
        const az = (i / (P.buttresses ?? 1)) * Math.PI * 2 + r() * 0.6;
        const foot: V3 = [Math.cos(az) * 1.3, 0, Math.sin(az) * 1.3];
        addBranch(m, arc(foot, [0, 2.2, 0], [Math.cos(az) * 0.3, -0.4, Math.sin(az) * 0.3], 4), P.trunkR * 0.55, P.trunkR * 0.4);
    }
    const clumps: V3[] = [];
    for (let i = 0; i < P.limbs; i++) {
        const az = i * 2.39996 + r() * 0.4;
        const out = lerp(0.35, 1, Math.sqrt((i + 0.5) / P.limbs)) * P.crownR;
        const end: V3 = [Math.cos(az) * out, P.crownY + (r() - 0.5) * P.clump[1] * 0.6, Math.sin(az) * out];
        const limb = arc(fork, end, [0, out * 0.15, 0], 4);
        addBranch(m, limb, P.trunkR * 0.55, P.trunkR * 0.2);
        clumps.push(end);
        // A pair of twigs splaying from the limb's end into its clump.
        for (let k = 0; k < 2; k++) {
            const tw: V3 = add(end, [(r() - 0.5) * P.clump[0], P.clump[1] * (0.3 + r() * 0.4), (r() - 0.5) * P.clump[0]]);
            addBranch(m, [end, tw], P.trunkR * 0.18, P.trunkR * 0.08);
        }
    }
    clumps.push([fork[0], P.crownY + P.clump[1] * 0.4, fork[2]]);
    for (const c of clumps) {
        for (let k = 0; k < P.clumpLeaves; k++) {
            const a = r() * Math.PI * 2, d = Math.sqrt(r());
            const p: V3 = add(c, [Math.cos(a) * d * P.clump[0], (r() - 0.25) * P.clump[1] * 1.2, Math.sin(a) * d * P.clump[0]]);
            m.leaves.push({ p, r: lerp(P.leafR[0], P.leafR[1], r()), flat: P.leafFlat });
        }
    }
    return m;
}

/** A coconut palm: a slender leaning, curving trunk and a crown of arching, drooping fronds. */
export function palm(seed: number): TreeModel {
    const r = rng(seed);
    const lean = r() * Math.PI * 2;
    const leanDir: V3 = [Math.cos(lean), 0, Math.sin(lean)];
    const top: V3 = add([0, 11.4, 0], scale(leanDir, 1.3));
    const m = emptyModel('#7a6a55', top, [4.5, 2.2]);
    // The trunk bows: leaning out low down, straightening toward the crown.
    const trunk = arc([0, 0, 0], top, add(scale(leanDir, 0.9), [0, -0.5, 0]), 8);
    addBranch(m, trunk, 0.22, 0.15);
    const fronds = 18;
    for (let i = 0; i < fronds; i++) {
        const az = i * 2.39996 + r() * 0.3;
        // Young fronds stand up, the oldest hang well below the horizontal.
        const pitch = lerp(0.85, -0.75, i / (fronds - 1)) + (r() - 0.5) * 0.2;
        const len = 4.4 + r() * 0.8;
        const horiz: V3 = [Math.cos(az), 0, Math.sin(az)];
        const spine: V3[] = [];
        const halfWidths: number[] = [];
        const n = 14;
        for (let k = 0; k <= n; k++) {
            const s = (k / n) * len;
            // Arching: rising along its pitch, then drooping more with every metre out.
            const y = s * Math.sin(pitch) - 0.09 * s * s;
            spine.push(add(top, add(scale(horiz, s * Math.cos(pitch) * 0.95), [0, y, 0])));
            // Leaflets widest a third of the way out, ragged: every other sample is shorter.
            const u = k / n;
            halfWidths.push(1.0 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.15)), 0.7) * (k % 2 === 0 ? 1 : 0.6));
        }
        m.fronds.push({ spine, halfWidths });
    }
    // A bunch of coconuts under the crown: short fat bark stubs.
    for (let i = 0; i < 6; i++) {
        const a = r() * Math.PI * 2;
        const nut = add(top, [Math.cos(a) * 0.35, -0.35 - r() * 0.3, Math.sin(a) * 0.35]);
        m.segs.push({ a: nut, b: add(nut, [0, -0.12, 0]), ra: 0.17, rb: 0.15 });
    }
    return m;
}
