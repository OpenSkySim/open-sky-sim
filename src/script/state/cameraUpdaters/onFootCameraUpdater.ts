import * as THREE from 'three';
import { PlayerEntity } from '../../scene/entities/player';
import { UP } from '../../utils/math';
import { CameraUpdater } from './cameraUpdater';

/** Camera behind and above the pilot on foot (m). */
const BEHIND_M = 4.5;
const ABOVE_FEET_M = 2.2;
/** What it looks at: the pilot's chest (m above the feet), a little ahead. */
export const ON_FOOT_LOOK_HEIGHT_M = 1.3;
const LOOK_AHEAD_M = 1.5;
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
/** Nearer than this to the pilot's head (m) the figure fills most of the view: it is not drawn. */
const CLOSE_UP_M = 1.2;
/** Easing back out once the wall is past (per second); pulling in is at once. */
const EASE_OUT_PER_S = 2.5;
/** A move further than this in one frame (m) is a jump (placed, respawned): no easing across it. */
const JUMP_M = 3;

/** Where the pilot on foot stands and faces, for the camera. */
export interface OnFootSubject {
    position: THREE.Vector3;
    /** Facing (rad), 0 = +Z, as headingForward(). */
    heading: number;
}

/** The pilot on foot, seen from behind (the numpad orbit turns round them, see Game.orbitCameraAroundAircraft). */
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
        /** Told when the camera is so close in that the pilot should not be drawn. */
        private readonly onCloseUp: (close: boolean) => void = () => undefined,
    ) {
        super(actor, camera);
    }

    update(delta: number): void {
        const s = this.subject();
        if (!s) return;
        const cam = this.camera;
        if (cam.near !== ON_FOOT_NEAR_M) {
            cam.near = ON_FOOT_NEAR_M;
            cam.updateProjectionMatrix();
        }
        const fx = Math.sin(s.heading);
        const fz = Math.cos(s.heading);
        cam.up.copy(UP);
        // Where it would be with nothing in the way.
        const eye = cam.position.set(
            s.position.x - fx * BEHIND_M,
            s.position.y + ABOVE_FEET_M,
            s.position.z - fz * BEHIND_M);
        // Behind the pilot is often the aircraft they stand by: look over it rather than from inside it.
        const floor = Math.max(this.groundHeightAt(eye.x, eye.z), this.obstacleTopAt(eye.x, eye.z)) + GROUND_CLEARANCE_M;
        if (eye.y < floor) eye.y = floor;

        // Out from the head towards it, as far as is clear for a camera-sized ball.
        const pivot = this._pivot.set(s.position.x, s.position.y + PIVOT_HEIGHT_M, s.position.z);
        const dir = this._dir.subVectors(eye, pivot);
        const want = dir.length();
        dir.multiplyScalar(1 / Math.max(want, 1e-6));
        const reach = want + CAMERA_RADIUS_M;
        const side = this._side.crossVectors(dir, UP);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize().multiplyScalar(CAMERA_RADIUS_M);
        const up = this._up.crossVectors(side, dir).normalize().multiplyScalar(CAMERA_RADIUS_M);
        let share = this.probe(pivot, dir, reach, undefined);
        share = Math.min(share, this.probe(pivot, dir, reach, side, 1), this.probe(pivot, dir, reach, side, -1));
        share = Math.min(share, this.probe(pivot, dir, reach, up, 1), this.probe(pivot, dir, reach, up, -1));
        const target = Math.max(0, Math.min(want, share * reach - CAMERA_RADIUS_M));

        // In at once (never see through the wall), back out gently.
        const jumped = this._last.distanceToSquared(s.position) > JUMP_M * JUMP_M;
        this._last.copy(s.position);
        if (!Number.isFinite(this.distance) || jumped || target < this.distance) {
            this.distance = target;
        } else {
            this.distance += (target - this.distance) * (1 - Math.exp(-EASE_OUT_PER_S * delta));
        }
        eye.copy(pivot).addScaledVector(dir, this.distance);
        this.onCloseUp(this.distance < CLOSE_UP_M);

        this._look.set(
            s.position.x + fx * LOOK_AHEAD_M,
            s.position.y + ON_FOOT_LOOK_HEIGHT_M,
            s.position.z + fz * LOOK_AHEAD_M);
        cam.lookAt(this._look);
    }

    /** Clear share of the line `reach` out along `dir` from `pivot`, shifted by `offset` × `sign` if given. */
    private probe(pivot: THREE.Vector3, dir: THREE.Vector3, reach: number, offset: THREE.Vector3 | undefined, sign = 1): number {
        const from = this._from.copy(pivot);
        if (offset) from.addScaledVector(offset, sign);
        const to = this._to.copy(from).addScaledVector(dir, reach);
        return this.clearShare(from, to);
    }
}
