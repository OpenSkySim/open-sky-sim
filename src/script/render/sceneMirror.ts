/**
 * A flat mirror in the scene: the view it shows, as a second camera behind it.
 *
 * Whoever has a mirror in view while a pass's lists are built aims this one
 * (aim) and offers it (offerMirror); the renderer then draws those lists once
 * more through its camera into a target of its own, before the pass, and the
 * mirror's own mesh, in the pass, shows that picture (Renderer.drawMirror).
 * One mirror a pass.
 */
import * as THREE from 'three';

/** How far into the mirrored view things are drawn (m). */
const MIRROR_FAR_M = 60;

export class SceneMirror {
    /** Where the mirrored view is seen from: the eye's own mirror image, looking back out through the glass. */
    readonly camera = new THREE.PerspectiveCamera();
    /** From the mirror's own space to where in the picture it shows: a texture coordinate, homogeneous. */
    readonly toPicture = new THREE.Matrix4();
    /** The picture, once drawn. */
    readonly picture = { value: null as THREE.Texture | null };

    /** `hidden` is what must not be drawn in the mirrored view: the mirror's own mesh. */
    constructor(readonly hidden: THREE.Object3D) { }

    /**
     * As seen by `eye`: the mirror is the plane through `point` facing
     * `normal` (scene frame, unit), its own space `space`.
     */
    aim(eye: THREE.PerspectiveCamera, point: THREE.Vector3, normal: THREE.Vector3, space: THREE.Matrix4): void {
        const cam = this.camera;
        eye.updateMatrixWorld();
        const mirrored = (v: THREE.Vector3) => v.addScaledVector(normal, -2 * v.dot(normal));
        const up = mirrored(this._up.setFromMatrixColumn(eye.matrixWorld, 1).normalize());
        const back = mirrored(this._back.setFromMatrixColumn(eye.matrixWorld, 2).normalize());
        const right = this._right.crossVectors(up, back);
        cam.quaternion.setFromRotationMatrix(this._turn.makeBasis(right, up, back));
        mirrored(cam.position.setFromMatrixPosition(eye.matrixWorld).sub(point)).add(point);
        cam.fov = eye.fov;
        cam.aspect = eye.aspect;
        cam.zoom = eye.zoom;
        cam.near = eye.near;
        cam.far = MIRROR_FAR_M;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld(true);
        this.toPicture.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
            .multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse).multiply(space);
        this.clipAtGlass(point, normal);
    }

    /** The near plane laid in the mirror itself, so that nothing behind it is drawn (Lengyel's oblique near plane). */
    private clipAtGlass(point: THREE.Vector3, normal: THREE.Vector3): void {
        const cam = this.camera, p = cam.projectionMatrix.elements;
        const inverse = this._inverse.copy(cam.quaternion).invert();
        const n = this._up.copy(normal).applyQuaternion(inverse);
        const at = this._back.copy(point).sub(cam.position).applyQuaternion(inverse);
        const w = -n.dot(at);
        const scale = 2 / (n.x * (Math.sign(n.x) + p[8]) / p[0] + n.y * (Math.sign(n.y) + p[9]) / p[5] - n.z + w * (1 + p[10]) / p[14]);
        p[2] = n.x * scale;
        p[6] = n.y * scale;
        p[10] = n.z * scale + 1;
        p[14] = w * scale;
        cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }

    private readonly _up = new THREE.Vector3();
    private readonly _back = new THREE.Vector3();
    private readonly _right = new THREE.Vector3();
    private readonly _turn = new THREE.Matrix4();
    private readonly _inverse = new THREE.Quaternion();
}

let offered: SceneMirror | undefined;

/** This mirror is in the view whose lists are being built. */
export function offerMirror(mirror: SceneMirror): void {
    offered = mirror;
}

/** The mirror offered since the last call, if any. */
export function takeMirror(): SceneMirror | undefined {
    const mirror = offered;
    offered = undefined;
    return mirror;
}
