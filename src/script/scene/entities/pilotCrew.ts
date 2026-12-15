import * as THREE from 'three';

/** Where a pilot stands aboard (carrier-local, m; heading 0 faces +Z), or sits: in a seat of pilotSeats.ts. */
export interface CrewSpot {
    x: number;
    y: number;
    z: number;
    heading: number;
    /** Sitting there, in a chair (the spot is the seat). */
    seated?: boolean;
}

/**
 * The other pilots aboard the Kuznetsov, about below decks: one at the front
 * of the ready room facing the chairs, one in its outboard aisle, one behind
 * the chairs, one sitting in the second row (a seat of pilotSeats.ts); two
 * in the hangar, out at its walls beside the parked jets. A click on one
 * takes it over (Game.takeOverCrew): the pilot left behind stays where it
 * was, standing or sitting.
 */
export const KUZ_CREW_SPOTS: readonly CrewSpot[] = [
    { x: 28.5, y: 8, z: 9.3, heading: 0 },
    { x: 30.5, y: 8, z: 12.5, heading: Math.PI },
    { x: 28.5, y: 8, z: 17.2, heading: Math.PI },
    { x: 15.5, y: 4.2, z: 10, heading: -Math.PI / 2 },
    { x: -5.5, y: 4.2, z: 18, heading: Math.PI / 2 },
    { x: 27.1, y: 8, z: 11.65, heading: Math.PI, seated: true },
];

/** A standing pilot, for the pointer: a column this wide (radius) and tall from the feet (m). */
export const CREW_PICK_RADIUS_M = 0.35;
export const CREW_PICK_HEIGHT_M = 1.8;

const _w = new THREE.Vector3();
const _d = new THREE.Vector3();

/**
 * Which of `feet` (scene frame, each a standing pilot's feet) the ray points
 * at: the nearest whose upright column it passes through; -1 for none.
 * `direction` is a unit vector.
 */
export function pickStandingPilot(origin: THREE.Vector3, direction: THREE.Vector3, feet: readonly THREE.Vector3[],
    radius = CREW_PICK_RADIUS_M, height = CREW_PICK_HEIGHT_M): number {
    let best = -1;
    let bestT = Infinity;
    for (let i = 0; i < feet.length; i++) {
        const t = rayToSegment(origin, direction, feet[i], height, radius);
        if (t < bestT) {
            bestT = t;
            best = i;
        }
    }
    return best;
}

/**
 * How far along the ray it first comes within `radius` of the upright
 * segment from `base` up `height` (Infinity if it never does, or only behind
 * the origin). Sampled closest approach: near enough for a pointer.
 */
function rayToSegment(origin: THREE.Vector3, dir: THREE.Vector3, base: THREE.Vector3, height: number, radius: number): number {
    // Closest points of the ray and the segment's line (UP through base).
    _w.subVectors(origin, base);
    const b = dir.y;
    const d = dir.dot(_w);
    const e = _w.y;
    const denom = 1 - b * b;
    let t: number;
    let s: number;
    if (denom < 1e-9) {
        // Looking straight up or down: the column is a disc.
        t = -d;
        s = 0;
    } else {
        t = (b * e - d) / denom;
        s = (e - b * d) / denom;
    }
    s = Math.max(0, Math.min(height, s));
    // The ray's nearest point to that point of the segment.
    t = Math.max(0, -_d.subVectors(origin, base).setY(origin.y - base.y - s).dot(dir));
    const px = origin.x + dir.x * t - base.x;
    const py = origin.y + dir.y * t - base.y - s;
    const pz = origin.z + dir.z * t - base.z;
    if (px * px + py * py + pz * pz > radius * radius) return Infinity;
    return t;
}

/** Which of `points` (scene frame) the ray passes within `radius` of, nearest first; -1 for none. */
export function pickPoint(origin: THREE.Vector3, direction: THREE.Vector3, points: readonly THREE.Vector3[], radius: number): number {
    let best = -1;
    let bestT = Infinity;
    for (let i = 0; i < points.length; i++) {
        const t = _w.subVectors(points[i], origin).dot(direction);
        if (t <= 0) continue;
        if (_w.lengthSq() - t * t > radius * radius) continue;
        if (t < bestT) {
            bestT = t;
            best = i;
        }
    }
    return best;
}
