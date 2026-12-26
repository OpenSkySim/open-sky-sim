/**
 * What the Luna-3 optical landing system shows an eye on the approach.
 *
 * Five lens boxes stand one over the other, each a colour of its own, and the
 * colour tells the pilot the height: flashing yellow far above the path,
 * yellow above it, green on it, red below, flashing red far below. The bands
 * are 25' slices of the approach, green and yellow two slices each, red and
 * the flashing ones one (drawing of project 1143.5's approach). Where two
 * bands meet their beams overlap and both boxes are seen.
 */
import { PaletteCategory } from '../../config/palettes/palette';
import { CARRIER_GLIDESLOPE_DEG } from './carrierDeckLayout';
import { CARRIER_EYE_ABOVE_HOOK_M, carrierGlidePathLocal } from './overlay/approachAids';

/** One slice of the approach (deg). */
export const LUNA_SLICE_DEG = 25 / 60;
/** How far a beam reaches into its neighbour's band (deg). */
export const LUNA_OVERLAP_DEG = 4 / 60;
/** Seen only from within this angle either side of the approach (deg). */
const LUNA_AZIMUTH_HALF_DEG = 25;

export type LunaColour = 'yellow' | 'green' | 'red';

export const LUNA_LIGHT_CATEGORY: Readonly<Record<LunaColour, PaletteCategory>> = {
    yellow: PaletteCategory.LIGHT_YELLOW,
    green: PaletteCategory.LIGHT_GREEN,
    red: PaletteCategory.LIGHT_RED,
};

/** The lens boxes, the top one first. */
export const LUNA_CELLS: readonly { colour: LunaColour; flashing: boolean }[] = [
    { colour: 'yellow', flashing: true },
    { colour: 'yellow', flashing: false },
    { colour: 'green', flashing: false },
    { colour: 'red', flashing: false },
    { colour: 'red', flashing: true },
];

/**
 * Where box k gives way to box k + 1, degrees above the path. The outer two
 * have no far edge: too high or too low by any amount still flashes.
 */
const BORDERS_DEG = [3, 1, -1, -2].map(slices => slices * LUNA_SLICE_DEG);

/** Is box `cell` seen from `aboveDeg` above the path? Two are, where their bands meet. */
export function lunaCellLit(cell: number, aboveDeg: number): boolean {
    const top = cell === 0 ? Infinity : BORDERS_DEG[cell - 1] + LUNA_OVERLAP_DEG;
    const bottom = cell === LUNA_CELLS.length - 1 ? -Infinity : BORDERS_DEG[cell] - LUNA_OVERLAP_DEG;
    return aboveDeg < top && aboveDeg > bottom;
}

/** The one box whose band `aboveDeg` above the path is in, 0 the top. */
export function lunaCell(aboveDeg: number): number {
    const k = BORDERS_DEG.findIndex(border => aboveDeg > border);
    return k < 0 ? LUNA_CELLS.length - 1 : k;
}

/** How far above the path a carrier-local eye is (deg), or undefined where the Luna cannot be seen. */
export function lunaAboveDeg(x: number, y: number, z: number): number | undefined {
    const g = carrierGlidePathLocal(x, y, z, CARRIER_EYE_ABOVE_HOOK_M);
    if (g.short <= 0) return undefined;
    if (Math.abs(Math.atan2(g.offset, g.short)) > (LUNA_AZIMUTH_HALF_DEG * Math.PI) / 180) return undefined;
    return g.angleDeg - CARRIER_GLIDESLOPE_DEG;
}

/** Flashes per second of the outer boxes. */
const FLASH_HZ = 2;

/** Is a flashing box lit at `timeS`? */
export function lunaFlashOn(timeS: number): boolean {
    return (timeS * FLASH_HZ) % 1 < 0.6;
}
