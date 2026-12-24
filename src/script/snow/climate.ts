/**
 * The world's climate: monthly air temperature and precipitation at any point.
 *
 * Measured means of 1961-1990 on half-degree cells, cut from the CRU CL 2.0
 * climatology by tools/prep_climate.py. The file (assets/climate/cru.bin) is
 * read by climateFile.ts and handed to {@link setClimate}, which must have
 * happened before anything is asked for here.
 */

/** Temperature falls this much per metre of height, degC. */
export const LAPSE_C_PER_M = 0.0062;

export interface Climate {
    /** Air temperature brought down to sea level, degC: means of the twelve months. */
    tempC: Float64Array;
    /** Precipitation, mm a month, at the height of the ground round about. */
    rainMm: Float64Array;
    /** Mean height of that ground, metres. */
    groundM: number;
}

/** The file's grid; must match tools/prep_climate.py. */
const COLS = 720, ROWS = 360, PLANES = 26, MONTHS = 12;
const MONTH_DAYS = 365 / MONTHS;

let table: Uint8Array | undefined;

/** Takes the file's contents, unzipped: undoes the differences from west to east. */
export function setClimate(steps: Uint8Array): void {
    if (steps.length !== COLS * ROWS * PLANES) {
        throw new Error(`climate file holds ${steps.length} bytes, not ${COLS * ROWS * PLANES}`);
    }
    const values = new Uint8Array(steps);
    for (let i = 0; i < values.length; i++) {
        if (i % COLS > 0) {
            values[i] += values[i - 1];
        }
    }
    table = values;
}

/** The climate at a point, between the middles of the cells round it. */
export function climateAt(latDeg: number, lonDeg: number): Climate {
    if (!table) {
        throw new Error('no climate set');
    }
    const x = (lonDeg + 180) / 360 * COLS - 0.5, y = (90 - latDeg) / 180 * ROWS - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const out: Climate = { tempC: new Float64Array(MONTHS), rainMm: new Float64Array(MONTHS), groundM: 0 };
    for (let k = 0; k < 4; k++) {
        const i = x0 + (k & 1), j = y0 + (k >> 1);
        const w = (1 - Math.abs(x - i)) * (1 - Math.abs(y - j));
        const cell = Math.min(ROWS - 1, Math.max(0, j)) * COLS + (i % COLS + COLS) % COLS;
        const at = (plane: number) => table![plane * ROWS * COLS + cell];
        for (let m = 0; m < MONTHS; m++) {
            out.tempC[m] += w * (at(m) / 2 - 75);
            out.rainMm[m] += w * (at(MONTHS + m) / 255) ** 2 * 2550;
        }
        out.groundM += w * at(2 * MONTHS) * 40;
    }
    return out;
}

/** The mean height of the highest land within `reachDeg` of a point, metres; undefined where there is only sea. */
export function landNear(latDeg: number, lonDeg: number, reachDeg: number): number | undefined {
    const col = Math.floor((lonDeg + 180) / 360 * COLS), row = Math.floor((90 - latDeg) / 180 * ROWS);
    const reach = Math.ceil(reachDeg / 180 * ROWS), size = ROWS * COLS;
    let highest: number | undefined;
    for (let j = Math.max(0, row - reach); j <= Math.min(ROWS - 1, row + reach); j++) {
        for (let i = col - reach; i <= col + reach; i++) {
            const cell = j * COLS + (i % COLS + COLS) % COLS;
            if (table![(2 * MONTHS + 1) * size + cell] > 0) {
                highest = Math.max(highest ?? 0, table![2 * MONTHS * size + cell] * 40);
            }
        }
    }
    return highest;
}

/** A month's means on a day of the year, 1..365: each stands for the middle of its month. */
export function onDay(monthly: Float64Array, dayOfYear: number): number {
    const m = (dayOfYear - 0.5) / MONTH_DAYS - 0.5, m0 = Math.floor(m), f = m - m0;
    const of = (i: number) => monthly[(i % MONTHS + MONTHS) % MONTHS];
    return of(m0) * (1 - f) + of(m0 + 1) * f;
}
