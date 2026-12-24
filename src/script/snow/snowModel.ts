/**
 * The snowpack, day by day.
 *
 * Snow is not kept as a map of the ground but by what decides it: a coarse
 * grid of climate cells, and in each a stack of altitude bands times a few
 * classes of sun exposure. The land shader finds a spot's snow from its
 * position, its height and how much sun it gets, so the snow line follows
 * the real relief at any distance with no texture of the ground at all.
 *
 * Every (cell, band, exposure) is one snowpack: snow falls when it is cold,
 * settles, ages and darkens, and melts by the warmth of the air plus the
 * sunlight it absorbs (an enhanced temperature-index model, after
 * Pellicciotti et al. 2005). Shade takes away only the sunlight's part.
 */

import { LAPSE_C_PER_M, climateAt, onDay } from './climate';

/** Cells a side of the climate grid, and metres between them. */
export const SNOW_GRID = 17;
export const SNOW_CELL_M = 40_000;
/** Altitude bands from sea level up, and metres between them. */
export const SNOW_BANDS = 64;
export const SNOW_BAND_M = 125;
/**
 * The exposure classes: sunlight a surface gets over the day, against open
 * level ground. The shader interpolates between them.
 */
export const SNOW_EXPOSURES: readonly [number, number, number, number] = [0.2, 0.6, 1.1, 2.4];

/** Melt per degree above freezing, mm of water a day. */
const MELT_MM_PER_K = 1.8;
/** Melt per absorbed W/m2 of the day's mean sunlight, mm a day (0.0094 mm/h). */
const MELT_MM_PER_W = 0.2256;
/** Share of the sunlight above the atmosphere that reaches the ground, clouds included. */
const SUN_THROUGH = 0.5;
const ALBEDO_FRESH = 0.85;
const ALBEDO_OLD = 0.5;
const DENSITY_FRESH = 100;
const DENSITY_COLD = 330;
const DENSITY_WET = 450;
/** Snow left over from a summer is capped here (mm of water): the rest is glacier, not snowpack. */
const FIRN_CAP_MM = 1500;
/** Temperature swing of passing weather, degC either way. */
const WEATHER_K = 4.5;

export interface SnowPack {
    /** Water held as snow, mm. */
    swe: number;
    /** kg/m3 */
    density: number;
    albedo: number;
}

export function emptyPack(): SnowPack {
    return { swe: 0, density: DENSITY_FRESH, albedo: ALBEDO_FRESH };
}

/** Height of the snow, metres. */
export function snowDepthM(pack: SnowPack): number {
    return pack.swe / pack.density;
}

/** Share of precipitation that falls as snow. */
export function snowShare(tempC: number): number {
    return Math.min(1, Math.max(0, (2 - tempC) / 2));
}

/** What a day did to a pack, mm of water; for the books in the tests. */
export interface SnowDay {
    snowfall: number;
    melt: number;
}

/**
 * One day of weather on a snowpack: `sunW` is the day's mean sunlight on
 * open level ground (W/m2), `exposure` the share of it this surface gets.
 */
export function stepSnow(pack: SnowPack, tempC: number, precipMm: number, sunW: number, exposure: number, out?: SnowDay): void {
    const snow = precipMm * snowShare(tempC);
    if (snow > 0) {
        const swe = pack.swe + snow;
        // New snow lies loose on the old: the heights add up.
        pack.density = swe / (pack.swe / pack.density + snow / DENSITY_FRESH);
        pack.swe = swe;
        // A centimetre of new snow hides the old surface.
        pack.albedo += (ALBEDO_FRESH - pack.albedo) * Math.min(1, snow / 3);
    }
    let melt = 0;
    if (pack.swe > 0) {
        // Sunlight melts snow on days that are just below freezing on average.
        const thaw = Math.min(1, Math.max(0, (tempC + 3) / 5));
        if (thaw > 0) {
            melt = MELT_MM_PER_K * Math.max(0, tempC)
                + MELT_MM_PER_W * (1 - pack.albedo) * sunW * exposure * thaw
                + 0.0125 * (precipMm - snow) * Math.max(0, tempC);
            melt = Math.min(melt, pack.swe);
            pack.swe -= melt;
        }
        pack.density += ((thaw > 0.5 ? DENSITY_WET : DENSITY_COLD) - pack.density) * (thaw > 0.5 ? 0.06 : 0.025);
        pack.albedo += (ALBEDO_OLD - pack.albedo) * (thaw > 0.5 ? 0.12 : 0.03);
    }
    if (pack.swe < 0.05) {
        melt += pack.swe;
        pack.swe = 0;
        pack.density = DENSITY_FRESH;
        pack.albedo = ALBEDO_FRESH;
    }
    if (out) {
        out.snowfall = snow;
        out.melt = melt;
    }
}

/** The day's mean sunlight at the ground on level land, W/m2. */
export function dailySunW(latDeg: number, declinationDeg: number): number {
    const la = latDeg * Math.PI / 180, de = declinationDeg * Math.PI / 180;
    const c = Math.min(1, Math.max(-1, -Math.tan(Math.min(1.5533, Math.max(-1.5533, la))) * Math.tan(de)));
    const h = Math.acos(c);
    return SUN_THROUGH * 1361 / Math.PI * (h * Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.sin(h));
}

