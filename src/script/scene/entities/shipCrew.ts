import { perCarrier } from '../../state/activeCarrier';
import { KUZ_DECK_Y, TAKEOFF_POSITIONS } from './carrierDeckLayout';
import { KUZ_HANGAR_FLOOR_Y } from './carrierParkedAircraft';
import { ActorPlace, CrewGesture, SoloAct, attend, soloGesture, talkGesture } from './crewAct';
import { CrewDressKind } from './crewDress';
import { CrewRound } from './crewRound';
import { CrewSpot } from './pilotCrew';
import { PilotLook } from './pilotLook';

/**
 * The ship's company at work below decks: not pilots, so in the navy's
 * dress (crewDress.ts) and not to be taken over by a click (pilotCrew.ts has the pilots).
 * They are in the Ulyanovsk's rooms round the ready room
 * (tools/ulyanovsk_decks.py), at the benches, consoles and tables there: keep
 * their places in step with that file's furniture. On both carriers, those who
 * work on the aircraft are out on the flight deck and in the hangar.
 */
export interface CrewPost extends CrewSpot {
    /** The room they are in (ulyanovsk_decks.py SPACES), or 'deck' or 'hangar'. */
    room: string;
    look: PilotLook;
    /** What they do alone (crewAct.ts), if they are in no group. */
    solo?: SoloAct;
    /** Where they walk to from here and back (crewRound.ts); they are in no group. */
    round?: CrewRound;
    /** What their habits go by, if not their place: for one who walks. */
    habit?: number;
    /** Those they talk with, themselves among them, and what that group may point at. */
    group?: { members: readonly CrewPost[]; focus?: { x: number; z: number } };
}

/** These talk with each other, and point at `focus` if they have one. */
function talking(members: CrewPost[], focus?: { x: number; z: number }): CrewPost[] {
    const group = { members, focus };
    for (const m of members) m.group = group;
    return members;
}

/** This one is on their own, at `solo`. */
function alone(solo: SoloAct, p: CrewPost): CrewPost {
    p.solo = solo;
    return p;
}

/** This one, on their own, walks from here (at `solo`) by `way` to `to`, and back. */
function walks(solo: SoloAct, p: CrewPost, way: CrewRound['way'], to: CrewRound['to'], stayS: CrewRound['stayS']): CrewPost {
    p.round = { way, to, stayS };
    p.habit = seedOf(p);
    return alone(solo, p);
}

/** A place's own number, for its own habits. */
const seedOf = (p: ActorPlace) => p.x * 1.7 + p.z * 0.31;

/** What `post`'s holder does at time `t` (s), into `out`; someone at (visitor.x, visitor.z) is looked at by `share` (0..1). */
export function crewGesture(post: CrewPost, t: number, out: CrewGesture, visitor?: { x: number; z: number }, share = 0): CrewGesture {
    const { group } = post;
    if (group) talkGesture(group.members, group.members.findIndex(m => m.x === post.x && m.z === post.z), seedOf(group.members[0]), t, out, group.focus);
    else soloGesture(post.solo ?? 'watch', post.habit ?? seedOf(post), t, post.seated === true, out);
    if (visitor) attend(out, post, visitor.x, visitor.z, share);
    return out;
}

/** The cloth under each dress (crewDress.ts), as it looks at noon. */
export const CREW_CLOTHES: Record<CrewDressKind, string> = {
    /** The black working jacket and trousers. */
    sailor: '#191c23',
    /** The navy blue jumper and trousers. */
    jumper: '#10182f',
    officer: '#1d2536',
    /** Cook and steward: white. */
    cook: '#cfcdc4',
    /** Those who work on the aircraft: dark blue overalls, or charcoal. */
    overalls: '#1f2e50',
    overalls_dark: '#33353a',
    overalls_helmet: '#1f2e50',
    /** The trousers under the thick jacket. */
    jacket: '#1b1f29',
    jacket_camo: '#4d5a37',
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
    // Inside the ship nobody wears a cap.
    // A seat is as high as the figure as built sits: seated, all are that size.
    return { room, x, y, z, heading, seated, look: { height: seated ? 1 : height, girth, suit: CREW_CLOTHES[dress], dress, capOff: true } };
}

