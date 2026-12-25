import * as THREE from 'three';
import { CrewDressKind } from './crewDress';

/**
 * How one pilot on foot looks, beyond helmet on or off: their size, their
 * build and the colour of their flight suit.
 */
export interface PilotLook {
    /** Their height against the figure as built (1.80 m with the helmet on): 1 is that. */
    height: number;
    /** Their build: 1 as the suit is built, more for heavier, less for slimmer (PilotBodySkin.setBuild). */
    girth: number;
    /** The suit's colour at noon ('#rrggbb'); the palette's own suit colour is SUIT_COLOURS[0]. */
    suit: string;
    /** The ship's company's: what they wear over it (crewDress.ts), with its cap; a pilot has none. */
    dress?: CrewDressKind;
    /** Without the dress's cap. */
    capOff?: boolean;
    /** Seen by daylight, out on deck: the dress is lit by the sun, not the ship's lamps. */
    outdoors?: boolean;
}

/** The figure as built: the pilot you start as. */
export const DEFAULT_PILOT_LOOK: PilotLook = Object.freeze({
    height: 1, girth: 1, suit: '#6e7558',
} as const);

/**
 * The flight suits worn aboard, as they look at noon: three greens (the
 * palette's olive green first, a mid green and a dark green) and one beige.
 */
export const SUIT_COLOURS: readonly string[] = ['#6e7558', '#5b6b46', '#3d4732', '#a59878'];

/**
 * The pilots aboard, in turn: tall and short, slim and heavy, in the greens
 * and the beige. Heights run from about 1.67 m to 1.89 m with the helmet on.
 */
export const PILOT_LOOKS: readonly PilotLook[] = Object.freeze(([
    { height: 1.05, girth: 0.88, suit: SUIT_COLOURS[1] },
    { height: 0.93, girth: 1.25, suit: SUIT_COLOURS[2] },
    { height: 0.99, girth: 1.02, suit: SUIT_COLOURS[3] },
    { height: 1.03, girth: 1.17, suit: SUIT_COLOURS[0] },
    { height: 0.94, girth: 0.9, suit: SUIT_COLOURS[2] },
    { height: 1.01, girth: 1.09, suit: SUIT_COLOURS[1] },
] as PilotLook[]).map(l => Object.freeze(l)));

/** Pilot number `seed`'s look (1 is the first of PILOT_LOOKS), the same every time. */
export function pilotLook(seed: number): PilotLook {
    const n = PILOT_LOOKS.length;
    return PILOT_LOOKS[(((seed - 1) % n) + n) % n];
}

const _want = new THREE.Color();
const _base = new THREE.Color();

/** What the palette's colour `base` is multiplied by (linear RGB) to give `colour` at noon. */
function tintFrom(base: string, colour: string): [number, number, number] {
    _want.set(colour);
    _base.set(base);
    return [_want.r / _base.r, _want.g / _base.g, _want.b / _base.b];
}

/** What the palette's suit colour is multiplied by to give `suit`; [1, 1, 1] for the palette's own. */
export function suitTint(suit: string): [number, number, number] {
    return tintFrom(SUIT_COLOURS[0], suit);
}

/**
 * How far out each arm hangs for `girth` (rad, about the shoulder): a heavier
 * pilot's arms clear their fuller sides, a slimmer one's hang as built.
 */
export function armSpreadRad(girth: number): number {
    // The trunk's side at the elbow is 0.17 m out, 0.3 m below the shoulder.
    return Math.atan2(Math.max(0, girth - 1) * 0.17, 0.3);
}