/** Passing weather on a day, -1..1: the same everywhere, cold and wet days in spells of about five. */
export function weatherOf(day: number): { warm: number; wet: number } {
    const warm = 0.5 * Math.sin(day * 1.17 + 0.6) + 0.3 * Math.sin(day * 0.53 + 2.1) + 0.2 * Math.sin(day * 2.71);
    // Mean 1 over a year (Math.max(0, sin) averages 1 / pi).
    const wet = Math.PI * Math.max(0, Math.sin(day * 1.17 + 1.9 + Math.sin(day * 0.31)));
    return { warm, wet };
}

/** weatherOf every day of the year, and the sun of the latitude asked for last: the same for a whole row of columns. */
const WEATHER = Array.from({ length: 366 }, (_, day) => weatherOf(day));
const sunRow = { latDeg: NaN, watts: new Float64Array(366) };

function sunOf(latDeg: number): Float64Array {
    if (sunRow.latDeg !== latDeg) {
        sunRow.latDeg = latDeg;
        for (let day = 1; day <= 365; day++) {
            sunRow.watts[day] = dailySunW(latDeg, -23.44 * Math.cos(2 * Math.PI * (day + 10) / 365));
        }
    }
    return sunRow.watts;
}

/** What a column is worked out for: altitude bands from sea level up, and exposure classes. */
export interface ColumnSteps {
    bands: number;
    bandM: number;
    exposures: readonly number[];
}

const TABLE_STEPS: ColumnSteps = { bands: SNOW_BANDS, bandM: SNOW_BAND_M, exposures: SNOW_EXPOSURES };

/**
 * Snow heights (m) in a column of altitude bands at one place, on a day of
 * the year: the bands times the exposures, exposure fastest. Run through
 * from the end of the summer before last, so high snowfields carry over.
 */
export function snowColumn(
    latDeg: number, lonDeg: number, dayOfYear: number, out: Float32Array, offset = 0, steps = TABLE_STEPS,
): void {
    const climate = climateAt(latDeg, lonDeg);
    const north = latDeg >= 0;
    // The snow year starts where the snow is least: September, or March in the south.
    const start = north ? 244 : 60;
    const sinceStart = ((dayOfYear - start) % 365 + 365) % 365;
    const days = 365 + sinceStart;
    const watts = sunOf(latDeg);
    const temp = new Float64Array(days), rain = new Float64Array(days), sun = new Float64Array(days);
    for (let i = 0; i < days; i++) {
        const day = (start + i - 1) % 365 + 1;
        const weather = WEATHER[day];
        temp[i] = onDay(climate.tempC, day) + WEATHER_K * weather.warm;
        rain[i] = onDay(climate.rainMm, day) / 30.4 * weather.wet;
        sun[i] = watts[day];
    }
    const pack = emptyPack();
    const coldest = temp.reduce((a, b) => Math.min(a, b));
    const { exposures } = steps;
    for (let band = 0; band < steps.bands; band++) {
        const h = band * steps.bandM;
        const cooler = LAPSE_C_PER_M * h;
        if (snowShare(coldest - cooler) === 0) {
            // It never snows this low.
            out.fill(0, offset + band * exposures.length, offset + (band + 1) * exposures.length);
            continue;
        }
        // Mountains catch more rain than the country round them, up to a point.
        const lift = Math.min(2.2, Math.max(0.7, 1 + 0.35 * (Math.min(h, 3500) - climate.groundM) / 1000));
        for (let e = 0; e < exposures.length; e++) {
            pack.swe = 0;
            pack.density = DENSITY_FRESH;
            pack.albedo = ALBEDO_FRESH;
            for (let i = 0; i < days; i++) {
                if (i === 365) {
                    pack.swe = Math.min(pack.swe, FIRN_CAP_MM);
                }
                stepSnow(pack, temp[i] - cooler, rain[i] * lift, sun[i], exposures[e]);
            }
            out[offset + band * exposures.length + e] = snowDepthM(pack);
        }
    }
}

/** Snow height (m) between a column's bands and exposure classes, as the shader reads it. */
export function columnDepth(column: Float32Array, altitudeM: number, exposure: number, offset = 0): number {
    const n = SNOW_EXPOSURES.length;
    const b = Math.min(SNOW_BANDS - 1, Math.max(0, altitudeM / SNOW_BAND_M));
    const b0 = Math.min(SNOW_BANDS - 2, Math.floor(b)), f = b - b0;
    const at = (e: number) => column[offset + b0 * n + e] * (1 - f) + column[offset + (b0 + 1) * n + e] * f;
    if (exposure <= SNOW_EXPOSURES[0]) return at(0);
    for (let e = 1; e < n; e++) {
        if (exposure <= SNOW_EXPOSURES[e]) {
            const k = (exposure - SNOW_EXPOSURES[e - 1]) / (SNOW_EXPOSURES[e] - SNOW_EXPOSURES[e - 1]);
            return at(e - 1) * (1 - k) + at(e) * k;
        }
    }
    return at(n - 1);
}
