import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { ModelManager } from '../models/models';
import {
    CockpitPilot, PILOT_BARE_HEAD_NODES, PILOT_HELMET_NODES, PILOT_MODEL_URL, PILOT_SEAT_MODEL_URL, PilotFigure, partBone,
} from './pilotFigure';
import {
    CHAIR_ARMREST_HALF_LENGTH_M, CHAIR_ARMREST_HALF_WIDTH_M, CHAIR_ARMREST_TOP_M, CHAIR_ARMREST_X_M, CHAIR_BACK_BEHIND_M,
    CHAIR_BACK_HEIGHT_M, CHAIR_BACK_LEAN_M, CHAIR_SEAT_TOP_M, SEAT_HIPS_BACK_M,
} from './pilotSeats';
import { stairSpeedScale } from './pilotStairs';
import { PilotWalkController } from './pilotWalkController';
import { PilotWalkerEntity } from './pilotWalker';
import {
    PILOT_CHAIR_CYCLE_S, PILOT_CHAIR_POSE_S, PILOT_CLIP_CHAIR, PILOT_CLIP_IDLE, PILOT_CLIP_REST, PILOT_CLIP_RUN, PILOT_CLIP_SIT, PILOT_CLIP_WALK, PILOT_RUN_SPEED_MPS,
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

/** The Head's followers (build_walker.py HEAD_FOLLOWERS): parts that move as the Head does. */
const HEAD_FOLLOWERS = [...PILOT_HELMET_NODES, ...PILOT_BARE_HEAD_NODES];

describe('assets/pilot.glb', () => {
    async function load(url = PILOT_MODEL_URL) {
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
        assert.deepEqual(parts, [...PILOT_BONES, ...HEAD_FOLLOWERS].sort());
        for (const name of [PILOT_CLIP_REST, PILOT_CLIP_IDLE, PILOT_CLIP_WALK, PILOT_CLIP_RUN, PILOT_CLIP_SIT]) {
            const clip = gltf.animations.find(c => c.name === name);
            assert.ok(clip, name);
            const moved = new Set(clip.tracks.map(t => t.name.split('.')[0]));
            assert.deepEqual([...moved].sort(), parts, name);
        }
    });

    describe('seated (the Chair clip), in a ready room chair', () => {
        // Model frame, the origin on the floor under the hips, +Z forward: the chair's middle SEAT_HIPS_BACK_M ahead.
        const chairBack = (y: number) => SEAT_HIPS_BACK_M - CHAIR_BACK_BEHIND_M
            - CHAIR_BACK_LEAN_M * (y - CHAIR_SEAT_TOP_M) / CHAIR_BACK_HEIGHT_M;
        /** How far a point is inside either armrest (m; 0 outside): the least way out of it. */
        const intoArmrest = (p: THREE.Vector3) => {
            const x = Math.abs(p.x) - (CHAIR_ARMREST_X_M - CHAIR_ARMREST_HALF_WIDTH_M);
            const z = p.z - (SEAT_HIPS_BACK_M - CHAIR_ARMREST_HALF_LENGTH_M);
            return Math.max(0, Math.min(CHAIR_ARMREST_TOP_M - p.y, x, 2 * CHAIR_ARMREST_HALF_WIDTH_M - x,
                z, 2 * CHAIR_ARMREST_HALF_LENGTH_M - z));
        };
        /** Each pose held, half way through its hold. */
        const held = Array.from({ length: PILOT_CHAIR_CYCLE_S / PILOT_CHAIR_POSE_S }, (_, i) => (i + 0.4) * PILOT_CHAIR_POSE_S);

        async function seated() {
            const w = await walker();
            (w.body.material as THREE.Material).side = THREE.DoubleSide;
            const at = (time: number) => {
                w.pose(PILOT_CLIP_CHAIR, time);
                w.body.geometry.computeBoundingSphere();
                w.body.geometry.computeBoundingBox();
                w.body.updateMatrixWorld(true);
            };
            /** A glove's middle and lowest point. */
            const hand = (side: string) => {
                const fore = w.gltf.scene.getObjectByName('Forearm' + side) as THREE.Mesh;
                const pos = fore.geometry.getAttribute('position');
                const elbow = new THREE.Vector3().setFromMatrixPosition(fore.matrixWorld);
                const pts = Array.from({ length: pos.count },
                    (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(fore.matrixWorld));
                const reach = Math.max(...pts.map(p => p.distanceTo(elbow)));
                const glove = pts.filter(p => p.distanceTo(elbow) > 0.8 * reach);
                const middle = glove.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / glove.length);
                return { middle, low: Math.min(...glove.map(p => p.y)) };
            };
            return { ...w, at, hand };
        }

        it('loops over its poses', async () => {
            const gltf = await load();
            const clip = gltf.animations.find(c => c.name === PILOT_CLIP_CHAIR)!;
            assert.ok(Math.abs(clip.duration - PILOT_CHAIR_CYCLE_S) < 1e-3, `${clip.duration}`);
        });

        it('leans back on the chair\'s back in every pose, the suit not through it', async () => {
            const { body, at } = await seated();
            const ray = new THREE.Raycaster();
            for (const time of held) {
                at(time);
                for (const y of [0.6, 0.7, 0.8, 0.9, 1.0]) {
                    let back = Infinity;
                    for (const x of [-0.1, -0.05, 0, 0.05, 0.1]) {
                        ray.set(new THREE.Vector3(x, y, -2), new THREE.Vector3(0, 0, 1));
                        const hit = ray.intersectObject(body, false)[0];
                        if (hit) back = Math.min(back, hit.point.z);
                    }
                    const gap = back - chairBack(y);
                    assert.ok(gap > -0.01 && gap < 0.04, `${time} s, ${y} m up: the back ${(gap * 100).toFixed(1)} cm off the chair's`);
                }
            }
        });

        it('changes pose, each hand resting on its thigh, its armrest or in the lap, the boots on the floor', async () => {
            const { gltf, body, at, hand } = await seated();
            const ray = new THREE.Raycaster();
            const places = new Set<string>();
            for (const time of held) {
                at(time);
                const where: string[] = [];
                for (const side of ['L', 'R']) {
                    const { middle, low } = hand(side);
                    const onArmrest = Math.abs(Math.abs(middle.x) - CHAIR_ARMREST_X_M) < CHAIR_ARMREST_HALF_WIDTH_M;
                    if (onArmrest) {
                        // Over the armrest, just above it.
                        assert.ok(low > CHAIR_ARMREST_TOP_M - 0.005 && low < CHAIR_ARMREST_TOP_M + 0.03, `${time} s ${side}: ${low}`);
                        where.push('armrest');
                    } else {
                        // On the suit under it: the thigh's top or the lap, the glove a little into the cloth at most.
                        ray.set(new THREE.Vector3(middle.x, 2, middle.z), new THREE.Vector3(0, -1, 0));
                        const top = ray.intersectObject(body, false).find(h => h.point.y < 0.8)!;
                        assert.ok(top, `${time} s ${side}: nothing under the hand`);
                        const above = low - top.point.y;
                        assert.ok(above > -0.03 && above < 0.025, `${time} s ${side}: the glove ${(above * 100).toFixed(1)} cm off the suit`);
                        where.push(Math.abs(middle.x) < 0.07 ? 'lap' : 'thigh');
                    }
                    const boot = new THREE.Box3().setFromObject(gltf.scene.getObjectByName('Foot' + side)!);
                    assert.ok(boot.min.y > -0.005 && boot.min.y < 0.005, `${time} s ${side}: the boot ${boot.min.y} off the floor`);
                }
                places.add(where.join(' ') + ' ' + gltf.scene.getObjectByName('FootL')!.position.z.toFixed(2));
            }
            assert.equal(places.size, held.length, [...places].join(' / '));
        });

        it('never puts the suit more than 2 cm into an armrest, moving between poses too', async () => {
            const { body, at } = await seated();
            const pos = body.geometry.getAttribute('position');
            const v = new THREE.Vector3();
            for (let time = 0; time < PILOT_CHAIR_CYCLE_S; time += 0.25) {
                at(time);
                let deepest = 0;
                for (let i = 0; i < pos.count; i++) deepest = Math.max(deepest, intoArmrest(v.fromBufferAttribute(pos, i)));
                assert.ok(deepest < 0.02, `${time} s: ${(deepest * 100).toFixed(1)} cm into an armrest`);
            }
        });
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
                // Seated (the Chair clip), now and then one boot lifts from the floor to move: the other stays.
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

    it('moves the helmet, mask, scalp and hair exactly as the head, in every clip', async () => {
        const gltf = await load();
        for (const clip of gltf.animations) {
            const track = (node: string, what: string) => clip.tracks.find(t => t.name === `${node}.${what}`);
            for (const follower of HEAD_FOLLOWERS) {
                for (const what of ['position', 'quaternion']) {
                    const head = track('Head', what), other = track(follower, what);
                    assert.ok(head && other, `${clip.name}: ${follower}.${what}`);
                    assert.deepEqual([...other.times], [...head.times], `${clip.name}: ${follower}.${what} times`);
                    assert.deepEqual([...other.values], [...head.values], `${clip.name}: ${follower}.${what}`);
                }
            }
        }
    });

    it('hides the scalp under the helmet: every corner of it behind the helmet\'s shell, seen from the head', async () => {
        const gltf = await load();
        gltf.scene.updateMatrixWorld(true);
        const shell: THREE.Mesh[] = [];
        gltf.scene.getObjectByName('HeadGear')!.traverse(o => {
            const m = o as THREE.Mesh;
            if (m.isMesh && (m.material as THREE.Material).name === 'VEHICLE_PILOT_HELMET') shell.push(m);
        });
        for (const m of shell) (m.material as THREE.Material).side = THREE.DoubleSide;
        const middle = new THREE.Box3();
        for (const m of shell) middle.expandByObject(m);
        const centre = middle.getCenter(new THREE.Vector3());
        // One mesh per colour (the ears' hollows are darker).
        const corners: THREE.Vector3[] = [];
        gltf.scene.getObjectByName('Scalp')!.traverse(o => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const pos = m.geometry.getAttribute('position');
            for (let i = 0; i < pos.count; i++) corners.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
        });
        assert.ok(corners.length > 0, 'a scalp');
        const ray = new THREE.Raycaster();
        for (const v of corners) {
            const out = v.clone().sub(centre);
            ray.set(centre, out.clone().normalize());
            const hit = ray.intersectObjects(shell, false)[0];
            assert.ok(hit && hit.distance > out.length(), `scalp corner ${v.toArray()} not under the helmet`);
        }
    });

    it('sits in its ejection seat: only the seat of the trousers sinks into the cushion, the back clear of the seat\'s', async () => {
        const { body, pose } = await walker();
        pose(PILOT_CLIP_SIT, 0);
        const seat = await load(PILOT_SEAT_MODEL_URL);
        seat.scene.updateMatrixWorld(true);
        const meshes: THREE.Mesh[] = [];
        seat.scene.traverse(o => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            (m.material as THREE.Material).side = THREE.DoubleSide;
            meshes.push(m);
        });
        const ray = new THREE.Raycaster();
        const dirs = [new THREE.Vector3(1, 0.01, 0.02), new THREE.Vector3(-0.02, 1, 0.01), new THREE.Vector3(0.01, -0.03, 1)]
            .map(d => d.normalize());
        const pos = body.geometry.getAttribute('position');
        let inside = 0;
        for (let i = 0; i < pos.count; i++) {
            const v = new THREE.Vector3().fromBufferAttribute(pos, i);
            // Inside a closed piece of the seat: an odd number of crossings out of it, by most of three rays.
            const odd = dirs.filter(d => { ray.set(v, d); return ray.intersectObjects(meshes, false).length % 2 === 1; }).length;
            if (odd < 2) continue;
            inside++;
            // The cushion's under the hips, well below the eye point; the back is clear.
            assert.ok(v.y < -0.75, `suit at ${v.toArray()} inside the seat`);
        }
        assert.ok(inside < 0.06 * pos.count, `${inside} of ${pos.count} suit corners in the seat`);
    });
});