/** A seat's hips are 0.1 m behind its middle (pilotSeats.ts SEAT_HIPS_BACK_M): the places given are the hips'. */
const ULYANOVSK_POSTS = (): CrewPost[] => [
    // Hangar deck: at the bench and the table, along the shelves, on the engine, at the pumps' switchboard.
    alone('work', post('workshop', HANGAR_DECK_Y, 'sailor', 20.6, 6.25, FORWARD)),
    // From the workshop's table to the stores.
    walks('work', post('workshop', HANGAR_DECK_Y, 'sailor', 22.7, 10.3, FORWARD),
        [[22.8, 13.0], [22.8, 15.45], [29.6, 15.45], [29.6, 13.0], [28.9, 10.9]], { x: 28.35, z: 9.3, heading: STARBOARD, solo: 'work' }, [24, 12]),
    alone('work', post('stores', HANGAR_DECK_Y, 'jumper', 27.25, 8.2, PORT)),
    // Round the engine, to its other side.
    walks('work', post('engine_shop', HANGAR_DECK_Y, 'sailor', 23.85, 21.6, PORT),
        [[24.2, 20.3], [23.4, 18.9], [21.9, 19.0], [21.75, 20.6]], { x: 21.7, z: 22.2, heading: STARBOARD, solo: 'work' }, [21, 17]),
    alone('work', post('engine_shop', HANGAR_DECK_Y, 'sailor', 21.5, 25.75, AFT)),
    alone('work', post('pump_room', HANGAR_DECK_Y, 'jumper', 28.6, 26.1, AFT)),
    // Ready room deck: the flight gear's keeper, the cook at the counter, three at the tables, one at a cabin's desk.
    // To the officer in the cabins, by the long passage.
    walks('watch', post('gear', READY_ROOM_DECK_Y, 'sailor', 21.7, 29.9, STARBOARD),
        [[21.2, 29.0], [21.1, 28.4], [18.95, 28.4], [18.95, 43.6], [21.3, 43.6]], { x: 25.8, z: 43.4, heading: STARBOARD, solo: 'watch' }, [16, 10]),
    // Round to the tables, and back to the counter.
    walks('work', post('mess', READY_ROOM_DECK_Y, 'cook', 24.9, 32.7, FORWARD),
        [[21.7, 32.7], [21.4, 33.6], [21.4, 35.8]], { x: 23.3, z: 36.1, heading: FORWARD, solo: 'work' }, [19, 7]),
    ...talking([
        post('mess', READY_ROOM_DECK_Y, 'jumper', 23.2, 33.475, AFT, true),
        post('mess', READY_ROOM_DECK_Y, 'jumper', 24.6, 35.125, FORWARD, true),
    ]),
    alone('eat', post('mess', READY_ROOM_DECK_Y, 'jumper', 25.2, 36.875, AFT, true)),
    alone('console', post('cabins', READY_ROOM_DECK_Y, 'officer', 27.1, 43.5, STARBOARD, true)),
    // Gallery deck. Flight operations: two at the consoles, one at the plot, one at the board.
    alone('console', post('flight_ops', GALLERY_DECK_Y, 'jumper', 20.5, 24.25, PORT, true)),
    alone('radio', post('flight_ops', GALLERY_DECK_Y, 'sailor', 20.5, 27.55, PORT, true)),
    alone('work', post('flight_ops', GALLERY_DECK_Y, 'officer', 23.5, 27.6, FORWARD)),
    // From the board to the officer at the charts.
    walks('work', post('flight_ops', GALLERY_DECK_Y, 'jumper', 22.4, 29.4, AFT),
        [[24.9, 28.4], [25.4, 26.1], [27.5, 26.0], [27.8, 26.8], [30.0, 26.8]], { x: 30.4, z: 26.1, heading: 2.25, solo: 'watch' }, [18, 11]),
    // Off watch, across the bunk room's table.
    ...talking([
        post('bunk_room', GALLERY_DECK_Y, 'jumper', 21.975, 33.8, STARBOARD, true),
        post('bunk_room', GALLERY_DECK_Y, 'jumper', 24.025, 34.5, PORT, true),
    ]),
    // Two officers at the wardroom's table, the steward at the sideboard.
    ...talking([
        post('wardroom', GALLERY_DECK_Y, 'officer', 21.575, 41.8, STARBOARD, true),
        post('wardroom', GALLERY_DECK_Y, 'officer', 23.625, 43.2, PORT, true),
    ]),
    walks('work', post('wardroom', GALLERY_DECK_Y, 'cook', 20.2, 45.2, PORT),
        [[21.4, 45.5]], { x: 22.6, z: 45.1, heading: FORWARD, solo: 'work' }, [15, 9]),
    // At the chart table, and the weather's screens.
    alone('work', post('chart_room', GALLERY_DECK_Y, 'officer', 31.4, 25.2, STARBOARD)),
    alone('console', post('chart_room', GALLERY_DECK_Y, 'jumper', 30.75, 30.2, AFT, true)),
    // Two radio operators, and one at the racks.
    alone('console', post('radio_room', GALLERY_DECK_Y, 'jumper', 31.25, 40.35, FORWARD, true)),
    alone('radio', post('radio_room', GALLERY_DECK_Y, 'sailor', 31.25, 45.7, AFT, true)),
    // With a signal for the officers in the wardroom.
    walks('work', post('radio_room', GALLERY_DECK_Y, 'jumper', 31.9, 43.0, STARBOARD),
        [[30.0, 43.0], [27.9, 43.0], [27.4, 42.5], [25.3, 42.5]], { x: 24.85, z: 42.9, heading: PORT, solo: 'watch' }, [22, 9]),
];

