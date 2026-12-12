/**
 * PTM2 / PFL2: the hosted form of the land meshes (PTM1 ground tiles, PFL1
 * far-land sidecars). Like PDM2 (pdmFilter.ts) it is a transport filter, not a
 * format the runtime draws: tools/pack_terrain_br.mjs writes it into the copy
 * that ships, the decode turns it back into the exact PTM1 / PFL1 bytes, and
 * everything after that is unchanged. The bake and the local tree never see it.
 *
 * Why it pays: land is a non-indexed triangle soup, so every vertex is written
 * once per triangle that uses it (about five times), and every facet repeats
 * its normal, colour and region width on all three corners. Brotli finds some
 * of that, not most. Here each soup is stored as
 *
 *   - a table of the distinct positions in first-use order (zigzag deltas, byte
 *     planes) and one code per corner: 0 for "the next new vertex", else how
 *     far back from the newest one the corner's vertex lies;
 *   - per facet, its normal as the difference from the normal its quantised
 *     corners imply (mostly 0 or 1), plus a bit for which side it faces;
 *   - per facet, its attributes and region width once when the three corners
 *     agree, in full when they do not.
 *
 * Measured on 150 tiles each under Brotli 11: PTM 0.82 and PFL 0.75-0.8 of the
 * size of the plain tile. Lossless: decode(encode(t)) is t, byte for byte,
 * padding included; the tests and the pack check it.
 *
 * The normal prediction must come out the same on every engine, so it uses only
 * IEEE-exact operations (integer cross products, sqrt, division, round), never
 * Math.hypot, whose last bit differs between engines.
 *
 * Container, little-endian: u32 magic ('PTM2' / 'PFL2'), u32 rest length, the
 * rest - the source file with the soup sections cut out - then each soup's
 * streams in file order. Where the cuts are follows from the headers left in
 * the rest, so nothing else is stored.
 */

const PTM1_MAGIC = 0x314d5450; // 'PTM1'
export const PTM2_MAGIC = 0x324d5450; // 'PTM2'
const PFL1_MAGIC = 0x314c4650; // 'PFL1'
export const PFL2_MAGIC = 0x324c4650; // 'PFL2'
const PTM_HEADER_BYTES = 72;
const PFL_HEADER_BYTES = 32;
const PFL_LEVEL_HEADER_BYTES = 16;

function align4(n: number): number {
    return (n + 3) & ~3;
}

/** One triangle soup: where its sections sit in the source file. */
interface Soup {
    tris: number;
    pos: number;
    nrm: number;
    attr: number;
    /** u16 per corner, PFL only. */
    region?: number;
}

function cutsOf(soups: Soup[]): Array<[number, number]> {
    const cuts: Array<[number, number]> = [];
    for (const s of soups) {
        cuts.push([s.pos, s.tris * 18], [s.nrm, s.tris * 12], [s.attr, s.tris * 12]);
        if (s.region !== undefined) {
            cuts.push([s.region, s.tris * 6]);
        }
    }
    return cuts.filter((c) => c[1] > 0).sort((a, b) => a[0] - b[0]);
}

/**
 * Soups of a PTM1 or PFL1 file, read from `bytes` - the source itself, or a
 * rest: the cuts all lie after the headers that place them, and each header
 * sits at the same place in the rest as in the source minus the cuts before it.
 */
