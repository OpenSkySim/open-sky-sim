/**
 * The walking pilot's suit: one mesh (Body in assets/pilot_walk.glb) bent to
 * the figure's pose on the CPU every frame, so it has no joints to show.
 *
 * The figure's parts (pilotWalk.ts) are its bones: the clips pose them as
 * rigid meshes, and head, gloves and boots are drawn from them; the other
 * bones carry only a hidden marker. Body is stored as the seated pilot, the
 * pose the Sit clip gives the parts, and each of its vertices follows up to
 * three bones by weight (vertex attributes _SKIN_BONES and _SKIN_WEIGHTS,
 * built by blender/pilot/build_walker.py): a vertex near a joint follows both
 * bones, so the suit bends there. It stays flat-shaded like every model:
 * each face's normal is recomputed after each pose.
 */
import * as THREE from 'three';

/** The suit's mesh. */
export const PILOT_BODY_NODE = 'Body';

/**
 * The bones, in the order Body's _SKIN_BONES index them: keep in step with
 * BONES in blender/pilot/build_walker.py. Each is a part of the figure.
 */
export const PILOT_BONES = [
    'Pelvis', 'Torso', 'Head', 'UpperArmL', 'ForearmL', 'UpperArmR', 'ForearmR',
    'ThighL', 'ShinL', 'FootL', 'ThighR', 'ShinR', 'FootR',
] as const;

/** Vertex attributes as three.js loads them (glTF custom attributes, lower-cased). */
const BONES_ATTRIBUTE = '_skin_bones';
const WEIGHTS_ATTRIBUTE = '_skin_weights';
const INFLUENCES = 3;

/**
 * Node `node`'s matrix at the first key of `clip` (from its position and
 * quaternion tracks), into `out`; undefined if the clip does not move it.
 */
export function clipNodeMatrix(clip: THREE.AnimationClip, node: string, out = new THREE.Matrix4()): THREE.Matrix4 | undefined {
    const position = clip.tracks.find(t => t.name === `${node}.position`);
    const quaternion = clip.tracks.find(t => t.name === `${node}.quaternion`);
    if (!position || !quaternion) return undefined;
    const p = position.values;
    const q = quaternion.values;
    return out.compose(
        new THREE.Vector3(p[0], p[1], p[2]),
        new THREE.Quaternion(q[0], q[1], q[2], q[3]),
        new THREE.Vector3(1, 1, 1));
}

/**
 * The body's geometry ready to skin: its own copy (cached models share
 * theirs), one vertex per face corner as the model loader leaves it, so the
 * recomputed normals stay flat.
 */
export function skinnableBodyGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
    const geometry = source.index ? source.toNonIndexed() : source.clone();
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
}

export class PilotBodySkin {
    /** The seated (bind) positions. */
    private readonly rest: Float32Array;
    private readonly bones: Uint8Array;
    private readonly weights: Float32Array;
    private readonly bindInverse: THREE.Matrix4[];
    /** Per bone, its pose times its inverse bind pose: 12 numbers (the matrix's top three rows), column-major as Matrix4. */
    private readonly skin: Float32Array;
    private readonly matrix = new THREE.Matrix4();

    /**
     * `geometry` from skinnableBodyGeometry; `bind` the bones' matrices (in
     * PILOT_BONES order) in the pose the body is stored in: the Sit clip's.
     */
    constructor(readonly geometry: THREE.BufferGeometry, bind: readonly THREE.Matrix4[]) {
        const position = geometry.getAttribute('position');
        const bones = geometry.getAttribute(BONES_ATTRIBUTE);
        const weights = geometry.getAttribute(WEIGHTS_ATTRIBUTE);
        if (!bones || !weights || bones.itemSize !== INFLUENCES || weights.itemSize !== INFLUENCES) {
            throw new Error(`pilot body: no ${BONES_ATTRIBUTE} / ${WEIGHTS_ATTRIBUTE} (vec${INFLUENCES})`);
        }
        if (bind.length !== PILOT_BONES.length) {
            throw new Error(`pilot body: ${bind.length} bind matrices for ${PILOT_BONES.length} bones`);
        }
        const n = position.count;
        this.rest = new Float32Array(n * 3);
        this.bones = new Uint8Array(n * INFLUENCES);
        this.weights = new Float32Array(n * INFLUENCES);
        for (let i = 0; i < n; i++) {
            this.rest[i * 3] = position.getX(i);
            this.rest[i * 3 + 1] = position.getY(i);
            this.rest[i * 3 + 2] = position.getZ(i);
            for (let k = 0; k < INFLUENCES; k++) {
                const b = Math.round(bones.getComponent(i, k));
                if (b < 0 || b >= PILOT_BONES.length) throw new Error(`pilot body: bone ${b} at vertex ${i}`);
                this.bones[i * INFLUENCES + k] = b;
                this.weights[i * INFLUENCES + k] = weights.getComponent(i, k);
            }
        }
        this.bindInverse = bind.map(m => m.clone().invert());
        this.skin = new Float32Array(PILOT_BONES.length * 12);
    }

    /** Bend the body to the bones' matrices (`poses`, PILOT_BONES order, the model's frame). */
    update(poses: readonly THREE.Matrix4[]): void {
        const s = this.skin;
        for (let b = 0; b < PILOT_BONES.length; b++) {
            const e = this.matrix.multiplyMatrices(poses[b], this.bindInverse[b]).elements;
            // Columns 0..3, rows 0..2.
            for (let c = 0; c < 4; c++) {
                s[b * 12 + c * 3] = e[c * 4];
                s[b * 12 + c * 3 + 1] = e[c * 4 + 1];
                s[b * 12 + c * 3 + 2] = e[c * 4 + 2];
            }
        }
        const position = this.geometry.getAttribute('position') as THREE.BufferAttribute;
        const out = position.array as Float32Array;
        const rest = this.rest;
        for (let i = 0; i < position.count; i++) {
            const x = rest[i * 3];
            const y = rest[i * 3 + 1];
            const z = rest[i * 3 + 2];
            let px = 0;
            let py = 0;
            let pz = 0;
            for (let k = 0; k < INFLUENCES; k++) {
                const w = this.weights[i * INFLUENCES + k];
                if (w === 0) continue;
                const o = this.bones[i * INFLUENCES + k] * 12;
                px += w * (s[o] * x + s[o + 3] * y + s[o + 6] * z + s[o + 9]);
                py += w * (s[o + 1] * x + s[o + 4] * y + s[o + 7] * z + s[o + 10]);
                pz += w * (s[o + 2] * x + s[o + 5] * y + s[o + 8] * z + s[o + 11]);
            }
            out[i * 3] = px;
            out[i * 3 + 1] = py;
            out[i * 3 + 2] = pz;
        }
        position.needsUpdate = true;
        this.geometry.computeVertexNormals();
        this.geometry.computeBoundingSphere();
    }
}
