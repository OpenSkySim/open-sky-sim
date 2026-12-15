/**
 * The walking pilot's suit: one mesh (Body in assets/pilot_walk.glb) bent to
 * the figure's pose on the CPU every frame, so it has no joints to show.
 *
 * The figure's parts (pilotWalk.ts) are its bones: the clips pose them as
 * rigid meshes, and head, gloves and boots are drawn from them; the other
 * bones carry only a hidden marker. Body is stored standing, in the pose the
 * Rest clip gives the parts, and each of its vertices follows up to
 * three bones by weight (vertex attributes _SKIN_BONES and _SKIN_WEIGHTS,
 * built by blender/pilot/build_walker.py): a vertex near a joint follows both
 * bones, so the suit bends there. It stays flat-shaded like every model:
 * each face's normal is recomputed after each pose.
 *
 * The bones' moves are blended as dual quaternions, not as matrices: a
 * vertex between two bones turns part way round their joint instead of
 * being averaged between where each would carry it. Averaged, a bent knee
 * or elbow (or a twisted forearm) pulls its ring of the suit in towards the
 * bone, down to a fifth of its width at a deep bend; turned, every arm and
 * leg keeps its thickness through every pose.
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

/** The bone each bone runs towards in the bind pose (its line, for setBuild); the trunk's runs up. */
const BONE_RUNS_TO: Partial<Record<typeof PILOT_BONES[number], typeof PILOT_BONES[number]>> = {
    UpperArmL: 'ForearmL', ForearmL: 'UpperArmL', UpperArmR: 'ForearmR', ForearmR: 'UpperArmR',
    ThighL: 'ShinL', ShinL: 'FootL', ThighR: 'ShinR', ShinR: 'FootR',
};
/**
 * How much of a pilot's build each bone's part of the suit takes: the trunk
 * all of it, the thighs and upper arms some, the shins and cuffs a little
 * (the thighs less than the trunk: they already meet at the crotch).
 */
