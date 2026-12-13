import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { PILOT_MODEL_URL } from './pilotFit';
import {
    PILOT_CLIP_IDLE, PILOT_CLIP_RUN, PILOT_CLIP_SIT, PILOT_CLIP_WALK, PILOT_RUN_SPEED_MPS, PILOT_WALK_MODEL_URL,
    PILOT_WALK_SPEED_MPS, PILOT_WALK_STRIDE_M, PilotGait, pilotGaitWeights,
} from './pilotWalk';

const DURATIONS = { idle: 3, walk: 26 / 24, run: 17 / 24 };

describe('pilotGaitWeights', () => {
    it('stands still at rest, walks at walking speed, runs at running speed', () => {
        assert.deepEqual(pilotGaitWeights(0), { idle: 1, walk: 0, run: 0 });
        assert.deepEqual(pilotGaitWeights(PILOT_WALK_SPEED_MPS), { idle: 0, walk: 1, run: 0 });
        assert.deepEqual(pilotGaitWeights(PILOT_RUN_SPEED_MPS), { idle: 0, walk: 0, run: 1 });
        assert.deepEqual(pilotGaitWeights(10), { idle: 0, walk: 0, run: 1 });
    });

    it('always sums to 1', () => {
        for (let v = 0; v < 5; v += 0.13) {
            const w = pilotGaitWeights(v);
            assert.ok(Math.abs(w.idle + w.walk + w.run - 1) < 1e-9, `${v}`);
        }
    });
});

describe('PilotGait', () => {
    it('covers one walk stride per walk cycle at walking speed', () => {
        const gait = new PilotGait(DURATIONS);
        const seconds = PILOT_WALK_STRIDE_M / PILOT_WALK_SPEED_MPS / 2; // half a cycle
        for (let i = 0; i < 60; i++) gait.update(seconds / 60, PILOT_WALK_SPEED_MPS);
        assert.ok(Math.abs(gait.gaitPhase - 0.5) < 1e-6, `${gait.gaitPhase}`);
    });

    it('keeps Walk and Run on the same phase', () => {
        const gait = new PilotGait(DURATIONS);
        const poses = gait.update(0.3, 2.5);
        const walk = poses.find(p => p.clip === PILOT_CLIP_WALK)!;
        const run = poses.find(p => p.clip === PILOT_CLIP_RUN)!;
        assert.ok(Math.abs(walk.time / DURATIONS.walk - run.time / DURATIONS.run) < 1e-9);
        assert.ok(walk.weight > 0 && run.weight > 0);
    });

    it('holds the gait phase while standing', () => {
        const gait = new PilotGait(DURATIONS);
        gait.update(0.2, PILOT_WALK_SPEED_MPS);
        const phase = gait.gaitPhase;
        const poses = gait.update(1, 0);
        assert.equal(gait.gaitPhase, phase);
        assert.equal(poses.find(p => p.clip === PILOT_CLIP_IDLE)!.weight, 1);
    });
});