export const SHIP_CREW_POSTS: readonly CrewPost[] = perCarrier<readonly CrewPost[]>({ kuznetsov: [], ulyanovsk: ULYANOVSK_POSTS() });

/** Out on the flight deck, dressed for the wind: hats on, in daylight. */
function onDeck(dress: CrewDressKind, x: number, z: number, heading: number): CrewPost {
    const p = post('deck', KUZ_DECK_Y, dress, x, z, heading);
    return { ...p, look: { ...p.look, capOff: false, outdoors: true } };
}

const inHangar = (dress: CrewDressKind, x: number, z: number, heading: number) => post('hangar', KUZ_HANGAR_FLOOR_Y, dress, x, z, heading);

/**
 * On the flight deck between the first two take-off positions, off both
 * lanes, and along the island, off the landing area.
 */
function deckPosts(): CrewPost[] {
    const [one, two] = [TAKEOFF_POSITIONS[0].start, TAKEOFF_POSITIONS[1].start];
    const x = (one.x + two.x) / 2, z = one.z;
    return [
        // Seeing the aircraft at position 1 off.
        ...talking([
            onDeck('overalls_helmet', x - 0.2, z - 4.6, PORT),
            onDeck('jacket_camo', x - 1.4, z - 5.9, PORT + 0.9),
            onDeck('jacket', x - 1.3, z - 3.2, PORT - 0.9),
        ], one),
        // One for position 2, and two talking behind.
        alone('signal', onDeck('overalls_helmet', x + 1.7, z + 2.5, STARBOARD)),
        ...talking([
            onDeck('jacket', x - 0.8, z + 8, STARBOARD + 0.3),
            onDeck('jacket_camo', x + 0.5, z + 7.6, PORT + 0.3),
        ]),
        // By the island: three, two and two.
        ...talking([
            onDeck('jacket', 20, -2, 0.9),
            onDeck('jacket_camo', 21.2, -1.1, PORT - 0.6),
            onDeck('overalls_dark', 19.8, -0.2, 2.2),
        ], one),
        ...talking([
            onDeck('overalls', 19.6, 22, AFT + 0.5),
            onDeck('overalls_dark', 20.2, 23.3, FORWARD + 0.5),
        ]),
        ...talking([
            onDeck('overalls_dark', 20.4, 33, PORT + 0.7),
            onDeck('overalls', 20.9, 34.2, PORT - 0.7),
        ], { x: 0, z: 45 }),
        // Between the take-off positions and the island, behind the aircraft at position 2.
        walks('watch', onDeck('overalls', x + 0.2, z + 12, FORWARD), [[x + 0.2, z + 30]], { x: 18.6, z: -5.5, heading: AFT + 0.4, solo: 'watch' }, [12, 14]),
        // Along the island.
        walks('watch', onDeck('jacket_camo', 18.4, 4, PORT), [[18.0, 12]], { x: 18.0, z: 28, heading: PORT, solo: 'watch' }, [13, 11]),
    ];
}

