/**
 * PPL1 - "Planet Power Lines", the power-line sidecar of a leaf tile.
 *
 * The masts (pylons and poles) the leaf holds, stood on its drawn land, and
 * the spans strung from them. A span is filed with the mast it starts at and
 * carries both ends whole - position, ground height, heading and class - so a
 * span crossing into the next leaf is drawn by one tile only and needs nothing
 * from the other. Written by tools/bake_planet_power.ts from the .pwv lines
 * tools/bake_osm_power.py filed per leaf.
 *
 * Positions are in the tile's true local frame, like PBH1 (pbh.ts): two
 * horizontal axes `a`, `b` and `up`, given in the tile's own axes, so a point
 * (u, v, h) sits at u*a + v*b + h*up metres from the tile centre. `h` is the
 * ground under the mast; the mast's shape (powerMasts.ts) stands on it.
 * A heading is the line's direction through the mast, as an angle in the
 * (u, v) plane from a toward b: the cross-arms lie across it.
 *
 * Masts are sorted tallest class first.
 *
 * Layout, little-endian:
 *
 *    0  u32  magic 'PPL1'        8  u32  x
 *    4  u8   version = 1        12  u32  y
 *    5  u8   z                  16  f32  a.x a.y a.z  b.x b.y b.z  up.x up.y up.z
 *    6  u16  reserved           52  u32  mastCount   56  u32  spanCount   60  u32 reserved
 *
 *   mast  20 bytes each: f32 u | f32 v | f32 h | f32 heading | u8 MastClass |
 *         u16 branch heading (0 none, else 1 + turns * 65534) | u8 arm (bit 0: a span end on the branch arm; bits 1-7: extension in 0.5 m)
 *   span  40 bytes each: two mast records as above, start then end
 */

import { TileKey } from './tiling';

const PPL_MAGIC = 0x314c5050; // 'PPL1' little-endian
const PPL_VERSION = 1;
const PPL_HEADER_BYTES = 64;
const PPL_MAST_BYTES = 20;
const PPL_SPAN_BYTES = 2 * PPL_MAST_BYTES;

/**
 * The kind of mast a line stands on, from its voltage. Keep in step with
 * tools/bake_osm_power.py CLASS_*.
 */
/** What a pole is made of (mast byte bits 4-6); 0 = untagged, drawn as wood. */
export const enum PoleMaterial {
    Untagged = 0,
    Wood = 1,
    Concrete = 2,
    Steel = 3,
    Lattice = 4,
}

export const enum MastClass {
    /** Pole: power=pole, power=minor_line, or under 60 kV. */
    Pole = 0,
    /** Slim steel lattice tower: 60 kV to under 220 kV (the enum name is kept for the file format). */
    Tube = 1,
    /** "Donau" lattice pylon, two arm levels: 220 kV to under 380 kV. */
    Lattice = 2,
    /** Tall lattice pylon, three arm levels: 380 kV and up, or three circuits and more. */
    TallLattice = 3,
}

export const MAST_CLASS_COUNT = 4;

export interface PplFrame {
    a: [number, number, number];
    b: [number, number, number];
    up: [number, number, number];
}

export interface PplMast {
    u: number;
    v: number;
    /** Ground under the mast, metres along up. */
    h: number;
    /** The line's direction through the mast, radians from a toward b. */
    heading: number;
    cls: MastClass;
    /** Metres the mast is built taller to clear a line it crosses over, in 0.5 m steps to 31.5; absent = 0. */
    extendM?: number;
    /** A pole's material, from OSM (power=pole material / structure); absent = wood. */
    material?: PoleMaterial;
    /** A junction mast's second cross-arm, for the branch line: its heading, radians like `heading`. */
    branch?: number;
    /** In a span: 1 when this end hangs on the branch arm. */
    arm?: 0 | 1;
}

export interface PplSpan {
    from: PplMast;
    to: PplMast;
}

export interface PplTile {
    id: TileKey;
    frame: PplFrame;
    masts: PplMast[];
    spans: PplSpan[];
}

function putMast(view: DataView, at: number, m: PplMast): void {
    view.setFloat32(at, m.u, true);
    view.setFloat32(at + 4, m.v, true);
    view.setFloat32(at + 8, m.h, true);
    view.setFloat32(at + 12, m.heading, true);
    view.setUint8(at + 16, m.cls | (m.material ?? 0) << 4);
    if (m.branch !== undefined) {
        const turns = ((m.branch / (2 * Math.PI)) % 1 + 1) % 1;
        view.setUint16(at + 17, 1 + Math.round(turns * 65534), true);
    }
    view.setUint8(at + 19, (m.arm ?? 0) | Math.min(63, Math.round((m.extendM ?? 0) * 2)) << 1);
}

