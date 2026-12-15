/**
 * The pilot on stairs (and any uneven floor): the walk clips are made for
 * flat ground, so after each frame's pose the legs are bent to put each foot
 * on the tread under it, a two-bone leg solve (hip fixed, knee in the clip's
 * own bending plane, foot at its tread). On a stair the stride shortens to
 * about a tread a step, the pace slows (PilotWalkController), and the body
 * rides the stair's slope, eased, instead of jumping a tread at a time.
 *
 * Model frame (the walker's own, as the clips pose the parts): feet on y = 0,
 * +Z forward, +Y up. The parts are not parented (models.ts flattens them),
 * so each one's position is its joint and its rotation is in the model frame.
 */
import * as THREE from 'three';
import { PILOT_WALK_STRIDE_M } from './pilotWalk';

/** One cycle (two steps) on a stair (m): a tread a step, a shipboard ladder-stair's tread ~0.27 m. */
export const STAIR_STRIDE_M = 0.6;
/** Grade (rise per metre along the heading) from which the floor counts as a stair, and by which it fully does. */
const STAIR_GRADE_FROM = 0.15;
const STAIR_GRADE_FULL = 0.4;
/**
 * Going up a stair, the swing lifts the foot this much more than the flat
 * walk's, over the nosings; going down it steps off its own tread's edge and
 * needs none of that: lifted as on the flat it stays a step, not a squat.
 */
const STAIR_EXTRA_LIFT = 0.8;
/**
 * Going up a stair the body rides the floor this far ahead of the walker (m),
 * over the tread the leading foot steps onto: the leg on the lower tread
 * stays nearly straight and the leading one bends a riser's worth, the way
 * one climbs upright, rather than the body sinking to the middle of the two
 * treads with both knees folded. Going down, with the swing no higher than on
 * the flat, the body riding the middle already keeps one leg straight; riding
 * higher only leaves the leading foot short of its tread.
 */
const RIDE_AHEAD_UP_STAIR_M = 0.18;
/**
 * Where under the foot its floor is found, ahead of the ankle (m): the
 * middle of the sole. The ball would find the next tread up with the toes
 * against its riser, and lift the foot off its own.
 */
const FOOT_SOLE_M = 0.04;
/**
 * A foot's floor is looked for from this far over the tread the pilot stands
 * on (m), and one further than FOOT_REACH_M off it is not theirs (a deck
 * below the stair, a shelf): the foot stays at the pilot's own height.
 */
const FOOT_SEARCH_ABOVE_M = 0.35;
const FOOT_REACH_M = 0.6;
/**
 * The body rides the floor averaged over this length along the heading (m),
 * a stair's tread: over a stair that is the slope through each tread's
 * middle, so the body climbs smoothly with the treads, not a riser at a time
 * after them, and never sinks to the trailing foot a tread or two down. A
 * foot further down than the leg reaches stretches towards it, heel lifting.
 */
const BODY_TREAD_M = 0.27;
/** Up or down a stair is told from the floor this far ahead and behind (m): more than a tread. */
const STAIR_WAY_M = 0.4;
const BODY_SAMPLES = 5;
/** How fast the body's height follows its floor (per second). */
const BODY_EASE_PER_S = 14;
/** The body height eases unless it is off by more than this (m): a jump (placed, respawned). */
const BODY_JUMP_M = 1;
/** Kept short of a straight leg, so the knee never snaps through (m). */
const LEG_SLACK_M = 0.002;

/** How much of a stair the floor is at `grade` (rise per metre along the heading): 0 flat .. 1 a stair. */
export function stairShare(grade: number): number {
    const g = Math.abs(grade);
    const t = Math.min(1, Math.max(0, (g - STAIR_GRADE_FROM) / (STAIR_GRADE_FULL - STAIR_GRADE_FROM)));
    return t * t * (3 - 2 * t);
}

/** On a stair, walking and running are this much slower (the share of the speed lost at a full stair). */
const STAIR_SLOWDOWN = 0.55;

/** Walking and running speed at stair share `share`, as a share of the flat floor's. */
export function stairSpeedScale(share: number): number {
    return 1 - STAIR_SLOWDOWN * share;
}

/** The gait's stride at stair share `share`, as a share of the flat walk's. */
export function stairStrideScale(share: number): number {
    return 1 + (STAIR_STRIDE_M / PILOT_WALK_STRIDE_M - 1) * share;
}

