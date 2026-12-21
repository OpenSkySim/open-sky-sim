/**
 * Power-line masts and wires as triangles and line segments.
 *
 * Four mast shapes, one per MastClass (ppl.ts), modelled as the angle-iron
 * structures they are: every steel member of a lattice is an L-profile, two
 * flat flanges of two triangles each, drawn double-sided. Each lattice face
 * carries a single zigzag diagonal per section, with a ring of struts at each
 * section height and one plan diagonal at each arm level; the arms are two
 * bottom chords and two ties, zigzag-braced in their bottom face.
 *
 * Mast-local axes: x across the line (the arms), y up, z along the line.
 * The shapes are built once per class and copied into a tile's frame by
 * `buildPowerGeometry`.
 */

import { MastClass, PplMast, PplTile } from './ppl';

/** Vertex tones, in the order the material's vertexTones lists them. */
export const enum MastTone {
    Steel = 0,
    Wood = 1,
    Insulator = 2,
    Concrete = 3,
}

type Vec3 = [number, number, number];

export interface MastTemplate {
    /** Triangle soup, mast-local metres. */
    positions: number[];
    /** One tone per vertex. */
    tones: number[];
    /** Where the phase conductors hang, mast-local; sorted by x, then y. */
    phases: Vec3[];
    /** Where the earth wires are clamped, mast-local; sorted by x. */
    earths: Vec3[];
    /** Top of the mast, metres above its ground. */
    heightM: number;
    /** Radius of the upright cylinder it collides as, metres. */
    radiusM: number;
}

/** How far the lattice legs and poles reach into the ground, so a slope shows no gap. */
const BURY_M = 1.5;

/**
 * How much more shaft each MastClass is built with below the ground, metres:
 * a mast that must stand taller (PplMast.extendM, to clear a line it crosses
 * over) is raised out of the ground by up to this much, its sections kept as
 * they are, rather than stretched.
 */
export const MAST_SINK_M: readonly number[] = [6, 12, 15, 15];

const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const add = (p: Vec3, q: Vec3, s = 1): Vec3 => [p[0] + q[0] * s, p[1] + q[1] * s, p[2] + q[2] * s];
const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const norm = (p: Vec3): Vec3 => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return l > 0 ? [p[0] / l, p[1] / l, p[2] / l] : [0, 0, 0];
};
const lerp = (p: Vec3, q: Vec3, t: number): Vec3 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
const UP: Vec3 = [0, 1, 0];
const ALONG: Vec3 = [0, 0, 1];

class Builder {
    readonly positions: number[] = [];
    readonly tones: number[] = [];

    /**
     * Build the far level of detail: an angle is one flat bar across its
     * flange tips, a prism a cross-bar or a three-sided shaft without a cap,
     * and the light lacing (brace) is left out; the legs, chords, arms and
     * face diagonals that make the silhouette stay.
     */
    constructor(readonly far = false) {}

    private tri(p: Vec3, q: Vec3, r: Vec3, tone: MastTone): void {
        this.positions.push(...p, ...q, ...r);
        this.tones.push(tone, tone, tone);
    }

