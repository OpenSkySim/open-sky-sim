import { perCarrier } from '../../state/activeCarrier';
import { KUZ_DECK_Y, TAKEOFF_POSITIONS } from './carrierDeckLayout';
import { KUZ_HANGAR_FLOOR_Y } from './carrierParkedAircraft';
import { ActorPlace, CrewGesture, SoloAct, attend, soloGesture, talkGesture } from './crewAct';
import { CrewDressKind } from './crewDress';
import { CrewLeg, CrewRound, CrewWay } from './crewRound';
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
    /** The deck of their room, if they stand up on something in it. */
    deckY?: number;
    /** What they do alone (crewAct.ts), if they are in no group. */
    solo?: SoloAct;
    /** Where they walk to from here, and back in the end (crewRound.ts); they are in no group. */
    round?: CrewRound;
    /** What their habits go by, if not their place: for one who walks. */
    habit?: number;
    /** Those who go along together, whoever leads first; each has their own place at each stop. */
    party?: readonly CrewPost[];
    /** On a stair or a ladder between two decks: seen from both. */
    climbing?: boolean;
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

/** Someone who goes along with another: at `post`, and at each of the round's other places in turn. */
interface Mate { post: CrewPost; places: readonly (readonly [x: number, z: number, heading: number])[] }
const mate = (p: CrewPost, ...places: Mate['places']): Mate => ({ post: p, places });

/** This one stays here at `solo` for `stayS`, then goes round `legs` and `home`, `mates` (two at most) with them. */
function tours(solo: SoloAct, stayS: number, p: CrewPost, legs: readonly CrewLeg[], home: CrewWay, ...mates: Mate[]): CrewPost[] {
    p.round = { stayS, legs, home };
    for (const m of mates) {
        m.post.round = { stayS, legs: legs.map((l, i) => ({ ...l, to: { x: m.places[i][0], z: m.places[i][1], heading: m.places[i][2], solo: l.to.solo } })), home };
    }
    const party = [p, ...mates.map(m => m.post)];
    for (const m of party) {
        m.habit = seedOf(p);
        m.party = party;
        m.solo = solo;
    }
    return party;
}

const back = (...ways: CrewWay[]): CrewWay => ways.flat().reverse();

/** This one walks from here by `way` to `to`, and back, `mates` with them. */
function walks(solo: SoloAct, p: CrewPost, way: CrewWay, to: CrewLeg['to'], [here, there]: [number, number], ...mates: Mate[]): CrewPost[] {
    return tours(solo, here, p, [{ way, to, stayS: there }], back(way), ...mates);
}

/** A place's own number, for its own habits. */
const seedOf = (p: ActorPlace) => p.x * 1.7 + p.z * 0.31;

