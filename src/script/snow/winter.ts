/**
 * What the cold does to living ground and still water: how brown the grass
 * is, how many broadleaf trees stand bare, how thick the lakes are frozen.
 *
 * Kept like the snow (snowModel.ts): by climate cell and altitude band, so
 * bare woods and frozen tarns begin at a height that follows the relief.
 * Worked out from the long-term mean temperature alone, without the passing
 * weather the snow is given: leaves do not come and go with a warm week.
 */

import { LAPSE_C_PER_M, climateAt, onDay } from './climate';
import { SNOW_BANDS, SNOW_BAND_M } from './snowModel';

/** Values a band: brown grass 0..1, bare broadleaf trees 0..1, lake ice in metres, and the day's mean air temperature, degC. */
export const WINTER_CHANNELS = 4;

/** Days the leaves, the grass and a lake lag the air. */
const LEAF_LAG_DAYS = 10;
const GRASS_LAG_DAYS = 20;
const LAKE_LAG_DAYS = 20;
/** Broadleaf trees are bare below the first (degC, lagged) and in full leaf above the second. */
const LEAF_BARE_C = 5;
const LEAF_FULL_C = 10;
/** Where summers are too cool for that, trees make do: in full leaf this far under the warmest day. */
const LEAF_SUMMER_MARGIN_C = 1;
/** Grass is all brown below the first and all green above the second. */
const GRASS_BROWN_C = -3;
const GRASS_GREEN_C = 4;
/** Ice grows as the root of the frost it has had: metres per root of a degree-day (snow-covered lake). */
const ICE_GROWTH = 0.017;
/** Ice melted per degree above freezing, metres a day. */
const ICE_MELT = 0.008;
/** Days run before the one asked for: from one summer, over the winter, to it. */
const RUN_DAYS = 365;

function smoothstep(a: number, b: number, v: number): number {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/** The state of one altitude band after another at a place, on a day of the year: the bands times WINTER_CHANNELS. */
export function winterColumn(
    latDeg: number, lonDeg: number, dayOfYear: number, out: Float32Array, offset = 0, bands = SNOW_BANDS, bandM = SNOW_BAND_M,
): void {
    const climate = climateAt(latDeg, lonDeg);
    const north = latDeg >= 0;
    // Starts at the last height of summer at least half a year back, when no lake is frozen by the winter asked for.
    const summer = north ? 202 : 20;
    const since = ((dayOfYear - summer) % 365 + 365) % 365;
    const days = since < 60 ? since + RUN_DAYS : since;
    const air = new Float64Array(days + 1);
    for (let i = 0; i <= days; i++) {
        air[i] = onDay(climate.tempC, (dayOfYear - days + i + 729) % 365 + 1);
    }
    const warmest = Math.max(...climate.tempC);
    for (let band = 0; band < bands; band++) {
        const cooler = LAPSE_C_PER_M * band * bandM;
        let leaf = air[0] - cooler, grass = leaf, lake = leaf, ice = 0;
        for (let i = 1; i <= days; i++) {
            const t = air[i] - cooler;
            leaf += (t - leaf) / LEAF_LAG_DAYS;
            grass += (t - grass) / GRASS_LAG_DAYS;
            lake += (t - lake) / LAKE_LAG_DAYS;
            if (t > 0) {
                ice = Math.max(0, ice - ICE_MELT * t);
            } else if (ice > 0 || lake < 0) {
                ice = Math.sqrt(ice * ice - ICE_GROWTH * ICE_GROWTH * t);
            }
        }
        const full = Math.min(LEAF_FULL_C, warmest - cooler - LEAF_SUMMER_MARGIN_C);
        const at = offset + band * WINTER_CHANNELS;
        out[at] = 1 - smoothstep(GRASS_BROWN_C, GRASS_GREEN_C, grass);
        out[at + 1] = 1 - smoothstep(full - (LEAF_FULL_C - LEAF_BARE_C), full, leaf);
        out[at + 2] = ice;
        out[at + 3] = air[days] - cooler;
    }
}
