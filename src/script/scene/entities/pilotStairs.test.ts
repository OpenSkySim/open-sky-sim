import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { LegParts, SizedFootPlacer, solveLeg, stairPace, stairShare, stairSpeedScale, stairStrideScale, STAIR_STRIDE_M } from './pilotStairs';
import { PILOT_MODEL_URL } from './pilotFigure';
import { PilotGait, PILOT_CLIP_WALK, PILOT_WALK_SPEED_MPS, PILOT_WALK_STRIDE_M } from './pilotWalk';

/**
 * The walker (assets/pilot_walk.glb) walked `dir` (1 up, -1 down) along +Z over a stair of `tread`
 * and `riser` (m), its legs posed by the Walk clip at the gait's phase and put on the treads. Per
 * frame: the straighter knee's angle (deg, 180 straight), how far the lower ankle is over its rest
 * height above the floor under it (m), the body's and each ankle's height change, how deep a
 * swinging sole is into the floor under it (m), how far each planted foot moved (m); and where
 * each foot came down: its tread (counted along the way) and how far its sole is off that tread's middle.
 */
/** A figure `size` times as built walking a stair: its feet in the world are the model's times `size`. */
async function walkStair(dir: 1 | -1, tread: number, riser: number, size = 1) {
    const buf = readFileSync(PILOT_MODEL_URL);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
    const part = (n: string) => [gltf.scene.getObjectByName(n)!];
    const legs: LegParts[] = ['L', 'R'].map(s => ({ thigh: part('Thigh' + s), shin: part('Shin' + s), foot: part('Foot' + s) }));
    const clip = gltf.animations.find(c => c.name === PILOT_CLIP_WALK)!;
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(clip).play();
    mixer.setTime(0);
    // The planted ankle's height: the lowest the clip has it over a cycle, as the placer learns it.
    let restAnkle = Infinity;
    for (let k = 0; k < 60; k++) {
        mixer.setTime(k / 60 * clip.duration);
        restAnkle = Math.min(restAnkle, ...legs.map(l => l.foot[0].position.y));
    }
    mixer.setTime(0);
    const floor = (z: number) => Math.floor(z / tread) * riser;
    const share = stairShare(riser / tread);
    const speed = PILOT_WALK_SPEED_MPS * stairPace(riser / tread);
    const scale = (v: THREE.Vector3) => v.clone().multiplyScalar(size);
    const gait = new PilotGait({ idle: 1, walk: 1, run: 1 });
    const placer = new SizedFootPlacer();
    const knee = (l: LegParts) => THREE.MathUtils.radToDeg(new THREE.Vector3().subVectors(l.thigh[0].position, l.shin[0].position)
        .angleTo(new THREE.Vector3().subVectors(l.foot[0].position, l.shin[0].position)));
    const straightest: number[] = [], gap: number[] = [], bodyJump: number[] = [], footJump: number[] = [], sink: number[] = [];
    const slide: number[] = [], falls: { tread: number; off: number }[] = [], footJerk: number[] = [], bodyJerk: number[] = [];
    let lastBodyV = NaN;
    const dt = 1 / 60;
    let z = 5, lastY = NaN;
    const last = legs.map(() => ({ planted: false, y: NaN, x: NaN, z: NaN, v: [NaN, NaN, NaN] }));
    for (let f = 0; f < 480; f++) {
        z += dir * speed * dt;
        gait.update(dt, speed / size, stairStrideScale(share, placer.stairStride), stairPace(riser / tread));
        mixer.setTime(gait.gaitPhase * clip.duration);
        const at = new THREE.Vector3(0, floor(z), z);
        const y = placer.place(dt, legs, at, dir > 0 ? 0 : Math.PI, share, (_x, wz) => floor(wz), gait.stride, size);
        if (f < 120) { lastY = y; continue; } // settled
        straightest.push(Math.max(...legs.map(knee)));
        gap.push(Math.min(...legs.map(l => y + size * (l.foot[0].position.y - restAnkle) - floor(z + dir * size * (l.foot[0].position.z + 0.04)))));
        bodyJump.push(Math.abs(y - lastY));
        if (Number.isFinite(lastBodyV)) bodyJerk.push(Math.abs(y - lastY - lastBodyV) / (dt * dt));
        lastBodyV = y - lastY;
        lastY = y;
        legs.forEach((l, i) => {
            const a = scale(l.foot[0].position);
            const w = { x: dir * a.x, y: y + a.y, z: z + dir * a.z };
            const planted = placer.planted(i);
            const v = [w.x - last[i].x, w.y - last[i].y, w.z - last[i].z];
            if (Number.isFinite(last[i].y)) footJump.push(Math.abs(v[1]));
            if (Number.isFinite(last[i].v[0])) footJerk.push(Math.hypot(v[0] - last[i].v[0], v[1] - last[i].v[1], v[2] - last[i].v[2]) / (dt * dt));
            if (planted && last[i].planted) slide.push(Math.hypot(w.x - last[i].x, w.z - last[i].z));
            if (planted && !last[i].planted && f > 120) {
                const sole = w.z + dir * 0.04 * size;
                falls.push({ tread: Math.floor(sole / tread), off: Math.abs(sole / tread - Math.floor(sole / tread) - 0.5) * tread });
            }
            if (!planted) {
                const under = Math.max(...[-0.04, 0.04, 0.14].map(o => floor(w.z + dir * o * size)));
                sink.push(under - (w.y - restAnkle * size));
            }
            last[i] = { planted, ...w, v };
        });
    }
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    return {
        straight: straightest.filter(a => a >= 150).length / straightest.length, gap: mean(gap),
        bodyJump: Math.max(...bodyJump), footJump: Math.max(...footJump), sink: Math.max(...sink),
        footJerk: Math.max(...footJerk), bodyJerk: Math.max(...bodyJerk),
        slide: Math.max(0, ...slide), falls, stride: placer.stairStride, lean: placer.lean,
    };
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

    for (const dir of [1, -1] as const) for (const tread of [0.18, 0.125]) {
        it(`climbs ${dir > 0 ? 'up' : 'down'} a ship's ladder (tread ${tread} m, riser 0.25 m) a tread a step`, async () => {
            const flat = await walkStair(dir, 1000, 0);
            const r = await walkStair(dir, tread, 0.25);
            assert.ok(r.falls.length >= 8, `${r.falls.length} footfalls`);
            for (const f of r.falls) assert.ok(f.off < 0.03, `footfall ${f.off.toFixed(3)} m off its tread's middle`);
            for (let k = 1; k < r.falls.length; k++) {
                assert.equal(r.falls[k].tread - r.falls[k - 1].tread, dir, `one tread a step: ${r.falls.map(f => f.tread).join(', ')}`);
            }
            assert.ok(r.slide < 0.01, `a planted foot moved ${r.slide.toFixed(3)} m in a frame`);
            assert.ok(r.gap - flat.gap < 0.09, `lower foot ${(r.gap - flat.gap).toFixed(3)} m higher than on the flat`);
            assert.ok(r.straight >= 0.6, `one leg nearly straight ${(r.straight * 100).toFixed(0)}% of the time`);
            assert.ok(r.bodyJump < 0.02 && r.bodyJerk < 15, `the body jumped ${r.bodyJump.toFixed(3)} m, jolted ${r.bodyJerk.toFixed(1)} m/s2`);
        });
    }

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

                it(`walks ${dir > 0 ? 'up' : 'down'} a ${tread} m tread a tread a step: each foot down in the middle of its tread, kept there, swung over the nosings`, async () => {
                    const r = await walkStair(dir, tread, riser);
                    assert.ok(r.falls.length >= 4, `${r.falls.length} footfalls`);
                    for (const f of r.falls) assert.ok(f.off < 0.05, `footfall ${f.off.toFixed(3)} m off its tread's middle`);
                    for (let k = 1; k < r.falls.length; k++) {
                        assert.equal(r.falls[k].tread - r.falls[k - 1].tread, dir, `one tread a step: ${r.falls.map(f => f.tread).join(', ')}`);
                    }
                    assert.ok(r.slide < 0.01, `a planted foot moved ${r.slide.toFixed(3)} m in a frame`);
                    // Smooth: a foot lowered two risers in a quarter of a second moves up to ~3.5 m/s, more is
                    // a pop; and no jolt (a change of speed in a frame) much past the walk clip's own on the
                    // flat (~100 m/s2), nor the body's past a gentle bob.
                    assert.ok(r.footJump < 0.06, `an ankle jumped ${r.footJump.toFixed(3)} m in a frame`);
                    assert.ok(r.footJerk < 150, `an ankle jolted ${r.footJerk.toFixed(0)} m/s2`);
                    assert.ok(r.bodyJump < 0.02, `the body jumped ${r.bodyJump.toFixed(3)} m in a frame`);
                    assert.ok(r.bodyJerk < 15, `the body jolted ${r.bodyJerk.toFixed(1)} m/s2`);
                    assert.ok(r.sink < 0.01, `a swinging sole ${r.sink.toFixed(3)} m into the stair`);
                    // Two treads a cycle, as measured; the upper body leant into the climb, upright going down.
                    assert.ok(Math.abs(r.stride - 2 * tread) < 0.03, `stride ${r.stride.toFixed(3)} m on ${tread} m treads`);
                    if (dir > 0) assert.ok(r.lean > THREE.MathUtils.degToRad(5), `lean ${THREE.MathUtils.radToDeg(r.lean).toFixed(1)} deg going up`);
                    else assert.ok(r.lean < 0 && r.lean > THREE.MathUtils.degToRad(-4), `lean ${THREE.MathUtils.radToDeg(r.lean).toFixed(1)} deg going down`);
                });
            }
        }
    });

    describe('a shorter and a taller pilot on the same stairs (the figure drawn 0.93 and 1.05 times as built)', () => {
        for (const size of [0.93, 1.05]) {
            for (const [tread, riser] of [[0.35, 0.2], [0.27, 0.198]]) {
                for (const dir of [1, -1] as const) {
                    it(`${size}: ${dir > 0 ? 'up' : 'down'} a ${tread} m tread, each foot down in the middle of its tread`, async () => {
                        const r = await walkStair(dir, tread, riser, size);
                        assert.ok(r.falls.length >= 4, `${r.falls.length} footfalls`);
                        for (const f of r.falls) assert.ok(f.off < 0.05, `footfall ${f.off.toFixed(3)} m off its tread's middle`);
                        for (let k = 1; k < r.falls.length; k++) {
                            assert.equal(r.falls[k].tread - r.falls[k - 1].tread, dir, `one tread a step: ${r.falls.map(f => f.tread).join(', ')}`);
                        }
                        assert.ok(r.slide < 0.01, `a planted foot moved ${r.slide.toFixed(3)} m in a frame`);
                        assert.ok(r.footJump < 0.06, `an ankle jumped ${r.footJump.toFixed(3)} m in a frame`);
                        assert.ok(r.bodyJump < 0.02, `the body jumped ${r.bodyJump.toFixed(3)} m in a frame`);
                        assert.ok(r.sink < 0.01, `a swinging sole ${r.sink.toFixed(3)} m into the stair`);
                        // Two treads a cycle in the world: at the figure's own size, two treads over its size.
                        // Give or take the trim (a few cm) that keeps the clip's footfalls on the treads' middles.
                        assert.ok(Math.abs(r.stride * size - 2 * tread) < 0.04, `stride ${(r.stride * size).toFixed(3)} m on ${tread} m treads`);
                    });
                }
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
