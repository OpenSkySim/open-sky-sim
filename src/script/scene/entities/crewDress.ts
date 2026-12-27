/**
 * The Russian navy's dress, worn over the pilot figure (pilotFigure.ts) by the
 * ship's company (shipCrew.ts): a sailor's black working jacket, open at the
 * neck over the striped undershirt, with its yellow name tapes, a badge on
 * the left sleeve and the soft peaked cap, or the navy blue jumper with the
 * wide collar edged in white, number tag, belt and beret; an officer's white
 * collar and tie, buttons, shoulder boards, sleeve rings and peaked cap; a
 * cook's white cap over the striped undershirt. The men who work on the
 * aircraft wear dark blue or charcoal overalls, a thick dark jacket over dark or
 * camouflage trousers.
 *
 * Each piece is laid out by eye along the standing (bind) figure and dropped
 * onto the nearest face of its suit, and stays pinned to that face: so it bends
 * with the suit in every pose, and fills out with its wearer's build. The caps
 * follow the head.
 */
import * as THREE from 'three';
import { PILOT_BONES } from './pilotBody';

export type CrewDressKind = 'sailor' | 'jumper' | 'officer' | 'cook' | 'overalls' | 'overalls_dark' | 'overalls_helmet' | 'jacket' | 'jacket_camo';

/** Who has their hair cropped short, rather than a pilot's. */
export function croppedHead(kind: CrewDressKind | undefined): boolean {
    return kind !== undefined && kind !== 'officer' && kind !== 'cook';
}

/** The dress's own colours, as they look at noon; the suit under it takes its wearer's (PilotLook.suit). */
const COLOURS = {
    /** The working dress's seams and edges, a shade off its black. */
    cloth: '#272b34',
    tape: '#d8c02a',
    white: '#dcdcd6',
    stripe: '#2b4a80',
    black: '#14161a',
    navy: '#1d2536',
    /** The jumper's wide collar, a shade lighter than its navy. */
    jumperCollar: '#192644',
    gold: '#c19a3c',
    /** The overalls' seams, pockets and collar. */
    seam: '#18233d',
    seamDark: '#1f2124',
    /** The thick jacket, its collar and trim. */
    coat: '#20242d',
    fur: '#12141a',
    knit: '#191b21',
    helmet: '#c9cac6',
    /** Camouflage, on green (shipCrew.ts CREW_CLOTHES). */
    camoDark: '#262e1d',
    camoBrown: '#4a3b28',
    camoLight: '#7d8058',
};
type Colour = keyof typeof COLOURS;
type P3 = readonly [number, number, number];

const HEAD = PILOT_BONES.indexOf('Head');
/** The head's pivot in the bind pose, a little back to the middle of the skull. */
const SKULL: P3 = [0, 1.527, 0.034];

/**
 * A corner of the dress: `p` in the bind pose. On the suit it is pinned to a
 * face (its first corner's index), at `bary` on it and `out` m off it; on the
 * cap `face` is -1 and it goes with the head.
 */
interface Corner { p: THREE.Vector3; face: number; bary: THREE.Vector3; out: number }

/** The dress's corners, three to a face, by colour. */
export type DressCut = { colour: string; corners: Corner[] }[];

/** The suit's corners' smooth normals: every face about a spot has its say, so that what lies off the suit has no cracks. */
class SmoothNormals {
    /** Which spot each corner is at. */
    private readonly spot: Uint16Array;
    private readonly sums: Float32Array;

    constructor(body: THREE.BufferGeometry) {
        const pos = body.getAttribute('position');
        const spots = new Map<string, number>();
        this.spot = new Uint16Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
            const key = [pos.getX(i), pos.getY(i), pos.getZ(i)].map(v => Math.round(v * 1e4)).join();
            if (!spots.has(key)) spots.set(key, spots.size);
            this.spot[i] = spots.get(key)!;
        }
        this.sums = new Float32Array(spots.size * 3);
    }

    /** From the faces' normals as `body` is bent now. */
    refresh(body: THREE.BufferGeometry): void {
        const n = body.getAttribute('normal').array, sums = this.sums;
        sums.fill(0);
        for (let i = 0; i < this.spot.length; i++) {
            const o = this.spot[i] * 3;
            for (let k = 0; k < 3; k++) sums[o + k] += n[i * 3 + k];
        }
        for (let o = 0; o < sums.length; o += 3) {
            const len = Math.hypot(sums[o], sums[o + 1], sums[o + 2]) || 1;
            for (let k = 0; k < 3; k++) sums[o + k] /= len;
        }
    }

    /** `corner` on the suit `body` as bent (refresh first), into `out`. */
    place(body: THREE.BufferGeometry, corner: Corner, out: THREE.Vector3): THREE.Vector3 {
        const pos = body.getAttribute('position').array, sums = this.sums;
        const { face, bary } = corner;
        out.set(0, 0, 0);
        let nx = 0, ny = 0, nz = 0;
        for (let k = 0; k < 3; k++) {
            const u = k === 0 ? bary.x : k === 1 ? bary.y : bary.z;
            const i = (face + k) * 3, o = this.spot[face + k] * 3;
            out.x += u * pos[i]; out.y += u * pos[i + 1]; out.z += u * pos[i + 2];
            nx += u * sums[o]; ny += u * sums[o + 1]; nz += u * sums[o + 2];
        }
        const off = corner.out / (Math.hypot(nx, ny, nz) || 1);
        out.x += nx * off; out.y += ny * off; out.z += nz * off;
        return out;
    }
}