/** In the hangar, round the helicopters' noses and the forward Yak-44 (KUZ_PARKED_AIRCRAFT). */
const hangarPosts = (): CrewPost[] => [
    ...talking([
        inHangar('jacket_camo', -3.2, 69.8, AFT + 1.0),
        inHangar('overalls', -2.0, 69.0, PORT + 0.4),
    ], { x: -4.6, z: 76 }),
    alone('watch', inHangar('jacket_camo', -5.6, 69.3, AFT - 0.2)),
    ...talking(perCarrier({
        kuznetsov: [inHangar('jacket_camo', 13.9, 69.2, AFT + 0.4), inHangar('jacket_camo', 15.6, 69.6, AFT - 0.4)],
        ulyanovsk: [inHangar('jacket_camo', 10.4, 91.2, AFT + 0.4), inHangar('jacket_camo', 12.3, 91.6, AFT - 0.4)],
    }), perCarrier({ kuznetsov: { x: 15.2, z: 76 }, ulyanovsk: { x: 12, z: 98 } })),
    ...talking([
        inHangar('jacket_camo', 13.4, 34, PORT + 0.5),
        inHangar('overalls_dark', 13.0, 35.6, PORT - 0.7),
    ], { x: 5.3, z: 30 }),
    // Along the hangar's two sides, past the Yak-44s.
    walks('watch', inHangar('overalls', 13.7, 39.5, PORT), [], { x: 13.7, z: 63.5, heading: PORT, solo: 'work' }, [12, 15]),
    walks('work', inHangar('overalls_dark', -3.4, 34, STARBOARD), [], { x: -3.4, z: 64.5, heading: STARBOARD, solo: 'watch' }, [16, 11]),
];

/** The crew who work on the aircraft, on both carriers. */
export const AIRCRAFT_CREW_POSTS: readonly CrewPost[] = [...deckPosts(), ...hangarPosts()];
/** Everyone aboard who is no pilot. */
export const ALL_CREW_POSTS: readonly CrewPost[] = [...SHIP_CREW_POSTS, ...AIRCRAFT_CREW_POSTS];

/** Those on the flight deck are shown this near (m), from the deck or the air. */
const DECK_SHOWN_WITHIN_M = 150;
/** Feet above this are up on the flight deck or over it, as far as seeing those on it goes. */
const ABOVE_DECK_Y = KUZ_DECK_Y - 1;
/** In the hangar: this far along it, and from this far above its floor (a camera behind an aircraft there). */
const HANGAR_SHOWN_WITHIN_M = 90;
const HANGAR_SHOWN_ABOVE_M = 3.2;

/** The crew are shown on the deck the viewer is on (its floor this near the viewer's feet, m), this near along it. */
const SAME_DECK_M = 1.9;
const SHOWN_WITHIN_M = 32;

/** Whether the one at `post` can be in view of someone whose feet (or eye less a figure's height) are at (x, y, z), carrier-local. */
export function crewPostInView(post: CrewPost, x: number, y: number, z: number): boolean {
    if (post.room === 'deck') return y > ABOVE_DECK_Y && Math.hypot(post.x - x, post.y - y, post.z - z) < DECK_SHOWN_WITHIN_M;
    if (post.room === 'hangar') {
        return y > post.y - SAME_DECK_M && y < post.y + HANGAR_SHOWN_ABOVE_M && Math.hypot(post.x - x, post.z - z) < HANGAR_SHOWN_WITHIN_M;
    }
    return Math.abs(post.y - y) < SAME_DECK_M && Math.hypot(post.x - x, post.z - z) < SHOWN_WITHIN_M;
}
