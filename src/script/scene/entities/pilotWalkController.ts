/**
 * The pilot on foot, moved: tank controls (forward / back, turn), ground
 * following and blocking, with no rendering. PilotWalkerEntity draws what
 * this computes.
 *
 * The ground is whatever `groundAt` says is underfoot (terrain, runway and
 * apron pads, building roofs, the carrier deck or its hangar floor, given the
 * pilot's height). A step up of more than a kerb, a slope too steep, a drop
 * off an edge, water, a wall (`blocked`) and the obstacle boxes (the parked
 * aircraft) all stop the pilot. A blocked move slides along
 * whichever axis is still free, so the pilot runs along a wall rather than
 * sticking to it.
 */
import { PILOT_RUN_SPEED_MPS, PILOT_WALK_SPEED_MPS } from './pilotWalk';
import { stairPace } from './pilotStairs';

/** Highest step the pilot takes in stride (m): a kerb, a low step. */
export const WALK_MAX_STEP_UP_M = 0.4;
/** Steepest slope walked up (rise per metre, ~35°); shorter rises than a kerb are steps, not slopes. */
const WALK_MAX_SLOPE = Math.tan(35 * Math.PI / 180);
/** Furthest drop the pilot steps down without a second thought (m): off a wing root, a low wall. */
export const WALK_MAX_DROP_M = 1.2;
/** Backing up is slower than walking forward. */
const BACK_SPEED_MPS = 0.6 * PILOT_WALK_SPEED_MPS;
const ACCEL_MPS2 = 6;
const TURN_RATE_RAD_S = 150 * Math.PI / 180;
/** Longest single move checked against the ground (m); longer frames are split. */
const MAX_SUBSTEP_M = 0.1;
/** The floor's grade is measured this far ahead of and behind the pilot (m). */
const GRADE_PROBE_M = 0.6;
/** ... followed there in steps this long (m), less than a ladder's tread, so a steep one is climbed tread by tread. */
const GRADE_STEP_M = 0.1;
/**
 * How fast the grade follows the floor (per second): a stair's floor, probed
 * at two points, reads one riser more or less as each passes underfoot, and
 * the pace and stride it sets would lurch at every tread.
 */
export const GRADE_EASE_PER_S = 5;
/** Kept between the pilot's centre and an obstacle box (m). */
export const WALK_BODY_RADIUS_M = 0.3;

/** An obstacle the pilot cannot enter: a box on the ground, turned to `heading` (0 = long axis along +Z). */
export interface WalkObstacle {
    x: number;
    z: number;
    heading: number;
    halfWidth: number;
    halfLength: number;
    /** The height it stands at, where there are several decks: it is in the way on that one only. */
    level?: number;
    /** How far up from there it reaches (m), where that is known. */
    height?: number;
}

/** An obstacle's level and a pilot's feet further apart than this (m) are on different decks. */
const OBSTACLE_LEVEL_REACH_M = 4;

/** Whether `o` stands on the deck of a pilot with feet at `y`. */
export function obstacleOnLevel(o: WalkObstacle, y: number): boolean {
    return o.level === undefined || Math.abs(o.level - y) <= OBSTACLE_LEVEL_REACH_M;
}

export interface WalkWorld {
    /**
     * Ground height under (x, z), scene frame. `fromY`, where given, is the
     * height of the pilot's feet: a world of several levels (the carrier, its
     * hangar under the deck) answers with the floor at that level.
     */
    groundAt(x: number, z: number, fromY?: number): number;
    /** Water at (x, z): not walked into. */
    isWater?(x: number, z: number): boolean;
    /** Boxes the pilot keeps out of (the parked aircraft). */
    obstacles?: readonly WalkObstacle[];
    /** A wall between (x0, z0) and (x1, z1) for a pilot with feet at `y`. */
    blocked?(x0: number, z0: number, x1: number, z1: number, y: number): boolean;
}

/** This frame's controls: forward -1 (back) .. 1, turn -1 (right) .. 1 (left), run held. */
export interface WalkIntent {
    forward: number;
    turn: number;
    run: boolean;
}

export class PilotWalkController {
    x = 0;
    y = 0;
    z = 0;
    /** Facing (rad), 0 = +Z, as headingForward(). */
    heading = 0;
    /** Signed speed along the heading (m/s): negative when backing up. */
    speed = 0;
    /** Set when the last update could not go where it was asked. */
    blocked = false;
    /** The floor's rise per metre along the heading here (a stair's ~0.7), from the last update. */
    grade = 0;

    constructor(private readonly world: WalkWorld) { }

    /** Stand on the ground at (x, z), facing `heading`, still; `fromY`: on the level at that height. */
    place(x: number, z: number, heading: number, fromY?: number): void {
        this.x = x;
        this.z = z;
        this.y = this.world.groundAt(x, z, fromY);
        this.heading = heading;
        this.speed = 0;
        this.blocked = false;
        this.grade = this.gradeHere();
    }

    /** Ground speed (m/s), whichever way: what the gait plays at. */
    get groundSpeed(): number {
        return Math.abs(this.speed);
    }