/** A model as the game's ModelManager loads it: the meshes flattened out of the glTF, a node's several meshes keeping its name. */
async function gameModel(url: string) {
    const buf = readFileSync(url);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
    gltf.scene.updateMatrixWorld(true);
    const volumes: THREE.Object3D[] = [];
    gltf.scene.traverse(o => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (m.parent && m.parent !== gltf.scene && m.parent.name !== m.name) m.userData.animNode = m.parent.name;
        m.matrix.copy(m.matrixWorld);
        m.matrix.decompose(m.position, m.quaternion, m.scale);
        volumes.push(m);
    });
    for (const v of volumes) gltf.scene.add(v);
    return { lod: [{ flats: [], volumes }], animations: gltf.animations, maxSize: 2, center: new THREE.Vector3() };
}

/** Just enough of ModelManager for a figure: models loaded (once, then at once), tints and lights ignored. */
async function fakeModels(): Promise<ModelManager> {
    const cache = new Map([[PILOT_MODEL_URL, await gameModel(PILOT_MODEL_URL)], [PILOT_SEAT_MODEL_URL, await gameModel(PILOT_SEAT_MODEL_URL)]]);
    return {
        getModel: (url: string, listener?: (url: string, model: unknown) => void) => {
            const model = cache.get(url)!;
            listener?.(url, model);
            return model;
        },
        tintModel: () => { },
        setLampShare: () => { },
        xrayMaterial: () => new THREE.MeshBasicMaterial(),
    } as unknown as ModelManager;
}

