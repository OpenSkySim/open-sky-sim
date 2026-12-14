import * as THREE from 'three';
import { PlayerEntity } from '../../scene/entities/player';
import { UP } from '../../utils/math';
import { CameraUpdater } from './cameraUpdater';

/** Camera behind and above the pilot on foot (m). */
const BEHIND_M = 4.5;
const ABOVE_FEET_M = 2.2;
/** The pilot's chest (m above the feet): what the view to them is cut open to (Game.syncOnFootCutaway). */
export const ON_FOOT_LOOK_HEIGHT_M = 1.3;
/**
 * What the camera aims at: the middle of the pilot's figure (m above the
 * feet), so wherever it stands (behind, swung aside, dropped, orbited) it
 * pans and tilts to keep the whole of them in the middle of the view.
 */
export const ON_FOOT_AIM_HEIGHT_M = 0.95;
/** Kept over the ground under the camera (m). */
const GROUND_CLEARANCE_M = 0.5;
/**
 * Where the camera swings from: the pilot's head (m above the feet). Pulled in
 * by a wall, the camera slides along the line from here to where it wants to
 * be, so at its closest it looks over the pilot's head, never from their knees.
 */
const PIVOT_HEIGHT_M = 1.7;
/**
 * The camera as a ball of this radius (m): the line to it is tested at its
 * middle and its four sides, and it stays this far off what it meets, so the
 * near plane's corners never poke through a wall, a ceiling or a floor.
 */
const CAMERA_RADIUS_M = 0.3;
/** Near plane on foot (m): the flight views' 2 m would cut off a wall, or the pilot, close by. */
export const ON_FOOT_NEAR_M = 0.1;
/**
 * A wall never pulls the camera nearer the pilot's head than this (m): it
 * stays a third-person view, the whole figure in sight, never theirs. Where
 * no way round is clear further out, the wall is cut away
 * (Game.syncOnFootCutaway).
 */
export const ON_FOOT_MIN_BEHIND_M = 2;
/** The camera's own heading follows the pilot's this fast (per second): it trails a turn, not whips round with it. */
const YAW_FOLLOW_PER_S = 3;
/**
 * Where the line behind the pilot is blocked, these swings to either side of
 * it (rad) are tried, each over the head and level with it (under a low
 * deckhead), for the one that sees furthest.
 */
const SWING_OFFSETS_RAD = [0, 0.45, -0.45, 0.9, -0.9, 1.3, -1.3] as const;
/**
 * What a spot costs, against how far out it is clear (m): a swing to the
 * side (per rad), dropping to the head's height, and being nearer than
 * ON_FOOT_MIN_BEHIND_M (where a wall would be cut away).
 */
const SWING_COST_M_PER_RAD = 2;
const DROP_COST_M = 0.4;
const CRAMPED_COST_M = 1;
/** Another spot is taken only if it is this much better (m): no flicking between two alike. */
const SPOT_HYSTERESIS_M = 0.3;
/** The spots round the pilot are searched this often (s): they change slowly, and each search costs. */
const SEARCH_EVERY_S = 0.1;
/** How fast the camera swings round to a new spot (rad per second), and drops or rises (share per second). */
const SWING_RATE_PER_S = 1.6;
const DROP_PER_S = 2.5;
/** The orbit's elevation, over or under the head, is kept within this (rad). */
const ELEVATION_MIN = -0.35;
const ELEVATION_MAX = 1.3;
/** Easing back out once the wall is past (per second); pulling in is at once. */
const EASE_OUT_PER_S = 2.5;
/** A move further than this in one frame (m) is a jump (placed, respawned): no easing across it. */
const JUMP_M = 3;
/** Longest frame the easing steps over (s): a stall, a hidden tab. */
const MAX_FRAME_S = 0.1;

/** Where the pilot on foot stands and faces, for the camera. */
export interface OnFootSubject {
    position: THREE.Vector3;
    /** Facing (rad), 0 = +Z, as headingForward(). */
    heading: number;
}

interface Spot {
    /** Swing off the line behind the pilot (rad). */
    offset: number;
    /** 0 over the head, 1 level with it. */
    drop: number;
}

/**
 * The pilot on foot, seen from behind and kept in view without passing
 * through the ship: the camera trails the pilot's turns, and where a wall,
 * a deckhead or a fitting is in the way it swings to a clear spot beside or
 * lower, or comes in; only where nothing round them is clear is the wall
 * cut away. The numpad orbit (setOrbit) turns it round them by the same rules.
 */
