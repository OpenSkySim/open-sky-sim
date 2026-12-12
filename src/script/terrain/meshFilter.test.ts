import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodePfl2, decodePtm2, encodePfl2, encodePtm2, isPfl2, isPtm2 } from './meshFilter';
import { encodePfl } from './pfl';

function rng(seed: number): () => number {
    return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
}

/**
 * A land soup on a small grid, so corners repeat as in a real tile, with every
 * branch: facets whose corners disagree, normals that face away from the
 * implied one, degenerate facets, and positions at both ends of int16.
 */
function soup(tris: number, seed: number): { pos: Int16Array; nrm: Int8Array; attr: Uint8Array; region: Uint16Array } {
    const rand = rng(seed);
    const grid = (i: number, j: number): [number, number, number] =>
        [i * 900 - 32768, Math.round(rand() * 400) - 200 + (i === 3 ? 32767 - 400 : 0), j * 900 - 32768];
    const pos = new Int16Array(tris * 9);
    const nrm = new Int8Array(tris * 12);
    const attr = new Uint8Array(tris * 12);
    const region = new Uint16Array(tris * 3);
    for (let t = 0; t < tris; t++) {
        const i = Math.floor(rand() * 8), j = Math.floor(rand() * 8);
        const corners = t % 17 === 5 ? [grid(i, j), grid(i, j), grid(i, j)] : [grid(i, j), grid(i + 1, j), grid(i, j + 1)];
        corners.forEach((c, k) => pos.set(c, t * 9 + k * 3));
        const n = [Math.round(rand() * 254) - 127, Math.round(rand() * 254) - 127, Math.round(rand() * 254) - 127, t % 23 === 0 ? 9 : 0];
        for (let k = 0; k < 3; k++) {
            nrm.set(t % 13 === 0 ? n.map((v) => v ^ k) : n, t * 12 + k * 4);
            attr.set(t % 4 === 0 ? [k, 2, 3, 4] : [200, 120, 40, t & 15], t * 12 + k * 4);
            region[t * 3 + k] = t % 7 === 0 ? 1000 + k : 65535 - t;
        }
    }
    return { pos, nrm, attr, region };
}

/** A PTM1 byte layout: header, land sections with their padding, then a tail. */
function ptm1(tris: number, seed: number): Uint8Array {
    const s = soup(tris, seed);
    const verts = tris * 3;
    const a4 = (n: number) => (n + 3) & ~3;
    const tail = 40;
    const out = new Uint8Array(72 + a4(verts * 6) + verts * 4 * 2 + tail);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x314d5450, true);
    view.setUint8(4, 6);
    view.setUint32(32, verts, true);
    for (let i = 8; i < 72; i++) {
        if (i < 32 || i >= 36) {
            out[i] = (i * 37) & 0xff;
        }
    }
    let off = 72;
    out.set(new Uint8Array(s.pos.buffer), off);
    off += verts * 6;
    // Padding that is not zero: the round trip must keep it anyway.
    while (off % 4) {
        out[off++] = 0xa5;
    }
    out.set(new Uint8Array(s.nrm.buffer), off);
    off += verts * 4;
    out.set(s.attr, off);
    off += verts * 4;
    for (let i = 0; i < tail; i++) {
        out[off + i] = (i * 11) & 0xff;
    }
    return out;
}

describe('meshFilter', () => {
    it('PTM2 restores the PTM1 bytes exactly, padding and tail included', () => {
        for (const [tris, seed] of [[0, 1], [1, 2], [7, 3], [501, 4], [2000, 5]]) {
            const src = ptm1(tris, seed);
            const packed = encodePtm2(src);
            assert.ok(isPtm2(packed));
            assert.deepEqual(decodePtm2(packed), src, `${tris} triangles`);
        }
    });

    it('PFL2 restores the PFL1 bytes exactly, across levels', () => {
        const levels = [801, 0, 333].map((tris, i) => {
            const s = soup(tris, 10 + i);
            return {
                toleranceM: 2 ** i,
                positions: s.pos,
                normals: s.nrm,
                attrs: s.attr,
                regionSizes: s.region,
                borderMap: Uint32Array.from({ length: (i + 1) * 6 }, (_, k) => k * 7919),
            };
        });
        const src = encodePfl({ id: { z: 12, x: 2140, y: 1405 }, quantScale: 0.25, nearTriangles: 999, nearFingerprint: 0xdeadbeef, levels });
        const packed = encodePfl2(src);
        assert.ok(isPfl2(packed));
        assert.deepEqual(decodePfl2(packed), src);
    });

    it('stores a shared-corner soup in far less than the raw sections', () => {
        const src = ptm1(4000, 9);
        assert.ok(encodePtm2(src).byteLength < src.byteLength * 0.7);
    });

    it('rejects a truncated stream instead of decoding garbage', () => {
        const packed = encodePtm2(ptm1(50, 6));
        assert.throws(() => decodePtm2(packed.subarray(0, packed.byteLength - 5)));
    });
});