    /**
     * An angle from `a` to `b`, flanges `w` wide: one along `hint` (made
     * square to the member), the other square to both.
     */
    angle(a: Vec3, b: Vec3, w: number, hint?: Vec3, tone = MastTone.Steel, keepFar = false): void {
        const d = norm(sub(b, a));
        let u = hint ?? cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : UP);
        u = add(u, d, -dot(u, d));
        if (Math.hypot(...u) < 1e-6) {
            u = cross(d, ALONG);
        }
        u = norm(u);
        const v = norm(cross(d, u));
        if (this.far && !keepFar) {
            // One bar from flange tip to flange tip: as wide as the angle seen square on.
            const a0 = add(a, u, w), a1 = add(a, v, w), b0 = add(b, u, w), b1 = add(b, v, w);
            this.tri(a0, b0, b1, tone);
            this.tri(a0, b1, a1, tone);
            return;
        }
        for (const o of [u, v]) {
            const a2 = add(a, o, w), b2 = add(b, o, w);
            this.tri(a, b, b2, tone);
            this.tri(a, b2, a2, tone);
        }
    }

    /**
     * A flat bar from `a` to `b`, `w` wide, centred on the line and lying
     * along `hint` (made square to the member): one quad, for the bracing.
     */
    strap(a: Vec3, b: Vec3, w: number, hint: Vec3, tone = MastTone.Steel): void {
        const d = norm(sub(b, a));
        let u = add(hint, d, -dot(hint, d));
        if (Math.hypot(...u) < 1e-6) {
            u = cross(d, ALONG);
        }
        u = norm(u);
        const a0 = add(a, u, -w / 2), a1 = add(a, u, w / 2), b0 = add(b, u, -w / 2), b1 = add(b, u, w / 2);
        this.tri(a0, b0, b1, tone);
        this.tri(a0, b1, a1, tone);
    }

    /** Lacing that only the near level of detail draws: a strap, else nothing. */
    brace(a: Vec3, b: Vec3, w: number, hint: Vec3, tone = MastTone.Steel): void {
        if (!this.far) {
            this.strap(a, b, w, hint, tone);
        }
    }

    /** An n-sided prism from `a` (radius r0) to `b` (radius r1), capped at `b`. */
    prism(a: Vec3, b: Vec3, r0: number, r1: number, n: number, tone: MastTone): void {
        const d = norm(sub(b, a));
        const u = norm(cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : UP));
        const v = cross(d, u);
        if (this.far && tone === MastTone.Insulator) {
            // A thin part (an insulator): one bar its width, crossing the line diagonally.
            const o = norm(add(u, v));
            this.strap(a, b, r0 + r1, o, tone);
            return;
        }
        if (this.far) {
            // Four sides and no cap: seen from all round as wide and as lit as the rounder shaft.
            n = 4;
        }
        const ring = (c: Vec3, r: number) => Array.from({ length: n }, (_, i) => {
            const t = i / n * 2 * Math.PI;
            return add(add(c, u, Math.cos(t) * r), v, Math.sin(t) * r);
        });
        const A = ring(a, r0), B = ring(b, r1);
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            this.tri(A[i], A[j], B[j], tone);
            this.tri(A[i], B[j], B[i], tone);
        }
        for (let i = 1; i < n - 1 && !this.far; i++) {
            this.tri(B[0], B[i], B[i + 1], tone);
        }
    }
}

const CORNERS: ReadonlyArray<[number, number]> = [[1, 1], [1, -1], [-1, -1], [-1, 1]];

/**
 * A square lattice tower `h` high, its half-width tapering straight from
 * `w0` at the foot to `w1` at the top. Sections are cut between the `keys`
 * heights, each about twice the tower's width tall; `plan` heights get a
 * horizontal diagonal. Returns the half-width at a height.
 */
function lattice(m: Builder, h: number, w0: number, w1: number, keys: number[], plan: number[]): (y: number) => number {
    const wf = (y: number) => w0 + (w1 - w0) * y / h;
    const ys = [keys[0]];
    for (let i = 0; i < keys.length - 1; i++) {
        const a = keys[i], b = keys[i + 1];
        // The far level of detail cuts sections twice as tall: half the diagonals.
        const n = Math.max(1, Math.round((b - a) / ((m.far ? 4.4 : 2.2) * wf((a + b) / 2))));
        for (let j = 1; j <= n; j++) {
            ys.push(a + (b - a) * j / n);
        }
    }
    const P = (k: number, y: number): Vec3 => {
        const w = wf(y), [cx, cz] = CORNERS[k % 4];
        return [cx * w, y, cz * w];
    };
    for (let k = 0; k < 4; k++) {
        const [cx] = CORNERS[k];
        // The legs keep both flanges: a single bar would turn edge-on to a view along the diagonal.
        m.angle(P(k, Math.min(keys[0], 0) - BURY_M), P(k, h), 0.35, [-cx, 0, 0], MastTone.Steel, true);
    }
    for (let i = 0; i < ys.length - 1; i++) {
        // Far: none on the sunken body (shown only by a raised mast), and wider,
        // to cover as much of the face as the struts it leaves out.
        if (m.far && ys[i + 1] <= 0) {
            continue;
        }
        for (let k = 0; k < 4; k++) {
            const bw = m.far ? 0.28 : 0.18;
            if (i % 2) {
                m.strap(P(k, ys[i]), P(k + 1, ys[i + 1]), bw, UP);
            } else {
                m.strap(P(k + 1, ys[i]), P(k, ys[i + 1]), bw, UP);
            }
        }
    }
    for (const y of ys.slice(1)) {
        for (let k = 0; k < 4; k++) {
            m.brace(P(k, y), P(k + 1, y), 0.2, UP);
        }
    }
    for (const y of plan) {
        m.brace(P(0, y), P(2, y), 0.15, ALONG);
    }
    return wf;
}

