/**
 * A reclined ejection seat (AircraftDef.pilotRecline). The whole cockpit pilot,
 * seat and all, leans back about its origin, the eye point, so the head stays
 * where the canopy was fitted to it. The legs are turned back about the hips
 * and the arms about the shoulders, so they still point as in the Sit clip and
 * reach the pedals and the stick.
 */
import * as THREE from 'three';

/** Each limb part and the joint (the part whose origin it is) it keeps its direction about. */
export const RECLINE_LIMBS: Readonly<Record<string, string>> = {
    ThighL: 'ThighL', ShinL: 'ThighL', FootL: 'ThighL',
    ThighR: 'ThighR', ShinR: 'ThighR', FootR: 'ThighR',
    UpperArmL: 'UpperArmL', ForearmL: 'UpperArmL',
    UpperArmR: 'UpperArmR', ForearmR: 'UpperArmR',
};

const X = new THREE.Vector3(1, 0, 0);

/** The turn that leans the whole pilot back by `radians` (model frame: +y up, +z forward). */
export function reclineQuaternion(radians: number, out = new THREE.Quaternion()): THREE.Quaternion {
    return out.setFromAxisAngle(X, -radians);
}

/** A limb part's pose turned forward again by `radians` about its joint. */
export function counterLean(
    position: THREE.Vector3, quaternion: THREE.Quaternion, joint: THREE.Vector3, radians: number,
): void {
    const turn = new THREE.Quaternion().setFromAxisAngle(X, radians);
    position.sub(joint).applyQuaternion(turn).add(joint);
    quaternion.premultiply(turn);
}
