import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { PILOT_MODEL_URL } from './pilotFit';
import { CHAIR_BACK_BEHIND_M, CHAIR_BACK_HEIGHT_M, CHAIR_BACK_LEAN_M, CHAIR_SEAT_TOP_M, SEAT_HIPS_BACK_M } from './pilotSeats';
import {
    PILOT_CLIP_CHAIR, PILOT_CLIP_IDLE, PILOT_CLIP_REST, PILOT_CLIP_RUN, PILOT_CLIP_SIT, PILOT_CLIP_WALK, PILOT_RUN_SPEED_MPS, PILOT_WALK_MODEL_URL,
    PILOT_WALK_SPEED_MPS, PILOT_WALK_STRIDE_M, PilotGait, TURN_STEP_WEIGHT, pilotGaitWeights,
} from './pilotWalk';

const DURATIONS = { idle: 12, walk: 26 / 24, run: 17 / 24 };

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

    it('steps the feet round when turning on the spot, small steps, as much as the turn is fast', () => {
        const gait = new PilotGait(DURATIONS);
        let poses = gait.update(0.5, 0, 1, 1, 2.6);
        const walk = poses.find(p => p.clip === PILOT_CLIP_WALK)!.weight;
        assert.equal(walk, TURN_STEP_WEIGHT);
        assert.ok(Math.abs(poses.reduce((a, p) => a + p.weight, 0) - 1) < 1e-9, 'weights sum to 1');
        assert.ok(gait.gaitPhase > 0.3, `stepping: phase ${gait.gaitPhase}`);
        // A slow turn, smaller steps; walking already, no change.
        poses = new PilotGait(DURATIONS).update(0.1, 0, 1, 1, 0.5);
        const slow = poses.find(p => p.clip === PILOT_CLIP_WALK)!.weight;
        assert.ok(slow > 0 && slow < walk, `${slow}`);
        const walking = new PilotGait(DURATIONS).update(0.1, PILOT_WALK_SPEED_MPS, 1, 1, 2.6);
        assert.equal(walking.find(p => p.clip === PILOT_CLIP_WALK)!.weight, 1);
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
        const restClip = gltf.animations.find(c => c.name === PILOT_CLIP_REST)!;
        const skin = new PilotBodySkin(body.geometry, PILOT_BONES.map(b => clipNodeMatrix(restClip, b)!));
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
        for (const name of [PILOT_CLIP_REST, PILOT_CLIP_IDLE, PILOT_CLIP_WALK, PILOT_CLIP_RUN, PILOT_CLIP_SIT]) {
            const clip = gltf.animations.find(c => c.name === name);
            assert.ok(clip, name);
            const moved = new Set(clip.tracks.map(t => t.name.split('.')[0]));
            assert.deepEqual([...moved].sort(), parts, name);
        }
    });

    it('sits back in a ready room chair: the suit\'s back on the chair\'s, not through it, the hands on the thighs', async () => {
        const { gltf, body, pose } = await walker();
        pose(PILOT_CLIP_CHAIR, 0);
        body.geometry.computeBoundingSphere();
        body.geometry.computeBoundingBox();
        (body.material as THREE.Material).side = THREE.DoubleSide;
        body.updateMatrixWorld(true);
        // Model frame, the origin on the floor under the hips, +Z forward: the chair's middle SEAT_HIPS_BACK_M ahead.
        const chairBack = (y: number) => SEAT_HIPS_BACK_M - CHAIR_BACK_BEHIND_M
            - CHAIR_BACK_LEAN_M * (y - CHAIR_SEAT_TOP_M) / CHAIR_BACK_HEIGHT_M;
        const ray = new THREE.Raycaster();
        for (const y of [0.6, 0.7, 0.8, 0.9, 1.0]) {
            let back = Infinity;
            for (const x of [-0.1, -0.05, 0, 0.05, 0.1]) {
                ray.set(new THREE.Vector3(x, y, -2), new THREE.Vector3(0, 0, 1));
                const hit = ray.intersectObject(body, false)[0];
                if (hit) back = Math.min(back, hit.point.z);
            }
            const gap = back - chairBack(y);
            assert.ok(gap > -0.01 && gap < 0.04, `${y} m up: the back ${(gap * 100).toFixed(1)} cm off the chair's`);
        }
        // The hands down on the thighs, ahead of the hips.
        for (const side of ['L', 'R']) {
            const box = new THREE.Box3().setFromObject(gltf.scene.getObjectByName('Forearm' + side)!);
            assert.ok(box.min.y > CHAIR_SEAT_TOP_M + 0.08 && box.min.y < CHAIR_SEAT_TOP_M + 0.22, `${side} hand at ${box.min.y}`);
            assert.ok(box.max.z > 0.2, `${side} hand ahead of the hips: ${box.max.z}`);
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
                if (clip.name === PILOT_CLIP_IDLE || clip.name === PILOT_CLIP_REST) {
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

    it('keeps every arm and leg as thick as it is, however a knee or elbow bends or a forearm twists', async () => {
        const gltf = await load();
        const body = gltf.scene.getObjectByName(PILOT_BODY_NODE) as THREE.Mesh;
        body.geometry = skinnableBodyGeometry(body.geometry);
        const restClip = gltf.animations.find(c => c.name === PILOT_CLIP_REST)!;
        const bind = PILOT_BONES.map(b => clipNodeMatrix(restClip, b)!);
        const rest = (body.geometry.getAttribute('position').array as Float32Array).slice();
        const boneOf = body.geometry.getAttribute('_skin_bones'), weightOf = body.geometry.getAttribute('_skin_weights');
        const skin = new PilotBodySkin(body.geometry, bind);
        const index = (name: string) => PILOT_BONES.indexOf(name as typeof PILOT_BONES[number]);
        const at = (b: string) => new THREE.Vector3().setFromMatrixPosition(bind[index(b)]);
        const vertex = (a: ArrayLike<number>, i: number) => new THREE.Vector3(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]);

        // A limb's rings: its vertices (all their weight on its two bones, or on what moves with the
        // lower: a boot top on shin and foot), grouped by how far along it they sit at rest.
        function rings(upper: string, lower: string, moved: string[]): number[][] {
            const a = at(upper), b = at(lower);
            const along = b.clone().sub(a).normalize();
            const groups = new Map<number, number[]>();
            const limb = [upper, lower, ...moved].map(index);
            for (let i = 0; i < rest.length / 3; i++) {
                let w = 0;
                for (let k = 0; k < 3; k++) {
                    if (limb.includes(boneOf.getComponent(i, k))) w += weightOf.getComponent(i, k);
                }
                if (w < 0.999) continue;
                const key = Math.round(vertex(rest, i).sub(a).dot(along) / 0.01);
                (groups.get(key) ?? groups.set(key, []).get(key)!).push(i);
            }
            return [...groups.values()].filter(g => g.length >= 3);
        }
        /** A ring's size: its vertices' mean distance from their middle. */
        function size(positions: ArrayLike<number>, ring: number[]): number {
            const middle = new THREE.Vector3();
            for (const i of ring) middle.add(vertex(positions, i));
            middle.multiplyScalar(1 / ring.length);
            return ring.reduce((sum, i) => sum + vertex(positions, i).distanceTo(middle), 0) / ring.length;
        }
        /** The rest pose with `moved` turned by `turn` about the joint at `joint`'s origin. */
        function posed(joint: string, moved: string[], turn: THREE.Matrix4): THREE.Matrix4[] {
            const j = at(joint);
            const about = new THREE.Matrix4().makeTranslation(j.x, j.y, j.z).multiply(turn)
                .multiply(new THREE.Matrix4().makeTranslation(-j.x, -j.y, -j.z));
            return bind.map((m, b) => moved.includes(PILOT_BONES[b]) ? m.clone().premultiply(about) : m.clone());
        }

        const cases: { what: string; upper: string; lower: string; moved: string[]; turn: THREE.Matrix4 }[] = [];
        for (const side of ['L', 'R']) {
            for (const deg of [60, 100, 135]) {
                const r = deg * Math.PI / 180;
                cases.push({ what: `knee ${side} ${deg}°`, upper: 'Thigh' + side, lower: 'Shin' + side,
                    moved: ['Shin' + side, 'Foot' + side], turn: new THREE.Matrix4().makeRotationX(r) });
                cases.push({ what: `elbow ${side} ${deg}°`, upper: 'UpperArm' + side, lower: 'Forearm' + side,
                    moved: ['Forearm' + side], turn: new THREE.Matrix4().makeRotationX(-r) });
            }
            // The forearm twisted half a turn about its own length (roughly the figure's up in the rest pose).
            cases.push({ what: `forearm ${side} twisted`, upper: 'UpperArm' + side, lower: 'Forearm' + side,
                moved: ['Forearm' + side], turn: new THREE.Matrix4().makeRotationY(Math.PI / 2) });
        }
        for (const c of cases) {
            const limb = rings(c.upper, c.lower, c.moved);
            assert.ok(limb.length >= 3, `${c.what}: rings ${limb.length}`);
            skin.update(posed(c.lower, c.moved, c.turn));
            const out = body.geometry.getAttribute('position').array as Float32Array;
            for (const ring of limb) {
                const before = size(rest, ring);
                if (before < 1e-3) continue;
                const ratio = size(out, ring) / before;
                assert.ok(Math.abs(ratio - 1) < 0.02, `${c.what}: a ring at ${(ratio * 100).toFixed(0)}% of its width`);
            }
        }
    });

    it('has a closed suit: every edge shared by exactly two triangles', async () => {
        const { body } = await walker();
        const pos = body.geometry.getAttribute('position');
        // Corners by position (the exporter may split vertices), edges by their two corners.
        const key = (i: number) => [pos.getX(i), pos.getY(i), pos.getZ(i)].map(c => Math.round(c * 1e5)).join(',');
        const edges = new Map<string, number>();
        for (let t = 0; t < pos.count; t += 3) {
            for (let k = 0; k < 3; k++) {
                const a = key(t + k), b = key(t + (k + 1) % 3);
                const e = a < b ? `${a}|${b}` : `${b}|${a}`;
                edges.set(e, (edges.get(e) ?? 0) + 1);
            }
        }
        const open = [...edges].filter(([, n]) => n !== 2);
        assert.equal(open.length, 0, `edges not shared by two triangles: ${open.slice(0, 5).map(([e, n]) => `${e} x${n}`).join('; ')}`);
    });

    it('is stored at rest, symmetric across x = 0', async () => {
        const { body, rest, pose } = await walker();
        pose(PILOT_CLIP_REST, 0);
        const pos = body.geometry.getAttribute('position');
        const key = (x: number, y: number, z: number) => [x, y, z].map(c => Math.round(c * 1e4) || 0).join(',');
        const stored = new Set<string>();
        for (let i = 0; i < rest.count; i++) stored.add(key(rest.getX(i), rest.getY(i), rest.getZ(i)));
        for (let i = 0; i < pos.count; i++) {
            const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
            assert.ok(stored.has(key(x, y, z)), `rest vertex ${i} is off its stored place`);
            assert.ok(stored.has(key(-x, y, z)), `vertex ${i} at ${x}, ${y}, ${z} has no mirror image`);
        }
    });

    it('sits as the seated pilot (assets/pilot.glb): mask, hose and boots exactly', async () => {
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
        // The mask and hose, and the boots: the walker's face is the bare variant's and its helmet
        // larger (build_walker.py helmeted_head), its suit and gloves its own.
        const HEAD = new Set(['MaskHose']);
        const want = worldVerts(seated.scene, (o, v) => HEAD.has(o.name)
            || (o.name === 'PaddingGlovesBoots' && v.y < -0.85));
        const { gltf, pose } = await walker();
        pose(PILOT_CLIP_SIT, 0);
        const got = worldVerts(gltf.scene, o => o.name !== PILOT_BODY_NODE);
        assert.ok(want.length >= 40, `${want.length} seated mask, hose and boot vertices`);
        for (const v of want) {
            const d = Math.min(...got.map(g => g.distanceTo(v)));
            assert.ok(d < 1e-4, `seated vertex ${v.toArray()} is ${d} m from the sitting walker`);
        }
    });
});