/** A pair of lattice arms at `y`, reaching `len` each side; the ties meet the tower `tie` higher. */
function arms(m: Builder, wf: (y: number) => number, y: number, len: number, tie = 2.4): void {
    const w = wf(y), wt = wf(y + tie);
    for (const s of [-1, 1]) {
        const tip: Vec3 = [s * len, y, 0];
        const r0: Vec3 = [s * w, y, w], r1: Vec3 = [s * w, y, -w];
        if (m.far) {
            // Seen square on, the two chords and the two ties each lie over one another: one of each.
            m.angle([s * w, y, 0], tip, 0.35, UP);
            m.angle([s * wt, y + tie, 0], tip, 0.28, UP);
            continue;
        }
        m.angle(r0, tip, 0.25, UP);
        m.angle(r1, tip, 0.25, UP);
        m.angle([s * wt, y + tie, wt], tip, 0.2, UP);
        m.angle([s * wt, y + tie, -wt], tip, 0.2, UP);
        const n = Math.max(1, Math.round((len - w) / 3));
        for (let j = 0; j < n; j++) {
            const a = j / n, b = (j + 1) / n;
            m.brace(lerp(j % 2 ? r1 : r0, tip, a), lerp(j % 2 ? r0 : r1, tip, b), 0.12, ALONG);
        }
    }
}

/** A suspension insulator hanging `len` from (x, y); returns where the conductor is clamped. */
function insulator(m: Builder, x: number, y: number, len: number): Vec3 {
    m.prism([x, y, 0], [x, y - len, 0], 0.2, 0.2, 4, MastTone.Insulator);
    return [x, y - len, 0];
}

/** A pole's head on a shaft ending at `top`: a cross-bar with two braces and three pin insulators. */
function poleHead(m: Builder, top: number, radiusM: number): MastTemplate {
    const bar = top - 0.7;
    m.angle([-1.2, bar, 0], [1.2, bar, 0], 0.1, UP);
    for (const s of [-1, 1]) {
        if (!m.far) {
            m.angle([0, bar - 1, 0], [s * 0.8, bar, 0], 0.06, ALONG);
        }
    }
    const phases: Vec3[] = [];
    for (const x of [-1.05, 0, 1.05]) {
        const y = x === 0 ? top : bar;
        if (!m.far) {
            m.prism([x, y, 0], [x, y + 0.4, 0], 0.08, 0.08, 4, MastTone.Insulator);
        }
        phases.push([x, y + 0.4, 0]);
    }
    if (m.far) {
        // The three pins as one black bar across the head, as much black as they show square on.
        m.strap([-1.05, bar + 0.25, 0], [1.05, bar + 0.25, 0], 0.09, UP, MastTone.Insulator);
    }
    return { positions: m.positions, tones: m.tones, phases, earths: [], heightM: top + 0.5, radiusM };
}

/** Wooden pole, also an untagged one: a 5-sided log. */
function pole(far = false): MastTemplate {
    const m = new Builder(far);
    m.prism([0, -BURY_M - MAST_SINK_M[0], 0], [0, 11, 0], 0.17, 0.13, 5, MastTone.Wood);
    return poleHead(m, 11, 0.3);
}

/** Concrete pole: a taller, more tapered 6-sided shaft. */
function concretePole(far = false): MastTemplate {
    const m = new Builder(far);
    m.prism([0, -BURY_M - MAST_SINK_M[0], 0], [0, 12, 0], 0.25, 0.11, 6, MastTone.Concrete);
    return poleHead(m, 12, 0.35);
}

