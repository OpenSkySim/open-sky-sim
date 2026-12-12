/**
 * An airframe's pylons, from the hardpoint empties its source mod carries
 * (FlyableAircraftDef.attachments, the ones named `Station…`). Pure data.
 *
 * Numbered across the aircraft from the left wingtip to the right, as seen
 * from the cockpit (body +X is left), so the ids stay put for an airframe
 * whatever order the mod listed them in, and are the same for its liveries.
 */

/** Pylon points closer than this (m) are one pylon listed twice. */
const SAME_POINT_M = 0.05;
/** Within this of the centreline (m), a pylon is on the fuselage. */
const CENTRE_M = 0.3;
/** A pylon this close to another's mirror image (m) is its twin on the other wing. */
const MIRROR_M = 0.5;

export interface Pylon {
    /** `p1`..`pN`, left to right. */
    id: string;
    /** For the panel: number and side. */
    label: string;
    /** Body frame (m): +Z forward, +Y up, +X left. */
    position: [number, number, number];
    /** The pylon across the centreline from it; absent for a centreline pylon or one with no twin. */
    mirror?: string;
}

export interface PylonSource {
    attachments?: ReadonlyArray<{ name: string; position: [number, number, number]; own?: boolean }> | null;
}

export function pylonsOf(def: PylonSource): Pylon[] {
    const stations = (def.attachments ?? []).filter(a => /^station/i.test(a.name));
    // A mod's prefab carries the empties of every airframe it was built from;
    // where the importer marked the airframe's own ones, only those.
    const own = stations.filter(a => a.own);
    const points: [number, number, number][] = [];
    for (const a of own.length > 0 ? own : stations) {
        const p = a.position;
        if (points.some(q => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < SAME_POINT_M)) {
            continue;
        }
        points.push([p[0], p[1], p[2]]);
    }
    // Left to right; front to back where two share a span station.
    points.sort((a, b) => (b[0] - a[0]) || (b[2] - a[2]));
    const pylons: Pylon[] = points.map((position, i) => {
        const x = position[0];
        const side = x > CENTRE_M ? 'left' : x < -CENTRE_M ? 'right' : 'centre';
        return { id: `p${i + 1}`, label: `${i + 1} · ${side}`, position };
    });
    // Twins: the nearest pylon to each one's mirror image, if near enough.
    for (const p of pylons) {
        if (Math.abs(p.position[0]) <= CENTRE_M) {
            continue;
        }
        let best: Pylon | undefined;
        let bestD = MIRROR_M;
        for (const q of pylons) {
            if (q === p || Math.sign(q.position[0]) === Math.sign(p.position[0])) {
                continue;
            }
            const d = Math.hypot(q.position[0] + p.position[0], q.position[1] - p.position[1], q.position[2] - p.position[2]);
            if (d < bestD) {
                best = q;
                bestD = d;
            }
        }
        if (best) {
            p.mirror = best.id;
        }
    }
    return pylons;
}
