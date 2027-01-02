/**
 * Which roofs carry pantiles, and their size. buildingBuild.ts marks the faces,
 * shaders/constantFP.ts draws the waves on them.
 */

import { BuildingTone } from './buildingTones';

/** What a tiled roof's vertices carry in place of a wall's seed (-1: a plain face). */
export const ROOF_TILES_MARK = -2;
/** From the crest of one wave to the next, metres. */
export const ROOF_WAVE_M = 0.3;
/** One course of tiles up the slope, metres. */
export const ROOF_COURSE_M = 0.4;
/** Tiles need a slope for the rain to run off: the flattest that gets them, 12 degrees. */
const MAX_UP = Math.cos(12 * Math.PI / 180);

/** Over this footprint a pitched roof of unknown make is a hall's or a barn's sheeting, square metres. */
const MAX_HOUSE_M2 = 600;

const TILED = new Set<number>([
    BuildingTone.RoofTileRed, BuildingTone.RoofTileBrown, BuildingTone.RoofSlate, BuildingTone.RoofGrey,
]);

/**
 * Whether a building's roof is tiled where it is steep enough (isTileSlope).
 * By its tone, not metal, copper or glass; but a roof whose colour was
 * `measured` from above has only the tone nearest that colour (buildingPlan.ts),
 * "metal" being any pale roof, so there the building's size decides.
 */
export function isTiledRoof(tone: number, measured: boolean, areaM2: number): boolean {
    return measured ? areaM2 <= MAX_HOUSE_M2 : TILED.has(tone);
}

/** Whether a face, its unit normal `up` upward, is steep enough for tiles. */
export function isTileSlope(up: number): boolean {
    return up < MAX_UP;
}
