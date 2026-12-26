/**
 * The pilot on stairs (and any uneven floor): the walk clips are made for
 * flat ground, so after each frame's pose the legs are bent to put each foot
 * on the floor, a two-bone leg solve (hip fixed, knee in the clip's own
 * bending plane, foot at its target).
 *
 * On a stair the steps are planned, as one climbs: a foot stays where it
 * was put down while it bears weight, and when it lifts its next footfall is
 * chosen, where the clip will put it down (a stride on from where it lifted)
 * moved to the middle of the tread there, so the feet take one tread each in
 * turn. It swings there in one arc that clears the nosings in between, not
 * following the floor under it riser by riser. The stride is two treads,
 * measured as they are found, trimmed a little until the clip's own footfalls
 * fall in the treads' middles (no leg stretched to reach), and the pace slows
 * (PilotWalkController). The body climbs evenly along the stair's slope with
 * a little of each step's rise, leaning into the climb. Flat floor leaves the
 * clips' pose.
 *
 * Model frame (the walker's own, as the clips pose the parts): feet on y = 0,
 * +Z forward, +Y up. The parts are not parented (models.ts flattens them),
 * so each one's position is its joint and its rotation is in the model frame.
 */
import * as THREE from 'three';
import { PILOT_WALK_STRIDE_M } from './pilotWalk';

/** One cycle (two steps) on a stair before its treads are measured (m): a tread a step. */
export const STAIR_STRIDE_M = 0.6;
/** The stair stride, two treads, is kept within these (m). */
const STAIR_STRIDE_MIN_M = 0.2;
const STAIR_STRIDE_MAX_M = 0.8;
/** Grade (rise per metre along the heading) from which the floor counts as a stair, and by which it fully does. */
const STAIR_GRADE_FROM = 0.15;
const STAIR_GRADE_FULL = 0.4;
/**
 * Where under the foot its floor is found, ahead of the ankle (m): the
 * middle of the sole. The ball would find the next tread up with the toes
 * against its riser, and lift the foot off its own.
 */
const FOOT_SOLE_M = 0.04;
/** The sole's heel and toe from the ankle along the foot (m): a swinging foot clears the floor under both. */
const SOLE_HEEL_M = -0.05;
const SOLE_TOE_M = 0.14;
/** How far a swinging foot clears the floor it passes over (m), at the middle of its swing. */
const STEP_CLEAR_M = 0.05;
/** A swing's arc is never higher than this over the line from tread to tread (m). */
const STEP_ARC_MAX_M = 0.3;
/** A swing carries the foot from tread to tread only after this share of it, the foot lifting first. */
const CARRY_LAG = 0.12;
/** Going down a swing has carried the foot out over its tread by this share from the end, and lowers it onto it. */
const CARRY_LEAD_DOWN = 0.25;
/**
 * Going up, a swing has lifted the foot to its next tread by this share from
 * the end, then carries it over; going down it carries the foot out over the
 * nosing for this share before lowering it.
 */
const RISE_LEAD_UP = 0.3;
const RISE_LAG_DOWN = 0.25;
/**
 * A foot's floor is looked for from this far over the tread the pilot (or
 * the foot) stands on (m), and one further than FOOT_REACH_M off it is not
 * theirs (a deck below the stair, a shelf): the foot stays at that height.
 */
const FOOT_SEARCH_ABOVE_M = 0.35;
const FOOT_REACH_M = 0.6;
/** Treads are found by stepping this far along the heading (m); a riser is a change of floor of more than RISER_MIN_M. */
const SCAN_STEP_M = 0.02;
const RISER_MIN_M = 0.03;
/** ... and a stair's riser is no higher than this (m): two footfalls further apart are not two treads on (a long frame's stride). */
const RISER_MAX_M = 0.3;
/** A tread is between these deep (m): otherwise it is no stair's, and the footfall stays where the stride puts it. */
const TREAD_MIN_M = 0.1;
const TREAD_MAX_M = 0.5;
/** A swing goes evenly, by time, but never this far behind the clip's (0..1). */
const SWING_SLACK = 0.3;
/** ... taken over from the even pace smoothly, over about this much of the swing. */
const SWING_ROUND = 0.1;
/** A swing's footfall is planned again for a changed stride (by more than REPLAN_STRIDE, m) until this far through it. */
const REPLAN_S = 0.4;
const REPLAN_STRIDE_M = 0.05;
/** The stride is trimmed to put the clip's footfalls on the planned ones over this many steps, by at most TRIM_MAX (m). */
const TRIM_STEPS = 3;
const TRIM_MAX_M = 0.12;
/** A riser's height and a tread's depth are learnt this share at a step. */
const MEASURE_RATE = 0.3;
/** A foot put down further than this (m) from where the clip has it (turned, stopped, pushed) is put down again there. */
const PIN_SLIP_M = 0.3;
/**
 * The body rides the stair's slope (FEET_RIDE) and this share of a riser
 * more: going up over the leading foot, the trailing leg nearly straight and
 * its heel lifting, the way one climbs upright; going down a little lower,
 * the standing leg bending as the other reaches down.
 */
