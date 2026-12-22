/**
 * Finding the street a car stands on (Shift+F7): the closest road piece
 * running the car's way, from the pieces RoadStrokes.roadSegmentsNear gives
 * (six floats each: start x y z, end x y z).
 */
/** Pieces running further from the car's way than this are not taken (cos 60°). */
const MIN_ALIGN = 0.5;

export interface SegmentHit {
    x: number;
    y: number;
    z: number;
    /** Unit direction of the piece, signed to run along `heading`. */
    dx: number;
    dz: number;
    d2: number;
}

/**
 * The closest point on the pieces to (x, z) within `reachM`, among those
 * running within 60° of (hx, hz) either way; the direction comes back
 * signed to go the same way as (hx, hz). Undefined when none qualifies.
 */
export function nearestSegment(
    segs: Float32Array, x: number, z: number, hx: number, hz: number, reachM: number,
): SegmentHit | undefined {
    let best: SegmentHit | undefined;
    let bestScore = Infinity;
    for (let i = 0; i + 5 < segs.length; i += 6) {
        const ax = segs[i], ay = segs[i + 1], az = segs[i + 2];
        const ex = segs[i + 3] - ax, ey = segs[i + 4] - ay, ez = segs[i + 5] - az;
        const len2 = ex * ex + ez * ez;
        const len = Math.sqrt(len2);
        let dx = ex / len, dz = ez / len;
        const align = dx * hx + dz * hz;
        if (Math.abs(align) < MIN_ALIGN) {
            continue;
        }
        const kRaw = ((x - ax) * ex + (z - az) * ez) / len2;
        const k = Math.min(1, Math.max(0, kRaw));
        const px = ax + ex * k, pz = az + ez * k;
        const d2 = (px - x) ** 2 + (pz - z) ** 2;
        if (d2 > reachM * reachM) {
            continue;
        }
        // Past the piece's far end (as the car goes): it is behind the car,
        // and holding on to its end would stop the car at every bend.
        const passed = align > 0 ? kRaw > 1 : kRaw < 0;
        // Close first; straightness only breaks ties, so a crossing street
        // right under the car does not beat the road it is on.
        const score = d2 + (1 - Math.abs(align)) * 0.5 + (passed ? 1e6 : 0);
        if (score >= bestScore) {
            continue;
        }
        if (align < 0) {
            dx = -dx;
            dz = -dz;
        }
        bestScore = score;
        best = { x: px, y: ay + ey * k, z: pz, dx, dz, d2 };
    }
    // Only pieces already driven past: the road ends here.
    return bestScore >= 1e6 ? undefined : best;
}
