/**
 * The Kuznetsov as somewhere to walk: every level of it, not just the top.
 *
 * The ground lookups used for aircraft take the highest carrier triangle under
 * a point, which in the hangar is the flight deck overhead. A pilot on foot
 * needs the floor at their own level instead: the highest near-flat face no
 * more than a step above their feet. Walls are the steep faces, tested along
 * each move at knee and chest height, so the hangar's sides, the island and
 * the deck-edge nets stop the pilot while a kerb or a stair tread does not.
 *
 * Everything is carrier-local (kuz.glb frame: y up, bow -z), from the same
 * triangle soup as the deck collision (carrierDeck.ts bakeCollisionMeshFromModel).
 *
 * The parts that move (the lifts, the lift doors: carrierMachinery.ts) are
 * added apart with {@link addMovingPart}, each its own soup and an offset its
 * owner keeps current: every query takes them where they are now.
 */

import { WALK_BODY_RADIUS_M, WALK_MAX_STEP_UP_M } from './pilotWalkController';

/** At or above this |normal.y| a face is floor (or ceiling); below it, wall. ~45°. */
const FLOOR_MIN_NORMAL_Y = 0.7;
/** Clear height a pilot needs over a floor to stand on it (m). */
export const WALK_HEADROOM_M = 1.8;
/**
 * A foot bridges a crack this far from a floor's edge (m): the slot between
 * the deck and a lift platform (10 cm on the Kuznetsov) is stepped over.
 */
const FOOT_BRIDGE_M = 0.15;
const FOOT_BRIDGE_DIRS: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/**
 * Only faces this near level (|normal.y|, ~25°) count as a ceiling for that
 * headroom: the curved head of a round door, steeper towards its sides, is
 * the doorway's side, not a ceiling to stop a pilot walking a little off centre.
 */
const CEILING_MIN_NORMAL_Y = 0.9;
/** Heights above the feet a move is checked for walls at (m): knees and chest, both over a step. */
const WALL_PROBE_HEIGHTS_M = [0.6, 1.5] as const;
/** Grid cell for the XZ lookup (m). */
const CELL_M = 4;
const EPS = 1e-6;

/** A floor face in XZ, with its plane y = pa·x + pb·z + pc. */
interface FloorTri {
    ax: number; az: number; bx: number; bz: number; cx: number; cz: number;
    wind: number;
    pa: number; pb: number; pc: number;
    /** Near level: counts as a ceiling for headroom (CEILING_MIN_NORMAL_Y). */
    level: boolean;
}

/** A wall face, its corners in 3D. */
interface WallTri {
    a: [number, number, number];
    e1: [number, number, number];
    e2: [number, number, number];
    /** Its box, a hair over: a segment that misses it misses the face. */
    x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
}

/** How far past a wall face a hit may lie (EPS of its edges) and more (m). */
const WALL_BOX_PAD_M = 1e-3;

/** Where a moving part is now, from where its triangles were baked (m, carrier-local). */
export interface WalkPartOffset {
    x: number;
    y: number;
    z: number;
}

export class CarrierWalkSurface {
    private readonly parts: { surface: CarrierWalkSurface; offset: WalkPartOffset }[] = [];
    private readonly floors: FloorTri[] = [];
    private readonly walls: WallTri[] = [];
    private readonly floorCells = new Map<number, number[]>();
    private readonly wallCells = new Map<number, number[]>();
    /** Per-query marks so a face listed in several cells is tested once. */
    private wallStamp: Uint32Array = new Uint32Array(0);
    private floorStamp: Uint32Array = new Uint32Array(0);
    private stamp = 0;
    /** The plan its faces lie in. */
    private minX = Infinity;
    private maxX = -Infinity;
    private minZ = Infinity;
    private maxZ = -Infinity;