export class OnFootCameraUpdater extends CameraUpdater {
    private readonly _look = new THREE.Vector3();
    private readonly _pivot = new THREE.Vector3();
    private readonly _dir = new THREE.Vector3();
    private readonly _side = new THREE.Vector3();
    private readonly _up = new THREE.Vector3();
    private readonly _from = new THREE.Vector3();
    private readonly _to = new THREE.Vector3();
    private readonly _last = new THREE.Vector3();
    /** How far out from the head the camera is now (m); NaN until the first frame. */
    private distance = NaN;
    /** The camera's own heading (rad), trailing the pilot's. */
    private yaw = NaN;
    /** Where it is (eased) and where it is heading for. */
    private readonly spot: Spot = { offset: 0, drop: 0 };
    private readonly goal: Spot = { offset: 0, drop: 0 };
    /** The numpad orbit: round the pilot (rad), down (+) or up (rad), and out (×). */
    private orbitYaw = 0;
    private orbitPitch = 0;
    private orbitZoom = 1;
    /** Until the next search round the pilot (s). */
    private searchIn = 0;
    /** Wall-clock time of the last frame (ms), for frames given no time of their own; NaN before the first. */
    private lastMs = NaN;

    constructor(
        actor: PlayerEntity,
        camera: THREE.PerspectiveCamera,
        private readonly subject: () => OnFootSubject | undefined,
        private readonly groundHeightAt: (x: number, z: number) => number,
        /** Height of anything the camera must stay above at (x, z), such as the parked aircraft; -Infinity where nothing is. */
        private readonly obstacleTopAt: (x: number, z: number) => number = () => -Infinity,
        /**
         * How far along `from` → `to` (scene frame) is clear to see along, as
         * a share 0..1: to the first wall, ceiling or floor (indoors, the carrier).
         */
        private readonly clearShare: (from: THREE.Vector3, to: THREE.Vector3) => number = () => 1,
        /** Time now (ms), for frames given no time of their own. */
        private readonly nowMs: () => number = () => performance.now(),
    ) {
        super(actor, camera);
    }

    /** The numpad orbit (Game's viewYaw, viewPitch, viewZoom), taken into the camera's own placing. */
    setOrbit(yaw: number, pitch: number, zoom: number): void {
        this.orbitYaw = yaw;
        this.orbitPitch = pitch;
        this.orbitZoom = zoom;
    }

    update(delta: number): void {
        const s = this.subject();
        if (!s) return;
        // The game renders with no frame time: time it here.
        const now = this.nowMs();
        if (!(delta > 0)) delta = Number.isFinite(this.lastMs) ? (now - this.lastMs) / 1000 : 0;
        this.lastMs = now;
        delta = Math.min(MAX_FRAME_S, Math.max(0, delta));

        const cam = this.camera;
        if (cam.near !== ON_FOOT_NEAR_M) {
            cam.near = ON_FOOT_NEAR_M;
            cam.updateProjectionMatrix();
        }
        cam.up.copy(UP);
        const pivot = this._pivot.set(s.position.x, s.position.y + PIVOT_HEIGHT_M, s.position.z);
        const jumped = !Number.isFinite(this.distance) || this._last.distanceToSquared(s.position) > JUMP_M * JUMP_M;
        this._last.copy(s.position);

        // The camera's own heading trails the pilot's, the short way round.
        if (jumped || !Number.isFinite(this.yaw)) this.yaw = s.heading;
        else this.yaw += wrapAngle(s.heading - this.yaw) * (1 - Math.exp(-YAW_FOLLOW_PER_S * delta));
        this.yaw = wrapAngle(this.yaw);

        // How far out and how high it wants to be: behind and over the head, as the orbit turns it.
        const zoom = Math.max(0.2, this.orbitZoom);
        const want = Math.hypot(BEHIND_M, ABOVE_FEET_M - PIVOT_HEIGHT_M) * zoom;
        const elevation = clampTo(Math.atan2(ABOVE_FEET_M - PIVOT_HEIGHT_M, BEHIND_M) - this.orbitPitch,
            ELEVATION_MIN, ELEVATION_MAX);
        const base = this.yaw + this.orbitYaw;

        // The clear spot: straight behind if it is, else the best swing to the side or drop below a deckhead.
        this.searchIn -= delta;
        this.chooseSpot(pivot, base, elevation, want, jumped || this.searchIn <= 0);
        if (jumped) {
            this.spot.offset = this.goal.offset;
            this.spot.drop = this.goal.drop;
        } else {
            this.spot.offset += clampTo(this.goal.offset - this.spot.offset, -SWING_RATE_PER_S * delta, SWING_RATE_PER_S * delta);
            this.spot.drop += clampTo(this.goal.drop - this.spot.drop, -DROP_PER_S * delta, DROP_PER_S * delta);
        }
        const dir = this.direction(base + this.spot.offset, elevation, this.spot.drop, this._dir);
        // A wall never brings it nearer than ON_FOOT_MIN_BEHIND_M: that wall is cut away instead.
        const target = Math.max(Math.min(want, ON_FOOT_MIN_BEHIND_M), this.clearOut(pivot, dir, want));

        // In at once (never see through the wall), back out gently.
        if (jumped || target < this.distance) {
            this.distance = target;
        } else {
            this.distance += (target - this.distance) * (1 - Math.exp(-EASE_OUT_PER_S * delta));
        }
        const eye = cam.position.copy(pivot).addScaledVector(dir, this.distance);
        // Behind the pilot is often the aircraft they stand by: look over it rather than from inside it.
        const floor = Math.max(this.groundHeightAt(eye.x, eye.z), this.obstacleTopAt(eye.x, eye.z)) + GROUND_CLEARANCE_M;
        if (eye.y < floor) eye.y = floor;

        // Pan and tilt onto the middle of the pilot.
        cam.lookAt(this._look.set(s.position.x, s.position.y + ON_FOOT_AIM_HEIGHT_M, s.position.z));
    }