    update(delta: number, intent: WalkIntent): void {
        if (!(delta > 0)) return;
        const turn = clamp(intent.turn, -1, 1);
        this.heading = wrapAngle(this.heading + turn * TURN_RATE_RAD_S * delta);

        const forward = clamp(intent.forward, -1, 1);
        // A stair is taken more slowly, a tread at a time.
        const stair = stairPace(this.grade);
        const target = stair * (forward >= 0
            ? forward * (intent.run ? PILOT_RUN_SPEED_MPS : PILOT_WALK_SPEED_MPS)
            : forward * BACK_SPEED_MPS);
        const dv = ACCEL_MPS2 * delta;
        this.speed += clamp(target - this.speed, -dv, dv);

        this.blocked = false;
        const distance = this.speed * delta;
        const steps = Math.max(1, Math.ceil(Math.abs(distance) / MAX_SUBSTEP_M));
        const sx = Math.sin(this.heading) * distance / steps;
        const sz = Math.cos(this.heading) * distance / steps;
        for (let i = 0; i < steps; i++) {
            if (this.tryMove(this.x + sx, this.z + sz)) continue;
            this.blocked = true;
            // Slide along whichever axis is free; with neither, stop dead.
            if (!this.tryMove(this.x + sx, this.z) && !this.tryMove(this.x, this.z + sz)) {
                this.speed = 0;
                break;
            }
        }
        // Follow the ground where we stand (it may move or stream in finer).
        const h = this.world.groundAt(this.x, this.z, this.y);
        if (Number.isFinite(h)) this.y = h;
        this.grade += (this.gradeHere() - this.grade) * (1 - Math.exp(-GRADE_EASE_PER_S * delta));
    }

    /**
     * The floor's rise per metre along the heading, from GRADE_PROBE_M behind
     * to as far ahead. From a wall, an edge or no floor on the way (more than
     * a step off) on it counts as level: it is not a slope.
     */
    private gradeHere(): number {
        return floorGrade((x, z, y) => this.world.groundAt(x, z, y), this);
    }

    /** Rise per metre from here toward (x, z), over SLOPE_PROBE_M, past any kerb at the near end. */
    private slopeAhead(x: number, z: number): number {
        const dx = x - this.x;
        const dz = z - this.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-9) return 0;
        const near = this.world.groundAt(x, z, this.y);
        const far = this.world.groundAt(this.x + dx / len * SLOPE_PROBE_M, this.z + dz / len * SLOPE_PROBE_M, near);
        if (!Number.isFinite(far)) return 0;
        return (far - near) / Math.max(SLOPE_PROBE_M - len, 0.5);
    }

    /** Move to (x, z) if the pilot can stand there; true if moved. */
    private tryMove(x: number, z: number): boolean {
        const h = this.world.groundAt(x, z, this.y);
        if (!Number.isFinite(h)) return false;
        const rise = h - this.y;
        if (rise > WALK_MAX_STEP_UP_M) return false;
        if (rise < -WALK_MAX_DROP_M) return false;
        // A bank too steep to walk up: measured over a stride, so a kerb is a step, not a slope.
        if (rise > 0 && this.slopeAhead(x, z) > WALK_MAX_SLOPE) return false;
        if (this.world.isWater?.(x, z)) return false;
        if (this.world.blocked?.(this.x, this.z, x, z, this.y)) return false;
        const obstacles = this.world.obstacles;
        if (obstacles) {
            for (let i = 0; i < obstacles.length; i++) {
                if (obstacleOnLevel(obstacles[i], this.y) && insideObstacle(obstacles[i], x, z, WALK_BODY_RADIUS_M)
                    && !insideObstacle(obstacles[i], this.x, this.z, WALK_BODY_RADIUS_M)) {
                    // Entering. (Already inside, e.g. placed there, any move is allowed, so it can get out.)
                    return false;
                }
            }
        }
        this.x = x;
        this.z = z;
        this.y = h;
        return true;
    }
}

/** The floor's rise per metre along the heading of someone at `at` (see PilotWalkController.gradeHere). */
export function floorGrade(floorAt: (x: number, z: number, fromY: number) => number, at: { x: number; y: number; z: number; heading: number }): number {
    /** The floor's height GRADE_PROBE_M ahead (`way` 1) or behind (-1), followed there a step at a time. */
    const along = (way: 1 | -1): number => {
        const sx = Math.sin(at.heading) * way, sz = Math.cos(at.heading) * way;
        const steps = Math.round(GRADE_PROBE_M / GRADE_STEP_M);
        let y = at.y;
        for (let i = 1; i <= steps; i++) {
            const h = floorAt(at.x + sx * GRADE_STEP_M * i, at.z + sz * GRADE_STEP_M * i, y);
            if (!(Math.abs(h - y) <= WALK_MAX_STEP_UP_M)) break;
            y = h;
        }
        return y;
    };
    return (along(1) - along(-1)) / (2 * GRADE_PROBE_M);
}

/** Probe this far (m) to tell a slope from a step. */
const SLOPE_PROBE_M = 1;

/** (x, z) within `margin` of the obstacle box. */
export function insideObstacle(o: WalkObstacle, x: number, z: number, margin: number): boolean {
    const dx = x - o.x;
    const dz = z - o.z;
    const s = Math.sin(o.heading);
    const c = Math.cos(o.heading);
    // Into the box's frame: its long axis along +Z.
    const along = dx * s + dz * c;
    const across = dx * c - dz * s;
    return Math.abs(along) < o.halfLength + margin && Math.abs(across) < o.halfWidth + margin;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

function wrapAngle(a: number): number {
    const t = Math.PI * 2;
    return ((a + Math.PI) % t + t) % t - Math.PI;
}