/** The suit in its bind pose, to lay things on. */
class SuitSurface {
    private readonly tri = new THREE.Triangle();
    private readonly q = new THREE.Vector3();
    private readonly normals: SmoothNormals;

    constructor(private readonly body: THREE.BufferGeometry) {
        this.normals = new SmoothNormals(body);
        this.normals.refresh(body);
    }

    /** How much of face `f` `on`'s bones move (0..3). */
    private share(f: number, on: readonly string[]): number {
        const b = this.body.getAttribute('_skin_bones'), w = this.body.getAttribute('_skin_weights');
        let s = 0;
        for (let i = f; i < f + 3; i++) for (let k = 0; k < 3; k++) if (on.includes(PILOT_BONES[Math.round(b.getComponent(i, k))])) s += w.getComponent(i, k);
        return s;
    }

    /** The suit's faces (their first corners' indices). */
    faces(): number[] {
        return Array.from({ length: this.body.getAttribute('position').count / 3 }, (_, i) => i * 3);
    }

    /** Whether `on`'s bones move most of face `f`. */
    mostly(f: number, on: readonly string[]): boolean {
        return this.share(f, on) >= 1.5;
    }

    /** The point `bary` of face `f`, `out` m off it. */
    pin(f: number, bary: THREE.Vector3, out: number): Corner {
        const corner: Corner = { p: new THREE.Vector3(), face: f, bary: bary.clone(), out };
        this.normals.place(this.body, corner, corner.p);
        return corner;
    }

    /** The spot of the suit nearest `at`, `out` m off it; only on faces moved mostly by `on`'s bones. */
    drop(at: P3, out: number, on: readonly string[]): Corner {
        const seed = new THREE.Vector3(...at), pos = this.body.getAttribute('position');
        let best = Infinity;
        const corner: Corner = { p: new THREE.Vector3(), face: -1, bary: new THREE.Vector3(), out };
        for (let f = 0; f < pos.count; f += 3) {
            this.tri.setFromAttributeAndIndices(pos, f, f + 1, f + 2).closestPointToPoint(seed, this.q);
            const d = this.q.distanceToSquared(seed);
            if (d >= best || this.share(f, on) < 1.5 || !this.tri.getBarycoord(this.q, corner.bary)) continue;
            best = d;
            corner.face = f;
        }
        this.normals.place(this.body, corner, corner.p);
        return corner;
    }
}

const TRUNK = ['Pelvis', 'Torso', 'Head', 'UpperArmL', 'UpperArmR'];
const WAIST = ['Pelvis', 'Torso'];
const ARMS = ['UpperArmL', 'UpperArmR', 'ForearmL', 'ForearmR'];
const FACE_CORNERS = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/** Collects faces by colour. */
class Tailor {
    private readonly faces = new Map<Colour, Corner[]>();

    constructor(private readonly suit: SuitSurface) { }

    /** A face seen from the side `outward` points to. */
    face(colour: Colour, a: Corner, b: Corner, c: Corner, outward: THREE.Vector3): void {
        const n = b.p.clone().sub(a.p).cross(c.p.clone().sub(a.p));
        if (n.lengthSq() < 1e-14) return;
        let list = this.faces.get(colour);
        if (!list) this.faces.set(colour, list = []);
        list.push(a, ...(n.dot(outward) >= 0 ? [b, c] : [c, b]));
    }

    /** Rows of corners joined up, a colour for each gap between rows; outward from the body's upright middle line. */
    rows(rows: Corner[][], colours: (gap: number) => Colour, outward?: (at: THREE.Vector3) => THREE.Vector3): void {
        const mid = new THREE.Vector3();
        for (let r = 0; r + 1 < rows.length; r++) {
            for (let i = 0; i + 1 < rows[r].length; i++) {
                const q = [rows[r][i], rows[r][i + 1], rows[r + 1][i + 1], rows[r + 1][i]];
                mid.set(0, 0, 0);
                for (const c of q) mid.addScaledVector(c.p, 0.25);
                const out = outward ? outward(mid) : mid.clone().sub(new THREE.Vector3(0, 1.3, -0.01));
                this.face(colours(r), q[0], q[1], q[2], out);
                this.face(colours(r), q[0], q[2], q[3], out);
            }
        }
    }

    /** The suit's spot nearest `p`, `out` m off it. */
    onSuit(p: THREE.Vector3, out: number): Corner {
        return this.suit.drop([p.x, p.y, p.z], out, TRUNK);
    }

    /** A patch over the suit: `at(u, v)` for u, v in 0..1, dropped onto it. */
    patch(colour: Colour, nu: number, nv: number, out: number, at: (u: number, v: number) => P3, on: readonly string[] = TRUNK,
        outward?: (at: THREE.Vector3) => THREE.Vector3): void {
        const rows: Corner[][] = [];
        for (let j = 0; j <= nv; j++) {
            rows.push(Array.from({ length: nu + 1 }, (_, i) => this.suit.drop(at(i / nu, j / nv), out, on)));
        }
        this.rows(rows, () => colour, outward);
    }

