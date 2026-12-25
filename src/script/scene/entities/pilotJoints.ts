/**
 * The pilot walker's joints kept to what a body can do. The clips pose the
 * parts, the stair solve (pilotStairs.ts) bends the legs; after both, each
 * limb is held to its joint's range: the hip and shoulder swing within a
 * cone, the knee and elbow hinge one way only and not past a fold.
 *
 * Model frame, as the parts are posed (pilotStairs.ts): +Z forward, +Y up,
 * the figure's left at +X. The body above the hips is not turned by anything
 * here, so the model frame is the pelvis's.
 */
import * as THREE from 'three';

/** One ball joint and the hinge below it: their ranges (rad). */
export interface LimbLimits {
    /** Swing forward (+) and back (-) from hanging straight down. */
    flexMin: number;
    flexMax: number;
    /** Swing out to the limb's own side (+) and in across the body (-). */
    outMin: number;
    outMax: number;
    /** The hinge's fold, straight = 0, at most this. */
    bendMax: number;
    /**
     * The way the hinge folds, about the figure's +X as the upper part
     * swings it: +1 the lower part goes back (a knee), -1 forward (an elbow).
     */
    bendSign: 1 | -1;
}

/** Hip and knee: the thigh forward to past the waist, a little back and out; the knee folds back only. */
export const LEG_LIMITS: LimbLimits = {
    flexMin: -0.5, flexMax: 1.75,
    outMin: -0.2, outMax: 0.35,
    bendMax: 2.4, bendSign: 1,
};
/** Shoulder and elbow: the arm forward and up, back, out to the side; the elbow folds forward only. */
export const ARM_LIMITS: LimbLimits = {
    flexMin: -0.9, flexMax: 2.6,
    outMin: -0.35, outMax: 1.6,
    bendMax: 2.5, bendSign: -1,
};

const DOWN = new THREE.Vector3(0, -1, 0);
const X = new THREE.Vector3(1, 0, 0);
const _swing = new THREE.Quaternion();
const _hinge = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _w = new THREE.Vector3();

/**
 * Keep a limb in range: `upper` (unit, root to middle joint) and `lower`
 * (unit, middle joint to end) are changed in place to the nearest pose in
 * `limits`. `side` is +1 for a limb on the figure's left (+X), -1 on its
 * right. Returns whether anything changed.
 */
export function limitLimb(upper: THREE.Vector3, lower: THREE.Vector3, side: 1 | -1, limits: LimbLimits): boolean {
    let changed = false;
    // The ball joint: forward/back and out/in, from hanging down.
    const out = Math.asin(Math.max(-1, Math.min(1, side * upper.x)));
    const flex = Math.atan2(upper.z, -upper.y);
    const outC = Math.max(limits.outMin, Math.min(limits.outMax, out));
    const flexC = Math.max(limits.flexMin, Math.min(limits.flexMax, flex));
    if (outC !== out || flexC !== flex) {
        // Keep the lower part's fold: turn it with the upper part.
        _swing.setFromUnitVectors(upper, _w.set(
            side * Math.sin(outC), -Math.cos(outC) * Math.cos(flexC), Math.cos(outC) * Math.sin(flexC)).normalize());
        upper.applyQuaternion(_swing);
        lower.applyQuaternion(_swing).normalize();
        changed = true;
    }
    // The hinge: its axis is the figure's +X, swung with the upper part from hanging down.
    _hinge.copy(X).applyQuaternion(_swing.setFromUnitVectors(DOWN, upper));
    const cos = Math.max(-1, Math.min(1, upper.dot(lower)));
    const bend = Math.acos(cos);
    const way = _cross.crossVectors(upper, lower).dot(_hinge) * limits.bendSign;
    if (bend > 1e-4 && way < 0) {
        // Folding the wrong way: straight instead.
        lower.copy(upper);
        return true;
    }
    if (bend > limits.bendMax) {
        // Folded too far: back to the most it folds, in the same plane.
        _w.copy(lower).addScaledVector(upper, -cos).normalize();
        lower.copy(upper).multiplyScalar(Math.cos(limits.bendMax)).addScaledVector(_w, Math.sin(limits.bendMax)).normalize();
        return true;
    }
    return changed;
}

/**
 * The clips' own pose of a set of parts, kept each frame. An animation mixer
 * writes a part only when its clip value changes, so a part bent last frame
 * and not written since still holds that bend: bending it again would add up
 * frame by frame. begin() puts back the clips' pose wherever the mixer left
 * what end() saw; end() notes what the frame left.
 */
export class ClipPoseKeeper {
    private readonly clipPos: THREE.Vector3[];
    private readonly clipQuat: THREE.Quaternion[];
    private readonly outPos: THREE.Vector3[];
    private readonly outQuat: THREE.Quaternion[];
    private noted = false;