function getMast(view: DataView, at: number): PplMast {
    const byte = view.getUint8(at + 16);
    const cls = byte & 15;
    const material = byte >> 4;
    if (cls >= MAST_CLASS_COUNT || material > PoleMaterial.Lattice) {
        throw new Error(`PPL1: mast class ${cls}`);
    }
    const m: PplMast = {
        u: view.getFloat32(at, true),
        v: view.getFloat32(at + 4, true),
        h: view.getFloat32(at + 8, true),
        heading: view.getFloat32(at + 12, true),
        cls: cls as MastClass,
    };
    if (material !== 0) {
        m.material = material;
    }
    const branch = view.getUint16(at + 17, true);
    if (branch !== 0) {
        m.branch = (branch - 1) / 65534 * 2 * Math.PI;
    }
    const armByte = view.getUint8(at + 19);
    if ((armByte & 1) === 1) {
        m.arm = 1;
    }
    if (armByte >> 1 !== 0) {
        m.extendM = (armByte >> 1) / 2;
    }
    return m;
}

export function encodePpl(id: TileKey, frame: PplFrame, masts: readonly PplMast[], spans: readonly PplSpan[]): Uint8Array {
    const sorted = [...masts].sort((p, q) => q.cls - p.cls);
    const out = new Uint8Array(PPL_HEADER_BYTES + sorted.length * PPL_MAST_BYTES + spans.length * PPL_SPAN_BYTES);
    const view = new DataView(out.buffer);
    view.setUint32(0, PPL_MAGIC, true);
    view.setUint8(4, PPL_VERSION);
    view.setUint8(5, id.z);
    view.setUint32(8, id.x, true);
    view.setUint32(12, id.y, true);
    [...frame.a, ...frame.b, ...frame.up].forEach((c, i) => view.setFloat32(16 + i * 4, c, true));
    view.setUint32(52, sorted.length, true);
    view.setUint32(56, spans.length, true);
    let at = PPL_HEADER_BYTES;
    for (const m of sorted) {
        putMast(view, at, m);
        at += PPL_MAST_BYTES;
    }
    for (const s of spans) {
        putMast(view, at, s.from);
        putMast(view, at + PPL_MAST_BYTES, s.to);
        at += PPL_SPAN_BYTES;
    }
    return out;
}

export function decodePpl(bytes: ArrayBuffer | Uint8Array): PplTile {
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (raw.byteLength < PPL_HEADER_BYTES) {
        throw new Error(`PPL1 too short: ${raw.byteLength}`);
    }
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== PPL_MAGIC) {
        throw new Error(`Bad PPL1 magic: 0x${magic.toString(16)}`);
    }
    const version = view.getUint8(4);
    if (version !== PPL_VERSION) {
        throw new Error(`PPL1 version ${version}, expected ${PPL_VERSION}`);
    }
    const id: TileKey = { z: view.getUint8(5), x: view.getUint32(8, true), y: view.getUint32(12, true) };
    const f = (i: number) => view.getFloat32(16 + i * 4, true);
    const frame: PplFrame = { a: [f(0), f(1), f(2)], b: [f(3), f(4), f(5)], up: [f(6), f(7), f(8)] };
    const mastCount = view.getUint32(52, true);
    const spanCount = view.getUint32(56, true);
    const need = PPL_HEADER_BYTES + mastCount * PPL_MAST_BYTES + spanCount * PPL_SPAN_BYTES;
    if (raw.byteLength < need) {
        throw new Error(`PPL1 truncated: ${raw.byteLength} of ${need} bytes`);
    }
    const masts: PplMast[] = [];
    let at = PPL_HEADER_BYTES;
    for (let i = 0; i < mastCount; i++, at += PPL_MAST_BYTES) {
        masts.push(getMast(view, at));
    }
    const spans: PplSpan[] = [];
    for (let i = 0; i < spanCount; i++, at += PPL_SPAN_BYTES) {
        spans.push({ from: getMast(view, at), to: getMast(view, at + PPL_MAST_BYTES) });
    }
    return { id, frame, masts, spans };
}