    /** Between two lines of the suit, side by side, in bands from the first to the second. */
    bands(inner: readonly P3[], outer: readonly P3[], edges: readonly number[], colours: (band: number) => Colour, out: number, steps = 3): void {
        const along = (line: readonly P3[]) => {
            const points: P3[] = [];
            for (let i = 0; i + 1 < line.length; i++) for (let k = 0; k < steps; k++) points.push(mix(line[i], line[i + 1], k / steps));
            return [...points, line[line.length - 1]];
        };
        const a = along(inner), b = along(outer);
        this.rows(edges.map(e => a.map((p, i) => this.suit.drop(mix(p, b[i], e), out, TRUNK))), colours);
    }

    /** A point of the cap: `x`, `y`, `z` from the middle of the skull. */
    cap(x: number, y: number, z: number): Corner {
        return { p: new THREE.Vector3(SKULL[0] + x, SKULL[1] + y, SKULL[2] + z), face: -1, bary: new THREE.Vector3(), out: 0 };
    }

    /** Rings about the skull, each [across, along, height, rise to the front], joined up; the last closed over with a lid. */
    capRings(rings: readonly (readonly [number, number, number, number])[], colours: (gap: number) => Colour, lid: Colour, sides = 14): void {
        const rows = rings.map(([rx, rz, y, rise]) => Array.from({ length: sides + 1 }, (_, i) => {
            const a = (i % sides) / sides * Math.PI * 2;
            return this.cap(rx * Math.sin(a), y + rise * Math.cos(a), rz * Math.cos(a));
        }));
        const from = this.cap(0, 0.2, 0).p;
        this.rows(rows, colours, at => at.clone().sub(from));
        const last = rows[rows.length - 1], [, , y] = rings[rings.length - 1];
        const top = this.cap(0, y + 0.006, 0);
        for (let i = 0; i < sides; i++) this.face(lid, last[i], last[i + 1], top, UP);
    }

    /** A flat piece of the cap: its corners in order round it. */
    capPlate(colour: Colour, points: readonly P3[], outward: THREE.Vector3): void {
        const c = points.map(p => this.cap(...p));
        for (let i = 1; i + 1 < c.length; i++) this.face(colour, c[0], c[i], c[i + 1], outward);
    }

    /**
     * A garment as thick as `thick` says over the arms and the trunk, from
     * `hem` (its height) up to `neck`: the suit's own faces, cut off level
     * there and stood off the suit, closed in at the edges.
     */
    shell(colour: Colour, hem: number, neck: number, thick: (p: THREE.Vector3) => number): void {
        const { suit } = this;
        const key = (p: THREE.Vector3) => p.toArray().map(v => Math.round(v * 2e3)).join();
        const edges = new Map<string, { n: number; a: [Corner, Corner]; b: [Corner, Corner] }>();
        for (const f of suit.faces()) {
            let poly = FACE_CORNERS.map(b => suit.pin(f, b, 0));
            // Level cuts: what is over the hem (the arms hang below it whole), and under the neck.
            for (const [level, side] of [[hem, 1], [neck, -1]]) {
                if (side > 0 && suit.mostly(f, ARMS)) continue;
                const next: Corner[] = [];
                poly.forEach((a, i) => {
                    const b = poly[(i + 1) % poly.length];
                    const da = (a.p.y - level) * side, db = (b.p.y - level) * side;
                    if (da >= 0) next.push(a);
                    if ((da > 0 && db < 0) || (da < 0 && db > 0)) next.push(suit.pin(f, a.bary.clone().lerp(b.bary, da / (da - db)), 0));
                });
                poly = next;
            }
            if (poly.length < 3) continue;
            const outer = poly.map(c => suit.pin(f, c.bary, thick(c.p)));
            const inner = poly.map(c => suit.pin(f, c.bary, 0.002));
            const outward = new THREE.Vector3().subVectors(poly[1].p, poly[0].p).cross(new THREE.Vector3().subVectors(poly[2].p, poly[0].p));
            for (let i = 1; i + 1 < outer.length; i++) this.face(colour, outer[0], outer[i], outer[i + 1], outward);
            poly.forEach((a, i) => {
                const j = (i + 1) % poly.length, k = [key(a.p), key(poly[j].p)];
                if (k[0] === k[1]) return;
                const e = edges.get(k.sort().join('|'));
                if (e) e.n++;
                else edges.set(k.join('|'), { n: 1, a: [inner[i], outer[i]], b: [inner[j], outer[j]] });
            });
        }
        // An edge of one face only is the garment's: closed in to the suit, seen from either side.
        for (const { n, a, b } of edges.values()) {
            if (n > 1) continue;
            for (const side of [UP, DOWN]) {
                this.face(colour, a[0], b[0], b[1], side);
                this.face(colour, a[0], b[1], a[1], side);
            }
        }
    }