describe('PilotWalkerEntity on a ship\'s stair', () => {
    const TREAD = 0.27, RISER = 0.198;
    /** Walks a stair on a deck going `ship` (m/s) along it, `dir` 1 up, -1 down: per frame the body over the stair's line, and the ankles, on deck (m). */
    const climb = async (dir: 1 | -1, ship: number, dt: number) => {
        const models = await fakeModels();
        const walker = new PilotWalkerEntity(models);
        const floor = (z: number) => Math.floor(z / TREAD) * RISER;
        const deck = new THREE.Vector3(3000, -4, -2000);
        const parts = models.getModel(PILOT_MODEL_URL).lod[0].volumes;
        const head = parts.find(o => partBone(o) === 'Head')!;
        const worn = parts.filter(o => [...PILOT_BARE_HEAD_NODES, ...PILOT_HELMET_NODES].includes(partBone(o)));
        assert.ok(worn.length >= 3);
        walker.footGround = (_x, z, _fromY) => deck.y + floor(z - deck.z);
        walker.heading = dir > 0 ? 0 : Math.PI;
        walker.grade = dir * RISER / TREAD;
        walker.speedMps = PILOT_WALK_SPEED_MPS * stairSpeedScale(1);
        const body: number[] = [], ankles: number[] = [];
        let hairOff = 0;
        let z = 5;
        for (let t = 0; t < 8; t += dt) {
            z += dir * walker.speedMps * dt;
            deck.z += ship * dt;
            walker.position.set(deck.x, deck.y + floor(z), deck.z + z);
            walker.floorOrigin.copy(deck);
            walker.update(dt);
            if (t < 2) continue;
            body.push(walker.shownY - deck.y - z / TREAD * RISER);
            for (const o of worn) hairOff = Math.max(hairOff, o.position.distanceTo(head.position), o.quaternion.angleTo(head.quaternion));
            for (const a of walker.debugFeet().ankles) ankles.push(a[1] - deck.y, a[2] - deck.z);
        }
        return { body, ankles, hairOff };
    };

    for (const dir of [1, -1] as const) {
        it(`walks ${dir > 0 ? 'up' : 'down'} upright, the same under way as at anchor`, async () => {
            const still = await climb(dir, 0, 1 / 60);
            assert.ok(still.body.every(b => Math.abs(b) < 0.25), `body ${Math.min(...still.body)}..${Math.max(...still.body)} m off the stair`);
            assert.ok(still.hairOff < 1e-3, `hair and helmet ${still.hairOff} off the head as it leans`);
            for (const ship of [11.1, -11.1]) {
                const sailing = await climb(dir, ship, 1 / 60);
                sailing.body.forEach((b, i) => assert.ok(Math.abs(b - still.body[i]) < 0.01, `${ship} m/s: body ${b} m, at anchor ${still.body[i]}`));
                sailing.ankles.forEach((a, i) => assert.ok(Math.abs(a - still.ankles[i]) < 0.02, `${ship} m/s: ankle ${a} m, at anchor ${still.ankles[i]}`));
            }
        });

        it(`walks onto a stair ${dir > 0 ? 'up' : 'down'}, stops halfway, goes on and off its other end without a foot in it or a jump`, async () => {
            const walker = new PilotWalkerEntity(await fakeModels());
            const steps = 10, length = steps * TREAD, dt = 1 / 60;
            const up = (z: number) => Math.max(0, Math.min(steps, Math.floor(z / TREAD) + 1)) * RISER;
            const floor = (z: number) => dir > 0 ? up(z) : up(length - z);
            const pilot = new PilotWalkController({ groundAt: (_x, z) => floor(z) });
            pilot.place(0, -2, 0);
            walker.footGround = (_x, z) => floor(z);
            const body: number[] = [], feet: number[][][] = [];
            let deepest = 0;
            for (let f = 0, halt = 0; pilot.z < length + 2; f++) {
                assert.ok(f < 1200, `stuck at ${pilot.z}`);
                const stop = pilot.z > length / 2 && halt++ < 90;
                pilot.update(dt, { forward: stop ? 0 : 1, turn: 0, run: false });
                walker.position.set(pilot.x, pilot.y, pilot.z);
                walker.speedMps = pilot.groundSpeed;
                walker.grade = pilot.grade;
                walker.update(dt);
                const { ankles, bodyY } = walker.debugFeet();
                body.push(bodyY);
                feet.push(ankles);
                for (const a of ankles) deepest = Math.max(deepest, floor(a[2]) - a[1]);
            }
            const jolt = (at: (k: number) => number[], n: number) => Math.max(...Array.from({ length: n - 2 }, (_, k) =>
                Math.hypot(...at(k + 2).map((v, c) => v - 2 * at(k + 1)[c] + at(k)[c])) / (dt * dt)));
            assert.ok(jolt(k => [body[k]], body.length) < 15, `the body jolted ${jolt(k => [body[k]], body.length).toFixed(1)} m/s2`);
            for (const i of [0, 1]) {
                const j = jolt(k => feet[k][i], feet.length);
                assert.ok(j < 650, `foot ${i} jolted ${j.toFixed(0)} m/s2`);
            }
            assert.ok(deepest < 0.02, `an ankle ${deepest.toFixed(3)} m in the stair`);
        });

        it(`stays on the stair ${dir > 0 ? 'up' : 'down'} at a low frame rate`, async () => {
            for (const fps of [15, 5, 2]) {
                const { body } = await climb(dir, -11.1, 1 / fps);
                assert.ok(body.every(b => Math.abs(b) < 0.45), `${fps} fps: body ${Math.min(...body)}..${Math.max(...body)} m off the stair`);
            }
        });
    }
});

