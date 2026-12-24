/**
 * The Russian navy's dress, worn over the pilot figure (pilotFigure.ts) by the
 * ship's company (shipCrew.ts): a sailor's black working jacket, open at the
 * neck over the striped undershirt, with its yellow name tapes, the flag on
 * the left sleeve and the soft peaked cap; an officer's white
 * collar and tie, buttons, shoulder boards, sleeve rings and peaked cap; a
 * cook's white cap over the striped undershirt.
 *
 * Each piece is laid out by eye along the standing (bind) figure and dropped
 * onto the nearest face of its suit, and stays pinned to that face: so it bends
 * with the suit in every pose, and fills out with its wearer's build. The caps
 * follow the head.
 */
import * as THREE from 'three';
import { PILOT_BONES } from './pilotBody';

export type CrewDressKind = 'sailor' | 'officer' | 'cook';

/** The dress's own colours, as they look at noon; the suit under it takes its wearer's (PilotLook.suit). */
const COLOURS = {
    /** The working dress's seams and edges, a shade off its black. */
    cloth: '#272b34',
    tape: '#d8c02a',
    flagBlue: '#2450a8',
    white: '#dcdcd6',
    stripe: '#2b4a80',
    black: '#14161a',
    navy: '#1d2536',
    gold: '#c19a3c',
    red: '#b3231f',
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

    done(): DressCut {
        return [...this.faces].map(([colour, corners]) => ({ colour: COLOURS[colour], corners }));
    }
}

/** A sailor's hair, cropped short: its colour, the scalp showing through, and how much smaller than a pilot's. */
export const CROPPED_HAIR_COLOUR = '#6a503f';
const CROPPED: P3 = [0.97, 0.93, 0.97];

/** The pilot figure's hair (its own frame, the head's pivot at the origin) cropped short. */
export function croppedHair(hair: THREE.BufferGeometry): THREE.BufferGeometry {
    const mid = [0, 0.16, -0.007];
    return hair.clone().translate(-mid[0], -mid[1], -mid[2]).scale(...CROPPED).translate(mid[0], mid[1], mid[2]);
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
    // The flag on the left sleeve, a gold badge on black under it.
    (['red', 'flagBlue', 'white'] as const).forEach((colour, i) => {
        t.patch(colour, 3, 1, 0.008, (u, v) => [0.28, 1.28 + 0.018 * (i + v), -0.07 + 0.075 * u], ['UpperArmL'], () => LEFT);
    });
    t.patch('black', 3, 1, 0.008, (u, v) => [0.28, 1.24 + 0.04 * v, -0.07 + 0.075 * u], ['UpperArmL'], () => LEFT);
    t.patch('gold', 1, 1, 0.011, (u, v) => [0.28, 1.248 + 0.022 * v, -0.047 + 0.028 * u], ['UpperArmL'], () => LEFT);
    // The soft cap: round, a little higher in front, with its peak and the gold badge.
    t.capRings([[0.093, 0.113, 0.16, 0], [0.098, 0.117, 0.19, 0.003], [0.096, 0.113, 0.228, 0.01], [0.074, 0.088, 0.262, 0.008]], () => 'black', 'black');
    peak(t, 'black', 0.068, 0.166, 0.018);
    t.capPlate('gold', [[-0.013, 0.2, 0.121], [0, 0.187, 0.121], [0.013, 0.2, 0.121], [0.01, 0.216, 0.121], [0, 0.223, 0.121], [-0.01, 0.216, 0.121]], AHEAD);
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

const CUTS: Record<CrewDressKind, (t: Tailor) => void> = { sailor, officer, cook };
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