    /** Blotches over the suit below `top`, by `colours` at a spot (undefined: the cloth itself); each face in `n` by `n` bits. */
    blotches(top: number, n: number, colours: (p: THREE.Vector3) => Colour | undefined): void {
        const { suit } = this, mid = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), outward = new THREE.Vector3();
        for (const f of suit.faces()) {
            const whole = FACE_CORNERS.map(c => suit.pin(f, c, 0));
            if (whole.every(c => c.p.y > top)) continue;
            outward.crossVectors(a.subVectors(whole[1].p, whole[0].p), b.subVectors(whole[2].p, whole[0].p));
            const at = (i: number, j: number) => suit.pin(f, new THREE.Vector3(1 - (i + j) / n, i / n, j / n), 0.003);
            for (let i = 0; i < n; i++) for (let j = 0; i + j < n; j++) {
                const bits = [[at(i, j), at(i + 1, j), at(i, j + 1)]];
                if (i + j < n - 1) bits.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
                for (const t of bits) {
                    mid.copy(t[0].p).add(t[1].p).add(t[2].p).divideScalar(3);
                    const colour = mid.y < top + 0.03 ? colours(mid) : undefined;
                    if (colour) this.face(colour, t[0], t[1], t[2], outward);
                }
            }
        }
    }

    done(): DressCut {
        return [...this.faces].map(([colour, corners]) => ({ colour: COLOURS[colour], corners }));
    }
}

/** A sailor's hair, cropped short: its colour, the scalp showing through, and how much of its height over the temples (m) a pilot's keeps. */
export const CROPPED_HAIR_COLOUR = '#6a503f';
const CROPPED = 0.86, CROPPED_FROM_M = 0.17;

/** The pilot figure's hair (its own frame, the head's pivot at the origin) cropped short. */
export function croppedHair(hair: THREE.BufferGeometry): THREE.BufferGeometry {
    const cropped = hair.clone(), pos = cropped.getAttribute('position');
    // The hair on the sides is clipped already, close to the skin: only the top comes down.
    for (let i = 0; i < pos.count; i++) {
        const over = pos.getY(i) - CROPPED_FROM_M;
        if (over > 0) pos.setY(i, CROPPED_FROM_M + over * CROPPED);
    }
    cropped.computeVertexNormals();
    cropped.computeBoundingBox();
    cropped.computeBoundingSphere();
    return cropped;
}

const UP = new THREE.Vector3(0, 1, 0);
const AHEAD = new THREE.Vector3(0, 0, 1);
const DOWN = new THREE.Vector3(0, -1, 0);
const LEFT = new THREE.Vector3(1, 0, 0);