/** Steel tube pole: a slim 6-sided shaft. */
function steelPole(far = false): MastTemplate {
    const m = new Builder(far);
    m.prism([0, -BURY_M - MAST_SINK_M[0], 0], [0, 12, 0], 0.19, 0.09, 6, MastTone.Steel);
    return poleHead(m, 12, 0.3);
}

/** Steel lattice pole: a narrow four-legged lattice shaft. */
function latticePole(far = false): MastTemplate {
    const m = new Builder(far);
    lattice(m, 12, 0.75, 0.3, [-MAST_SINK_M[0], 0, 6, 12], [12]);
    return poleHead(m, 12, 0.5);
}

/** A short double suspension string hanging `len` from (x, y): two rods and a yoke; returns the clamp. */
function doubleString(m: Builder, x: number, y: number, len: number): Vec3 {
    if (m.far) {
        // Both strings as one bar as wide as the pair, no yoke.
        m.strap([x, y, 0], [x, y - len, 0], 0.54, ALONG, MastTone.Insulator);
        return [x, y - len, 0];
    }
    for (const z of [-0.18, 0.18]) {
        m.prism([x, y, z], [x, y - len, z], 0.09, 0.09, 4, MastTone.Insulator);
    }
    m.angle([x, y - len, -0.25], [x, y - len, 0.25], 0.1, UP);
    return [x, y - len, 0];
}

/**
 * A slim lattice tower for 60-150 kV with every conductor on one level: a
 * nearly straight-sided shaft, a long flat truss across the top held by knee
 * braces, six double strings under it (the outer ones at the tips), an earth
 * wire clamped on each knee of the top chord, outermost.
 */
function tube(far = false): MastTemplate {
    const m = new Builder(far);
    const top = 25;
    const wf = lattice(m, top, 1.25, 0.65, [-MAST_SINK_M[1], 0, 9, 18, top], [top]);
    const { phases, earths } = trussArm(m, wf, top, 1.6);
    return { positions: m.positions, tones: m.tones, phases, earths, heightM: top + 2.1, radiusM: 1.3 };
}

/** Type B's shaft taper, for an arm hung on it apart from the mast (branchArm). */
const tubeWidth = (y: number) => 1.25 + (0.65 - 1.25) * y / 25;

/**
 * Type B's cross-arm at `top`: a flat truss 26 m across, its two bottom
 * chords and top chord parallel, the top chord sloping down over the last bay
 * to each tip, knee braces down to the shaft (half-width `wf`); six double
 * strings under it, an earth wire clamped on each knee of the top chord.
 */
function trussArm(m: Builder, wf: (y: number) => number, top: number, rise: number): { phases: Vec3[]; earths: Vec3[] } {
    const w = wf(top), len = 13;
    // The truss: two bottom chords along the arm, a top chord from the tower
    // top level out to each tip, parallel to them; a vertical and a diagonal per bay.
    for (const z of [-w, w]) {
        m.angle([-len, top, z], [len, top, z], 0.22, UP);
    }
    // Level to the last bay, then sloping down to meet the bottom chords at the tip.
    const bay = (len - w) / 6;
    const topAt = (x: number): Vec3 => [x, top + rise * Math.min(1, (len - Math.abs(x)) / bay), 0];
    for (const s of [-1, 1]) {
        m.angle([s * w, top + rise, 0], topAt(s * (len - bay)), 0.18, UP);
        for (const z of [-w, w]) {
            m.angle(topAt(s * (len - bay)), [s * len, top, z], 0.15, UP);
        }
        m.angle([s * w, top, w], [s * w, top + rise, 0], 0.15, UP);
        m.angle([s * w, top, -w], [s * w, top + rise, 0], 0.15, UP);
        const n = 6;
        for (let j = 0; j <= n; j++) {
            const x = s * (w + (len - w) * j / n);
            if (j < n) {
                for (const z of [-w, w]) {
                    m.brace([x, top, z], topAt(x), 0.1, UP);
                }
            }
            m.brace([x, top, -w], [x, top, w], 0.1, UP);
            if (j < n) {
                const x2 = s * (w + (len - w) * (j + 1) / n);
                const z = j % 2 ? w : -w;
                m.brace([x, top, z], [x2, top, -z], 0.1, UP);
                m.strap(topAt(x2), [x, top, j % 2 ? -w : w], 0.1, UP);
            }
        }
        // Knee braces from the shaft up to the bottom chords.
        const ky = top - 3.5, kw = wf(ky);
        for (const z of [-1, 1]) {
            m.strap([s * kw, ky, z * kw], [s * 3.2, top, z * w], 0.15, UP);
        }
    }
    m.angle([-w, top + rise, 0], [w, top + rise, 0], 0.18, UP);
    const phases: Vec3[] = [];
    for (const s of [-1, 1]) {
        for (const x of [4.5, 8.7, 12.8]) {
            phases.push(doubleString(m, s * x, top, 1.7));
        }
    }
    const earths: Vec3[] = [];
    for (const s of [-1, 1]) {
        // Outermost, clamped on a short bracket where the top chord turns down.
        const knee = topAt(s * (len - bay));
        const peak: Vec3 = [knee[0], knee[1] + 0.35, 0];
        m.angle(knee, peak, 0.12, ALONG);
        earths.push(peak);
    }
    return { phases, earths };
}