function layout(bytes: Uint8Array, isRest: boolean, pfl: boolean): Soup[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!pfl) {
        if (bytes.byteLength < PTM_HEADER_BYTES) {
            throw new Error('PTM2: truncated header');
        }
        const verts = view.getUint32(32, true);
        if (verts % 3 !== 0) {
            throw new Error(`PTM2: land vertex count ${verts} is not a multiple of 3`);
        }
        const tris = verts / 3;
        const pos = PTM_HEADER_BYTES;
        const nrm = align4(pos + verts * 6);
        return [{ tris, pos, nrm, attr: nrm + verts * 4 }];
    }
    if (bytes.byteLength < PFL_HEADER_BYTES) {
        throw new Error('PFL2: truncated header');
    }
    const levels = view.getUint8(6);
    const soups: Soup[] = [];
    // `off` walks the source; `r` the same place in `bytes`.
    let off = PFL_HEADER_BYTES;
    let r = PFL_HEADER_BYTES;
    for (let i = 0; i < levels; i++) {
        if (r + PFL_LEVEL_HEADER_BYTES > bytes.byteLength) {
            throw new Error('PFL2: truncated level header');
        }
        const tris = view.getUint32(r + 4, true);
        const pairs = view.getUint32(r + 8, true);
        off += PFL_LEVEL_HEADER_BYTES;
        r += PFL_LEVEL_HEADER_BYTES;
        const pos = off;
        const posEnd = pos + tris * 18;
        const nrm = align4(posEnd);
        const attr = nrm + tris * 12;
        const region = attr + tris * 12;
        const regionEnd = region + tris * 6;
        const next = align4(regionEnd) + pairs * 8;
        soups.push({ tris, pos, nrm, attr, region });
        // What stays in the rest: the two paddings and the border map.
        const kept = (nrm - posEnd) + (align4(regionEnd) - regionEnd) + pairs * 8;
        r += isRest ? kept : next - off;
        off = next;
    }
    return soups;
}

class Writer {
    private buf = new Uint8Array(1 << 16);
    length = 0;

    private room(n: number): void {
        if (this.length + n > this.buf.length) {
            let size = this.buf.length * 2;
            while (size < this.length + n) {
                size *= 2;
            }
            const next = new Uint8Array(size);
            next.set(this.buf.subarray(0, this.length));
            this.buf = next;
        }
    }

    byte(v: number): void {
        this.room(1);
        this.buf[this.length++] = v;
    }

    u32(v: number): void {
        this.room(4);
        new DataView(this.buf.buffer).setUint32(this.length, v, true);
        this.length += 4;
    }

    varint(v: number): void {
        while (v >= 0x80) {
            this.byte((v & 0x7f) | 0x80);
            v >>>= 7;
        }
        this.byte(v);
    }

    bytes(b: Uint8Array): void {
        this.room(b.length);
        this.buf.set(b, this.length);
        this.length += b.length;
    }

    bits(flags: boolean[]): void {
        const out = new Uint8Array((flags.length + 7) >> 3);
        flags.forEach((f, i) => {
            if (f) {
                out[i >> 3] |= 1 << (i & 7);
            }
        });
        this.bytes(out);
    }

    result(): Uint8Array {
        return this.buf.slice(0, this.length);
    }
}

class Reader {
    off = 0;
    // No parameter property: tools/pack_terrain_br.mjs loads this file with plain
    // node, whose type stripping rejects them.
    private readonly buf: Uint8Array;
    constructor(buf: Uint8Array) {
        this.buf = buf;
    }

    private need(n: number): void {
        if (this.off + n > this.buf.length) {
            throw new Error('mesh filter: truncated stream');
        }
    }

    byte(): number {
        this.need(1);
        return this.buf[this.off++];
    }

    u32(): number {
        this.need(4);
        const v = new DataView(this.buf.buffer, this.buf.byteOffset).getUint32(this.off, true);
        this.off += 4;
        return v;
    }

    varint(): number {
        let v = 0;
        let shift = 0;
        for (;;) {
            const b = this.byte();
            v += (b & 0x7f) * 2 ** shift;
            if (b < 0x80) {
                return v;
            }
            shift += 7;
        }
    }

    bytes(n: number): Uint8Array {
        this.need(n);
        const out = this.buf.subarray(this.off, this.off + n);
        this.off += n;
        return out;
    }

    bits(n: number): boolean[] {
        const b = this.bytes((n + 7) >> 3);
        const out: boolean[] = new Array(n);
        for (let i = 0; i < n; i++) {
            out[i] = (b[i >> 3] & (1 << (i & 7))) !== 0;
        }
        return out;
    }
}