    /** `triangles`: carrier-local soup, 9 floats per triangle. */
    constructor(triangles: ArrayLike<number>) {
        for (let i = 0; i + 8 < triangles.length; i += 9) {
            const ax = triangles[i], ay = triangles[i + 1], az = triangles[i + 2];
            const bx = triangles[i + 3], by = triangles[i + 4], bz = triangles[i + 5];
            const cx = triangles[i + 6], cy = triangles[i + 7], cz = triangles[i + 8];
            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = cx - ax, vy = cy - ay, vz = cz - az;
            const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const len = Math.hypot(nx, ny, nz);
            if (len < 1e-9) continue;
            const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx);
            const minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
            if (Math.abs(ny) / len >= FLOOR_MIN_NORMAL_Y) {
                const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
                if (Math.abs(area) < 1e-9) continue;
                this.addToCells(this.floorCells, this.floors.length, minX, maxX, minZ, maxZ);
                this.floors.push({
                    ax, az, bx, bz, cx, cz, wind: area > 0 ? 1 : -1,
                    pa: -nx / ny, pb: -nz / ny, pc: ay + (nx * ax + nz * az) / ny,
                    level: Math.abs(ny) / len >= CEILING_MIN_NORMAL_Y,
                });
            } else {
                this.addToCells(this.wallCells, this.walls.length, minX, maxX, minZ, maxZ);
                const pad = WALL_BOX_PAD_M;
                this.walls.push({
                    a: [ax, ay, az], e1: [ux, uy, uz], e2: [vx, vy, vz],
                    x0: minX - pad, x1: maxX + pad, z0: minZ - pad, z1: maxZ + pad,
                    y0: Math.min(ay, by, cy) - pad, y1: Math.max(ay, by, cy) + pad,
                });
            }
            this.minX = Math.min(this.minX, minX);
            this.maxX = Math.max(this.maxX, maxX);
            this.minZ = Math.min(this.minZ, minZ);
            this.maxZ = Math.max(this.maxZ, maxZ);
        }
        this.wallStamp = new Uint32Array(this.walls.length);
        this.floorStamp = new Uint32Array(this.floors.length);
    }

    /**
     * A part that moves (`triangles` as baked, 9 floats each), found at
     * `offset` from there by every later query; the caller updates `offset`
     * in place as the part moves.
     */
    addMovingPart(triangles: ArrayLike<number>, offset: WalkPartOffset): void {
        this.parts.push({ surface: new CarrierWalkSurface(triangles), offset });
    }

    get floorCount(): number {
        return this.floors.length;
    }

    get wallCount(): number {
        return this.walls.length;
    }

    /**
     * The floor a pilot whose feet are at `fromY` stands on at (x, z): the
     * highest flat face no more than a step above `fromY`, if there is room
     * to stand on it. NaN where there is none (off the ship, under something low).
     * With `headroom` false, under something low (a seat, a table) counts too.
     */
    floorAt(x: number, z: number, fromY: number, headroom = true): number {
        const limit = fromY + WALK_MAX_STEP_UP_M + 0.01;
        let best = this.highestFloorNow(x, z, limit);
        // Over a crack (nothing there, or a drop too deep to step back up): the floor beside it.
        if (Number.isFinite(fromY) && !(best >= fromY - WALK_MAX_STEP_UP_M)) {
            for (const [dx, dz] of FOOT_BRIDGE_DIRS) {
                const y = this.highestFloorNow(x + dx * FOOT_BRIDGE_M, z + dz * FOOT_BRIDGE_M, limit);
                if (y >= fromY - WALK_MAX_STEP_UP_M && !(y <= best)) best = y;
            }
        }
        if (!Number.isFinite(best) || !headroom) return best;
        // Room overhead: no level face just above it.
        if (this.levelBetween(x, z, best + 0.05, best + WALK_HEADROOM_M)) return NaN;
        for (const { surface, offset: o } of this.parts) {
            if (surface.levelBetween(x - o.x, z - o.z, best + 0.05 - o.y, best + WALK_HEADROOM_M - o.y)) return NaN;
        }
        return best;
    }

    /** The highest flat face over (x, z) at or under `limit`, moving parts where they are now; NaN if none. */
    private highestFloorNow(x: number, z: number, limit: number): number {
        let best = this.highestFloor(x, z, limit);
        for (const { surface, offset: o } of this.parts) {
            const y = surface.highestFloor(x - o.x, z - o.z, limit - o.y) + o.y;
            if (Number.isFinite(y) && !(y <= best)) best = y;
        }
        return best;
    }

    /** The highest flat face of this soup alone over (x, z) at or under `limit`; NaN if none. */
    private highestFloor(x: number, z: number, limit: number): number {
        const cell = this.floorCells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
        if (!cell) return NaN;
        let best = NaN;
        for (const i of cell) {
            const t = this.floors[i];
            if (!insideFloor(t, x, z)) continue;
            const y = t.pa * x + t.pb * z + t.pc;
            if (y <= limit && !(y <= best)) best = y;
        }
        return best;
    }

    /** A level face of this soup alone over (x, z) strictly between `lo` and `hi`. */
    private levelBetween(x: number, z: number, lo: number, hi: number): boolean {
        const cell = this.floorCells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
        if (!cell) return false;
        for (const i of cell) {
            const t = this.floors[i];
            if (!t.level || !insideFloor(t, x, z)) continue;
            const y = t.pa * x + t.pb * z + t.pc;
            if (y > lo && y < hi) return true;
        }
        return false;
    }

    /**
     * The flat face above (x, z) nearest over `y` (a ceiling, the deck over
     * the hangar); Infinity in the open.
     */
    ceilingAbove(x: number, z: number, y: number): number {
        let best = this.ownCeilingAbove(x, z, y);
        for (const { surface, offset: o } of this.parts) {
            best = Math.min(best, surface.ceilingAbove(x - o.x, z - o.z, y - o.y) + o.y);
        }
        return best;
    }

    /** Whether there is any flat face over (x, z) above `y`: ceilingAbove is finite. */
    isCovered(x: number, z: number, y: number): boolean {
        const cell = this.floorCells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
        if (cell) {
            for (const i of cell) {
                const t = this.floors[i];
                if (t.pa * x + t.pb * z + t.pc > y && insideFloor(t, x, z)) return true;
            }
        }
        for (const { surface, offset: o } of this.parts) {
            if (surface.isCovered(x - o.x, z - o.z, y - o.y)) return true;
        }
        return false;
    }

    private ownCeilingAbove(x: number, z: number, y: number): number {
        const cell = this.floorCells.get(cellKey(Math.floor(x / CELL_M), Math.floor(z / CELL_M)));
        if (!cell) return Infinity;
        let best = Infinity;
        for (const i of cell) {
            const t = this.floors[i];
            if (!insideFloor(t, x, z)) continue;
            const h = t.pa * x + t.pb * z + t.pc;
            if (h > y && h < best) best = h;
        }
        return best;
    }

    /**
     * True when a pilot with feet at `y` walking from (x0, z0) to (x1, z1)
     * would run into a wall (the body's radius included ahead).
     */
    blocked(x0: number, z0: number, x1: number, z1: number, y: number): boolean {
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 1e-9) return false;
        const ex = x1 + dx / len * WALK_BODY_RADIUS_M;
        const ez = z1 + dz / len * WALK_BODY_RADIUS_M;
        for (const probe of WALL_PROBE_HEIGHTS_M) {
            if (this.wallHit(x0, z0, ex, ez, y + probe)) return true;
        }
        for (const { surface, offset: o } of this.parts) {
            if (surface.blocked(x0 - o.x, z0 - o.z, x1 - o.x, z1 - o.z, y - o.y)) return true;
        }
        return false;
    }

    /**
     * How far along (x0, y0, z0) → (x1, y1, z1) is clear, as a share 0..1 (1
     * when nothing is in the way): to the first wall, floor or ceiling. For
     * the camera, which must see past none of them.
     */
    clearShare(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
        // Wholly to one side of all of it (a lift, a door, for most rooms).
        if (this.parts.length === 0 && (Math.max(x0, x1) < this.minX - WALL_BOX_PAD_M || Math.min(x0, x1) > this.maxX + WALL_BOX_PAD_M
            || Math.max(z0, z1) < this.minZ - WALL_BOX_PAD_M || Math.min(z0, z1) > this.maxZ + WALL_BOX_PAD_M)) {
            return 1;
        }
        let share = Math.min(this.segmentWall(x0, y0, z0, x1, y1, z1), this.segmentFloor(x0, y0, z0, x1, y1, z1));
        for (const { surface, offset: o } of this.parts) {
            share = Math.min(share, surface.clearShare(x0 - o.x, y0 - o.y, z0 - o.z, x1 - o.x, y1 - o.y, z1 - o.z));
        }
        return share;
    }

    /** First crossing of a flat face (floor, ceiling) along the 3D segment, as a share of it; 1 when none. */
    private segmentFloor(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
        const stamp = this.nextStamp();
        let best = 1;
        const cx0 = Math.floor(Math.min(x0, x1) / CELL_M), cx1 = Math.floor(Math.max(x0, x1) / CELL_M);
        const cz0 = Math.floor(Math.min(z0, z1) / CELL_M), cz1 = Math.floor(Math.max(z0, z1) / CELL_M);
        for (let cx = cx0; cx <= cx1; cx++) {
            for (let cz = cz0; cz <= cz1; cz++) {
                const cell = this.floorCells.get(cellKey(cx, cz));
                if (!cell) continue;
                for (const i of cell) {
                    if (this.floorStamp[i] === stamp) continue;
                    this.floorStamp[i] = stamp;
                    const t = this.floors[i];
                    // Height over the face's plane at each end; the crossing where it changes sign.
                    const h0 = y0 - (t.pa * x0 + t.pb * z0 + t.pc);
                    const h1 = y1 - (t.pa * x1 + t.pb * z1 + t.pc);
                    if ((h0 > 0) === (h1 > 0)) continue;
                    const u = h0 / (h0 - h1);
                    if (u >= best) continue;
                    if (insideFloor(t, x0 + (x1 - x0) * u, z0 + (z1 - z0) * u)) best = u;
                }
            }
        }
        return best;
    }

    private nextStamp(): number {
        if (++this.stamp === 0xffffffff) {
            this.wallStamp.fill(0);
            this.floorStamp.fill(0);
            this.stamp = 1;
        }
        return this.stamp;
    }

    private wallHit(x0: number, z0: number, x1: number, z1: number, h: number): boolean {
        return this.segmentWall(x0, h, z0, x1, h, z1) < 1;
    }

    /** First wall crossing along the 3D segment, as a share of it; 1 when none. */
    private segmentWall(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
        const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
        const loX = Math.min(x0, x1), hiX = Math.max(x0, x1), loY = Math.min(y0, y1), hiY = Math.max(y0, y1);
        const loZ = Math.min(z0, z1), hiZ = Math.max(z0, z1);
        const stamp = this.nextStamp();
        let best = 1;
        const cx0 = Math.floor(Math.min(x0, x1) / CELL_M), cx1 = Math.floor(Math.max(x0, x1) / CELL_M);
        const cz0 = Math.floor(Math.min(z0, z1) / CELL_M), cz1 = Math.floor(Math.max(z0, z1) / CELL_M);
        for (let cx = cx0; cx <= cx1; cx++) {
            for (let cz = cz0; cz <= cz1; cz++) {
                const cell = this.wallCells.get(cellKey(cx, cz));
                if (!cell) continue;
                for (const i of cell) {
                    if (this.wallStamp[i] === stamp) continue;
                    this.wallStamp[i] = stamp;
                    const w = this.walls[i];
                    if (loX > w.x1 || hiX < w.x0 || loY > w.y1 || hiY < w.y0 || loZ > w.z1 || hiZ < w.z0) continue;
                    const t = segmentTriangle(w, x0, y0, z0, dx, dy, dz);
                    if (t < best) best = t;
                }
            }
        }
        return best;
    }

    private addToCells(cells: Map<number, number[]>, index: number,
        minX: number, maxX: number, minZ: number, maxZ: number): void {
        const cx0 = Math.floor(minX / CELL_M), cx1 = Math.floor(maxX / CELL_M);
        const cz0 = Math.floor(minZ / CELL_M), cz1 = Math.floor(maxZ / CELL_M);
        for (let cx = cx0; cx <= cx1; cx++) {
            for (let cz = cz0; cz <= cz1; cz++) {
                const key = cellKey(cx, cz);
                let list = cells.get(key);
                if (!list) cells.set(key, list = []);
                list.push(index);
            }
        }
    }
}

