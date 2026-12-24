/**
 * The snow and the winter of the whole planet, for the globe map the
 * atmosphere shell draws.
 *
 * The same models as round the camera (snowModel.ts, winter.ts), on a coarser
 * grid: even steps of latitude and longitude instead of cells on the ground,
 * bands twice as tall, and level ground only. How high the ground is comes
 * from the globe's own relief map (tools/prep_earth_relief.py).
 */

import { landNear } from './climate';
import { snowColumn } from './snowModel';
import { WINTER_CHANNELS, winterColumn } from './winter';

/** Cells round the globe from 180 W, and from the south pole up. */
export const GLOBE_COLS = 360;
export const GLOBE_ROWS = 180;
export const GLOBE_BANDS = 32;
export const GLOBE_BAND_M = 250;
/** Snow, brown grass, bare trees, lake ice; a byte each. */
export const GLOBE_CHANNELS = 4;
/** The snow and the ice, metres, a full byte stands for: more looks no different. */
export const GLOBE_FULL_M = 0.1;

/** How far summits stand above the mean height of the country round them, metres. */
const SUMMITS_M = 3500;

/** The middle of a cell, degrees. */
export function globePlace(col: number, row: number): { lat: number; lon: number } {
    return { lat: -90 + (row + 0.5) * 180 / GLOBE_ROWS, lon: -180 + (col + 0.5) * 360 / GLOBE_COLS };
}

/**
 * The table, as a 3D texture takes it: east, then north, then up. With `parts`
 * the rows are dealt out among that many, and only every such row from `part` on is filled.
 */
export function globeTable(dayOfYear: number, part = 0, parts = 1): Uint8Array {
    const out = new Uint8Array(GLOBE_COLS * GLOBE_ROWS * GLOBE_BANDS * GLOBE_CHANNELS);
    const snow = new Float32Array(GLOBE_BANDS), winter = new Float32Array(GLOBE_BANDS * WINTER_CHANNELS);
    const byte = (v: number) => Math.round(255 * Math.min(1, Math.max(0, v)));
    for (let row = part; row < GLOBE_ROWS; row += parts) {
        for (let col = 0; col < GLOBE_COLS; col++) {
            const { lat, lon } = globePlace(col, row);
            const ground = landNear(lat, lon, 1.5);
            if (ground === undefined) {
                continue; // nothing but sea, which takes no snow
            }
            // No land is higher than this here: the bands above repeat the last.
            const bands = Math.min(GLOBE_BANDS, Math.ceil((ground + SUMMITS_M) / GLOBE_BAND_M) + 1);
            snowColumn(lat, lon, dayOfYear, snow, 0, { bands, bandM: GLOBE_BAND_M, exposures: [1] });
            winterColumn(lat, lon, dayOfYear, winter, 0, bands, GLOBE_BAND_M);
            for (let band = 0; band < GLOBE_BANDS; band++) {
                const at = ((band * GLOBE_ROWS + row) * GLOBE_COLS + col) * GLOBE_CHANNELS;
                const b = Math.min(band, bands - 1), w = b * WINTER_CHANNELS;
                out[at] = byte(snow[b] / GLOBE_FULL_M);
                out[at + 1] = byte(winter[w]);
                out[at + 2] = byte(winter[w + 1]);
                out[at + 3] = byte(winter[w + 2] / GLOBE_FULL_M);
            }
        }
    }
    return out;
}

/** Puts one part's rows into another table. */
export function mergeGlobePart(into: Uint8Array, from: Uint8Array, part: number, parts: number): void {
    const size = GLOBE_COLS * GLOBE_CHANNELS;
    for (let k = part; k < GLOBE_ROWS * GLOBE_BANDS; k++) {
        if (k % GLOBE_ROWS % parts === part) {
            into.set(from.subarray(k * size, (k + 1) * size), k * size);
        }
    }
}

/** One channel at a place and height, 0..1, between cells and bands as the shader reads it. */
export function globeAt(table: Uint8Array, latDeg: number, lonDeg: number, altitudeM: number, channel: number): number {
    const x = (lonDeg + 180) / 360 * GLOBE_COLS - 0.5, y = (latDeg + 90) / 180 * GLOBE_ROWS - 0.5, z = altitudeM / GLOBE_BAND_M;
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    let sum = 0;
    for (let k = 0; k < 8; k++) {
        const i = x0 + (k & 1), j = y0 + (k >> 1 & 1), b = z0 + (k >> 2);
        const w = (1 - Math.abs(x - i)) * (1 - Math.abs(y - j)) * (1 - Math.abs(z - b));
        const c = (i % GLOBE_COLS + GLOBE_COLS) % GLOBE_COLS;
        const r = Math.min(GLOBE_ROWS - 1, Math.max(0, j)), l = Math.min(GLOBE_BANDS - 1, Math.max(0, b));
        sum += w * table[((l * GLOBE_ROWS + r) * GLOBE_COLS + c) * GLOBE_CHANNELS + channel];
    }
    return sum / 255;
}