function donau(far = false): MastTemplate {
    const m = new Builder(far);
    const wf = lattice(m, 40, 3.2, 0.8, [-MAST_SINK_M[2], 0, 12, 22, 30, 37, 40], [30, 37]);
    arms(m, wf, 30, 7.5);
    arms(m, wf, 37, 11, 2.2);
    const phases: Vec3[] = [];
    for (const s of [-1, 1]) {
        phases.push(insulator(m, s * 7, 30, 3.5), insulator(m, s * 5, 37, 3.5), insulator(m, s * 10.5, 37, 3.5));
    }
    for (const [cx, cz] of m.far ? CORNERS.filter((_, i) => i % 2 === 0) : CORNERS) {
        m.angle([cx * 0.8, 40, cz * 0.8], [0, 45, 0], 0.18, UP);
    }
    return { positions: m.positions, tones: m.tones, phases, earths: [[0, 45, 0]], heightM: 45, radiusM: 2.2 };
}

function tallLattice(far = false): MastTemplate {
    const m = new Builder(far);
    const wf = lattice(m, 56, 4, 0.9, [-MAST_SINK_M[3], 0, 14, 26, 36, 44, 52, 56], [36, 44, 52]);
    arms(m, wf, 36, 8);
    arms(m, wf, 44, 10);
    arms(m, wf, 52, 8, 2.2);
    const phases: Vec3[] = [];
    for (const s of [-1, 1]) {
        for (const [y, l] of [[36, 7.5], [44, 9.5], [52, 7.5]]) {
            phases.push(insulator(m, s * l, y, 4.5));
        }
    }
    for (const [cx, cz] of m.far ? CORNERS.filter((_, i) => i % 2 === 0) : CORNERS) {
        m.angle([cx * 0.9, 56, cz * 0.9], [0, 60, 0], 0.18, UP);
    }
    const earths: Vec3[] = [];
    for (const s of [-1, 1]) {
        m.angle([s * 0.9, 56, 0.9], [s * 4, 58.5, 0], 0.2, UP);
        m.angle([s * 0.9, 56, -0.9], [s * 4, 58.5, 0], 0.2, UP);
        earths.push([s * 4, 58.5, 0]);
    }
    return { positions: m.positions, tones: m.tones, phases, earths, heightM: 60, radiusM: 2.8 };
}

const byXY = (p: Vec3, q: Vec3) => p[0] - q[0] || p[1] - q[1];

/** The templates of each level of detail, built on first use: [near, far]. */
const templates: Array<MastTemplate[] | undefined> = [undefined, undefined];
const poles: Array<MastTemplate[] | undefined> = [undefined, undefined];

const sorted = (ts: MastTemplate[]): MastTemplate[] => {
    for (const t of ts) {
        t.phases.sort(byXY);
        t.earths.sort(byXY);
    }
    return ts;
};

