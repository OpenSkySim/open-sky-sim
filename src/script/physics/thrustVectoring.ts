import { clamp } from '../utils/math';
import { curvedValue, newSurfaceInputs, surfaceValue } from '../scene/entities/surfaceInputs';
import type { ControlAxis } from '../scene/entities/aircraftDef';

/** A nozzle that turns the thrust: the same hinge and control binding as the drawn surface. */
export interface ThrustNozzle {
    /** Joint in the body frame (x left, y up, z forward). */
    pivot: readonly [number, number, number];
    /** Unit hinge axis, body frame. */
    axis: readonly [number, number, number];
    control: ControlAxis;
    sign: number;
    rangeRad: number;
    curve?: readonly number[];
}

const inputs = newSurfaceInputs();

/** With the limiter on, the nozzles push the nose up fully to this angle of attack, */
const AOA_FULL_RAD = 18 * Math.PI / 180;
/** and not at all from this one: further on the airframe could not bring the nose down again. */
const AOA_NONE_RAD = 26 * Math.PI / 180;

/** The pitch the nozzles act on: the FCS command, its nose-up part held back near the AoA limit. */
export function vectorPitch(pitch: number, aoaRad: number, limiters: boolean): number {
    if (!limiters || pitch <= 0) return pitch;
    return pitch * clamp((AOA_NONE_RAD - aoaRad) / (AOA_NONE_RAD - AOA_FULL_RAD), 0, 1);
}

/**
 * What the turned nozzles add to thrust that would otherwise run straight along +Z through the
 * CG: each takes an equal share of `thrustN` and is turned as far as it is drawn for `pitch`
 * and `roll` (the FCS-commanded surface values). Writes the change in body force (N) and the
 * moment about the CG (N m) it causes, both zero with the nozzles straight.
 */
export function vectoredThrust(
    nozzles: readonly ThrustNozzle[], pitch: number, roll: number, thrustN: number,
    force: Float64Array, moment: Float64Array,
): void {
    force.fill(0);
    moment.fill(0);
    inputs.pitch = pitch;
    inputs.roll = roll;
    const share = thrustN / nozzles.length;
    for (const n of nozzles) {
        const angle = curvedValue(surfaceValue(inputs, n.control, n.sign), n.curve) * n.rangeRad;
        const s = Math.sin(angle), c = 1 - Math.cos(angle);
        const [kx, ky, kz] = n.axis;
        // (0, 0, 1) turned about the hinge by `angle`, less (0, 0, 1).
        const fx = share * (ky * s + kx * kz * c);
        const fy = share * (-kx * s + ky * kz * c);
        const fz = share * (kz * kz - 1) * c;
        const [px, py, pz] = n.pivot;
        force[0] += fx;
        force[1] += fy;
        force[2] += fz;
        moment[0] += py * fz - pz * fy;
        moment[1] += pz * fx - px * fz;
        moment[2] += px * fy - py * fx;
    }
}