    constructor(private readonly parts: readonly THREE.Object3D[]) {
        this.clipPos = parts.map(p => p.position.clone());
        this.clipQuat = parts.map(p => p.quaternion.clone());
        this.outPos = parts.map(p => p.position.clone());
        this.outQuat = parts.map(p => p.quaternion.clone());
    }

    /** After the clips are posed: each part at the clips' pose, bent by nothing. */
    begin(): void {
        for (let i = 0; i < this.parts.length; i++) {
            const p = this.parts[i];
            if (this.noted && p.position.equals(this.outPos[i])) p.position.copy(this.clipPos[i]);
            else this.clipPos[i].copy(p.position);
            if (this.noted && p.quaternion.equals(this.outQuat[i])) p.quaternion.copy(this.clipQuat[i]);
            else this.clipQuat[i].copy(p.quaternion);
        }
    }

    /** After the parts are bent: what this frame left them at. */
    end(): void {
        for (let i = 0; i < this.parts.length; i++) {
            this.outPos[i].copy(this.parts[i].position);
            this.outQuat[i].copy(this.parts[i].quaternion);
        }
        this.noted = true;
    }
}

/** One limb's parts: every mesh its upper and lower bones move, and what its end moves (a leg's feet). */
export interface LimbParts {
    upper: THREE.Object3D[];
    lower: THREE.Object3D[];
    /** The parts at the limb's end, moved with it (the foot); none for an arm, whose hand is its forearm's. */
    end: THREE.Object3D[];
    /** The lower part's own axis, joint to end, in its local frame (an arm's, with no end part to aim at). */
    lowerAxis: THREE.Vector3;
    side: 1 | -1;
    limits: LimbLimits;
}

const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _u0 = new THREE.Vector3();
const _v0 = new THREE.Vector3();
const _q = new THREE.Quaternion();

/** Hold one posed limb to its limits, turning and moving its parts to match. */
export function limitLimbParts(limb: LimbParts): void {
    const upper = limb.upper[0], lower = limb.lower[0], end = limb.end[0];
    if (!upper || !lower) return;
    const l1 = lower.position.distanceTo(upper.position);
    if (l1 < 1e-6) return;
    _u0.subVectors(lower.position, upper.position).multiplyScalar(1 / l1);
    let l2 = 0;
    if (end) {
        l2 = end.position.distanceTo(lower.position);
        if (l2 < 1e-6) return;
        _v0.subVectors(end.position, lower.position).multiplyScalar(1 / l2);
    } else {
        _v0.copy(limb.lowerAxis).applyQuaternion(lower.quaternion).normalize();
    }
    _u.copy(_u0);
    _v.copy(_v0);
    if (!limitLimb(_u, _v, limb.side, limb.limits)) return;
    turnLimb(limb, l1, l2);
}

/** Pose an arm: `share` (0..1) of the way from where it is to its parts pointing along `upperTo` and `lowerTo` (unit), within its limits. */
export function poseArm(limb: LimbParts, upperTo: THREE.Vector3, lowerTo: THREE.Vector3, share: number): void {
    const upper = limb.upper[0], lower = limb.lower[0];
    if (!upper || !lower || share <= 0) return;
    const l1 = lower.position.distanceTo(upper.position);
    if (l1 < 1e-6) return;
    _u0.subVectors(lower.position, upper.position).multiplyScalar(1 / l1);
    _v0.copy(limb.lowerAxis).applyQuaternion(lower.quaternion).normalize();
    _u.copy(_u0).lerp(upperTo, share).normalize();
    _v.copy(_v0).lerp(lowerTo, share).normalize();
    limitLimb(_u, _v, limb.side, limb.limits);
    turnLimb(limb, l1, 0);
}

/** Turns the limb's parts from _u0, _v0 (as they are) to _u, _v; `l1` and `l2` are its parts' lengths. */
function turnLimb(limb: LimbParts, l1: number, l2: number): void {
    const upper = limb.upper[0], end = limb.end[0];
    // The upper part turns about its joint; the lower is moved to the new middle joint and turned; the end follows.
    _q.setFromUnitVectors(_u0, _u);
    for (const o of limb.upper) o.quaternion.premultiply(_q);
    const mid = _u0.copy(upper.position).addScaledVector(_u, l1);
    _q.setFromUnitVectors(_v0.copy(_v0), _v);
    for (const o of limb.lower) {
        o.position.copy(mid);
        o.quaternion.premultiply(_q);
    }
    if (end) {
        const tip = mid.addScaledVector(_v, l2);
        for (const o of limb.end) o.position.copy(tip);
    }
}