const BUILD_SHARE: Partial<Record<typeof PILOT_BONES[number], number>> = {
    Pelvis: 1, Torso: 1,
    UpperArmL: 0.6, UpperArmR: 0.6, ForearmL: 0.35, ForearmR: 0.35,
    ThighL: 0.6, ThighR: 0.6, ShinL: 0.3, ShinR: 0.3,
};
/** The trunk's front fills out this much more than its back and sides: the belly. */
const BELLY_BONES = new Set<string>(['Pelvis', 'Torso']);
const BELLY_EXTRA = 0.6;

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
    /** The seated (bind) positions, as the suit is built (setBuild fills it out or in from these). */
    private readonly built: Float32Array;
    /** The bind positions skinned: the built ones, filled out or in to the wearer's build. */
    private readonly rest: Float32Array;
    /** Each bone's place and the way it runs (unit), in the bind pose. */
    private readonly bindAt: THREE.Vector3[];
    private readonly bindAxis: THREE.Vector3[];
    private readonly bones: Uint8Array;
    private readonly weights: Float32Array;
    private readonly bindInverse: THREE.Matrix4[];
    /**
     * Per bone, its pose times its inverse bind pose (a turn and a move) as a
     * unit dual quaternion: 8 numbers, the turn's x, y, z, w then the dual
     * part's x, y, z, w.
     */
    private readonly skin: Float32Array;
    private readonly matrix = new THREE.Matrix4();
    private readonly turn = new THREE.Quaternion();
    private readonly move = new THREE.Vector3();
    private readonly scale = new THREE.Vector3();

    /**
     * `geometry` from skinnableBodyGeometry; `bind` the bones' matrices (in
     * PILOT_BONES order) in the pose the body is stored in: the Rest clip's.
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
        this.built = this.rest.slice();
        this.bindInverse = bind.map(m => m.clone().invert());
        this.bindAt = bind.map(m => new THREE.Vector3().setFromMatrixPosition(m));
        this.bindAxis = PILOT_BONES.map((name, b) => {
            const child = BONE_RUNS_TO[name];
            const to = child ? this.bindAt[PILOT_BONES.indexOf(child)] : undefined;
            return to ? to.clone().sub(this.bindAt[b]).normalize() : new THREE.Vector3(0, 1, 0);
        });
        this.skin = new Float32Array(PILOT_BONES.length * 8);
    }

    /**
     * The wearer's build: 1 as the suit is made, more for a heavier pilot,
     * less for a slimmer one. Each part of the suit is filled out (or taken
     * in) about the bone it moves with, the trunk most and the shins least,
     * and the belly a little more to the front. Takes effect at the next update.
     */
    setBuild(girth: number): void {
        const built = this.built, rest = this.rest;
        for (let i = 0; i < rest.length / 3; i++) {
            const x = built[i * 3], y = built[i * 3 + 1], z = built[i * 3 + 2];
            let ox = 0, oy = 0, oz = 0;
            for (let k = 0; k < INFLUENCES; k++) {
                const w = this.weights[i * INFLUENCES + k];
                if (w === 0) continue;
                const b = this.bones[i * INFLUENCES + k];
                const share = BUILD_SHARE[PILOT_BONES[b]] ?? 0;
                if (share === 0) continue;
                // Out from the bone's line, square to it.
                const at = this.bindAt[b], axis = this.bindAxis[b];
                let dx = x - at.x, dy = y - at.y, dz = z - at.z;
                const along = dx * axis.x + dy * axis.y + dz * axis.z;
                dx -= axis.x * along; dy -= axis.y * along; dz -= axis.z * along;
                let f = (girth - 1) * share;
                if (BELLY_BONES.has(PILOT_BONES[b]) && dz > 0) f *= 1 + BELLY_EXTRA;
                ox += w * f * dx; oy += w * f * dy; oz += w * f * dz;
            }
            rest[i * 3] = x + ox;
            rest[i * 3 + 1] = y + oy;
            rest[i * 3 + 2] = z + oz;
        }
    }

    /** Bend the body to the bones' matrices (`poses`, PILOT_BONES order, the model's frame). */
    update(poses: readonly THREE.Matrix4[]): void {
        const s = this.skin;
        for (let b = 0; b < PILOT_BONES.length; b++) {
            this.matrix.multiplyMatrices(poses[b], this.bindInverse[b]).decompose(this.move, this.turn, this.scale);
            const q = this.turn, t = this.move;
            const o = b * 8;
            s[o] = q.x; s[o + 1] = q.y; s[o + 2] = q.z; s[o + 3] = q.w;
            // Dual part: half the move (as a pure quaternion) times the turn.
            s[o + 4] = 0.5 * (t.x * q.w + t.y * q.z - t.z * q.y);
            s[o + 5] = 0.5 * (-t.x * q.z + t.y * q.w + t.z * q.x);
            s[o + 6] = 0.5 * (t.x * q.y - t.y * q.x + t.z * q.w);
            s[o + 7] = -0.5 * (t.x * q.x + t.y * q.y + t.z * q.z);
        }
        const position = this.geometry.getAttribute('position') as THREE.BufferAttribute;
        const out = position.array as Float32Array;
        const rest = this.rest;
        for (let i = 0; i < position.count; i++) {
            // Blend the bones' dual quaternions by weight, each on the same side as the first (q and -q are one turn).
            let qx = 0, qy = 0, qz = 0, qw = 0, dx = 0, dy = 0, dz = 0, dw = 0;
            let fx = 0, fy = 0, fz = 0, fw = 0;
            for (let k = 0; k < INFLUENCES; k++) {
                const w = this.weights[i * INFLUENCES + k];
                if (w === 0) continue;
                const o = this.bones[i * INFLUENCES + k] * 8;
                if (fx === 0 && fy === 0 && fz === 0 && fw === 0) {
                    fx = s[o]; fy = s[o + 1]; fz = s[o + 2]; fw = s[o + 3];
                }
                const sw = fx * s[o] + fy * s[o + 1] + fz * s[o + 2] + fw * s[o + 3] < 0 ? -w : w;
                qx += sw * s[o]; qy += sw * s[o + 1]; qz += sw * s[o + 2]; qw += sw * s[o + 3];
                dx += sw * s[o + 4]; dy += sw * s[o + 5]; dz += sw * s[o + 6]; dw += sw * s[o + 7];
            }
            const len = Math.hypot(qx, qy, qz, qw);
            const x = rest[i * 3];
            const y = rest[i * 3 + 1];
            const z = rest[i * 3 + 2];
            if (len < 1e-9) {
                out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
                continue;
            }
            qx /= len; qy /= len; qz /= len; qw /= len;
            dx /= len; dy /= len; dz /= len; dw /= len;
            // Turn the rest position: v + 2 q×(q×v + w v).
            const cx = qy * z - qz * y + qw * x;
            const cy = qz * x - qx * z + qw * y;
            const cz = qx * y - qy * x + qw * z;
            let px = x + 2 * (qy * cz - qz * cy);
            let py = y + 2 * (qz * cx - qx * cz);
            let pz = z + 2 * (qx * cy - qy * cx);
            // Then move it: 2 (w d - dw q + q × d).
            px += 2 * (qw * dx - dw * qx + qy * dz - qz * dy);
            py += 2 * (qw * dy - dw * qy + qz * dx - qx * dz);
            pz += 2 * (qw * dz - dw * qz + qx * dy - qy * dx);
            out[i * 3] = px;
            out[i * 3 + 1] = py;
            out[i * 3 + 2] = pz;
        }
        position.needsUpdate = true;
        this.geometry.computeVertexNormals();
        this.geometry.computeBoundingSphere();
    }
}