describe('assets/pilot_walk.glb', () => {
    async function load(url = PILOT_WALK_MODEL_URL) {
        const buf = readFileSync(url);
        const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        return new GLTFLoader().parseAsync(data, '');
    }

    /** The walker as the game draws it: parts posed by a clip, the Body skinned to them. */
    async function walker() {
        const gltf = await load();
        const body = gltf.scene.getObjectByName(PILOT_BODY_NODE) as THREE.Mesh;
        const rest = body.geometry.getAttribute('position').clone();
        body.geometry = skinnableBodyGeometry(body.geometry);
        const sit = gltf.animations.find(c => c.name === PILOT_CLIP_SIT)!;
        const skin = new PilotBodySkin(body.geometry, PILOT_BONES.map(b => clipNodeMatrix(sit, b)!));
        const bones = PILOT_BONES.map(b => gltf.scene.getObjectByName(b)!);
        const mixer = new THREE.AnimationMixer(gltf.scene);
        const pose = (clipName: string, time: number) => {
            mixer.stopAllAction();
            mixer.clipAction(gltf.animations.find(c => c.name === clipName)!).play();
            mixer.setTime(time);
            gltf.scene.updateMatrixWorld(true);
            skin.update(bones.map(b => b.matrixWorld));
        };
        return { gltf, body, rest, pose };
    }

    it('has its clips, each moving every part but the skinned Body', async () => {
        const gltf = await load();
        const parts = gltf.scene.children.map(c => c.name).filter(n => n !== PILOT_BODY_NODE).sort();
        assert.deepEqual(parts, [...PILOT_BONES].sort());
        for (const name of [PILOT_CLIP_IDLE, PILOT_CLIP_WALK, PILOT_CLIP_RUN, PILOT_CLIP_SIT]) {
            const clip = gltf.animations.find(c => c.name === name);
            assert.ok(clip, name);
            const moved = new Set(clip.tracks.map(t => t.name.split('.')[0]));
            assert.deepEqual([...moved].sort(), parts, name);
        }
    });

    it('weights every body vertex to bones that add up to 1', async () => {
        const { body } = await walker();
        const w = body.geometry.getAttribute('_skin_weights');
        for (let i = 0; i < w.count; i++) {
            const sum = w.getX(i) + w.getY(i) + w.getZ(i);
            assert.ok(Math.abs(sum - 1) < 1e-4, `vertex ${i}: ${sum}`);
        }
    });

    it('stands about 1.8 m tall with its feet on the ground through every clip', async () => {
        const { gltf, pose } = await walker();
        const box = new THREE.Box3();
        for (const clip of gltf.animations.filter(c => c.name !== PILOT_CLIP_SIT)) {
            for (let k = 0; k < 8; k++) {
                pose(clip.name, clip.duration * k / 8);
                box.setFromObject(gltf.scene);
                // Run has a short flight phase between steps.
                const maxLift = clip.name === PILOT_CLIP_RUN ? 0.06 : 0.01;
                assert.ok(box.min.y > -0.01 && box.min.y < maxLift, `${clip.name} @${k}: feet at ${box.min.y}`);
                if (clip.name === PILOT_CLIP_IDLE) {
                    assert.ok(box.max.y > 1.7 && box.max.y < 1.9, `height ${box.max.y}`);
                }
            }
        }
    });

    it('keeps the suit on its bones: no body vertex strays from the figure', async () => {
        const { gltf, body, pose } = await walker();
        for (const clip of gltf.animations.filter(c => c.name !== PILOT_CLIP_SIT)) {
            for (let k = 0; k < 8; k++) {
                pose(clip.name, clip.duration * k / 8);
                const pos = body.geometry.getAttribute('position');
                for (let i = 0; i < pos.count; i++) {
                    // Within a box round a standing figure: 0.5 m to either side, 0.8 m ahead and behind (a running stride).
                    const ok = Math.abs(pos.getX(i)) < 0.5 && Math.abs(pos.getZ(i)) < 0.8 && pos.getY(i) > -0.01 && pos.getY(i) < 1.7;
                    assert.ok(ok, `${clip.name} @${k}: vertex ${i} at ${pos.getX(i)}, ${pos.getY(i)}, ${pos.getZ(i)}`);
                }
            }
        }
    });

    it('sits as the seated pilot (assets/pilot.glb): head, shins and boots exactly', async () => {
        const worldVerts = (root: THREE.Object3D, keep: (o: THREE.Object3D, v: THREE.Vector3) => boolean) => {
            root.updateMatrixWorld(true);
            const out: THREE.Vector3[] = [];
            root.traverse(o => {
                if (!(o instanceof THREE.Mesh)) return;
                const pos = o.geometry.getAttribute('position');
                for (let i = 0; i < pos.count; i++) {
                    const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
                    if (keep(o, v)) out.push(v);
                }
            });
            return out;
        };
        const seated = await load(PILOT_MODEL_URL);
        // Everything of the head; of suit and boots, what is below the knees.
        const HEAD = new Set(['Helmet', 'Face', 'MaskHose']);
        const LEGS = new Set(['Suit', 'PaddingGlovesBoots']);
        const want = worldVerts(seated.scene, (o, v) => HEAD.has(o.name) || (LEGS.has(o.name) && v.y < -0.85));
        const { gltf, body, rest, pose } = await walker();
        pose(PILOT_CLIP_SIT, 0);
        // Sitting, the skinned body is the body as stored.
        const pos = body.geometry.getAttribute('position');
        let far = 0;
        for (let i = 0; i < pos.count; i++) {
            const v = new THREE.Vector3().fromBufferAttribute(pos, i);
            far = Math.max(far, Math.min(...Array.from({ length: rest.count }, (_, j) =>
                v.distanceTo(new THREE.Vector3().fromBufferAttribute(rest, j)))));
        }
        assert.ok(far < 1e-4, `sitting body is ${far} m off its stored shape`);
        const got = worldVerts(gltf.scene, () => true);
        assert.ok(want.length > 100, `${want.length} seated vertices`);
        for (const v of want) {
            const d = Math.min(...got.map(g => g.distanceTo(v)));
            assert.ok(d < 1e-4, `seated vertex ${v.toArray()} is ${d} m from the sitting walker`);
        }
    });
});