/** The normal a facet's quantised corners imply, i8 x3; the same on every engine. */
function predictNormal(pos: Int16Array, t: number, out: Int32Array): void {
    const o = t * 9;
    const e1x = pos[o + 3] - pos[o], e1y = pos[o + 4] - pos[o + 1], e1z = pos[o + 5] - pos[o + 2];
    const e2x = pos[o + 6] - pos[o], e2y = pos[o + 7] - pos[o + 1], e2z = pos[o + 8] - pos[o + 2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const l = Math.sqrt(cx * cx + cy * cy + cz * cz);
    if (l === 0) {
        out[0] = out[1] = out[2] = 0;
        return;
    }
    out[0] = Math.round(cx / l * 127);
    out[1] = Math.round(cy / l * 127);
    out[2] = Math.round(cz / l * 127);
}

/** Whether the `size`-byte corners of facet `t` are all the same. */
function sameCorners(b: Uint8Array, t: number, size: number): boolean {
    const o = t * 3 * size;
    for (let k = 0; k < size; k++) {
        if (b[o + k] !== b[o + size + k] || b[o + k] !== b[o + 2 * size + k]) {
            return false;
        }
    }
    return true;
}

/** Per-facet values stored once when the corners agree; `size` bytes a corner. */
function writeFacetConst(w: Writer, b: Uint8Array, tris: number, size: number): void {
    const same: boolean[] = new Array(tris);
    for (let t = 0; t < tris; t++) {
        same[t] = sameCorners(b, t, size);
    }
    w.bits(same);
    for (let k = 0; k < size; k++) {
        for (let t = 0; t < tris; t++) {
            if (same[t]) {
                w.byte(b[t * 3 * size + k]);
            }
        }
    }
    for (let t = 0; t < tris; t++) {
        if (!same[t]) {
            w.bytes(b.subarray(t * 3 * size, (t + 1) * 3 * size));
        }
    }
}

function readFacetConst(r: Reader, out: Uint8Array, tris: number, size: number): void {
    const same = r.bits(tris);
    for (let k = 0; k < size; k++) {
        for (let t = 0; t < tris; t++) {
            if (same[t]) {
                const v = r.byte();
                const o = t * 3 * size + k;
                out[o] = out[o + size] = out[o + 2 * size] = v;
            }
        }
    }
    for (let t = 0; t < tris; t++) {
        if (!same[t]) {
            out.set(r.bytes(3 * size), t * 3 * size);
        }
    }
}

function encodeSoup(w: Writer, src: Uint8Array, s: Soup): void {
    const tris = s.tris;
    const corners = tris * 3;
    const posBytes = src.slice(s.pos, s.pos + corners * 6);
    const pos = new Int16Array(posBytes.buffer);
    // Distinct positions in first-use order, and a code per corner.
    const ids = new Map<string, number>();
    const table: number[] = [];
    let newest = -1;
    const codes: number[] = new Array(corners);
    for (let c = 0; c < corners; c++) {
        const key = `${pos[c * 3]},${pos[c * 3 + 1]},${pos[c * 3 + 2]}`;
        let id = ids.get(key);
        if (id === undefined) {
            id = ids.size;
            ids.set(key, id);
            table.push(c);
        }
        codes[c] = newest + 1 - id;
        newest = Math.max(newest, id);
    }
    w.u32(table.length);
    for (const c of codes) {
        w.varint(c);
    }
    // Table: zigzag of the wrapped int16 delta, low bytes then high, per axis.
    for (let axis = 0; axis < 3; axis++) {
        const zz = new Uint16Array(table.length);
        let prev = 0;
        table.forEach((c, i) => {
            const v = pos[c * 3 + axis];
            const d = (((v - prev) << 16) >> 16);
            zz[i] = ((d << 1) ^ (d >> 31)) & 0xffff;
            prev = v;
        });
        for (const v of zz) {
            w.byte(v & 0xff);
        }
        for (const v of zz) {
            w.byte(v >> 8);
        }
    }
    // Normals: the difference from the implied one where the corners agree.
    const nrm = src.subarray(s.nrm, s.nrm + corners * 4);
    const same: boolean[] = new Array(tris);
    const flip: boolean[] = new Array(tris);
    const pred = new Int32Array(3);
    const resid: number[][] = [[], [], [], []];
    for (let t = 0; t < tris; t++) {
        same[t] = sameCorners(nrm, t, 4);
        flip[t] = false;
        if (!same[t]) {
            continue;
        }
        predictNormal(pos, t, pred);
        const o = t * 12;
        const n0 = (nrm[o] << 24) >> 24, n1 = (nrm[o + 1] << 24) >> 24, n2 = (nrm[o + 2] << 24) >> 24;
        if (pred[0] * n0 + pred[1] * n1 + pred[2] * n2 < 0) {
            flip[t] = true;
            pred[0] = -pred[0];
            pred[1] = -pred[1];
            pred[2] = -pred[2];
        }
        resid[0].push((n0 - pred[0]) & 0xff);
        resid[1].push((n1 - pred[1]) & 0xff);
        resid[2].push((n2 - pred[2]) & 0xff);
        resid[3].push(nrm[o + 3]);
    }
    w.bits(same);
    w.bits(flip);
    for (const plane of resid) {
        w.bytes(Uint8Array.from(plane));
    }
    for (let t = 0; t < tris; t++) {
        if (!same[t]) {
            w.bytes(nrm.subarray(t * 12, t * 12 + 12));
        }
    }
    writeFacetConst(w, src.subarray(s.attr, s.attr + corners * 4), tris, 4);
    if (s.region !== undefined) {
        writeFacetConst(w, src.subarray(s.region, s.region + corners * 2), tris, 2);
    }
}

function decodeSoup(r: Reader, out: Uint8Array, s: Soup): void {
    const tris = s.tris;
    const corners = tris * 3;
    const unique = r.u32();
    const idOf = new Int32Array(corners);
    let newest = -1;
    for (let c = 0; c < corners; c++) {
        const id = newest + 1 - r.varint();
        if (id < 0 || id >= unique) {
            throw new Error('mesh filter: corner code out of range');
        }
        idOf[c] = id;
        newest = Math.max(newest, id);
    }
    const table = new Int16Array(unique * 3);
    for (let axis = 0; axis < 3; axis++) {
        const lo = r.bytes(unique);
        const hi = r.bytes(unique);
        let prev = 0;
        for (let i = 0; i < unique; i++) {
            const zz = lo[i] | (hi[i] << 8);
            const d = (zz >>> 1) ^ -(zz & 1);
            prev = ((prev + d) << 16) >> 16;
            table[i * 3 + axis] = prev;
        }
    }
    const pos = new Int16Array(corners * 3);
    for (let c = 0; c < corners; c++) {
        pos[c * 3] = table[idOf[c] * 3];
        pos[c * 3 + 1] = table[idOf[c] * 3 + 1];
        pos[c * 3 + 2] = table[idOf[c] * 3 + 2];
    }
    out.set(new Uint8Array(pos.buffer), s.pos);

    const same = r.bits(tris);
    const flip = r.bits(tris);
    let agreeing = 0;
    for (const f of same) {
        agreeing += f ? 1 : 0;
    }
    const planes = [r.bytes(agreeing), r.bytes(agreeing), r.bytes(agreeing), r.bytes(agreeing)];
    const nrm = out.subarray(s.nrm, s.nrm + corners * 4);
    const pred = new Int32Array(3);
    let j = 0;
    for (let t = 0; t < tris; t++) {
        if (!same[t]) {
            continue;
        }
        predictNormal(pos, t, pred);
        const sign = flip[t] ? -1 : 1;
        const o = t * 12;
        for (let k = 0; k < 3; k++) {
            nrm[o + k] = nrm[o + 4 + k] = nrm[o + 8 + k] = (planes[k][j] + sign * pred[k]) & 0xff;
        }
        nrm[o + 3] = nrm[o + 7] = nrm[o + 11] = planes[3][j];
        j++;
    }
    for (let t = 0; t < tris; t++) {
        if (!same[t]) {
            nrm.set(r.bytes(12), t * 12);
        }
    }
    readFacetConst(r, out.subarray(s.attr, s.attr + corners * 4), tris, 4);
    if (s.region !== undefined) {
        readFacetConst(r, out.subarray(s.region, s.region + corners * 2), tris, 2);
    }
}

function encode(src: Uint8Array, pfl: boolean): Uint8Array {
    const soups = layout(src, false, pfl);
    const cuts = cutsOf(soups);
    const end = cuts.length ? cuts[cuts.length - 1][0] + cuts[cuts.length - 1][1] : 0;
    if (end > src.byteLength) {
        throw new Error(`${pfl ? 'PFL1' : 'PTM1'}: truncated, sections run to ${end} of ${src.byteLength}`);
    }
    const rest = new Writer();
    let at = 0;
    for (const [o, n] of cuts) {
        rest.bytes(src.subarray(at, o));
        at = o + n;
    }
    rest.bytes(src.subarray(at));
    const w = new Writer();
    w.u32(pfl ? PFL2_MAGIC : PTM2_MAGIC);
    w.u32(rest.length);
    w.bytes(rest.result());
    for (const s of soups) {
        encodeSoup(w, src, s);
    }
    return w.result();
}

function decode(packed: Uint8Array, pfl: boolean): Uint8Array {
    const r = new Reader(packed);
    r.u32();
    const rest = r.bytes(r.u32());
    const soups = layout(rest, true, pfl);
    const cuts = cutsOf(soups);
    let total = rest.byteLength;
    for (const [, n] of cuts) {
        total += n;
    }
    const out = new Uint8Array(total);
    let from = 0;
    let at = 0;
    for (const [o, n] of cuts) {
        out.set(rest.subarray(from, from + (o - at)), at);
        from += o - at;
        at = o + n;
    }
    out.set(rest.subarray(from), at);
    for (const s of soups) {
        decodeSoup(r, out, s);
    }
    if (r.off !== packed.byteLength) {
        throw new Error(`${pfl ? 'PFL2' : 'PTM2'}: ${packed.byteLength - r.off} bytes left over`);
    }
    return out;
}

function magicOf(b: Uint8Array): number {
    return b.byteLength >= 4 ? new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true) : 0;
}

/** PTM1 bytes -> PTM2. */
export function encodePtm2(ptm1: Uint8Array): Uint8Array {
    if (magicOf(ptm1) !== PTM1_MAGIC) {
        throw new Error('encodePtm2: not a PTM1 tile');
    }
    return encode(ptm1, false);
}

/** PTM2 bytes -> the PTM1 bytes they were made from. */
export function decodePtm2(ptm2: Uint8Array): Uint8Array {
    return decode(ptm2, false);
}

export function isPtm2(b: Uint8Array): boolean {
    return magicOf(b) === PTM2_MAGIC;
}

/** PFL1 bytes -> PFL2. */
export function encodePfl2(pfl1: Uint8Array): Uint8Array {
    if (magicOf(pfl1) !== PFL1_MAGIC) {
        throw new Error('encodePfl2: not a PFL1 tile');
    }
    return encode(pfl1, true);
}

/** PFL2 bytes -> the PFL1 bytes they were made from. */
export function decodePfl2(pfl2: Uint8Array): Uint8Array {
    return decode(pfl2, true);
}

export function isPfl2(b: Uint8Array): boolean {
    return magicOf(b) === PFL2_MAGIC;
}
