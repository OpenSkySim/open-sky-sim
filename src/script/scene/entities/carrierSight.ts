/**
 * What a camera below a carrier's flight deck can possibly see, so the rest is
 * not drawn: the land, the sea and the sky from a room or passage, and from
 * the rooms the hangar and the aircraft in it.
 *
 * Below deck there are only a few ways to look out: the lift doorways in the
 * hangar's sides and the way up to the flight deck; and one from the rooms
 * into the hangar, its personnel door. While none of them is in the camera's
 * view, whatever stands between, nothing beyond them can be seen either. The
 * lift doorways count as open: a door may be on its way.
 *
 * Everything is carrier-local (x starboard, y up, bow -z).
 */
import * as THREE from 'three';
import { perCarrier } from '../../state/activeCarrier';

export interface CarrierSight {
    /** The sea, the land, the sky and the flight deck. */
    outside: boolean;
    /** The hangar and what is parked in it. */
    hangar: boolean;
}

interface BelowDecks {
    /** The hangar's side walls, and how far to starboard the rooms go. */
    portX: number;
    starboardX: number;
    roomsX: number;
    /** Over the highest deckhead of the rooms and the hangar. */
    topY: number;
    /** Where the open air comes in: the lift doorways, with the recess outside them. */
    lifts: readonly THREE.Box3[];
    /** The personnel door between the hangar and the rooms. */
    hangarDoor: THREE.Box3;
    /** From the rooms where `applies`, that door shows only through this: a door or a hatch on the way. */
    hangarVia: { applies: (eye: THREE.Vector3) => boolean; opening: THREE.Box3 };
    /** The door out onto the flight deck, at the top of the way up, and the hatch up to it if it has one. */
    wayOut: THREE.Box3;
    wayOutVia: { applies: (eye: THREE.Vector3) => boolean; opening: THREE.Box3 };
}

function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): THREE.Box3 {
    return new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
}

/** From tools/build_kuz_hangar.py, build_kuz_ready_room.py, build_ulyanovsk.py and ulyanovsk_decks.py, a little over. */
const BELOW: BelowDecks = perCarrier({
    kuznetsov: {
        portX: -7.7, starboardX: 18.3, roomsX: 32, topY: 12,
        lifts: [box(18, 4, -51.5, 24.5, 12, -34.5), box(18, 4, 45.3, 24.5, 12, 62.2)],
        hangarDoor: box(18, 4, 1, 18.7, 7.2, 3),
        // The ready room's door through the hull's side.
        hangarVia: { applies: eye => eye.x > 24.1, opening: box(23.5, 7.8, 9.8, 24.2, 10.7, 12.2) },
        wayOut: box(25.4, 13.5, 27.2, 26.6, 17, 29.8),
        // The ready room's aft door, to the stair up.
        wayOutVia: { applies: eye => eye.z < 17.8, opening: box(24, 7.8, 17.9, 32, 10.7, 18.4) },
    },
    ulyanovsk: {
        portX: -21, starboardX: 18, roomsX: 39.3, topY: 13.3,
        lifts: [box(17.7, 4, -32.5, 19.6, 12, -7.9), box(17.7, 4, 58.1, 19.6, 12, 83.1), box(-23, 4, 102.7, -20.7, 12, 125.5)],
        hangarDoor: box(17.8, 4, 32.35, 18.4, 7.2, 34.35),
        // The hatches of the first ladder and the last.
        hangarVia: { applies: eye => eye.y > 8.1, opening: box(28.4, 7.6, 35.2, 30.3, 8.1, 37) },
        wayOutVia: { applies: eye => eye.y < 13, opening: box(28.4, 13.1, 34.9, 30.3, 13.7, 36.7) },
        wayOut: box(28.4, 13.3, 42, 30.3, 16.6, 43.2),
    },
});

/** Below deck, is `x` in the hangar, not in the rooms beside it? */
export function inHangarPlan(x: number): boolean {
    return x <= BELOW.starboardX;
}

function inLiftRecess(p: THREE.Vector3): boolean {
    return BELOW.lifts.some(l => p.z > l.min.z && p.z < l.max.z
        && (l.min.x > 0 ? p.x > BELOW.starboardX - 0.3 : p.x < BELOW.portX + 0.3));
}

/**
 * Can the lift doorway `lift` show through the hangar's personnel door, from
 * a room at `eye`? Not one in the wall that door is in; one across the hangar
 * if it lies beyond the door (in plan) as seen from there.
 */
function throughHangarDoor(eye: THREE.Vector3, lift: THREE.Box3): boolean {
    const door = BELOW.hangarDoor;
    if (lift.max.x > door.min.x - 1 || eye.x <= door.max.x) {
        return lift.max.x <= door.min.x - 1;
    }
    let z0 = Infinity, z1 = -Infinity;
    for (const plane of [door.min.x, door.max.x]) {
        for (const x of [lift.min.x, lift.max.x]) {
            const share = (eye.x - plane) / (eye.x - x);
            for (const z of [lift.min.z, lift.max.z]) {
                const at = eye.z + (z - eye.z) * share;
                z0 = Math.min(z0, at);
                z1 = Math.max(z1, at);
            }
        }
    }
    return z1 >= door.min.z && z0 <= door.max.z;
}

/**
 * What the camera at `eye`, with `view` its frustum, can see. `covered`: there
 * is a floor under it and a deck over it. `pilot`: the one it follows, on foot;
 * the ship is cut away between the two (cutaway.ts), so it sees the space
 * they are in.
 */
export function carrierSight(
    eye: THREE.Vector3, view: THREE.Frustum, covered: boolean, pilot: THREE.Vector3 | undefined, out: CarrierSight,
): CarrierSight {
    out.outside = out.hangar = true;
    if (!covered || !(eye.y < BELOW.topY) || !(eye.x > BELOW.portX) || !(eye.x < BELOW.roomsX) || inLiftRecess(eye)) {
        return out;
    }
    if (pilot && (!(pilot.y < BELOW.topY) || inLiftRecess(pilot))) {
        return out;
    }
    const within = inHangarPlan(eye.x) || (pilot !== undefined && inHangarPlan(pilot.x));
    out.hangar = within
        || view.intersectsBox(BELOW.hangarDoor) && (!BELOW.hangarVia.applies(eye) || view.intersectsBox(BELOW.hangarVia.opening));
    out.outside = view.intersectsBox(BELOW.wayOut) && (!BELOW.wayOutVia.applies(eye) || view.intersectsBox(BELOW.wayOutVia.opening))
        || (out.hangar && BELOW.lifts.some(l => view.intersectsBox(l) && (within || throughHangarDoor(eye, l))));
    return out;
}
