/**
 * PDM2: the hosted, transport-only form of a PDM1 height tile.
 *
 * The bake writes PDM1 (zlib'd raw uint16 heights). tools/pack_terrain_br.mjs
 * turns each one into PDM2 for the copy that ships, served Brotli-compressed
 * with Content-Encoding: br; decodePdm turns it back into PDM1 before parsing.
 *
 * Two things make it smaller:
 *
 * - Every height is replaced by its difference from a neighbour prediction
 *   (the LOCO-I/JPEG-LS median edge detector over left, up and up-left),
 *   zigzag-coded and split into a low-byte plane then a high-byte plane.
 *   Terrain is smooth, so the residuals are mostly tiny and Brotli does far
 *   better on them than on the heights. Lossless: all arithmetic is mod 2^16.
 *
 * - Optionally, a coarser height step. With `stepM > 0` the quantised values
 *   are snapped to the largest whole multiple of the tile's own quantisation
 *   step that is not above `stepM`, so no height moves by more than stepM / 2.
 *   A tile already coarser than that is left exact.
 *
 * Layout, little-endian: the PDM1 header with magic 'PDM2' and quantScale
 * replaced by the effective step, then `size * size` residual low bytes,
 * then `size * size` high bytes. Nodata (0xFFFF) passes through unchanged.
 *
 * Pure and import-free: tools/pack_terrain_br.mjs imports this file directly.
 */

const PDM1_MAGIC = 0x314d4450; // 'PDM1' little-endian
export const PDM2_MAGIC = 0x324d4450; // 'PDM2' little-endian
const HEADER_BYTES = 24;
const NODATA = 0xffff;

/** Median edge predictor of JPEG-LS: left `a`, up `b`, up-left `c`. */
function predict(a: number, b: number, c: number): number {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    if (c >= hi) {
        return lo;
    }
    if (c <= lo) {
        return hi;
    }
    return a + b - c;
}

function prediction(q: Uint16Array, n: number, i: number): number {
    const x = i % n;
    const a = x > 0 ? q[i - 1] : 0;
    const b = i >= n ? q[i - n] : 0;
    const c = x > 0 && i >= n ? q[i - n - 1] : 0;
    return predict(a, b, c);
}

/** Whether `bytes` is an uncompressed PDM2 payload. */
export function isPdm2(bytes: Uint8Array): boolean {
    return bytes.byteLength >= 4
        && bytes[0] === 0x50 && bytes[1] === 0x44 && bytes[2] === 0x4d && bytes[3] === 0x32;
}

/**
 * PDM1 payload (inflated) to PDM2. `stepM` 0 is lossless; otherwise no height
 * moves by more than `stepM / 2`.
 */
export function encodePdm2(pdm1: Uint8Array, stepM = 0): Uint8Array {
    const view = new DataView(pdm1.buffer, pdm1.byteOffset, pdm1.byteLength);
    if (pdm1.byteLength < HEADER_BYTES || view.getUint32(0, true) !== PDM1_MAGIC) {
        throw new Error('encodePdm2: not a PDM1 payload');
    }
    const n = view.getUint16(4, true);
    const count = n * n;
    if (pdm1.byteLength < HEADER_BYTES + count * 2) {
        throw new Error(`encodePdm2: truncated, ${pdm1.byteLength} bytes for size ${n}`);
    }
    const scale = view.getFloat32(16, true);
    const k = stepM > 0 && scale > 0 ? Math.max(1, Math.floor(stepM / scale)) : 1;

    const q = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
        const v = view.getUint16(HEADER_BYTES + i * 2, true);
        q[i] = v === NODATA ? NODATA : Math.round(v / k);
    }

    const out = new Uint8Array(HEADER_BYTES + count * 2);
    out.set(pdm1.subarray(0, HEADER_BYTES));
    const outView = new DataView(out.buffer);
    outView.setUint32(0, PDM2_MAGIC, true);
    outView.setFloat32(16, scale * k, true);
    for (let i = 0; i < count; i++) {
        const r = (((q[i] - prediction(q, n, i)) & 0xffff) << 16) >> 16;
        const z = ((r << 1) ^ (r >> 31)) & 0xffff;
        out[HEADER_BYTES + i] = z & 0xff;
        out[HEADER_BYTES + count + i] = z >>> 8;
    }
    return out;
}

/** PDM2 payload back to the PDM1 payload decodePdm parses. */
export function decodePdm2(pdm2: Uint8Array): Uint8Array {
    if (!isPdm2(pdm2) || pdm2.byteLength < HEADER_BYTES) {
        throw new Error('decodePdm2: not a PDM2 payload');
    }
    const view = new DataView(pdm2.buffer, pdm2.byteOffset, pdm2.byteLength);
    const n = view.getUint16(4, true);
    const count = n * n;
    if (pdm2.byteLength < HEADER_BYTES + count * 2) {
        throw new Error(`PDM2 truncated: ${pdm2.byteLength} bytes for size ${n}`);
    }
    const q = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
        const z = pdm2[HEADER_BYTES + i] | (pdm2[HEADER_BYTES + count + i] << 8);
        const r = (z >>> 1) ^ -(z & 1);
        q[i] = (prediction(q, n, i) + r) & 0xffff;
    }
    const out = new Uint8Array(HEADER_BYTES + count * 2);
    out.set(pdm2.subarray(0, HEADER_BYTES));
    const outView = new DataView(out.buffer);
    outView.setUint32(0, PDM1_MAGIC, true);
    for (let i = 0; i < count; i++) {
        outView.setUint16(HEADER_BYTES + i * 2, q[i], true);
    }
    return out;
}