/** One key per grid cell; the carrier spans a few hundred metres, well inside ±2^15 cells. */
function cellKey(cx: number, cz: number): number {
    return (cx + 32768) * 65536 + (cz + 32768);
}

function insideFloor(t: FloorTri, x: number, z: number): boolean {
    const s = t.wind;
    const e0 = ((t.bx - t.ax) * (z - t.az) - (t.bz - t.az) * (x - t.ax)) * s;
    const e1 = ((t.cx - t.bx) * (z - t.bz) - (t.cz - t.bz) * (x - t.bx)) * s;
    const e2 = ((t.ax - t.cx) * (z - t.cz) - (t.az - t.cz) * (x - t.cx)) * s;
    return e0 >= -1e-9 && e1 >= -1e-9 && e2 >= -1e-9;
}

/** Möller–Trumbore, either side: the segment parameter 0..1 of the hit, or Infinity. */
function segmentTriangle(w: WallTri, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number {
    const [e1x, e1y, e1z] = w.e1;
    const [e2x, e2y, e2z] = w.e2;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) return Infinity;
    const inv = 1 / det;
    const tx = ox - w.a[0], ty = oy - w.a[1], tz = oz - w.a[2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -EPS || u > 1 + EPS) return Infinity;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < -EPS || u + v > 1 + EPS) return Infinity;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    return t >= 0 && t <= 1 ? t : Infinity;
}
