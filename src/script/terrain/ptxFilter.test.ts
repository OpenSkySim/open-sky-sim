import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodePtx, decodePtx, PTX_NO_DATA, PTX_WATER } from './ptx';
import { decodePtx2, encodePtx2, isPtx2 } from './ptxFilter';

/** Stand-ins for the WebP codec: the "image" is the raw RGB, decoded to RGBA. */
const encodeRaw = async (rgb: Uint8Array) => rgb.slice();
const decodeRaw = async (img: Uint8Array, size: number) => {
    const out = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        out.set(img.subarray(i * 3, i * 3 + 3), i * 4);
        out[i * 4 + 3] = 255;
    }
    return out;
};

function raster(size: number): Uint8Array {
    const t = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        t.set([(i * 7) & 255, (i * 13) & 255, (i * 29) & 255, [3, PTX_NO_DATA, PTX_WATER, 0][i % 4]], i * 4);
    }
    return t;
}

describe('ptxFilter', () => {
    it('PTX2 restores the PTX1 bytes exactly, class bytes included', async () => {
        const src = encodePtx({ z: 11, x: 1070, y: 702 }, 64, raster(64), 1);
        const packed = await encodePtx2(src, encodeRaw);
        assert.ok(packed && isPtx2(packed));
        const back = await decodePtx2(packed, decodeRaw);
        assert.deepEqual(back, src);
        assert.equal(decodePtx(back).flags, 1);
    });

    it('fails when the image comes back altered', async () => {
        const packed = (await encodePtx2(encodePtx({ z: 9, x: 1, y: 2 }, 16, raster(16)), encodeRaw))!;
        const noisy = async (img: Uint8Array, size: number) => {
            const out = await decodeRaw(img, size);
            out[40] ^= 1;
            return out;
        };
        await assert.rejects(decodePtx2(packed, noisy), /did not decode the image exactly/);
    });

    it('leaves a raster with trailing bytes as PTX1', async () => {
        const src = encodePtx({ z: 9, x: 1, y: 2 }, 8, raster(8));
        const longer = new Uint8Array(src.byteLength + 4);
        longer.set(src);
        assert.equal(await encodePtx2(longer, encodeRaw), undefined);
    });
});