    /**
     * Pick `goal`: behind the pilot if that is clear all the way out,
     * otherwise the spot round them that sees furthest, less what swinging
     * aside or dropping costs; the one it is going for is kept unless another
     * is clearly better.
     */
    private chooseSpot(pivot: THREE.Vector3, base: number, elevation: number, want: number, search: boolean): void {
        const dir = this._dir;
        const score = (offset: number, drop: number, ball = false) => {
            this.direction(base + offset, elevation, drop, dir);
            // A spot is judged by its middle line; only straight behind, the one taken when clear, by the whole ball.
            const clear = ball ? this.clearOut(pivot, dir, want) : this.lineOut(pivot, dir, want);
            return clear - SWING_COST_M_PER_RAD * Math.abs(offset) - DROP_COST_M * drop
                - (clear < Math.min(want, ON_FOOT_MIN_BEHIND_M) - 1e-3 ? CRAMPED_COST_M : 0);
        };
        if (score(0, 0, true) >= want - 1e-3) {
            this.goal.offset = 0;
            this.goal.drop = 0;
            return;
        }
        if (!search) return;
        this.searchIn = SEARCH_EVERY_S;
        let best = score(this.goal.offset, this.goal.drop) + SPOT_HYSTERESIS_M;
        let bestOffset = this.goal.offset, bestDrop = this.goal.drop;
        for (const offset of SWING_OFFSETS_RAD) {
            for (const drop of [0, 1]) {
                const v = score(offset, drop);
                if (v > best) {
                    best = v;
                    bestOffset = offset;
                    bestDrop = drop;
                }
            }
        }
        this.goal.offset = bestOffset;
        this.goal.drop = bestDrop;
    }

    /** Out from the head: towards heading `yaw` + π (behind), at `elevation`, dropped by `drop` towards level. */
    private direction(yaw: number, elevation: number, drop: number, out: THREE.Vector3): THREE.Vector3 {
        const e = elevation * (1 - drop) + Math.min(elevation, 0) * drop;
        const c = Math.cos(e);
        return out.set(-Math.sin(yaw) * c, Math.sin(e), -Math.cos(yaw) * c);
    }

    /** How far out along `dir` from `pivot` (up to `want`, m) a camera-sized ball can go. */
    private clearOut(pivot: THREE.Vector3, dir: THREE.Vector3, want: number): number {
        const reach = want + CAMERA_RADIUS_M;
        const side = this._side.crossVectors(dir, UP);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize().multiplyScalar(CAMERA_RADIUS_M);
        const up = this._up.crossVectors(side, dir).normalize().multiplyScalar(CAMERA_RADIUS_M);
        let share = this.probe(pivot, dir, reach, undefined);
        share = Math.min(share, this.probe(pivot, dir, reach, side, 1), this.probe(pivot, dir, reach, side, -1));
        share = Math.min(share, this.probe(pivot, dir, reach, up, 1), this.probe(pivot, dir, reach, up, -1));
        return Math.max(0, Math.min(want, share * reach - CAMERA_RADIUS_M));
    }

    /** How far out along `dir` from `pivot` (up to `want`, m) its middle line is clear, a ball's radius short. */
    private lineOut(pivot: THREE.Vector3, dir: THREE.Vector3, want: number): number {
        const reach = want + CAMERA_RADIUS_M;
        return Math.max(0, Math.min(want, this.probe(pivot, dir, reach, undefined) * reach - CAMERA_RADIUS_M));
    }

    /** Clear share of the line `reach` out along `dir` from `pivot`, shifted by `offset` × `sign` if given. */
    private probe(pivot: THREE.Vector3, dir: THREE.Vector3, reach: number, offset: THREE.Vector3 | undefined, sign = 1): number {
        const from = this._from.copy(pivot);
        if (offset) from.addScaledVector(offset, sign);
        const to = this._to.copy(from).addScaledVector(dir, reach);
        return this.clearShare(from, to);
    }
}

/** An angle brought into (-π, π]. */
function wrapAngle(a: number): number {
    return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

function clampTo(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
}
