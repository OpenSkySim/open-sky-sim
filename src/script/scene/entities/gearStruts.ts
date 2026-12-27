import * as THREE from 'three';
import type { LODHelper } from '../../render/helpers';
import { clamp } from '../../utils/math';
import type { GearStrutConfig } from './aircraftDef';
import type { SurfaceInputs } from './surfaceInputs';

interface StrutPart {
    mesh: THREE.Object3D;
    strut: GearStrutConfig;
    travel: THREE.Vector3;
    pin: THREE.Vector3;
    axis: THREE.Vector3;
    angles: readonly number[];
    /** Pose with the gear down and the strut unloaded, while the part is moved off it. */
    basePosition: THREE.Vector3;
    baseQuaternion: THREE.Quaternion;
}

/** The value at `t` (0..1) of a curve sampled at even steps; 0 without samples. */
export function sampled(curve: readonly number[], t: number): number {
    if (curve.length < 2) return 0;
    const x = clamp(t, 0, 1) * (curve.length - 1);
    const i = Math.min(Math.floor(x), curve.length - 2);
    return curve[i] + (curve[i + 1] - curve[i]) * (x - i);
}

/**
 * Presses an aircraft's landing-gear struts together under load: the piston,
 * wheel and scissor links move away from the gear clip's last (gear down)
 * pose by how far the flight model says that leg is compressed. Visual only.
 */
export class GearStruts {
    private readonly parts: StrutPart[] = [];
    private displaced = false;
    private readonly q = new THREE.Quaternion();

    constructor(private readonly gear: LODHelper, struts: readonly GearStrutConfig[]) {
        for (const strut of struts) {
            for (const part of strut.parts) {
                for (const mesh of gear.nodeMeshes(part.node)) {
                    this.parts.push({
                        mesh, strut,
                        travel: new THREE.Vector3().fromArray(part.travel),
                        pin: new THREE.Vector3().fromArray(part.pin ?? [0, 0, 0]),
                        axis: new THREE.Vector3().fromArray(part.axis ?? [1, 0, 0]),
                        angles: part.angles ?? [],
                        basePosition: new THREE.Vector3(),
                        baseQuaternion: new THREE.Quaternion(),
                    });
                }
            }
        }
        // The clip writes only what changes, so it must find the meshes where it left them.
        gear.beforePlayback = () => this.release();
    }

    /** Pose the struts for this frame; they are only loaded with the gear locked down. */
    apply(inp: SurfaceInputs): void {
        const loaded = this.gear.isAtClipEnd && (inp.strutNose > 0 || inp.strutLeft > 0 || inp.strutRight > 0);
        if (!loaded) {
            this.release();
            return;
        }
        for (const p of this.parts) {
            if (!this.displaced) {
                p.basePosition.copy(p.mesh.position);
                p.baseQuaternion.copy(p.mesh.quaternion);
            }
            const leg = p.strut.leg;
            const pressed = leg === 'nose' ? inp.strutNose : leg === 'left' ? inp.strutLeft : inp.strutRight;
            const t = clamp(pressed / p.strut.stroke, 0, 1);
            this.q.setFromAxisAngle(p.axis, sampled(p.angles, t));
            p.mesh.position.copy(p.basePosition).sub(p.pin).applyQuaternion(this.q).add(p.pin).addScaledVector(p.travel, t);
            p.mesh.quaternion.copy(this.q).multiply(p.baseQuaternion);
        }
        this.displaced = true;
    }

    private release(): void {
        if (!this.displaced) return;
        for (const p of this.parts) {
            p.mesh.position.copy(p.basePosition);
            p.mesh.quaternion.copy(p.baseQuaternion);
        }
        this.displaced = false;
    }
}