const RIDE_UP_RISERS = 0.5;
const RIDE_DOWN_RISERS = -0.15;
/**
 * The feet's footfalls give the stair's slope when this many treads apart along the way, or more,
 * and the body is no further than SLOPE_REACH of that span beyond either.
 */
const SLOPE_SPAN_TREADS = 0.6;
const SLOPE_REACH = 0.5;
/** The body goes over to riding a stair's planned steps over 1 / this (s). */
const STAIR_RIDE_IN_PER_S = 3;
/** How much of the way from the stair's slope to the feet's treads the body rides (0 the slope, 1 the treads). */
const FEET_RIDE = 0.5;
/** The upper body leans into a stair (rad): forward going up, a little back going down; eased (per second). */
const LEAN_UP_RAD = THREE.MathUtils.degToRad(8);
const LEAN_DOWN_RAD = THREE.MathUtils.degToRad(-2);
const LEAN_EASE_PER_S = 4;
/**
 * A foot short of its floor (the leg straight) rolls onto its toes, the heel
 * lifted: by the shortfall over this length of foot (m), at most MAX_ROLL.
 */
const FOOT_ROLL_M = 0.15;
const MAX_ROLL_RAD = THREE.MathUtils.degToRad(40);
/**
 * Off a stair the body rides the floor averaged over this length along the
 * heading (m), a tread: over a slope or a single step it eases over, not a
 * riser at a time.
 */
const BODY_TREAD_M = 0.27;
/** Up or down a stair is told from the floor this far ahead and behind (m): more than a tread. */
const STAIR_WAY_M = 0.4;
/** ... and this far where that finds nothing: on a steep ladder the floor there is out of a foot's reach (FOOT_REACH_M). */
const LADDER_WAY_M = 0.2;
const BODY_SAMPLES = 5;
/**
 * How fast the body's height follows its floor (per second): off a stair eased; on one a
 * critically damped spring, going with the climb (no lag) and taking any change in where it
 * should ride (a foot put down off the line, the stair begun) as a smooth catch-up, not a jolt.
 */
const BODY_EASE_PER_S = 14;
const BODY_SPRING_PER_S = 12;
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

/**
 * Walking and running speed on a floor of `grade` (rise per metre along the heading), as a share of
 * the flat floor's: a stair's, and on one steeper than 45 degrees (a ship's ladder) less again, so
 * it is climbed no faster than that.
 */
export function stairPace(grade: number): number {
    return stairSpeedScale(stairShare(grade)) / Math.max(1, Math.abs(grade));
}