function mix(a: P3, b: P3, t: number): P3 {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** How far out the neck opening is at height `y` on the chest, the point of its V at `foot`. */
function neckHalf(y: number, foot: number): number {
    return y > 1.485 ? 0.066 : y > 1.40 ? 0.04 + (y - 1.40) / 0.085 * 0.026 : Math.max(0, (y - foot) / (1.40 - foot) * 0.04);
}

/** What shows in the neck opening, in level stripes from the point of the V up. */
function shirt(t: Tailor, colours: (row: number) => Colour, foot = 1.29): void {
    const y0 = foot - 0.01, y1 = 1.535, rows = Math.round((y1 - y0) / 0.017);
    for (let r = 0; r < rows; r++) {
        t.patch(colours(r), 4, 1, 0.006, (u, v) => {
            const y = y0 + (y1 - y0) * (r + v) / rows;
            const half = neckHalf(y, foot) + 0.012;
            return [(u * 2 - 1) * half, y, 0.13 - Math.max(0, y - 1.4) * 0.6];
        });
    }
}

const striped = (row: number): Colour => (row % 2 ? 'stripe' : 'white');

/** The jacket's collar, against its open neck: from the back of the neck round to the point on the chest. */
const COLLAR_IN: readonly P3[] = [[0, 1.545, -0.05], [0.05, 1.54, -0.035], [0.066, 1.52, 0.01], [0.06, 1.475, 0.055], [0.036, 1.42, 0.1], [0.006, 1.365, 0.12]];
const COLLAR_OUT: readonly P3[] = [[0, 1.485, -0.09], [0.06, 1.485, -0.08], [0.095, 1.48, -0.01], [0.1, 1.45, 0.05], [0.085, 1.395, 0.09], [0.03, 1.375, 0.115]];
const mirror = (line: readonly P3[]): P3[] => line.map(([x, y, z]) => [-x, y, z]);

/** The peak of a cap: `reach` m out ahead of the band's foot at `y`, seen from above and below. */
function peak(t: Tailor, colour: Colour, reach: number, y: number, drop: number): void {
    const at = (a: number, out: number, h: number) => t.cap((0.095 + out * 0.4) * Math.sin(a), h, (0.114 + out) * Math.cos(a));
    const angles = Array.from({ length: 7 }, (_, i) => (i / 6 - 0.5) * 2.1);
    const rows = [angles.map(a => at(a, 0, y)), angles.map(a => at(a, reach * Math.sqrt(Math.max(0, Math.cos(a * 1.5))), y - drop))];
    t.rows(rows, () => colour, () => UP);
    t.rows(rows, () => colour, () => DOWN);
}

/** The straps or boards on the shoulders. */
function shoulders(t: Tailor, colour: Colour): void {
    for (const side of [1, -1]) {
        t.patch(colour, 3, 1, 0.012, (u, v) => [side * (0.09 + 0.085 * u), 1.48 - 0.03 * u, -0.055 + 0.05 * v], TRUNK, () => UP);
    }
}

function sailor(t: Tailor): void {
    shirt(t, striped, 1.36);
    for (const side of [1, -1]) {
        t.bands(side > 0 ? COLLAR_IN : mirror(COLLAR_IN), side > 0 ? COLLAR_OUT : mirror(COLLAR_OUT), [0, 0.5, 1], () => 'cloth', 0.013);
    }
    // The zip down the front, the jacket's hem over the trousers, the shoulder straps.
    t.patch('cloth', 1, 8, 0.006, (u, v) => [(u - 0.5) * 0.012, 0.97 + 0.405 * v, 0.13]);
    t.patch('cloth', 20, 1, 0.012, (u, v) => {
        const a = u * Math.PI * 2;
        return [0.18 * Math.sin(a), 0.945 + 0.035 * v, 0.14 * Math.cos(a)];
    }, WAIST);
    shoulders(t, 'cloth');
    for (const side of [1, -1]) {
        for (const v0 of [0.06, 0.8]) {
            t.patch('white', 3, 1, 0.0145, (u, v) => [side * (0.09 + 0.085 * u), 1.48 - 0.03 * u, -0.055 + 0.05 * (v0 + 0.14 * v)], TRUNK, () => UP);
        }
    }
    // A name tape on each side of the chest: yellow edge, yellow letters on black.
    for (const x of [-0.063, 0.063]) {
        const tape = (colour: Colour, w: number, h: number, out: number) =>
            t.patch(colour, 4, 1, out, (u, v) => [x + (u - 0.5) * w, 1.3 + (v - 0.5) * h, 0.11]);
        tape('tape', 0.076, 0.03, 0.007);
        tape('black', 0.069, 0.022, 0.0095);
        tape('tape', 0.056, 0.009, 0.012);
    }
    // A gold badge on black on the left sleeve.
    t.patch('black', 3, 1, 0.008, (u, v) => [0.28, 1.24 + 0.04 * v, -0.07 + 0.075 * u], ['UpperArmL'], () => LEFT);
    t.patch('gold', 1, 1, 0.011, (u, v) => [0.28, 1.248 + 0.022 * v, -0.047 + 0.028 * u], ['UpperArmL'], () => LEFT);
    // The soft cap: round, a little higher in front, with its peak and the gold badge.
    t.capRings([[0.093, 0.113, 0.16, 0], [0.098, 0.117, 0.19, 0.003], [0.096, 0.113, 0.228, 0.01], [0.074, 0.088, 0.262, 0.008]], () => 'black', 'black');
    peak(t, 'black', 0.068, 0.166, 0.018);
    t.capPlate('gold', [[-0.013, 0.2, 0.121], [0, 0.187, 0.121], [0.013, 0.2, 0.121], [0.01, 0.216, 0.121], [0, 0.223, 0.121], [-0.01, 0.216, 0.121]], AHEAD);
}

/** The wide collar: round the neck and down to the chest, square across the back. */
const WIDE_IN: readonly P3[] = [[0, 1.545, -0.05], [0.05, 1.54, -0.035], [0.066, 1.52, 0.01], [0.06, 1.475, 0.055], [0.036, 1.42, 0.1], [0.004, 1.335, 0.12]];
const WIDE_OUT: readonly P3[] = [[0, 1.34, -0.14], [0.125, 1.345, -0.13], [0.155, 1.46, -0.04], [0.14, 1.45, 0.04], [0.1, 1.4, 0.1], [0.012, 1.315, 0.12]];

/** The jumper: striped shirt in the neck, the wide collar with its three white lines, a number tag, the belt; a beret. */
function jumper(t: Tailor): void {
    shirt(t, striped, 1.33);
    for (const side of [1, -1]) {
        t.bands(side > 0 ? WIDE_IN : mirror(WIDE_IN), side > 0 ? WIDE_OUT : mirror(WIDE_OUT),
            [0, 0.35, 0.66, 0.71, 0.77, 0.82, 0.88, 0.93, 1], band => (band === 2 || band === 4 || band === 6 ? 'white' : 'jumperCollar'), 0.013, 4);
    }
    // The number on the left of the chest: black figures on a white tag.
    t.patch('white', 4, 1, 0.009, (u, v) => [0.026 + 0.108 * u, 1.228 + 0.04 * v, 0.11]);
    for (const x of [0.04, 0.07, 0.1]) t.patch('black', 1, 1, 0.0115, (u, v) => [x + 0.017 * u, 1.237 + 0.022 * v, 0.11]);
    t.patch('black', 24, 1, 0.012, (u, v) => {
        const a = u * Math.PI * 2;
        return [0.18 * Math.sin(a), 0.995 + 0.042 * v, 0.14 * Math.cos(a)];
    }, WAIST);
    t.patch('gold', 2, 1, 0.017, (u, v) => [(u - 0.5) * 0.056, 0.997 + 0.038 * v, 0.14], WAIST);
    // The beret, pulled over to one side, its badge in front.
    const ring = (rx: number, rz: number, y: number, over: number) => Array.from({ length: 15 }, (_, i) => {
        const a = (i % 14) / 14 * Math.PI * 2;
        return t.cap(rx * Math.sin(a) - over, y + 0.012 * Math.cos(a) + over * 0.5 * Math.sin(a), rz * Math.cos(a) - over * 0.4);
    });
    const middle = t.cap(0, 0.2, 0).p, rows = [ring(0.095, 0.115, 0.165, 0), ring(0.097, 0.117, 0.185, 0), ring(0.122, 0.138, 0.225, 0.012), ring(0.11, 0.125, 0.252, 0.016), ring(0.0001, 0.0001, 0.264, 0.012)];
    t.rows(rows, () => 'black', at => at.clone().sub(middle));
    t.capPlate('gold', [[-0.012, 0.196, 0.13], [0, 0.183, 0.128], [0.012, 0.196, 0.13], [0, 0.212, 0.134]], AHEAD);
}

function officer(t: Tailor): void {
    shirt(t, () => 'white');
    // The shirt's collar round the neck, and the tie.
    t.patch('white', 14, 1, 0.009, (u, v) => {
        const a = u * Math.PI * 2;
        return [0.075 * Math.sin(a), 1.5 + 0.045 * v, 0.08 * Math.cos(a)];
    });
    t.patch('black', 1, 6, 0.016, (u, v) => {
        const y = 1.265 + 0.24 * v;
        return [(u - 0.5) * (0.04 - 0.016 * v), y, 0.13 - Math.max(0, y - 1.4) * 0.6];
    });
    shoulders(t, 'gold');
    // Two rows of buttons; two rings on each cuff.
    for (const x of [-0.05, 0.05]) {
        for (const y of [1.24, 1.16, 1.08]) t.patch('gold', 1, 1, 0.009, (u, v) => [x + (u - 0.5) * 0.02, y + (v - 0.5) * 0.02, 0.12]);
    }
    for (const side of [1, -1]) {
        const arm = side > 0 ? 'ForearmL' : 'ForearmR';
        for (const y of [0.9, 0.925]) {
            const x = side * 0.228;
            t.patch('gold', 10, 1, 0.007, (u, v) => {
                const a = u * Math.PI * 2;
                return [x + 0.07 * Math.sin(a), y + 0.012 * v, -0.005 + 0.07 * Math.cos(a)];
            }, [arm], at => at.clone().sub(new THREE.Vector3(x, at.y, -0.005)));
        }
    }
    // The peaked cap: a black band, a wide crown rising to the front, piped white; the badge and the peak.
    t.capRings([[0.094, 0.114, 0.165, 0], [0.095, 0.115, 0.208, 0.004], [0.096, 0.116, 0.214, 0.005], [0.132, 0.15, 0.262, 0.028], [0.124, 0.142, 0.274, 0.028]],
        gap => (gap === 0 ? 'black' : gap === 1 ? 'white' : 'navy'), 'navy');
    t.capPlate('gold', [[-0.02, 0.185, 0.114], [0.02, 0.185, 0.114], [0.02, 0.21, 0.121], [0, 0.235, 0.14], [-0.02, 0.21, 0.121]], AHEAD);
    peak(t, 'black', 0.055, 0.17, 0.02);
}

function cook(t: Tailor): void {
    shirt(t, striped);
    t.capRings([[0.094, 0.114, 0.165, 0], [0.095, 0.115, 0.215, 0], [0.112, 0.13, 0.25, 0], [0.105, 0.122, 0.3, 0]], () => 'white', 'white');
}

/** Woodland blotches: dark, brown and light on the green, a hand or two across. */
function camouflage(p: THREE.Vector3): Colour | undefined {
    const wave = (a: number, b: number, c: number, s: number) =>
        Math.sin(p.x * a + p.y * b + s) + Math.sin(p.y * a * 0.8 - p.z * c + s * 2.1) + Math.sin(p.z * b + p.x * c * 1.3 - p.y * 9 + s * 0.7);
    if (wave(31, 24, 27, 0.4) > 0.75) return 'camoDark';
    if (wave(26, 33, 30, 2.9) > 1.0) return 'camoBrown';
    if (wave(35, 28, 24, 5.1) > 1.25) return 'camoLight';
    return undefined;
}

/** A turned-down collar in `colour`, `out` m off the suit. */
function collar(t: Tailor, colour: Colour, out: number): void {
    for (const side of [1, -1]) {
        t.bands(side > 0 ? COLLAR_IN : mirror(COLLAR_IN), side > 0 ? COLLAR_OUT : mirror(COLLAR_OUT), [0, 0.5, 1], () => colour, out);
    }
}

/** A knitted hat, turned up at the edge. */
function knitHat(t: Tailor): void {
    t.capRings([[0.1, 0.12, 0.13, 0.012], [0.101, 0.121, 0.175, 0.012], [0.096, 0.116, 0.178, 0.012], [0.09, 0.108, 0.235, 0], [0.055, 0.066, 0.272, 0]],
        gap => (gap === 0 ? 'fur' : 'knit'), 'knit');
}

/** A soft cap with a peak. */
function softCap(t: Tailor, colour: Colour): void {
    t.capRings([[0.093, 0.113, 0.16, 0], [0.098, 0.117, 0.19, 0.003], [0.096, 0.113, 0.228, 0.01], [0.074, 0.088, 0.262, 0.008]], () => colour, colour);
    peak(t, colour, 0.068, 0.166, 0.018);
}

/** Overalls: zipped up, pockets on the chest and thighs, a belt, all in `seam`. */
function overalls(t: Tailor, seam: Colour): void {
    shirt(t, striped, 1.4);
    collar(t, seam, 0.013);
    t.patch(seam, 1, 10, 0.006, (u, v) => [(u - 0.5) * 0.014, 0.9 + 0.49 * v, 0.13]);
    t.patch(seam, 20, 1, 0.009, (u, v) => {
        const a = u * Math.PI * 2;
        return [0.18 * Math.sin(a), 1.0 + 0.035 * v, 0.14 * Math.cos(a)];
    }, WAIST);
    for (const x of [-0.07, 0.07]) t.patch(seam, 3, 2, 0.007, (u, v) => [x + (u - 0.5) * 0.07, 1.25 + 0.07 * v, 0.11]);
    for (const side of [1, -1]) {
        t.patch(seam, 2, 3, 0.008, (u, v) => [side * 0.2, 0.6 + 0.13 * v, -0.04 + 0.09 * u], [side > 0 ? 'ThighL' : 'ThighR'],
            () => new THREE.Vector3(side, 0, 0));
    }
}

/** The deck's ear defenders alone, as on a noise-protection set: a big black cup over each ear, a black band over the crown, no helmet, the head bare. */
function deckHelmet(t: Tailor): void {
    // How far the head (and the hair over the ear) stands out at height y (m from the skull's middle): the cup's inner face follows it.
    const SIDE_AT: [number, number][] = [[0.03, 0.04], [0.05, 0.054], [0.07, 0.064], [0.09, 0.075], [0.11, 0.083], [0.13, 0.086], [0.15, 0.086], [0.17, 0.084]];
    const sideAt = (y: number) => {
        if (y <= SIDE_AT[0][0]) return SIDE_AT[0][1];
        for (let i = 0; i + 1 < SIDE_AT.length; i++) {
            const [y0, x0] = SIDE_AT[i], [y1, x1] = SIDE_AT[i + 1];
            if (y <= y1) return x0 + (x1 - x0) * (y - y0) / (y1 - y0);
        }
        return SIDE_AT[SIDE_AT.length - 1][1];
    };
    const GAP = -0.002;
    for (const side of [1, -1]) {
        // Each ring: its height offset r about the ear's middle, and how far out it stands from the head (depth).
        // The cup covers the ear only: about 7 cm tall, centred on the ear at y 0.085.
        const EAR_Y = 0.125, EAR_Z = -0.005;
        /** The cup's front-to-back width, 20% more than its first size. */
        const CUP_WIDTH = 1.2;
        const ring = (r: number, depth: number) => Array.from({ length: 11 }, (_, i) => {
            const y = EAR_Y + r * Math.cos(i * Math.PI / 5);
            return t.cap(side * (sideAt(y) + GAP + depth), y, EAR_Z + r * 0.85 * CUP_WIDTH * Math.sin(i * Math.PI / 5));
        });
        const middle = t.cap(0, EAR_Y, EAR_Z).p, away = new THREE.Vector3(side, 0, 0);
        t.rows([ring(0.036, 0), ring(0.04, 0.012), ring(0.03, 0.024)], () => 'black', at => at.clone().sub(middle).setX(0).addScaledVector(away, 0.012));
        t.rows([ring(0.03, 0.024), ring(0.0001, 0.028)], () => 'black', () => away);
    }
    // The headband: over the hair from one cup to the other, a thin strip about 4 cm wide.
    // The crown's profile (m above the skull's middle) across the band, from the cup on one side to the other.
    const RIDGE: [number, number][] = [[0.104, 0.125], [0.098, 0.17], [0.086, 0.208], [0.07, 0.236], [0.052, 0.253], [0.03, 0.263], [0, 0.266]];
    const across = [...RIDGE.map(([x, y]) => [-x, y] as [number, number]), ...RIDGE.slice(0, -1).reverse().map(([x, y]) => [x, y] as [number, number])];
    const arc = (z: number) => across.map(([x, y]) => t.cap(x, y, z));
    const up = (at: THREE.Vector3) => at.clone().sub(new THREE.Vector3(SKULL[0], SKULL[1] + 0.1, SKULL[2]));
    t.rows([arc(-0.02), arc(0.02)], () => 'black', up);
    // A thin steel arm from the band down to each cup, as on the muffs in the photo.
    for (const side of [1, -1]) {
        const strip = (x1: number, y1: number, x2: number, y2: number) => [-0.006, 0.006].map(z => [t.cap(side * x1, y1, z), t.cap(side * x2, y2, z)]);
        t.rows(strip(0.081, 0.184, 0.1, 0.125), () => 'helmet', () => new THREE.Vector3(side, 0, 0));
    }
}

/** How thick the jacket is at `p`: padded over the trunk, less down the arms and up to the neck. */
function padding(p: THREE.Vector3): number {
    const arm = THREE.MathUtils.smoothstep(Math.abs(p.x), 0.16, 0.22);
    const trunk = 0.034 - 0.016 * THREE.MathUtils.smoothstep(p.y, 1.4, 1.5);
    return trunk + (0.014 + 0.008 * THREE.MathUtils.smoothstep(p.y, 0.9, 1.3) - trunk) * arm;
}

/** The thick dark jacket: a fur collar, a zip, two slanted pockets and a knitted hem. */
function jacket(t: Tailor): void {
    t.shell('coat', 0.88, 1.5, padding);
    // The collar stands round the neck, over the jacket's edge.
    const ring = (y: number, rx: number, rz: number, out: number) => Array.from({ length: 15 }, (_, i) => {
        const a = (i % 14) / 14 * Math.PI * 2;
        const c = t.cap(rx * Math.sin(a), y - SKULL[1], rz * Math.cos(a) - 0.045);
        return t.onSuit(c.p, out);
    });
    t.rows([ring(1.45, 0.11, 0.11, 0.028), ring(1.485, 0.095, 0.095, 0.036), ring(1.53, 0.08, 0.08, 0.034), ring(1.535, 0.07, 0.07, 0.008)],
        () => 'fur', at => at.clone().sub(new THREE.Vector3(0, 1.46, -0.01)));
    t.patch('fur', 1, 10, 0.038, (u, v) => [(u - 0.5) * 0.016, 0.89 + 0.55 * v, 0.13]);
    t.patch('fur', 20, 1, 0.037, (u, v) => {
        const a = u * Math.PI * 2;
        return [0.18 * Math.sin(a), 0.885 + 0.045 * v, 0.14 * Math.cos(a)];
    }, [...WAIST, 'ThighL', 'ThighR']);
    for (const side of [1, -1]) {
        t.patch('fur', 1, 3, 0.039, (u, v) => [side * (0.085 + 0.02 * u + 0.03 * (1 - v)), 1.0 + 0.11 * v, 0.12]);
    }
}

const CUTS: Record<CrewDressKind, (t: Tailor) => void> = {
    sailor, jumper, officer, cook,
    overalls: t => { overalls(t, 'seam'); knitHat(t); },
    overalls_dark: t => { overalls(t, 'seamDark'); knitHat(t); },
    overalls_helmet: t => { overalls(t, 'seam'); deckHelmet(t); },
    jacket: t => { jacket(t); knitHat(t); },
    jacket_camo: t => { t.blotches(0.9, 4, camouflage); jacket(t); softCap(t, 'knit'); },
};
const cut = new Map<CrewDressKind, DressCut>();

/** The dress as cut to the suit `body` (skinnableBodyGeometry, still in its bind pose); the same for every figure. */
export function crewDressCut(kind: CrewDressKind, body: THREE.BufferGeometry): DressCut {
    let made = cut.get(kind);
    if (!made) {
        const t = new Tailor(new SuitSurface(body));
        CUTS[kind](t);
        cut.set(kind, made = t.done());
    }
    return made;
}

/** One figure's own dress: meshes to hang on its suit's mesh, bent as the suit is. */
export class CrewDress {
    readonly meshes: THREE.Mesh[] = [];
    private readonly cut: DressCut;
    private readonly normals: SmoothNormals;
    private readonly headFromBind: THREE.Matrix4;
    private readonly head = new THREE.Matrix4();
    private readonly at = new THREE.Vector3();

    /** `suit` is the figure's own, still in its bind pose (`bind`, PILOT_BONES order); with `cap` false, bare-headed. */
    constructor(kind: CrewDressKind, private readonly suit: THREE.BufferGeometry, bind: readonly THREE.Matrix4[],
        material: (colour: string) => THREE.Material, cap = true) {
        this.cut = crewDressCut(kind, suit)
            .map(({ colour, corners }) => ({ colour, corners: cap ? corners : corners.filter(c => c.face >= 0) }))
            .filter(({ corners }) => corners.length > 0);
        this.normals = new SmoothNormals(suit);
        this.headFromBind = bind[HEAD].clone().invert();
        for (const { colour, corners } of this.cut) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flatMap(c => c.p.toArray()), 3));
            g.computeVertexNormals();
            g.computeBoundingSphere();
            this.meshes.push(new THREE.Mesh(g, material(colour)));
        }
    }

    /** Laid on the suit as it is bent now (PilotBodySkin.update first), the cap on the head at `poses`. */
    update(poses: readonly THREE.Matrix4[]): void {
        this.normals.refresh(this.suit);
        this.head.multiplyMatrices(poses[HEAD], this.headFromBind);
        this.cut.forEach(({ corners }, m) => {
            const g = this.meshes[m].geometry, pos = g.getAttribute('position');
            corners.forEach((c, i) => {
                if (c.face < 0) this.at.copy(c.p).applyMatrix4(this.head);
                else this.normals.place(this.suit, c, this.at);
                pos.setXYZ(i, this.at.x, this.at.y, this.at.z);
            });
            pos.needsUpdate = true;
            g.computeVertexNormals();
            g.computeBoundingSphere();
        });
    }
}