const _dir = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

/**
 * Two-bone solve: the knee for a hip at `hip` reaching `target` with the
 * thigh and shin of the pose `hip` → `knee` → `ankle`, bent the way that
 * pose bends (towards `knee`, or forward, +Z, from a straight leg). Writes
 * the knee to `outKnee` and where the ankle ends up to `outAnkle` (the
 * target, pulled in if out of reach). Returns false if the pose is degenerate.
 */
export function solveLeg(hip: THREE.Vector3, knee: THREE.Vector3, ankle: THREE.Vector3, target: THREE.Vector3,
    outKnee: THREE.Vector3, outAnkle: THREE.Vector3): boolean {
    const l1 = knee.distanceTo(hip);
    const l2 = ankle.distanceTo(knee);
    const dir = _dir.subVectors(target, hip);
    let d = dir.length();
    if (l1 < 1e-6 || l2 < 1e-6 || d < 1e-6) return false;
    dir.multiplyScalar(1 / d);
    d = Math.min(Math.max(d, Math.abs(l1 - l2) + LEG_SLACK_M), l1 + l2 - LEG_SLACK_M);
    // The bending plane: the knee's offset off the hip-ankle line in the pose,
    // kept to the leg's own fore-and-aft plane: a knee bends forward, not out
    // to the side (which, with the foot drawn up near the hip, splays it wide).
    _a.subVectors(ankle, hip).normalize();
    const pole = _pole.subVectors(knee, hip);
    pole.addScaledVector(_a, -pole.dot(_a));
    pole.x = 0;
    if (pole.lengthSq() < 1e-8) pole.set(0, 0, 1);
    // ... made square to the new hip-ankle line.
    pole.addScaledVector(dir, -pole.dot(dir));
    if (pole.lengthSq() < 1e-8) pole.set(0, 0, 1).addScaledVector(dir, -dir.z);
    pole.normalize();
    const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    outKnee.copy(hip).addScaledVector(dir, along).addScaledVector(pole, out);
    outAnkle.copy(hip).addScaledVector(dir, d);
    return true;
}

/** The parts of one leg: every mesh each of its bones moves (a bone can have several, the boot and its padding). */
export interface LegParts {
    thigh: THREE.Object3D[];
    shin: THREE.Object3D[];
    foot: THREE.Object3D[];
}

/** Ground height under a point (world frame), for a figure whose body is at `fromY`; NaN where there is none. */
export type FootGround = (x: number, z: number, fromY: number) => number;

const _hip = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _target = new THREE.Vector3();
const _newKnee = new THREE.Vector3();
const _newAnkle = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _flat = new THREE.Quaternion();

/**
 * The feet of one walker put on the floor under them, frame by frame: the
 * body's eased height, and the legs bent to it. Flat floor leaves the clips'
 * pose as it is.
 */
export class PilotFootPlacer {
    /** The body's height (world y of the model's ground plane), eased; NaN until the first frame. */
    private bodyY = NaN;
    /** The clips' planted ankle height (model frame), learnt from the pose: the foot on the ground. */
    private restAnkleY = Infinity;
    private readonly ground = [0, 0];
    /** Going down the stair (along the heading), as last seen. */
    private down = false;

