import { perCarrier } from '../../state/activeCarrier';
import { CrewSpot } from './pilotCrew';

/**
 * The seats a pilot on foot can take aboard the Kuznetsov: the ready room's
 * briefing chairs (tools/build_kuz_ready_room.py: five rows of four, facing
 * forward to the board, seats 0.52 m up). Carrier-local, as CrewSpot: each
 * where the seated figure's origin goes (under its hips, on the floor) and
 * the way it faces. Keep in step with the chairs there.
 */
const READY_ROOM_FLOOR_Y = 8;
const READY_ROOM_FWD_Z = 7.8;
/** On the Ulyanovsk: four rows of four (tools/build_ulyanovsk.py CHAIR_ROWS_Y, CHAIR_COLUMNS_X). */
const CHAIR_ROWS_Z = perCarrier({
    kuznetsov: [2.6, 3.8, 5.0, 6.2, 7.4].map(dz => READY_ROOM_FWD_Z + dz),
    ulyanovsk: [13.0, 14.2, 15.4, 16.6],
});
const CHAIR_COLUMNS_X = perCarrier({ kuznetsov: [26.1, 27.1, 28.1, 29.1], ulyanovsk: [20.9, 21.9, 22.9, 23.9] });
/**
 * How far behind a chair's middle the hips go (m): sat right back, the seat
 * of the suit against the chair's back (0.2 m behind the middle at the
 * seat), the back leant on it (the Chair clip).
 */
export const SEAT_HIPS_BACK_M = 0.1;
/** Where a pilot stands to sit down or after getting up: this far in front of the chair's middle (m), clear of the row ahead. */
const SEAT_STAND_FRONT_M = 0.55;

/** Facing forward (-Z): heading 0 faces +Z. */
const FACING_FORWARD = Math.PI;

export const KUZ_SEATS: readonly CrewSpot[] = CHAIR_ROWS_Z.flatMap(z => CHAIR_COLUMNS_X.map(x => ({
    x, y: READY_ROOM_FLOOR_Y, z: z + SEAT_HIPS_BACK_M, heading: FACING_FORWARD,
})));

/** Where to stand up to from `seat` (and to sit down from): in front of it, facing as it does. */
export function seatStandSpot(seat: CrewSpot): CrewSpot {
    const back = SEAT_HIPS_BACK_M + SEAT_STAND_FRONT_M;
    return {
        x: seat.x + Math.sin(seat.heading) * back,
        y: seat.y,
        z: seat.z + Math.cos(seat.heading) * back,
        heading: seat.heading,
    };
}

/**
 * A ready room chair as built (tools/build_kuz_ready_room.py): its seat's
 * top above the floor, its back's front face behind the chair's middle at
 * the seat, and how far that face leans back over the back's height (m).
 */
export const CHAIR_SEAT_TOP_M = 0.52;
export const CHAIR_BACK_BEHIND_M = 0.2;
export const CHAIR_BACK_LEAN_M = 0.27;
export const CHAIR_BACK_HEIGHT_M = 0.73;
/** Its armrests: their middles out to the sides, half as wide, their tops above the floor, and half as long, about the chair's middle (m). */
export const CHAIR_ARMREST_X_M = 0.33;
export const CHAIR_ARMREST_HALF_WIDTH_M = 0.04;
export const CHAIR_ARMREST_TOP_M = 0.72;
export const CHAIR_ARMREST_HALF_LENGTH_M = 0.2;

/** A seat's height above its floor (m): what the pointer aims at. */
export const SEAT_PICK_HEIGHT_M = 0.5;

/**
 * The seat of `seats` whose stand spot (seatStandSpot: in front of it) is
 * nearest (x, y, z) carrier-local, within `reach` (m, level distance), on
 * that level and not in `taken`; undefined if none is. From in front, so a
 * pilot sitting down never goes through the chair's back.
 */
export function nearestSeat(seats: readonly CrewSpot[], x: number, y: number, z: number, reach: number,
    taken: (seat: CrewSpot) => boolean = () => false): CrewSpot | undefined {
    let best: CrewSpot | undefined;
    let bestD = reach;
    for (const seat of seats) {
        if (Math.abs(seat.y - y) > 1 || taken(seat)) continue;
        const front = seatStandSpot(seat);
        const d = Math.hypot(front.x - x, front.z - z);
        if (d <= bestD) {
            bestD = d;
            best = seat;
        }
    }
    return best;
}

/** Whether two spots are the same seat (a pilot seated at `a` is in seat `b`). */
export function sameSeat(a: CrewSpot, b: CrewSpot): boolean {
    return Math.abs(a.x - b.x) < 0.05 && Math.abs(a.z - b.z) < 0.05 && Math.abs(a.y - b.y) < 0.5;
}
