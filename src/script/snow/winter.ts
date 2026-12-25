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

/**
 * Leaf stages a broadleaf goes through in a year, each a tree sprite variant:
 * 0 bare, 1-4 the spring leafing out, 5-9 the autumn turning and falling.
 * See seasonStage.
 */
export const LEAF_STAGES = 10;
/** The day of year the leaves go from fresh green to dark green in spring: mid-May in the north, mid-November in the south. */
const DARK_FROM_NORTH_DAY = 135;
const DARK_FROM_SOUTH_DAY = 319;
/** The day of year the autumn starts, the tops turning yellow: 1 October in the north, 1 April in the south. */
const FALL_FROM_NORTH_DAY = 274;
const FALL_FROM_SOUTH_DAY = 91;
/**
 * Days after the autumn starts when stages 5 to 9 begin: the yellow tops at
 * once, the thinning from the first week on, the last thin stage by mid-November.
 */
const FALL_STAGE_OFFSETS: readonly number[] = [0, 12, 24, 36, 48];
/** The day of year the autumn's thinning ends, the leaves gone after it: 30 November in the north, 31 May in the south. */
const FALL_END_NORTH_DAY = 334;
const FALL_END_SOUTH_DAY = 151;
/** The intermediate green comes in this many days before the dark. */
const INTERMEDIATE_DAYS = 14;

/**
 * The leaf stage for how much leaf a tree has (vigour, 0 bare to 1 in full
 * leaf) and whether it is gaining leaf (spring) or losing it (autumn).
 */
export function seasonStage(vigour: number, rising: boolean): number {
    if (vigour < 0.05) return 0;
    if (rising) return vigour < 0.35 ? 1 : vigour < 0.7 ? 2 : vigour < 0.95 ? 3 : 4;
    return vigour >= 0.95 ? 5 : vigour >= 0.7 ? 6 : vigour >= 0.4 ? 7 : vigour >= 0.15 ? 8 : 9;
}

/**
 * The state of one altitude band after another at a place, on a day of the year: the bands times WINTER_CHANNELS.
 * With `stage`, also the leaf stage (seasonStage) of each band, in the same layout: its first channel.
 */
export function winterColumn(
    latDeg: number, lonDeg: number, dayOfYear: number, out: Float32Array, offset = 0, bands = SNOW_BANDS, bandM = SNOW_BAND_M,
    stage?: Float32Array, stageOffset = 0,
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
        let leaf = air[0] - cooler, grass = leaf, lake = leaf, ice = 0, lastLeaf = leaf;
        for (let i = 1; i <= days; i++) {
            const t = air[i] - cooler;
            lastLeaf = leaf;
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
        const vigour = smoothstep(full - (LEAF_FULL_C - LEAF_BARE_C), full, leaf);
        out[at + 1] = 1 - vigour;
        if (stage) {
            const rising = leaf > lastLeaf;
            let s = seasonStage(vigour, rising);
            if (rising) {
                // Spring by date, in the north or in the south (its spring): fresh green until two weeks before the
                // dark, the intermediate green for those two weeks, then dark.
                const dark = north ? DARK_FROM_NORTH_DAY : DARK_FROM_SOUTH_DAY;
                if (s >= 3 && dayOfYear < dark - INTERMEDIATE_DAYS) s = 2;
                else if (s === 4 && dayOfYear < dark) s = 3;
            } else {
                const from = north ? FALL_FROM_NORTH_DAY : FALL_FROM_SOUTH_DAY, end = north ? FALL_END_NORTH_DAY : FALL_END_SOUTH_DAY;
                if (dayOfYear >= from && dayOfYear <= end) {
                    // Autumn by date: five stages from the first yellow tops (1 October in the north, 1 April in the
                    // south) to the last thin orange (end of November, end of May), each a fifth of the season.
                    let k = 0;
                    while (k < FALL_STAGE_OFFSETS.length - 1 && dayOfYear - from >= FALL_STAGE_OFFSETS[k + 1]) k++;
                    s = 5 + k;
                } else if (s === 5 && dayOfYear < from) {
                    // Before the autumn, still dark green.
                    s = 4;
                }
            }
            stage[stageOffset + band * WINTER_CHANNELS] = s;
        }
        out[at + 2] = ice;
        out[at + 3] = air[days] - cooler;
    }
}
