/**
 * How alike two frames look, for the visual check (run.ts).
 *
 * Two numbers, because one is not enough: the mean SSIM says how alike the
 * frames are overall, and a missing road or a lost building hardly moves it.
 * So the frame is also cut into cells and the ones that changed are counted:
 * a small thing that is gone wrecks the few cells it stood in.
 */

/** An opaque RGB frame, 3 bytes a pixel, rows top down. */
export interface Frame {
    width: number;
    height: number;
    data: Uint8Array;
}

export interface Comparison {
    /** Mean SSIM over R, G and B, 1 when identical. */
    ssim: number;
    /** Cells whose own SSIM is under {@link CELL_CHANGED_BELOW}. */
    changedCells: number;
    cells: number;
    /** The worst cell's SSIM and its top left corner, in pixels. */
    worst: { ssim: number; x: number; y: number };
}

export interface Limits {
    /** Least mean SSIM that passes. */
    minSsim: number;
    /** Most changed cells that pass, as a share of all of them. */
    maxChangedShare: number;
}

export const LIMITS: Limits = { minSsim: 0.98, maxChangedShare: 0.002 };

/** SSIM window edge and step, pixels. */
const WINDOW = 8;
const STEP = 4;
/** Cell edge, pixels. */
export const CELL = 32;
export const CELL_CHANGED_BELOW = 0.8;
/** The usual SSIM constants for 8-bit channels. */
const C1 = (0.01 * 255) ** 2;
const C2 = (0.03 * 255) ** 2;

function windowSsim(a: Frame, b: Frame, x0: number, y0: number, channel: number): number {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = y0; y < y0 + WINDOW; y++) {
        let i = (y * a.width + x0) * 3 + channel;
        for (let x = 0; x < WINDOW; x++, i += 3) {
            const p = a.data[i], q = b.data[i];
            sa += p;
            sb += q;
            saa += p * p;
            sbb += q * q;
            sab += p * q;
        }
    }
    const n = WINDOW * WINDOW;
    const ma = sa / n, mb = sb / n;
    const va = saa / n - ma * ma, vb = sbb / n - mb * mb, cov = sab / n - ma * mb;
    return ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
}

export function compareFrames(a: Frame, b: Frame): Comparison {
    if (a.width !== b.width || a.height !== b.height) {
        throw new Error(`frames differ in size: ${a.width}x${a.height} and ${b.width}x${b.height}`);
    }
    if (a.width < WINDOW || a.height < WINDOW) {
        throw new Error('frames are smaller than the comparison window');
    }
    const cols = Math.ceil(a.width / CELL), rows = Math.ceil(a.height / CELL);
    const sums = new Float64Array(cols * rows), counts = new Uint32Array(cols * rows);
    let sum = 0, count = 0;
    for (let y = 0; y + WINDOW <= a.height; y += STEP) {
        for (let x = 0; x + WINDOW <= a.width; x += STEP) {
            const s = (windowSsim(a, b, x, y, 0) + windowSsim(a, b, x, y, 1) + windowSsim(a, b, x, y, 2)) / 3;
            sum += s;
            count++;
            const cell = Math.floor((y + WINDOW / 2) / CELL) * cols + Math.floor((x + WINDOW / 2) / CELL);
            sums[cell] += s;
            counts[cell]++;
        }
    }
    let changedCells = 0, cells = 0;
    const worst = { ssim: Infinity, x: 0, y: 0 };
    for (let c = 0; c < sums.length; c++) {
        if (counts[c] === 0) {
            continue;
        }
        cells++;
        const s = sums[c] / counts[c];
        if (s < CELL_CHANGED_BELOW) {
            changedCells++;
        }
        if (s < worst.ssim) {
            Object.assign(worst, { ssim: s, x: (c % cols) * CELL, y: Math.floor(c / cols) * CELL });
        }
    }
    return { ssim: sum / count, changedCells, cells, worst };
}

/** Why the comparison fails the limits; empty when it passes. */
export function failures(c: Comparison, limits: Limits = LIMITS): string[] {
    const out: string[] = [];
    // Not `<`: a NaN has to fail.
    if (!(c.ssim >= limits.minSsim)) {
        out.push(`${(c.ssim * 100).toFixed(2)}% alike, needs ${(limits.minSsim * 100).toFixed(0)}%`);
    }
    if (!(c.changedCells <= limits.maxChangedShare * c.cells)) {
        out.push(`${c.changedCells} of ${c.cells} cells changed, worst at ${c.worst.x},${c.worst.y}`);
    }
    return out;
}

/** The absolute difference, four times over so that small ones show. */
export function differenceFrame(a: Frame, b: Frame): Frame {
    const data = new Uint8Array(a.data.length);
    for (let i = 0; i < data.length; i++) {
        data[i] = Math.min(255, Math.abs(a.data[i] - b.data[i]) * 4);
    }
    return { width: a.width, height: a.height, data };
}
