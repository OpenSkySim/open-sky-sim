import { perCarrier } from '../../state/activeCarrier';
import { CrewDressKind } from './crewDress';
import { CrewSpot } from './pilotCrew';
import { PilotLook } from './pilotLook';

/**
 * The ship's company at work below decks: not pilots, so in the navy's
 * dress (crewDress.ts) and not to be taken over by a click (pilotCrew.ts has the pilots).
 * They are in the Ulyanovsk's rooms round the ready room
 * (tools/ulyanovsk_decks.py), at the benches, consoles and tables there: keep
 * their places in step with that file's furniture.
 */
export interface CrewPost extends CrewSpot {
    /** The room they are in (ulyanovsk_decks.py SPACES). */
    room: string;
    look: PilotLook;
}

/** The cloth under each dress (crewDress.ts), as it looks at noon. */
export const CREW_CLOTHES: Record<CrewDressKind, string> = {
    /** The black working jacket and trousers. */
    sailor: '#191c23',
    officer: '#1d2536',
    /** Cook and steward: white. */
    cook: '#cfcdc4',
};

const HANGAR_DECK_Y = 4.5;
const READY_ROOM_DECK_Y = 8;
const GALLERY_DECK_Y = 10.9;

const FORWARD = Math.PI, AFT = 0, STARBOARD = Math.PI / 2, PORT = -Math.PI / 2;

/** Heights and builds, in turn: nobody the same as the next. */
const BUILDS: readonly [height: number, girth: number][] = [
    [0.98, 1.05], [1.03, 0.92], [0.95, 1.18], [1.0, 1.0], [0.93, 0.9], [1.04, 1.12], [0.97, 0.95],
];

let made = 0;
function post(room: string, y: number, dress: CrewDressKind, x: number, z: number, heading: number, seated = false): CrewPost {
    const [height, girth] = BUILDS[made++ % BUILDS.length];
    // A seat is as high as the figure as built sits: seated, all are that size.
    // Sailors wear the cap at work on the hangar deck; in the rooms above they have it off.
    const capOff = dress === 'sailor' && y !== HANGAR_DECK_Y;
    return { room, x, y, z, heading, seated, look: { height: seated ? 1 : height, girth, suit: CREW_CLOTHES[dress], dress, capOff } };
}

/** A seat's hips are 0.1 m behind its middle (pilotSeats.ts SEAT_HIPS_BACK_M): the places given are the hips'. */
const ULYANOVSK_POSTS = (): CrewPost[] => [
    // Hangar deck: at the bench and the table, along the shelves, on the engine, at the pumps' switchboard.
    post('workshop', HANGAR_DECK_Y, 'sailor', 20.6, 6.25, FORWARD),
    post('workshop', HANGAR_DECK_Y, 'sailor', 22.7, 10.3, FORWARD),
    post('stores', HANGAR_DECK_Y, 'sailor', 27.25, 8.2, PORT),
    post('engine_shop', HANGAR_DECK_Y, 'sailor', 23.85, 21.6, PORT),
    post('engine_shop', HANGAR_DECK_Y, 'sailor', 21.5, 25.75, AFT),
    post('pump_room', HANGAR_DECK_Y, 'sailor', 28.6, 26.1, AFT),
    // Ready room deck: the flight gear's keeper, the cook at the counter, three at the tables, one at a cabin's desk.
    post('gear', READY_ROOM_DECK_Y, 'sailor', 21.7, 29.9, STARBOARD),
    post('mess', READY_ROOM_DECK_Y, 'cook', 24.9, 32.7, FORWARD),
    post('mess', READY_ROOM_DECK_Y, 'sailor', 23.2, 33.475, AFT, true),
    post('mess', READY_ROOM_DECK_Y, 'sailor', 24.6, 35.125, FORWARD, true),
    post('mess', READY_ROOM_DECK_Y, 'sailor', 25.2, 36.875, AFT, true),
    post('cabins', READY_ROOM_DECK_Y, 'officer', 27.1, 43.5, STARBOARD, true),
    // Gallery deck. Flight operations: two at the consoles, one at the plot, one at the board.
    post('flight_ops', GALLERY_DECK_Y, 'sailor', 20.5, 24.25, PORT, true),
    post('flight_ops', GALLERY_DECK_Y, 'sailor', 20.5, 27.55, PORT, true),
    post('flight_ops', GALLERY_DECK_Y, 'officer', 23.5, 27.6, FORWARD),
    post('flight_ops', GALLERY_DECK_Y, 'sailor', 22.4, 29.4, AFT),
    // Off watch, across the bunk room's table.
    post('bunk_room', GALLERY_DECK_Y, 'sailor', 21.975, 33.8, STARBOARD, true),
    post('bunk_room', GALLERY_DECK_Y, 'sailor', 24.025, 34.5, PORT, true),
    // Two officers at the wardroom's table, the steward at the sideboard.
    post('wardroom', GALLERY_DECK_Y, 'officer', 21.575, 41.8, STARBOARD, true),
    post('wardroom', GALLERY_DECK_Y, 'officer', 23.625, 43.2, PORT, true),
    post('wardroom', GALLERY_DECK_Y, 'cook', 20.2, 45.2, PORT),
    // At the chart table, and the weather's screens.
    post('chart_room', GALLERY_DECK_Y, 'officer', 31.4, 25.2, STARBOARD),
    post('chart_room', GALLERY_DECK_Y, 'sailor', 30.75, 30.2, AFT, true),
    // Two radio operators, and one at the racks.
    post('radio_room', GALLERY_DECK_Y, 'sailor', 31.25, 40.35, FORWARD, true),
    post('radio_room', GALLERY_DECK_Y, 'sailor', 31.25, 45.7, AFT, true),
    post('radio_room', GALLERY_DECK_Y, 'sailor', 31.9, 43.0, STARBOARD),
];

export const SHIP_CREW_POSTS: readonly CrewPost[] = perCarrier<readonly CrewPost[]>({ kuznetsov: [], ulyanovsk: ULYANOVSK_POSTS() });

/** The crew are shown on the deck the viewer is on (its floor this near the viewer's feet, m), this near along it. */
const SAME_DECK_M = 1.9;
const SHOWN_WITHIN_M = 32;

/** Whether the one at `post` can be in view of someone whose feet (or eye less a figure's height) are at (x, y, z), carrier-local. */
export function crewPostInView(post: CrewSpot, x: number, y: number, z: number): boolean {
    return Math.abs(post.y - y) < SAME_DECK_M && Math.hypot(post.x - x, post.z - z) < SHOWN_WITHIN_M;
}
