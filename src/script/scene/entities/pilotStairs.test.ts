import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { LegParts, PilotFootPlacer, solveLeg, stairShare, stairSpeedScale, stairStrideScale, STAIR_STRIDE_M } from './pilotStairs';
import { PILOT_CLIP_WALK, PILOT_WALK_MODEL_URL, PILOT_WALK_SPEED_MPS, PILOT_WALK_STRIDE_M } from './pilotWalk';

/**
 * The walker (assets/pilot_walk.glb) walked `dir` (1 up, -1 down) along +Z over a stair of `tread`
 * and `riser` (m), its legs posed by the Walk clip and put on the treads: each frame, the straighter
 * knee's angle (deg, 180 straight), and how far the lower ankle is over its rest height above the
 * floor under it (m).
 */
async function walkStair(dir: 1 | -1, tread: number, riser: number) {
    const buf = readFileSync(PILOT_WALK_MODEL_URL);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
    const part = (n: string) => [gltf.scene.getObjectByName(n)!];
    const legs: LegParts[] = ['L', 'R'].map(s => ({ thigh: part('Thigh' + s), shin: part('Shin' + s), foot: part('Foot' + s) }));
    const clip = gltf.animations.find(c => c.name === PILOT_CLIP_WALK)!;
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(clip).play();
    mixer.setTime(0);
    const restAnkle = Math.min(...legs.map(l => l.foot[0].position.y));
    const floor = (z: number) => Math.floor(z / tread) * riser;
    const share = stairShare(riser / tread);
    const speed = PILOT_WALK_SPEED_MPS * stairSpeedScale(share);
    const cycle = PILOT_WALK_STRIDE_M * stairStrideScale(share) / speed;
    const placer = new PilotFootPlacer();
    const knee = (l: LegParts) => THREE.MathUtils.radToDeg(new THREE.Vector3().subVectors(l.thigh[0].position, l.shin[0].position)
        .angleTo(new THREE.Vector3().subVectors(l.foot[0].position, l.shin[0].position)));
    const straightest: number[] = [], gap: number[] = [];
    const dt = 1 / 60;
    let z = 5;
    for (let f = 0; f < 240; f++) {
        z += dir * speed * dt;
        mixer.setTime((f * dt / cycle % 1) * clip.duration);
        const at = new THREE.Vector3(0, floor(z), z);
        const y = placer.place(dt, legs, at, dir > 0 ? 0 : Math.PI, share, (_x, wz) => floor(wz));
        if (f < 60) continue; // settled
        straightest.push(Math.max(...legs.map(knee)));
        gap.push(Math.min(...legs.map(l => y + l.foot[0].position.y - restAnkle - floor(z + dir * (l.foot[0].position.z + 0.04)))));
    }
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    return { straight: straightest.filter(a => a >= 150).length / straightest.length, gap: mean(gap) };
}

describe('pilot on stairs (pilotStairs.ts)', () => {
    it('counts a ship\'s stair as a stair and a ramp as floor', () => {
        assert.equal(stairShare(0), 0);
        assert.equal(stairShare(0.1), 0);
        assert.equal(stairShare(0.7), 1);
        assert.equal(stairShare(-0.7), 1, 'going down too');
        assert.ok(stairShare(0.25) > 0 && stairShare(0.25) < 1);
    });

    it('slows the pace and shortens the stride to about a tread a step on a stair', () => {
        assert.equal(stairSpeedScale(0), 1);
        assert.ok(stairSpeedScale(1) < 0.5);
        assert.equal(stairStrideScale(0), 1);
        assert.ok(Math.abs(stairStrideScale(1) * PILOT_WALK_STRIDE_M - STAIR_STRIDE_M) < 1e-9);
    });

    describe('the walker on a stair, up and down, as on board (treads 0.35 and 0.27 m, risers 0.2 m)', () => {
        for (const [tread, riser] of [[0.35, 0.2], [0.27, 0.198]]) {
            for (const dir of [1, -1] as const) {
                it(`walks ${dir > 0 ? 'up' : 'down'} a ${tread} m tread upright: one leg nearly straight, the feet on the treads`, async () => {
                    const flat = await walkStair(dir, 1000, 0);
                    const { straight, gap } = await walkStair(dir, tread, riser);
                    // Upright: most of the time one knee at 150 deg or more (on the flat: always), not both folded.
                    assert.ok(straight >= 0.75, `one leg nearly straight ${(straight * 100).toFixed(0)}% of the time`);
                    // The lower foot on its tread: on average within 6 cm of where the flat walk has it.
                    assert.ok(gap - flat.gap < 0.06, `lower foot ${(gap - flat.gap).toFixed(3)} m higher than on the flat`);
                });
            }
        }
    });

    describe('solveLeg', () => {
        const hip = new THREE.Vector3(0.1, 0.97, 0);
        const knee = new THREE.Vector3(0.1, 0.52, 0.1);
        const ankle = new THREE.Vector3(0.1, 0.08, 0);
        const l1 = knee.distanceTo(hip), l2 = ankle.distanceTo(knee);

        it('keeps the bone lengths and reaches a raised foot, the knee bent forward', () => {
            const target = new THREE.Vector3(0.1, 0.28, 0.15);
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, target, k, a));
            assert.ok(a.distanceTo(target) < 1e-6, 'reaches the tread');
            assert.ok(Math.abs(k.distanceTo(hip) - l1) < 1e-6, 'thigh length');
            assert.ok(Math.abs(a.distanceTo(k) - l2) < 1e-6, 'shin length');
            assert.ok(k.z > 0.1, `knee forward: ${k.z}`);
        });

        it('leaves the pose as it is when the target is where the foot already is', () => {
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, ankle, k, a));
            assert.ok(k.distanceTo(knee) < 1e-3, `knee: ${k.toArray()}`);
        });

        it('stops at a straight leg when the floor is out of reach', () => {
            const target = new THREE.Vector3(0.1, -1, 0);
            const k = new THREE.Vector3(), a = new THREE.Vector3();
            assert.ok(solveLeg(hip, knee, ankle, target, k, a));
            assert.ok(a.distanceTo(hip) <= l1 + l2);
            assert.ok(a.y > -0.1);
        });
    });
});