/** What `post`'s holder does at time `t` (s), into `out`; someone at (visitor.x, visitor.z) is looked at by `share` (0..1). */
export function crewGesture(post: CrewPost, t: number, out: CrewGesture, visitor?: { x: number; z: number }, share = 0): CrewGesture {
    const { group } = post;
    const { party } = post;
    if (party && party.length > 1 && (post.solo ?? 'watch') === 'watch') {
        talkGesture(party, party.findIndex(m => m.x === post.x && m.z === post.z), post.habit ?? 0, t, out);
    } else if (group) talkGesture(group.members, group.members.findIndex(m => m.x === post.x && m.z === post.z), seedOf(group.members[0]), t, out, group.focus);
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

/**
 * Ways about the Ulyanovsk (ulyanovsk_decks.py), each from the hangar's end up: from the hangar
 * deck's passage up the first ladder of the stack and across to the long passage inboard, ...
 */
const LADDER_UP: CrewWay = [[29.35, 33.3], [29.35, 34.7], [29.35, 37.7], [29.35, 40.0], [28.6, 40.13], [19.7, 40.13], [18.95, 40.15]];
/** ... from there back across, round the stack, up its next ladder and out into the gallery deck's passage, ... */
const TO_GALLERY: CrewWay = [[18.95, 40.15], [19.7, 40.13], [28.6, 40.13], [31.1, 39.6], [31.1, 33.4], [29.35, 33.4], [29.35, 34.7], [29.35, 37.6], [27.65, 37.6]];
/** ... and in at the doors: from the passage into the room. */
const INTO_WORKSHOP: CrewWay = [[22.8, 33.3], [22.8, 30.85]];
const INTO_STORES: CrewWay = [[29.6, 33.3], [29.6, 30.85], [28.9, 28.75]];
const INTO_CABINS: CrewWay = [[18.95, 43.6], [21.3, 43.6]];
const INTO_GEAR: CrewWay = [[18.95, 28.4], [21.1, 28.4], [21.2, 29.0]];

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
    alone('work', post('workshop', HANGAR_DECK_Y, 'sailor', 20.6, 24.1, FORWARD)),
    // From the workshop's table to the stores, then up to the mess for a word at the tables.
    ...tours('work', 24, post('workshop', HANGAR_DECK_Y, 'sailor', 22.7, 28.15, FORWARD), [
        { way: [...back(INTO_WORKSHOP), ...INTO_STORES], to: { x: 28.35, z: 27.15, heading: STARBOARD, solo: 'work' }, stayS: 12 },
        { way: [...back(INTO_STORES), ...LADDER_UP, [18.95, 35.8], [21.3, 35.8]], to: { x: 21.2, z: 38.6, heading: FORWARD, solo: 'watch' }, stayS: 14 },
    ], [[21.3, 35.8], [18.95, 35.8], ...back(LADDER_UP), ...INTO_WORKSHOP],
        mate(post('workshop', HANGAR_DECK_Y, 'sailor', 23.75, 28.2, FORWARD), [27.35, 27.85, STARBOARD + 0.6], [21.2, 37.6, STARBOARD])),
    alone('work', post('stores', HANGAR_DECK_Y, 'jumper', 27.25, 26.05, PORT)),
    // Three of them: at the engine, round aft of it to its other side, across to the pumps,
    // and out into the hangar for a look.
    ...tours('work', 21, post('engine_shop', HANGAR_DECK_Y, 'sailor', 23.95, 41.75, PORT), [
        { way: [[24.2, 42.75], [21.7, 42.75]], to: { x: 21.7, z: 39.25, heading: STARBOARD, solo: 'work' }, stayS: 17 },
        { way: [[21.75, 38.45], [21.9, 36.85], [22.8, 35.75], [22.8, 33.3], [27.65, 33.3], [27.65, 39.8], [27.5, 41.6]], to: { x: 27.55, z: 44.4, heading: STARBOARD, solo: 'work' }, stayS: 14 },
        { way: [[27.5, 41.6], [27.65, 39.8], [27.65, 33.3], [16.6, 33.3], [16.2, 30.2]], to: { x: 15.0, z: 29.2, heading: STARBOARD - 0.5, solo: 'watch' }, stayS: 12 },
    ], [[16.2, 30.2], [16.6, 33.3], [22.8, 33.3], [22.8, 35.75], [24.2, 38.05]],
        mate(post('engine_shop', HANGAR_DECK_Y, 'sailor', 23.9, 40.6, PORT), [21.7, 40.35, STARBOARD], [27.5, 43.3, STARBOARD], [16.4, 28.4, PORT]),
        mate(post('engine_shop', HANGAR_DECK_Y, 'sailor', 23.85, 39.45, PORT), [21.7, 41.45, STARBOARD], [27.5, 42.25, STARBOARD], [15.4, 27.8, AFT])),
    alone('work', post('engine_shop', HANGAR_DECK_Y, 'sailor', 21.5, 43.6, AFT)),
    alone('work', post('pump_room', HANGAR_DECK_Y, 'jumper', 28.6, 48.0, AFT)),
    // Ready room deck: the flight gear's keeper, the cook at the counter, three at the tables, one at a cabin's desk.
    // To the officer in the cabins, by the long passage, and up to those off watch in the bunk room.
    ...tours('watch', 16, post('gear', READY_ROOM_DECK_Y, 'sailor', 21.7, 29.9, STARBOARD), [
        { way: [...back(INTO_GEAR), ...INTO_CABINS], to: { x: 25.8, z: 43.4, heading: STARBOARD, solo: 'watch' }, stayS: 10 },
        { way: [...back(INTO_CABINS), ...TO_GALLERY, [27.65, 34.0], [25.3, 34.0]], to: { x: 25.0, z: 36.2, heading: PORT - 0.7, solo: 'watch' }, stayS: 15 },
    ], [[25.3, 34.0], [27.65, 34.0], ...back(TO_GALLERY), ...INTO_GEAR]),
    // Round to the tables, and back to the counter.
    ...walks('work', post('mess', READY_ROOM_DECK_Y, 'cook', 24.9, 32.7, FORWARD),
        [[21.7, 32.7], [21.4, 33.6], [21.4, 35.8]], { x: 23.3, z: 36.1, heading: FORWARD, solo: 'work' }, [19, 7]),
    ...talking([
        post('mess', READY_ROOM_DECK_Y, 'jumper', 23.2, 33.475, AFT, true),
        post('mess', READY_ROOM_DECK_Y, 'jumper', 24.6, 35.125, FORWARD, true),
    ]),
    alone('eat', post('mess', READY_ROOM_DECK_Y, 'jumper', 25.2, 36.875, AFT, true)),
    alone('console', post('cabins', READY_ROOM_DECK_Y, 'officer', 27.1, 43.5, STARBOARD, true)),
    // The command room, on the ready room's deck: a man at every radar console and two at the white one, ...
    ...([[26.825, 'console'], [28.375, 'radio'], [29.925, 'console'], [31.475, 'console'], [33.025, 'work'], [34.575, 'console'], [36.125, 'radio'],
        [37.89, 'console'], [40.49, 'work']] as const).map(([z, solo], i) =>
        alone(solo, post('command_room', READY_ROOM_DECK_Y, i % 2 ? 'sailor' : 'jumper', 36.77, z, STARBOARD, true))),
    // ... four in the gallery behind the glass over them, writing on it, ...
    ...[30.75, 33.4, 37.9, 40.2].map((z, i) => ({
        ...alone('plot', post('command_room', READY_ROOM_DECK_Y + 2, i % 2 ? 'jumper' : 'sailor', 38.75, z, PORT)), deckY: READY_ROOM_DECK_Y,
    })),
    // ... three at the forward tables, one at the plotting table, one writing at the last, ...
    ...talking([
        post('command_room', READY_ROOM_DECK_Y, 'officer', 33.85, 27.8, STARBOARD, true),
        post('command_room', READY_ROOM_DECK_Y, 'officer', 33.85, 29.15, STARBOARD, true),
        post('command_room', READY_ROOM_DECK_Y, 'officer', 35.0, 26.5, AFT - 0.5),
    ]),
    alone('work', post('command_room', READY_ROOM_DECK_Y, 'sailor', 33.95, 32.9, STARBOARD)),
    alone('work', post('command_room', READY_ROOM_DECK_Y, 'officer', 33.85, 34.55, STARBOARD, true)),
    // ... and the watch officer, along the consoles and back.
    ...walks('work', post('command_room', READY_ROOM_DECK_Y, 'officer', 35.0, 37.35, FORWARD),
        [[36.01, 38.0], [36.01, 26.9]], { x: 36.0, z: 26.2, heading: FORWARD, solo: 'watch' }, [17, 12]),
    // Gallery deck. Flight operations: two at the consoles, one at the plot, one at the board.
    alone('console', post('flight_ops', GALLERY_DECK_Y, 'jumper', 20.5, 24.25, PORT, true)),
    alone('radio', post('flight_ops', GALLERY_DECK_Y, 'sailor', 20.5, 27.55, PORT, true)),
    alone('work', post('flight_ops', GALLERY_DECK_Y, 'officer', 23.5, 27.6, FORWARD)),
    // From the board to the officer at the charts, then down to the cabins with what they gave them.
    ...tours('work', 18, post('flight_ops', GALLERY_DECK_Y, 'jumper', 22.4, 29.4, AFT), [
        { way: [[24.9, 28.4], [25.4, 26.1], [27.5, 26.0], [27.8, 26.8], [30.0, 26.8]], to: { x: 30.4, z: 26.1, heading: 2.25, solo: 'watch' }, stayS: 11 },
        { way: [[30.0, 26.8], [27.65, 26.8], ...back(TO_GALLERY), ...INTO_CABINS], to: { x: 22.7, z: 45.3, heading: STARBOARD + 0.6, solo: 'watch' }, stayS: 12 },
    ], [...back(INTO_CABINS), ...TO_GALLERY, [27.65, 26.0], [25.4, 26.1], [24.9, 28.4]],
        mate(post('flight_ops', GALLERY_DECK_Y, 'sailor', 23.4, 29.1, AFT), [29.9, 25.0, STARBOARD], [23.6, 44.6, STARBOARD + 0.3])),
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
    ...walks('work', post('wardroom', GALLERY_DECK_Y, 'cook', 20.2, 45.2, PORT),
        [[21.4, 45.5]], { x: 22.6, z: 45.1, heading: FORWARD, solo: 'work' }, [15, 9]),
    // At the chart table, and the weather's screens.
    alone('work', post('chart_room', GALLERY_DECK_Y, 'officer', 31.4, 25.2, STARBOARD)),
    alone('console', post('chart_room', GALLERY_DECK_Y, 'jumper', 30.75, 30.2, AFT, true)),
    // Two radio operators, and one at the racks.
    alone('console', post('radio_room', GALLERY_DECK_Y, 'jumper', 31.25, 40.35, FORWARD, true)),
    alone('radio', post('radio_room', GALLERY_DECK_Y, 'sailor', 31.25, 45.7, AFT, true)),
    // With a signal for the officers in the wardroom, and one for flight operations.
    ...tours('work', 22, post('radio_room', GALLERY_DECK_Y, 'jumper', 31.9, 43.0, STARBOARD), [
        { way: [[30.0, 43.0], [27.9, 43.0], [27.4, 42.5], [25.3, 42.5]], to: { x: 24.85, z: 42.9, heading: PORT, solo: 'watch' }, stayS: 9 },
        { way: [[25.3, 42.5], [27.4, 42.5], [27.65, 41.0], [27.65, 26.0], [25.4, 26.0]], to: { x: 24.8, z: 24.4, heading: PORT, solo: 'watch' }, stayS: 11 },
    ], [[25.4, 26.0], [27.65, 26.0], [27.65, 43.0], [30.0, 43.0]]),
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
        ...walks('watch', onDeck('overalls', x + 0.2, z + 12, FORWARD), [[x + 0.2, z + 30]], { x: 18.6, z: -5.5, heading: AFT + 0.4, solo: 'watch' }, [12, 14],
            mate(onDeck('jacket', x + 1.2, z + 12.8, PORT), [17.6, -4.6, STARBOARD]),
            mate(onDeck('overalls_dark', x - 0.8, z + 12.9, STARBOARD), [19.3, -6.6, FORWARD + 0.6])),
        // Along the island.
        ...walks('watch', onDeck('jacket_camo', 18.4, 4, PORT), [[18.0, 12]], { x: 18.0, z: 28, heading: PORT, solo: 'watch' }, [13, 11],
            mate(onDeck('overalls', 19.3, 4.8, PORT - 0.5), [19.0, 27.2, PORT])),
    ];
}