/** Each PoleMaterial's pole; untagged is wood. `far` for the far level of detail. */
export function poleTemplates(far = false): readonly MastTemplate[] {
    const k = far ? 1 : 0;
    if (poles[k] === undefined) {
        const wood = mastTemplates(far)[MastClass.Pole];
        poles[k] = [wood, wood, ...sorted([concretePole(far), steelPole(far), latticePole(far)])];
    }
    return poles[k];
}

/** The shape a mast stands as: its class's, a pole's by its material. */
export function mastTemplate(m: PplMast, far = false): MastTemplate {
    return m.cls === MastClass.Pole && m.material ? poleTemplates(far)[m.material] : mastTemplates(far)[m.cls];
}

/** The shape of each MastClass. `far` for the far level of detail: same conductors, about a quarter the triangles. */
export function mastTemplates(far = false): readonly MastTemplate[] {
    const k = far ? 1 : 0;
    if (templates[k] === undefined) {
        templates[k] = sorted([pole(far), tube(far), donau(far), tallLattice(far)]);
    }
    return templates[k];
}

/**
 * The second cross-arm of a junction mast, for the branch line: lower than
 * the mast's own arms so the two sets of wires keep apart, drawn turned to
 * the branch (PplMast.branch). Mast-local like a MastTemplate, no shaft.
 */
function branchArm(cls: MastClass, far = false): MastTemplate {
    const m = new Builder(far);
    const phases: Vec3[] = [];
    const earths: Vec3[] = [];
    let heightM = 0;
    if (cls === MastClass.Pole) {
        const y = 9;
        m.angle([-1.2, y, 0], [1.2, y, 0], 0.1, UP);
        for (const x of [-1.05, 0, 1.05]) {
            m.prism([x, y, 0], [x, y + 0.4, 0], 0.08, 0.08, 4, MastTone.Insulator);
            phases.push([x, y + 0.4, 0]);
        }
        heightM = y + 0.4;
    } else if (cls === MastClass.Tube) {
        const arm = trussArm(m, tubeWidth, 20, 1.6);
        phases.push(...arm.phases);
        earths.push(...arm.earths);
        heightM = 22;
    } else {
        // A lattice pylon: one wide arm pair, three strings a side, an earth wire on each tip.
        const tall = cls === MastClass.TallLattice;
        const y = tall ? 28 : 23, len = tall ? 12 : 11;
        const wf = tall ? (h: number) => 4 + (0.9 - 4) * h / 56 : (h: number) => 3.2 + (0.8 - 3.2) * h / 40;
        arms(m, wf, y, len);
        for (const s of [-1, 1]) {
            for (const x of [len * 0.4, len * 0.68, len * 0.95]) {
                phases.push(insulator(m, s * x, y, 3.5));
            }
            m.angle([s * len, y, 0], [s * len, y + 1.2, 0], 0.15, UP);
            earths.push([s * len, y + 1.2, 0]);
        }
        heightM = y + 2.4;
    }
    return { positions: m.positions, tones: m.tones, phases, earths, heightM, radiusM: 0 };
}

const branchTemplates: Array<MastTemplate[] | undefined> = [undefined, undefined];

/** The branch arm (see branchArm) for each MastClass, at either level of detail. */
export function branchArmTemplates(far = false): readonly MastTemplate[] {
    const k = far ? 1 : 0;
    if (branchTemplates[k] === undefined) {
        branchTemplates[k] = sorted([MastClass.Pole, MastClass.Tube, MastClass.Lattice, MastClass.TallLattice].map(c => branchArm(c, far)));
    }
    return branchTemplates[k];
}

/** A mast's placement in the tile's own axes: origin, across, up and along. */
export interface Placement {
    o: Vec3;
    x: Vec3;
    y: Vec3;
    z: Vec3;
    /** Metres the mast is raised by (PplMast.extendM). */
    ext: number;
}

export function place(tile: PplTile, m: PplMast): Placement {
    const { a, b, up } = tile.frame;
    const du = Math.cos(m.heading), dv = Math.sin(m.heading);
    const along: Vec3 = [a[0] * du + b[0] * dv, a[1] * du + b[1] * dv, a[2] * du + b[2] * dv];
    // Across is along turned a quarter toward -a: x, up and along are right-handed.
    const across: Vec3 = [-a[0] * dv + b[0] * du, -a[1] * dv + b[1] * du, -a[2] * dv + b[2] * du];
    const o: Vec3 = [
        a[0] * m.u + b[0] * m.v + up[0] * m.h,
        a[1] * m.u + b[1] * m.v + up[1] * m.h,
        a[2] * m.u + b[2] * m.v + up[2] * m.h,
    ];
    return { o, x: across, y: [up[0], up[1], up[2]], z: along, ext: m.extendM ?? 0 };
}

