import { PTX_NO_DATA, PtxTile } from './ptx';

/** One level of a cover texture. */
export interface CoverMip {
    data: Uint8Array;
    width: number;
    height: number;
}

/**
 * Mip chain for a cover raster, level 0 included, down to 1x1.
 *
 * Built here rather than by the GPU: a class byte averaged is garbage, and
 * three's generateMipmaps averages every channel. Colour is the mean of the
 * block's data texels; the class is the first data texel's in row order -
 * nearest, not majority, since by the time a block is minified this far its
 * class is one texel of hundreds on screen. A block with no data stays
 * no-data.
 */
export function buildCoverMips(texels: Uint8Array, size: number): CoverMip[] {
    const levels = [{ data: texels, width: size, height: size }];
    let src = texels;
    let n = size;
    while (n > 1) {
        const half = n >> 1;
        const dst = new Uint8Array(half * half * 4);
        for (let y = 0; y < half; y++) {
            for (let x = 0; x < half; x++) {
                let count = 0, r = 0, g = 0, bl = 0, cls = PTX_NO_DATA;
                for (let dy = 0; dy < 2; dy++) {
                    for (let dx = 0; dx < 2; dx++) {
                        const o = ((y * 2 + dy) * n + (x * 2 + dx)) * 4;
                        const c = src[o + 3];
                        if (c === PTX_NO_DATA) {
                            continue;
                        }
                        if (count === 0) {
                            cls = c;
                        }
                        r += src[o];
                        g += src[o + 1];
                        bl += src[o + 2];
                        count++;
                    }
                }
                const o = (y * half + x) * 4;
                if (count > 0) {
                    dst[o] = Math.round(r / count);
                    dst[o + 1] = Math.round(g / count);
                    dst[o + 2] = Math.round(bl / count);
                }
                dst[o + 3] = cls;
            }
        }
        levels.push({ data: dst, width: half, height: half });
        src = dst;
        n = half;
    }
    return levels;
}

export interface CoverMipRequest {
    id: number;
    texels: Uint8Array;
    size: number;
}

export interface CoverMipReply {
    id: number;
    /** The levels under the raster itself. */
    mips: CoverMip[];
}

/**
 * Builds cover textures' mips on a worker (coverMipWorker.ts): a 512-texel
 * raster takes several milliseconds, and in a low flight they arrive by the
 * dozen. Without a worker (node tests, a browser that refuses one, one that
 * failed) a tile comes back as it is, and its mips are built when it is bound.
 */
export class CoverMipper {
    private worker: Worker | undefined;
    private readonly pending = new Map<number, (mips: CoverMip[] | undefined) => void>();
    private nextId = 1;

    constructor() {
        if (typeof Worker === 'undefined') {
            return;
        }
        try {
            this.worker = new Worker(new URL('./coverMipWorker.ts', import.meta.url));
            this.worker.onmessage = (event: MessageEvent<CoverMipReply>) => {
                this.pending.get(event.data.id)?.(event.data.mips);
                this.pending.delete(event.data.id);
            };
            this.worker.onerror = () => {
                this.worker?.terminate();
                this.worker = undefined;
                for (const giveUp of this.pending.values()) {
                    giveUp(undefined);
                }
                this.pending.clear();
            };
        } catch {
            this.worker = undefined;
        }
    }

    async withMips(tile: PtxTile): Promise<PtxTile> {
        const { worker } = this;
        if (!worker) {
            return tile;
        }
        const id = this.nextId++;
        const texels = tile.texels.slice();
        const request: CoverMipRequest = { id, texels, size: tile.size };
        const mips = await new Promise<CoverMip[] | undefined>(resolve => {
            this.pending.set(id, resolve);
            worker.postMessage(request, [texels.buffer as ArrayBuffer]);
        });
        return mips ? { ...tile, mips: [{ data: tile.texels, width: tile.size, height: tile.size }, ...mips] } : tile;
    }
}