/** From the hangar, clear of those by the Yak-44, through the starboard door. */
const KUZ_TO_READY_ROOM: CrewWay = [[15.3, 37.5], [15.3, 16], [13.9, 12], [13.9, 8], [16, 2], [19.1, 2], [19.1, 11], [24.5, 11], [25.4, 11.4]];
const ULY_TO_ENGINE_SHOP: CrewWay = [[15.3, 37.5], [16.4, 33.3], [22.8, 33.3], [22.8, 35.75]];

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
    // Along the hangar's two sides, past the Yak-44s; one of them goes in by the starboard door as well:
    // up to the ready room on the Kuznetsov, to the engine shop on the Ulyanovsk.
    ...tours('watch', 12, inHangar('overalls', 13.7, 39.5, PORT), [
        { way: [], to: { x: 13.7, z: 63.5, heading: PORT, solo: 'work' }, stayS: 15 },
        perCarrier<CrewLeg>({
            kuznetsov: { way: [[13.7, 39.5], ...KUZ_TO_READY_ROOM], to: { x: 25.4, z: 14.2, heading: STARBOARD, solo: 'watch' }, stayS: 14 },
            ulyanovsk: { way: [[13.7, 39.5], ...ULY_TO_ENGINE_SHOP], to: { x: 25.2, z: 36.85, heading: AFT - 0.5, solo: 'watch' }, stayS: 14 },
        }),
    ], back(perCarrier({ kuznetsov: KUZ_TO_READY_ROOM, ulyanovsk: ULY_TO_ENGINE_SHOP })),
        mate(inHangar('overalls_dark', 14.65, 40.1, PORT - 0.3), [14.65, 62.9, PORT], perCarrier({ kuznetsov: [24.6, 12.7, AFT + 0.6], ulyanovsk: [25.2, 35.75, AFT] }))),
    ...walks('work', inHangar('overalls_dark', -3.4, 34, STARBOARD), [[-3.4, 36.5], [-3.4, 62]], { x: -3.4, z: 64.5, heading: STARBOARD, solo: 'watch' }, [16, 11],
        mate(inHangar('jacket_camo', -4.4, 35.1, STARBOARD), [-4.4, 63.6, STARBOARD - 0.8]),
        mate(inHangar('overalls', -4.8, 36.6, STARBOARD + 0.6), [-4.8, 62.1, STARBOARD - 0.9])),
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
/** ... and one on a ladder from the decks at both its ends (m). */
const CLIMBING_SEEN_M = 3.7;
const SHOWN_WITHIN_M = 32;

/** Whether the one at `post` can be in view of someone whose feet (or eye less a figure's height) are at (x, y, z), carrier-local. */
export function crewPostInView(post: CrewPost, x: number, y: number, z: number): boolean {
    if (post.room === 'deck') return y > ABOVE_DECK_Y && Math.hypot(post.x - x, post.y - y, post.z - z) < DECK_SHOWN_WITHIN_M;
    if (post.room === 'hangar') {
        return y > post.y - SAME_DECK_M && y < post.y + HANGAR_SHOWN_ABOVE_M && Math.hypot(post.x - x, post.z - z) < HANGAR_SHOWN_WITHIN_M;
    }
    return Math.abs((post.deckY ?? post.y) - y) < (post.climbing ? CLIMBING_SEEN_M : SAME_DECK_M) && Math.hypot(post.x - x, post.z - z) < SHOWN_WITHIN_M;
}