/**
 * A mast-local point in the tile. An extended mast stands raised out of the
 * ground by its extension, more of its sunken lower body showing (MAST_SINK_M).
 */
const apply = (p: Placement, l: Vec3): Vec3 => {
    const y = l[1] + p.ext;
    return [
        p.o[0] + p.x[0] * l[0] + p.y[0] * y + p.z[0] * l[2],
        p.o[1] + p.x[1] * l[0] + p.y[1] * y + p.z[1] * l[2],
        p.o[2] + p.x[2] * l[0] + p.y[2] * y + p.z[2] * l[2],
    ];
};

/** Sag at mid-span as a share of the span's length. */
export const SAG_RATIO = 0.03;
/** Straight pieces each wire is drawn in. */
export const WIRE_SEGMENTS = 8;

export interface PowerGeometry {
    /** Mast triangles, metres in the tile's own axes. */
    positions: Float32Array;
    /** Flat face normals, one per vertex. */
    normals: Float32Array;
    tones: Uint8Array;
    /** Wire line segments (pairs of points), metres in the tile's own axes. */
    wires: Float32Array;
    /** Highest mast top above its ground, for culling. */
    maxHeightM: number;
}

/**
 * Pair the hanging points of two masts' sets of the same kind: by position
 * across the line, as many as the smaller set has. A line stepping between
 * classes keeps its outer conductors outer.
 */
function pairs(p: readonly Vec3[], q: readonly Vec3[]): Array<[Vec3, Vec3]> {
    const n = Math.min(p.length, q.length);
    const pick = (s: readonly Vec3[]) => s.length === n
        ? s
        : Array.from({ length: n }, (_, i) => s[Math.round(n === 1 ? (s.length - 1) / 2 : i * (s.length - 1) / (n - 1))]);
    const ps = pick(p), qs = pick(q);
    return ps.map((v, i) => [v, qs[i]]);
}

/**
 * The heading a junction's branch arm is drawn at: square to the mast or in
 * line with its main arm, whichever is nearer the branch line (PplMast.branch),
 * as real junction masts are built.
 */
export function branchArmHeading(m: PplMast): number {
    const rel = m.branch! - m.heading;
    return m.heading + Math.round(rel / (Math.PI / 2)) * Math.PI / 2;
}

/** How far a junction's jumper hangs below the straight line between its ends, metres. */
const JUMPER_SAG_M = 0.6;

/** A tile's masts and wires in its own axes. */
/**
 * A tile's masts as one triangle soup in the tile's axes, at the near level
 * of detail or the `far` one.
 */
export function buildMastGeometry(tile: PplTile, far = false): Pick<PowerGeometry, 'positions' | 'normals' | 'tones' | 'maxHeightM'> {
    let verts = 0;
    const branchLod = branchArmTemplates(far);
    // Each mast's pieces: its own template, and a junction's branch arm turned to the branch.
    const pieces: Array<[MastTemplate, PplMast]> = [];
    for (const m of tile.masts) {
        pieces.push([mastTemplate(m, far), m]);
        if (m.branch !== undefined) {
            pieces.push([branchLod[m.cls], { ...m, heading: branchArmHeading(m) }]);
        }
    }
    for (const [t] of pieces) {
        verts += t.positions.length / 3;
    }
    const positions = new Float32Array(verts * 3);
    const normals = new Float32Array(verts * 3);
    const tones = new Uint8Array(verts);
    let at = 0;
    let maxHeightM = 0;
    for (const [t, m] of pieces) {
        maxHeightM = Math.max(maxHeightM, t.heightM + (m.extendM ?? 0));
        const p = place(tile, m);
        for (let i = 0; i < t.positions.length; i += 9) {
            const A = apply(p, [t.positions[i], t.positions[i + 1], t.positions[i + 2]]);
            const B = apply(p, [t.positions[i + 3], t.positions[i + 4], t.positions[i + 5]]);
            const C = apply(p, [t.positions[i + 6], t.positions[i + 7], t.positions[i + 8]]);
            const n = norm(cross(sub(B, A), sub(C, A)));
            for (const [k, V] of [A, B, C].entries()) {
                positions.set(V, (at + k) * 3);
                normals.set(n, (at + k) * 3);
                tones[at + k] = t.tones[i / 3 + k];
            }
            at += 3;
        }
    }
    return { positions, normals, tones, maxHeightM };
}