/** The gait's stride at stair share `share`, as a share of the flat walk's; `stairStride`: the stair's, two treads (m). */
export function stairStrideScale(share: number, stairStride = STAIR_STRIDE_M): number {
    return 1 + (stairStride / PILOT_WALK_STRIDE_M - 1) * share;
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
const _roll = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(1, 0, 0);

const smooth = (t: number) => t * t * (3 - 2 * t);

/** The larger of `a` and `b`, rounded off where they meet over about `k`: no kink to jolt what follows it. */
function softMax(a: number, b: number, k: number): number {
    return (a + b + Math.sqrt((a - b) * (a - b) + k * k)) / 2;
}

/** A swing's arc over its line at `s` (0..1), 1 at the middle: rising off the tread and settling onto the next without a bump. */
function arcShare(s: number): number {
    const b = Math.sin(Math.PI * s);
    return b * b;
}

/** How far along from tread to tread a swing `s` (0..1) has carried the foot: lifted a little before it goes. */
function carryShare(s: number, rise: number): number {
    return smooth(rise >= 0 ? Math.max(0, (s - CARRY_LAG) / (1 - CARRY_LAG)) : Math.min(1, s / (1 - CARRY_LEAD_DOWN)));
}

/**
 * How far through its rise (or drop) a swing `s` (0..1) of `rise` (m) is: going up the foot is
 * lifted to the next tread early in the swing, then carried over it; going down it is carried out
 * over the nosing first, then lowered.
 */
function riseShare(s: number, rise: number): number {
    return smooth(rise >= 0 ? Math.min(1, s / (1 - RISE_LEAD_UP)) : Math.max(0, (s - RISE_LAG_DOWN) / (1 - RISE_LAG_DOWN)));
}

/** A foot planned on a stair: not yet, planted, or swinging from one tread to the next. */
const enum StepMode { None, Planted, Swing }

/** One foot's step: where it stands (planted) or lands (swinging), world frame, ankle spot and its floor. */
interface FootStep {
    mode: StepMode;
    x: number;
    z: number;
    y: number;
    fromX: number;
    fromZ: number;
    fromY: number;
    /** The swing's arc over the line from tread to tread, at its middle (m). */
    arc: number;
    /** The clip's ankle, ahead of the hip, when the foot lifted (m, model frame). */
    liftZ: number;
    /** Where the clip lifted it (world), and the stride its footfall was planned for (m). */
    liftX: number;
    liftW: number;
    planStride: number;
    /** How long this swing has gone on, and the last one took (s). */
    swingS: number;
    lastSwingS: number;
}

/**
 * The feet of one walker put on the floor under them, frame by frame: the
 * body's eased height, and the legs bent to it. Flat floor leaves the clips'
 * pose as it is.
 */
export class PilotFootPlacer {
    /** The body's height (world y of the model's ground plane), eased; NaN until the first frame. */
    private bodyY = NaN;
    /** ... and how fast it is rising (m/s). */
    private bodyV = 0;
    /** Where the walker was last frame (world x, z). */
    private lastX = NaN;
    private lastZpos = NaN;
    /** The clips' planted ankle height (model frame), learnt from the pose: the foot on the ground. */
    private restAnkleY = Infinity;
    /** Going down the stair (along the heading), as last seen. */
    private down = false;
    private readonly steps: FootStep[] = [0, 1].map(() => ({
        mode: StepMode.None, x: 0, z: 0, y: 0, fromX: 0, fromZ: 0, fromY: 0, arc: 0, liftZ: 0, liftX: 0, liftW: 0, planStride: 0, swingS: 0, lastSwingS: 0,
    }));
    /** Each clip ankle's last distance ahead of its hip, and the furthest seen (model frame, m): its swing's end. */
    private readonly lastZ = [NaN, NaN];
    private readonly reachZ = [-Infinity, -Infinity];
    /** This frame's target for each ankle: model x, z, and its floor (world y) and lift over it. */
    private readonly spotX = [0, 0];
    private readonly spotZ = [0, 0];
    private readonly floorY = [0, 0];
    /** The floor each foot holds the body up from: a swinging foot's, as it is carried from tread to tread. */
    private readonly bodyFloorY = [0, 0];
    private readonly lift = [0, 0];
    /** A riser's height and a tread's depth, as the planned steps found them (m). */
    private riser = 0;
    private tread = STAIR_STRIDE_M / 2;
    /**
     * How much the stride is lengthened (m), so the clip puts its feet down in the treads' middles
     * (the planned footfalls) after a few steps, not on a nosing with the leg stretched to reach.
     */
    private strideTrim = 0;
    /** The depth of the last tread found (m), NaN if none. */
    private foundTread = NaN;
    /** The stair being walked has been measured (measure), since it was stepped onto. */
    private measured = false;
    /** How far the body has gone over from riding the floor to riding the planned steps (0..1). */
    private stairRideW = 0;
    /** The upper body's lean (rad, forward positive), eased. */
    private leanRad = 0;

    /**
     * The stair's stride (m): two treads, as measured (STAIR_STRIDE_M until a tread is found), a
     * little longer or shorter while the clip's footfalls drift onto the treads' middles.
     */
    get stairStride(): number {
        return Math.min(STAIR_STRIDE_MAX_M, Math.max(STAIR_STRIDE_MIN_M, 2 * this.tread + this.strideTrim));
    }

    /** How far the upper body leans forward (rad; back if negative): into a stair going up. */
    get lean(): number {
        return this.leanRad;
    }

    /** Debug and tests: whether foot `i` (0 left, 1 right) stands planted on a stair. */
    planted(i: number): boolean {
        return this.steps[i]?.mode === StepMode.Planted;
    }

    /**
     * Place both feet. `position` and `heading`: where the walker stands (its
     * controller's ground under its middle); `share`: how much of a stair this
     * is (stairShare); `stride`: the ground one gait cycle covers (m).
     * All in the frame of the floor walked on: aboard a ship under way, the
     * deck's, or her speed would count as the walker's.
     * Returns the y to draw the model at.
     */
    place(delta: number, legs: readonly LegParts[], position: THREE.Vector3, heading: number, share: number,
        footGround: FootGround, stride = PILOT_WALK_STRIDE_M * stairStrideScale(share, this.stairStride)): number {
        const sin = Math.sin(heading), cos = Math.cos(heading);
        const scale = stairStrideScale(share, this.stairStride);
        if (!Number.isFinite(this.bodyY) || Math.abs(this.bodyY - position.y) > BODY_JUMP_M) {
            this.bodyY = position.y;
            this.bodyV = 0;
        }
        // The walker's speed along its heading, from its moves.
        let along = 0;
        if (delta > 0 && Number.isFinite(this.lastX)) {
            const dx = position.x - this.lastX, dz = position.z - this.lastZpos;
            if (Math.hypot(dx, dz) < BODY_JUMP_M) along = (dx * sin + dz * cos) / delta;
        }
        this.lastX = position.x;
        this.lastZpos = position.z;
        // Up or down the stair along the heading: the floor ahead against the floor behind, far
        // enough apart never to be one tread; where they are level, the way it went before.
        for (const way of [STAIR_WAY_M, LADDER_WAY_M]) {
            const before = this.floorAt(position, sin, cos, 0, way, position.y, footGround);
            const after = this.floorAt(position, sin, cos, 0, -way, position.y, footGround);
            if (before === after) continue;
            this.down = before < after;
            break;
        }
        const stair = share > 0;
        const down = stair && this.down;
        if (!stair) this.measured = false;
        else if (!this.measured) this.measure(position, sin, cos, footGround);
        this.leanRad += ((stair ? (down ? LEAN_DOWN_RAD : LEAN_UP_RAD) * share : 0) - this.leanRad)
            * (1 - Math.exp(-LEAN_EASE_PER_S * delta));
        let feet = 0;
        for (let i = 0; i < legs.length; i++) {
            const hip = legs[i].thigh[0]?.position;
            const ankle = legs[i].foot[0]?.position;
            if (!hip || !ankle) continue;
            feet++;
            this.restAnkleY = Math.min(this.restAnkleY, ankle.y);
            const rz = ankle.z - hip.z;
            const clipLift = Math.max(0, ankle.y - this.restAnkleY);
            // Swinging: the clip's ankle going forward (its heel peels up through the stance before).
            const swinging = Number.isFinite(this.lastZ[i]) && rz > this.lastZ[i] + 1e-5;
            this.lastZ[i] = rz;
            this.reachZ[i] = Math.max(this.reachZ[i], rz);
            // Where the clip has the ankle, the stride shortened on a stair.
            const cx = ankle.x, cz = hip.z + rz * scale;
            const step = this.steps[i];
            if (!stair) {
                step.mode = StepMode.None;
                this.spotX[i] = cx;
                this.spotZ[i] = cz;
                this.floorY[i] = this.floorAt(position, sin, cos, cx, cz + FOOT_SOLE_M, position.y, footGround);
                this.lift[i] = clipLift;
                continue;
            }
            const wx = position.x + cx * cos + cz * sin, wz = position.z - cx * sin + cz * cos;
            if (swinging) {
                if (step.mode !== StepMode.Swing) this.liftOff(step, i, position, sin, cos, wx, wz, cx, rz, footGround);
                // How far through the swing: by the time the last one took, evenly, and by the clip's
                // own swing (eased, and sure to end it when the foot comes down), whichever is further.
                step.swingS += delta;
                const byClip = Math.min(1, Math.max(0, (rz - step.liftZ) / Math.max(this.reachZ[i] - step.liftZ, 0.05)));
                // Evenly by the time the last swing took (the clip's foot speeds up late in its swing, and
                // would bring it down with a thump), kept up with the clip's own swing, which ends it.
                const timeS = step.lastSwingS > 0 ? Math.min(1, step.swingS / step.lastSwingS) : byClip;
                const s = Math.min(1, softMax(byClip - SWING_SLACK, timeS, SWING_ROUND));
                // The footfall is planned for the stride, which settles as a stair begins: planned again
                // for it while the foot has hardly gone.
                if (step.mode !== StepMode.Swing || (s < REPLAN_S && Math.abs(stride - step.planStride) > REPLAN_STRIDE_M)) {
                    this.plan(step, i, position, sin, cos, cx, stride, footGround);
                }
                step.mode = StepMode.Swing;
                const e = carryShare(s, step.y - step.fromY);
                this.toModel(position, sin, cos, step.fromX + (step.x - step.fromX) * e, step.fromZ + (step.z - step.fromZ) * e, i);
                this.floorY[i] = step.fromY + (step.y - step.fromY) * riseShare(s, step.y - step.fromY);
                // The body goes with the foot from tread to tread as it is carried, not as it is lifted.
                this.bodyFloorY[i] = step.fromY + (step.y - step.fromY) * e;
                // The clip's own lift (its heel up at either end of the swing) gives way to the arc in the middle.
                const arcS = arcShare(s);
                this.lift[i] = clipLift * (1 - arcS) + step.arc * arcS;
                continue;
            }
            if (step.mode === StepMode.Swing) step.lastSwingS = step.swingS;
            if (step.mode === StepMode.None || Math.hypot(step.x - wx, step.z - wz) > PIN_SLIP_M) {
                // Put down where the clip has it: the first step on the stair, or slipped.
                step.x = wx;
                step.z = wz;
                step.y = this.floorAt(position, sin, cos, cx, cz + FOOT_SOLE_M, position.y, footGround);
            }
            step.mode = StepMode.Planted;
            this.toModel(position, sin, cos, step.x, step.z, i);
            this.floorY[i] = step.y;
            this.bodyFloorY[i] = step.y;
            this.lift[i] = clipLift;
        }
        // The body rides the feet's treads on a stair; elsewhere the floor under it, smoothed over a tread.
        // Off a stair (and onto one, until both feet are planned) the floor under the body, smoothed over a tread.
        let ride = 0;
        for (let k = 0; k < BODY_SAMPLES; k++) {
            ride += this.floorAt(position, sin, cos, 0, BODY_TREAD_M * ((k + 0.5) / BODY_SAMPLES - 0.5), position.y, footGround);
        }
        ride /= BODY_SAMPLES;
        const planned = stair && feet === 2 && this.steps.every(st => st.mode !== StepMode.None);
        this.stairRideW = planned ? Math.min(1, this.stairRideW + delta * STAIR_RIDE_IN_PER_S) : 0;
        if (planned) {
            // On a stair: the line through the feet's footfalls (where they stand, or will land, each
            // in the middle of a tread, so all on one line) at the body: it climbs evenly, the line
            // staying put as the feet take turns; with a little of the rise each step makes, as the
            // feet's treads have it, not a hop a riser high. Footfalls too close together for a line
            // (or the body well off it) give the stair's slope as measured, through both. Taken over
            // from the floor's smoothly as the stair begins.
            const [a, b] = this.steps;
            const aAlong = (a.x - position.x) * sin + (a.z - position.z) * cos;
            const bAlong = (b.x - position.x) * sin + (b.z - position.z) * cos;
            const span = bAlong - aAlong;
            const t = Math.abs(span) >= SLOPE_SPAN_TREADS * this.tread ? -aAlong / span : NaN;
            let slope: number;
            if (t >= -SLOPE_REACH && t <= 1 + SLOPE_REACH) {
                slope = a.y + (b.y - a.y) * t;
            } else {
                const grade = (down ? -1 : 1) * this.riser / Math.max(this.tread, TREAD_MIN_M);
                slope = (a.y - grade * aAlong + b.y - grade * bAlong) / 2;
            }
            const feetRide = (this.bodyFloorY[0] + this.bodyFloorY[1]) / 2;
            const stairRide = slope + (feetRide - slope) * FEET_RIDE + (down ? RIDE_DOWN_RISERS : RIDE_UP_RISERS) * this.riser * share;
            ride += (stairRide - ride) * smooth(this.stairRideW);
        }
        if (this.stairRideW > 0 && delta > 0) {
            // The climb's own rate (the stair's slope, as measured, at the walker's speed) and the
            // spring on what is left over.
            const climb = (down ? -1 : 1) * this.riser / Math.max(this.tread, TREAD_MIN_M) * along * share;
            // Solved over the frame, not stepped: stepped, it blows up in a long frame (below 6 fps).
            const w = BODY_SPRING_PER_S;
            const off = this.bodyY - (ride - climb * delta);
            const drift = this.bodyV - climb + w * off;
            const left = Math.exp(-w * delta);
            this.bodyY = ride + (off + drift * delta) * left;
            this.bodyV = climb + (drift - w * (off + drift * delta)) * left;
        } else {
            const y0 = this.bodyY;
            this.bodyY += (ride - this.bodyY) * (1 - Math.exp(-BODY_EASE_PER_S * delta));
            this.bodyV = delta > 0 ? (this.bodyY - y0) / delta : 0;
        }
        for (let i = 0; i < legs.length; i++) {
            const hip = legs[i].thigh[0]?.position;
            if (!hip) continue;
            const rise = this.floorY[i] - this.bodyY;
            if (!stair && Math.abs(rise) < 1e-3 && scale > 0.999) continue;
            this.bendLeg(legs[i], this.spotX[i], this.restAnkleY + rise + this.lift[i], this.spotZ[i], scale);
        }
        return this.bodyY;
    }

    /**
     * The tread under the walker and the riser at its edge, as a ship's ladder is stepped onto: they
     * are far from a stair's, and a stride planned for those would miss its treads. An ordinary
     * stair (no steeper than 45 degrees) is learnt as it is climbed.
     */
    private measure(position: THREE.Vector3, sin: number, cos: number, footGround: FootGround): void {
        this.foundTread = NaN;
        const z = this.treadMiddle(position, sin, cos, 0, 0, position.y, footGround) + FOOT_SOLE_M;
        const tread = this.foundTread;
        if (!Number.isFinite(tread)) return;
        const h = this.floorAt(position, sin, cos, 0, z, position.y, footGround);
        const rise = Math.abs(this.floorAt(position, sin, cos, 0, z + tread, h, footGround) - h);
        const back = Math.abs(this.floorAt(position, sin, cos, 0, z - tread, h, footGround) - h);
        if (Math.abs(rise - back) > RISER_MIN_M || rise < RISER_MIN_M || rise > RISER_MAX_M) return;
        this.measured = true;
        if (rise <= tread) return;
        this.tread = tread;
        this.riser = rise;
        this.strideTrim = 0;
    }

    /** Foot `i` lifts off (`wx`, `wz`: where the clip has it, world; `rz` ahead of the hip): it swings from where it stood. */
    private liftOff(step: FootStep, i: number, position: THREE.Vector3, sin: number, cos: number,
        wx: number, wz: number, cx: number, rz: number, footGround: FootGround): void {
        if (step.mode === StepMode.None) {
            step.fromX = wx;
            step.fromZ = wz;
            step.fromY = this.floorAt(position, sin, cos, cx, (wx - position.x) * sin + (wz - position.z) * cos + FOOT_SOLE_M,
                position.y, footGround);
        } else {
            step.fromX = step.x;
            step.fromZ = step.z;
            step.fromY = step.y;
        }
        step.liftZ = rz;
        step.liftX = wx;
        step.liftW = wz;
        step.swingS = 0;
    }

    /** Foot `i`'s footfall planned, for gait `stride` (m), and the arc over the nosings on the way. */
    private plan(step: FootStep, i: number, position: THREE.Vector3, sin: number, cos: number, cx: number, stride: number,
        footGround: FootGround): void {
        step.planStride = stride;
        this.foundTread = NaN;
        const liftAlong = (step.liftX - position.x) * sin + (step.liftW - position.z) * cos;
        // Where the clip will put it down: a stride on from where it lifts it (a foot standing still
        // on the ground while the body passes over it, it swings a stride a cycle); beside the
        // walker's line as the clip has it.
        const fromAlong = (step.fromX - position.x) * sin + (step.fromZ - position.z) * cos;
        const ref = Math.max(position.y, step.fromY);
        // A tread ahead is looked for about where the stair's slope (as measured) has it: from the
        // tread the foot left, going down, the one it lands on can be out of reach.
        const slope = (this.down ? -1 : 1) * this.riser / Math.max(this.tread, TREAD_MIN_M);
        const aim = (along: number) => position.y + slope * along;
        let z = this.treadMiddle(position, sin, cos, cx, liftAlong + stride, aim(liftAlong + stride), footGround);
        // ... never on the other foot's tread (nor short of it): a tread a step, in turn.
        const other = this.steps[1 - i];
        if (other.mode !== StepMode.None) {
            const otherAlong = (other.x - position.x) * sin + (other.z - position.z) * cos;
            if (z - otherAlong < this.tread / 2) {
                z = this.treadMiddle(position, sin, cos, cx, otherAlong + this.tread, aim(otherAlong + this.tread), footGround);
            }
        }
        step.x = position.x + cx * cos + z * sin;
        step.z = position.z - cx * sin + z * cos;
        step.y = this.floorAt(position, sin, cos, cx, z + FOOT_SOLE_M, aim(z), footGround);
        // The stride trimmed to bring the clip's footfalls onto the planned ones over a few steps: a
        // footfall `err` past the clip's wants the next ones err further, each step half a stride.
        if (step.mode !== StepMode.Swing) {
            const err = z - (liftAlong + stride);
            this.strideTrim = Math.min(TRIM_MAX_M, Math.max(-TRIM_MAX_M, this.strideTrim + 2 * err / TRIM_STEPS));
        }
        // The stair measured as it is climbed, once a step (a tread's depth is found to the scan's
        // step, so it is averaged: the stride it sets would otherwise wobble).
        if (step.mode !== StepMode.Swing) {
            const rise = Math.abs(step.y - step.fromY);
            if (rise > RISER_MIN_M && rise / 2 <= RISER_MAX_M) this.riser += (rise / 2 - this.riser) * MEASURE_RATE;
            if (Number.isFinite(this.foundTread)) this.tread += (this.foundTread - this.tread) * MEASURE_RATE;
        }
        // The arc: over the line from tread to tread, high enough that heel and toe clear what lies between.
        // Sampled off the ends of the swing, where the foot is still on (or already on) its tread.
        let arc = STEP_CLEAR_M;
        for (let k = 2; k < 19; k++) {
            const s = k / 20, e = carryShare(s, step.y - step.fromY);
            const at = fromAlong + (z - fromAlong) * e;
            const line = step.fromY + (step.y - step.fromY) * riseShare(s, step.y - step.fromY);
            for (const o of [SOLE_HEEL_M, FOOT_SOLE_M, SOLE_TOE_M]) {
                const h = this.floorAt(position, sin, cos, cx, at + o, ref, footGround);
                arc = Math.max(arc, (h - line) / arcShare(s) + STEP_CLEAR_M);
            }
        }
        step.arc = Math.min(STEP_ARC_MAX_M, arc);
    }

    /**
     * The middle of the tread at model-frame (`cx`, `z`) (the ankle's along the heading, m), the
     * ankle put so its sole is there; `z` itself where no tread is found (a ramp, a deck). Learns
     * the tread's depth.
     */
    private treadMiddle(position: THREE.Vector3, sin: number, cos: number, cx: number, z: number, ref: number,
        footGround: FootGround): number {
        const sole = z + FOOT_SOLE_M;
        const h0 = this.floorAt(position, sin, cos, cx, sole, ref, footGround);
        // Its edges looked for from the tread itself: from `ref`, a riser or two off, the next
        // riser on can be out of reach and read as one more edge.
        let back = NaN, front = NaN;
        for (let d = SCAN_STEP_M; d <= TREAD_MAX_M; d += SCAN_STEP_M) {
            if (Number.isNaN(back) && Math.abs(this.floorAt(position, sin, cos, cx, sole - d, h0, footGround) - h0) > RISER_MIN_M) {
                back = -(d - SCAN_STEP_M / 2);
            }
            if (Number.isNaN(front) && Math.abs(this.floorAt(position, sin, cos, cx, sole + d, h0, footGround) - h0) > RISER_MIN_M) {
                front = d - SCAN_STEP_M / 2;
            }
            if (!Number.isNaN(back) && !Number.isNaN(front)) break;
        }
        const depth = front - back;
        if (!(depth >= TREAD_MIN_M && depth <= TREAD_MAX_M)) return z;
        this.foundTread = depth;
        return z + (back + front) / 2;
    }

    /** World (x, z) to this frame's model-frame target of foot `i`. */
    private toModel(position: THREE.Vector3, sin: number, cos: number, x: number, z: number, i: number): void {
        const dx = x - position.x, dz = z - position.z;
        this.spotX[i] = dx * cos - dz * sin;
        this.spotZ[i] = dx * sin + dz * cos;
    }

    /**
     * The floor at model-frame (`mx`, `mz`) from the walker, looked for from over `ref` (m); `ref`
     * itself where there is none within reach of it.
     */
    private floorAt(position: THREE.Vector3, sin: number, cos: number, mx: number, mz: number, ref: number,
        footGround: FootGround): number {
        const h = footGround(position.x + mx * cos + mz * sin, position.z - mx * sin + mz * cos, ref + FOOT_SEARCH_ABOVE_M);
        return Number.isFinite(h) && Math.abs(h - ref) <= FOOT_REACH_M ? h : ref;
    }

    /**
     * Bend one leg so its ankle reaches model-frame (`x`, `y`, `z`); `scale`: the stride's share
     * of the flat walk's, by which the foot's toe-off roll is eased flat to land on a tread.
     */
    private bendLeg(leg: LegParts, x: number, y: number, z: number, scale: number): void {
        const thigh = leg.thigh[0], shin = leg.shin[0], foot = leg.foot[0];
        if (!thigh || !shin || !foot) return;
        _hip.copy(thigh.position);
        _knee.copy(shin.position);
        _ankle.copy(foot.position);
        _target.set(x, y, z);
        if (!solveLeg(_hip, _knee, _ankle, _target, _newKnee, _newAnkle)) return;
        // The thigh turns about the hip onto the new knee; the shin is moved to the knee and turned onto the ankle.
        _q.setFromUnitVectors(_a.subVectors(_knee, _hip).normalize(), _b.subVectors(_newKnee, _hip).normalize());
        for (const o of leg.thigh) o.quaternion.premultiply(_q);
        _q.setFromUnitVectors(_a.subVectors(_ankle, _knee).normalize(), _b.subVectors(_newAnkle, _newKnee).normalize());
        for (const o of leg.shin) {
            o.position.copy(_newKnee);
            o.quaternion.premultiply(_q);
        }
        // The foot: at the ankle, its toe-off roll eased flat as the stride shortens, so it lands on
        // the tread; short of its floor, on its toes, the heel lifted.
        const short = Math.max(0, _newAnkle.y - _target.y);
        _roll.setFromAxisAngle(_xAxis, Math.min(MAX_ROLL_RAD, Math.asin(Math.min(1, short / FOOT_ROLL_M))));
        for (const o of leg.foot) {
            o.position.copy(_newAnkle);
            o.quaternion.slerp(_flat, 1 - scale);
            if (short > 1e-3) o.quaternion.premultiply(_roll);
        }
    }
}

/**
 * A PilotFootPlacer for a figure drawn `size` times as built (a shorter or
 * taller pilot): its legs are the model's, so the feet are placed in a world
 * shrunk by `size` about the walker, where they are as long as built, and the
 * body's height is brought back to the real one. Going along, the walker
 * moves through that world by its moves shrunk, so a planted foot stays put
 * in the real one.
 */
export class SizedFootPlacer {
    private readonly feet = new PilotFootPlacer();
    /** Where the walker is in the shrunk world, and where it was in the real one last frame. */
    private readonly sized = new THREE.Vector3(NaN, NaN, NaN);
    private readonly from = new THREE.Vector3();
    private size = 1;

    /** As PilotFootPlacer.place, for a figure `size` times as built: the body's height (world y). */
    place(delta: number, legs: LegParts[], position: THREE.Vector3, heading: number, stair: number,
        footGround: FootGround, stride: number, size = 1): number {
        const sized = this.sized;
        // Started (and after a jump, or a new size) where the walker is.
        if (!Number.isFinite(sized.x) || size !== this.size || this.from.distanceTo(position) > BODY_JUMP_M) {
            sized.copy(position);
        } else {
            sized.addScaledVector(_sizedMove.subVectors(position, this.from), 1 / size);
        }
        this.size = size;
        this.from.copy(position);
        if (size === 1) return this.feet.place(delta, legs, position, heading, stair, footGround, stride);
        const at = position;
        const ground: FootGround = (x, z, fromY) => sized.y
            + (footGround(at.x + (x - sized.x) * size, at.z + (z - sized.z) * size, at.y + (fromY - sized.y) * size) - at.y) / size;
        const y = this.feet.place(delta, legs, sized, heading, stair, ground, stride);
        return at.y + (y - sized.y) * size;
    }

    /** The stride on the stair, at the figure's own size (m). */
    get stairStride(): number {
        return this.feet.stairStride;
    }

    get lean(): number {
        return this.feet.lean;
    }

    planted(i: number): boolean {
        return this.feet.planted(i);
    }
}

const _sizedMove = new THREE.Vector3();
