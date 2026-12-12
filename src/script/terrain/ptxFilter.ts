/**
 * PTX2: the hosted form of a PTX1 cover texture. A transport filter like PDM2
 * and PTM2: tools/pack_terrain_br.mjs writes it into the copy that ships, and
 * the page turns it back into the exact PTX1 bytes before anything reads them.
 *
 * The texel colours travel as a lossless WebP, which packs this kind of raster
 * to about 0.89 of what Brotli makes of the raw texels. The fourth byte is not
 * alpha but a TerrainClass (or PTX_NO_DATA / PTX_WATER), and a browser that
 * decodes an image with alpha may premultiply it into the colour - measured in
 * Chromium: canvas and ImageDecoder both alter the bytes. So the WebP is
 * opaque RGB, which decodes exactly, and the class bytes ride next to it as a
 * plain plane the host's Brotli packs.
 *
 * A browser may still return pixels that differ from the file: some add noise
 * to canvas reads against fingerprinting. The checksum of the restored texels
 * catches that, and the tile fails to decode rather than drawing wrong
 * colours; the shader falls back to the facet colour, as for a missing tile.
 *
 * Layout, little-endian:
 *   0  u32  magic 'PTX2'
 *   4  12 bytes: bytes 4..15 of the PTX1 header (version, z, flags, x, y, size, reserved)
 *  16  u32  FNV-1a of the PTX1 texels
 *  20  u32  WebP length L
 *  24  L bytes WebP, size x size, RGB
 *      then size x size class bytes, row-major
 */

const PTX1_MAGIC = 0x31585450; // 'PTX1'
export const PTX2_MAGIC = 0x32585450; // 'PTX2'
const PTX_HEADER_BYTES = 16;
const PTX2_FIXED_BYTES = 24;

/** Encodes size x size RGB texels (3 bytes each) as a lossless WebP. */
export type RgbImageEncoder = (rgb: Uint8Array, size: number) => Promise<Uint8Array>;
/** Decodes a WebP back to size x size RGBA texels (4 bytes each). */
export type RgbImageDecoder = (webp: Uint8Array, size: number) => Promise<Uint8Array | Uint8ClampedArray>;

function magicOf(b: Uint8Array): number {
    return b.byteLength >= 4 ? new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true) : 0;
}

export function isPtx2(b: Uint8Array | ArrayBuffer): boolean {
    return magicOf(b instanceof Uint8Array ? b : new Uint8Array(b)) === PTX2_MAGIC;
}

export function fnv1a(b: Uint8Array): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < b.length; i++) {
        h = Math.imul(h ^ b[i], 0x01000193);
    }
    return h >>> 0;
}

/** PTX1 bytes -> PTX2, or undefined for a raster it cannot carry exactly. */
export async function encodePtx2(ptx1: Uint8Array, encodeRgb: RgbImageEncoder): Promise<Uint8Array | undefined> {
    if (magicOf(ptx1) !== PTX1_MAGIC || ptx1.byteLength < PTX_HEADER_BYTES) {
        throw new Error('encodePtx2: not a PTX1 raster');
    }
    const size = new DataView(ptx1.buffer, ptx1.byteOffset).getUint16(12, true);
    const n = size * size;
    if (size === 0 || ptx1.byteLength !== PTX_HEADER_BYTES + n * 4) {
        // Trailing bytes or a short file: keep it as PTX1 rather than lose them.
        return undefined;
    }
    const texels = ptx1.subarray(PTX_HEADER_BYTES);
    const rgb = new Uint8Array(n * 3);
    const cls = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        rgb[i * 3] = texels[i * 4];
        rgb[i * 3 + 1] = texels[i * 4 + 1];
        rgb[i * 3 + 2] = texels[i * 4 + 2];
        cls[i] = texels[i * 4 + 3];
    }
    const webp = await encodeRgb(rgb, size);
    const out = new Uint8Array(PTX2_FIXED_BYTES + webp.byteLength + n);
    const view = new DataView(out.buffer);
    view.setUint32(0, PTX2_MAGIC, true);
    out.set(ptx1.subarray(4, PTX_HEADER_BYTES), 4);
    view.setUint32(16, fnv1a(texels), true);
    view.setUint32(20, webp.byteLength, true);
    out.set(webp, PTX2_FIXED_BYTES);
    out.set(cls, PTX2_FIXED_BYTES + webp.byteLength);
    return out;
}

/** PTX2 bytes -> the PTX1 bytes they were made from; throws if the image did not decode exactly. */
export async function decodePtx2(ptx2: Uint8Array, decodeRgb: RgbImageDecoder = browserDecodeRgb): Promise<Uint8Array> {
    if (ptx2.byteLength < PTX2_FIXED_BYTES || magicOf(ptx2) !== PTX2_MAGIC) {
        throw new Error('Not a PTX2 raster');
    }
    const view = new DataView(ptx2.buffer, ptx2.byteOffset, ptx2.byteLength);
    const size = view.getUint16(12, true);
    const n = size * size;
    const sum = view.getUint32(16, true);
    const webpLen = view.getUint32(20, true);
    if (ptx2.byteLength !== PTX2_FIXED_BYTES + webpLen + n) {
        throw new Error(`PTX2: ${ptx2.byteLength} bytes for a ${size}x${size} raster with a ${webpLen}-byte image`);
    }
    const rgba = await decodeRgb(ptx2.subarray(PTX2_FIXED_BYTES, PTX2_FIXED_BYTES + webpLen), size);
    if (rgba.length !== n * 4) {
        throw new Error(`PTX2: image decoded to ${rgba.length} bytes, expected ${n * 4}`);
    }
    const cls = ptx2.subarray(PTX2_FIXED_BYTES + webpLen);
    const out = new Uint8Array(PTX_HEADER_BYTES + n * 4);
    new DataView(out.buffer).setUint32(0, PTX1_MAGIC, true);
    out.set(ptx2.subarray(4, PTX_HEADER_BYTES), 4);
    const texels = out.subarray(PTX_HEADER_BYTES);
    texels.set(rgba);
    for (let i = 0; i < n; i++) {
        texels[i * 4 + 3] = cls[i];
    }
    if (fnv1a(texels) !== sum) {
        throw new Error('PTX2: the browser did not decode the image exactly');
    }
    return out;
}

/**
 * The page's WebP decoder: opaque pixels, no colour management, read back
 * through a 2D canvas. Exact in Chromium; the checksum guards the rest.
 */
async function browserDecodeRgb(webp: Uint8Array, size: number): Promise<Uint8ClampedArray> {
    const blob = new Blob([webp as BlobPart], { type: 'image/webp' });
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    try {
        if (bitmap.width !== size || bitmap.height !== size) {
            throw new Error(`PTX2: image is ${bitmap.width}x${bitmap.height}, expected ${size}x${size}`);
        }
        const canvas: OffscreenCanvas | HTMLCanvasElement = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(size, size)
            : Object.assign(document.createElement('canvas'), { width: size, height: size });
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
            OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
        if (!ctx) {
            throw new Error('PTX2: no 2D canvas to decode into');
        }
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, size, size).data;
    } finally {
        bitmap.close();
    }
}