/** A tile's masts (near level of detail) and wires, in the tile's axes. */
export function buildPowerGeometry(tile: PplTile): PowerGeometry {
    const branch = branchArmTemplates();
    const wire: number[] = [];
    const up = tile.frame.up;
    for (const s of tile.spans) {
        // An end on a junction's branch arm hangs from it, turned to the branch.
        const end = (m: PplMast): [Placement, MastTemplate] => m.arm === 1 && m.branch !== undefined
            ? [place(tile, { ...m, heading: branchArmHeading(m) }), branch[m.cls]]
            : [place(tile, m), mastTemplate(m)];
        const [pf, tf] = end(s.from), [pt, tt] = end(s.to);
        // Each end's conductors in the tile, ordered across the span (left to
        // right looking along it, then bottom up): the masts may face either
        // way along the line, and ordering by their own x would cross the
        // wires of a mast turned the other way.
        const along = norm(sub(pt.o, pf.o));
        const side = cross(along, [up[0], up[1], up[2]]);
        const across = (ps: readonly Vec3[], pl: Placement): Vec3[] => ps.map(l => apply(pl, l))
            // Lateral offsets to the decimetre, so conductors stacked over one another tie and sort by height.
            .sort((a, b) => Math.round(dot(sub(a, pl.o), side) * 10) - Math.round(dot(sub(b, pl.o), side) * 10)
                || dot(sub(a, pl.o), [up[0], up[1], up[2]]) - dot(sub(b, pl.o), [up[0], up[1], up[2]]));
        const strung = [
            ...pairs(across(tf.phases, pf), across(tt.phases, pt)),
            ...pairs(across(tf.earths, pf), across(tt.earths, pt)),
        ];
        for (const [A, B] of strung) {
            const sag = SAG_RATIO * Math.hypot(...sub(B, A));
            let prev = A;
            for (let k = 1; k <= WIRE_SEGMENTS; k++) {
                const f = k / WIRE_SEGMENTS;
                const drop = 4 * sag * f * (1 - f);
                const P = add(lerp(A, B, f), [up[0], up[1], up[2]], -drop);
                wire.push(...prev, ...P);
                prev = P;
            }
        }
    }
    // A junction's jumpers: each branch-arm conductor tied up to a main-arm
    // one, paired in order along the branch arm (and then along the main arm)
    // so no two jumpers cross; outer conductors to outer.
    for (const m of tile.masts) {
        if (m.branch === undefined) {
            continue;
        }
        const pm = place(tile, m), pb = place(tile, { ...m, heading: branchArmHeading(m) });
        const order = (ps: readonly Vec3[], pl: Placement): Vec3[] => ps.map(l => apply(pl, l))
            .sort((a, b) => Math.round(dot(sub(a, pm.o), pb.x) * 10) - Math.round(dot(sub(b, pm.o), pb.x) * 10)
                || dot(sub(a, pm.o), pm.x) - dot(sub(b, pm.o), pm.x));
        for (const [A, B] of pairs(order(branch[m.cls].phases, pb), order(mastTemplate(m).phases, pm))) {
            let prev = A;
            for (let k = 1; k <= WIRE_SEGMENTS; k++) {
                const f = k / WIRE_SEGMENTS;
                const P = add(lerp(A, B, f), [up[0], up[1], up[2]], -JUMPER_SAG_M * 4 * f * (1 - f));
                wire.push(...prev, ...P);
                prev = P;
            }
        }
    }
    return { ...buildMastGeometry(tile), wires: new Float32Array(wire) };
}