    /**
     * Place both feet. `position` and `heading`: where the walker stands (its
     * controller's ground under its middle); `share`: how much of a stair this
     * is (stairShare). Returns the world y to draw the model at.
     */
    place(delta: number, legs: readonly LegParts[], position: THREE.Vector3, heading: number, share: number,
        footGround: FootGround): number {
        const sin = Math.sin(heading), cos = Math.cos(heading);
        const scale = stairStrideScale(share);
        if (!Number.isFinite(this.bodyY) || Math.abs(this.bodyY - position.y) > BODY_JUMP_M) this.bodyY = position.y;
        // Where each foot will stand: its ankle's spot, the stride shortened on a stair.
        for (let i = 0; i < legs.length; i++) {
            const hip = legs[i].thigh[0]?.position;
            const ankle = legs[i].foot[0]?.position;
            this.ground[i] = NaN;
            if (!hip || !ankle) continue;
            this.restAnkleY = Math.min(this.restAnkleY, ankle.y);
            const fz = hip.z + (ankle.z - hip.z) * scale;
            // Model (x, z) to world: turned by the heading about +Y, then moved to the walker.
            const mx = ankle.x, mz = fz + FOOT_SOLE_M;
            let g = footGround(position.x + mx * cos + mz * sin, position.z - mx * sin + mz * cos,
                position.y + FOOT_SEARCH_ABOVE_M);
            if (!Number.isFinite(g) || Math.abs(g - position.y) > FOOT_REACH_M) g = position.y;
            this.ground[i] = g;
        }
        // Up or down the stair along the heading: the floor ahead against the floor behind, far
        // enough apart never to be one tread; where they are level, the way it went before.
        const before = this.floorAlong(position, sin, cos, STAIR_WAY_M, footGround);
        const after = this.floorAlong(position, sin, cos, -STAIR_WAY_M, footGround);
        if (before !== after) this.down = before < after;
        const down = share > 0 && this.down;
        // The body rides the floor under it (going up, a little ahead), smoothed over a tread, eased.
        const ahead = down ? 0 : RIDE_AHEAD_UP_STAIR_M * share;
        let sum = 0;
        for (let k = 0; k < BODY_SAMPLES; k++) {
            const along = BODY_TREAD_M * ((k + 0.5) / BODY_SAMPLES - 0.5) + ahead;
            const h = footGround(position.x + along * sin, position.z + along * cos, position.y + FOOT_SEARCH_ABOVE_M);
            sum += Number.isFinite(h) && Math.abs(h - position.y) <= FOOT_REACH_M ? h : position.y;
        }
        const ride = sum / BODY_SAMPLES;
        this.bodyY += (ride - this.bodyY) * (1 - Math.exp(-BODY_EASE_PER_S * delta));
        for (let i = 0; i < legs.length; i++) {
            const g = this.ground[i];
            if (Number.isFinite(g)) this.bendLeg(legs[i], g - this.bodyY, scale, down ? 0 : share);
        }
        return this.bodyY;
    }

    /** The floor `along` (m) ahead along the heading (behind if negative), the walker's own height where there is none of theirs. */
    private floorAlong(position: THREE.Vector3, sin: number, cos: number, along: number, footGround: FootGround): number {
        const h = footGround(position.x + along * sin, position.z + along * cos, position.y + FOOT_SEARCH_ABOVE_M);
        return Number.isFinite(h) && Math.abs(h - position.y) <= FOOT_REACH_M ? h : position.y;
    }

    /**
     * Bend one leg so its foot stands `rise` (m) over the model's ground plane, its stride scaled by
     * `scale`; `lift`: how much of a stair's extra swing lift to add (0 going down).
     */
    private bendLeg(leg: LegParts, rise: number, scale: number, lift: number): void {
        const thigh = leg.thigh[0], shin = leg.shin[0], foot = leg.foot[0];
        if (!thigh || !shin || !foot) return;
        if (Math.abs(rise) < 1e-3 && scale > 0.999) return;
        _hip.copy(thigh.position);
        _knee.copy(shin.position);
        _ankle.copy(foot.position);
        // The swing's lift over the planted height, more on a stair, on top of the tread's.
        const swing = Math.max(0, _ankle.y - this.restAnkleY) * (1 + STAIR_EXTRA_LIFT * lift);
        _target.set(_ankle.x, this.restAnkleY + swing + rise, _hip.z + (_ankle.z - _hip.z) * scale);
        if (!solveLeg(_hip, _knee, _ankle, _target, _newKnee, _newAnkle)) return;
        // The thigh turns about the hip onto the new knee; the shin is moved to the knee and turned onto the ankle.
        _q.setFromUnitVectors(_a.subVectors(_knee, _hip).normalize(), _b.subVectors(_newKnee, _hip).normalize());
        for (const o of leg.thigh) o.quaternion.premultiply(_q);
        _q.setFromUnitVectors(_a.subVectors(_ankle, _knee).normalize(), _b.subVectors(_newAnkle, _newKnee).normalize());
        for (const o of leg.shin) {
            o.position.copy(_newKnee);
            o.quaternion.premultiply(_q);
        }
        // The foot: at the ankle, its toe-off roll eased flat as the stride shortens, so it lands on the tread.
        for (const o of leg.foot) {
            o.position.copy(_newAnkle);
            o.quaternion.slerp(_flat, 1 - scale);
        }
    }
}
