// The strip kept clear under a power line: trees in it are cut back to
// shrubs (treeScatter.ts), as the operators keep them low under the wires.

import { MastClass, type PplTile } from './ppl';

/** The tallest anything grows under a line, metres. */
export const POWER_CLEARANCE_MAX_M = 4;

/**
 * Half the cleared strip, metres from the line's centre, by mast class: the
 * outer conductor's reach plus a few metres for the swing of the wire.
 */
export const POWER_CLEARANCE_HALF_WIDTH_M: Readonly<Record<MastClass, number>> = {
    [MastClass.Pole]: 4,
    [MastClass.Tube]: 17,
    [MastClass.Lattice]: 15,
    [MastClass.TallLattice]: 14,
};

const CELL_M = 64;

/**
 * Whether a point (tile metres, x east, z south) lies in a line's cleared
 * strip, or undefined for a tile without lines.
 */
export function buildPowerClearance(tile: PplTile): ((x: number, z: number) => boolean) | undefined {
    if (tile.spans.length === 0) {
        return undefined;
    }
    // Each span: ax, az, bx, bz, half-width; filed in every cell its strip touches.
    const segs = new Float64Array(tile.spans.length * 5);
    const cells = new Map<number, number[]>();
    const cellKey = (i: number, j: number) => i * 1000003 + j;
    tile.spans.forEach((s, n) => {
        const w = Math.max(POWER_CLEARANCE_HALF_WIDTH_M[s.from.cls], POWER_CLEARANCE_HALF_WIDTH_M[s.to.cls]);
        segs.set([s.from.u, s.from.v, s.to.u, s.to.v, w], n * 5);
        const i0 = Math.floor((Math.min(s.from.u, s.to.u) - w) / CELL_M), i1 = Math.floor((Math.max(s.from.u, s.to.u) + w) / CELL_M);
        const j0 = Math.floor((Math.min(s.from.v, s.to.v) - w) / CELL_M), j1 = Math.floor((Math.max(s.from.v, s.to.v) + w) / CELL_M);
        for (let i = i0; i <= i1; i++) {
            for (let j = j0; j <= j1; j++) {
                const k = cellKey(i, j);
                const list = cells.get(k);
                if (list) {
                    list.push(n);
                } else {
                    cells.set(k, [n]);
                }
            }
        }
    });
    return (x, z) => {
        const list = cells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
        if (!list) {
            return false;
        }
        for (const n of list) {
            const o = n * 5;
            const ax = segs[o], az = segs[o + 1], dx = segs[o + 2] - ax, dz = segs[o + 3] - az, w = segs[o + 4];
            const l2 = dx * dx + dz * dz;
            const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
            const ex = ax + dx * t - x, ez = az + dz * t - z;
            if (ex * ex + ez * ez <= w * w) {
                return true;
            }
        }
        return false;
    };
}