describe('PilotFigure', () => {
    it('wears the helmet or goes bare-headed by showing its head\'s parts, the same model', async () => {
        const figure = new PilotFigure(await fakeModels(), undefined, false);
        const model = figure.model!;
        const shown = (nodes: readonly string[]) => model.lod[0].volumes.filter(o => nodes.includes(partBone(o))).map(o => o.visible);
        for (const node of [...PILOT_HELMET_NODES, ...PILOT_BARE_HEAD_NODES]) assert.ok(shown([node]).length > 0, node);
        assert.ok(shown(PILOT_HELMET_NODES).every(v => !v) && shown(PILOT_BARE_HEAD_NODES).every(v => v), 'bare-headed');
        figure.helmet = true;
        assert.equal(figure.model, model);
        assert.ok(shown(PILOT_HELMET_NODES).every(v => v) && shown(PILOT_BARE_HEAD_NODES).every(v => !v), 'helmet on');
    });

    it('sits a cockpit pilot still in the Sit clip, the helmet on, the suit bent to it', async () => {
        const pilot = new CockpitPilot(await fakeModels());
        const figure = pilot.figure;
        assert.equal(figure.helmet, true);
        const head = figure.model!.lod[0].volumes.find(o => partBone(o) === 'Head')!;
        // Seated, the eyes are at the origin: the head's joint just below and behind them.
        assert.ok(head.position.length() < 0.25 && head.position.y < 0, `head at ${head.position.toArray()}`);
        const pos = figure.body!.geometry.getAttribute('position');
        let lowest = Infinity;
        for (let i = 0; i < pos.count; i++) lowest = Math.min(lowest, pos.getY(i));
        assert.ok(lowest < -0.7 && lowest > -1.1, `the suit reaches down to ${lowest}, the cockpit floor`);
    });
});
