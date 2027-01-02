import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightRecorder, ReplayPlayer, newReplayCamera, newReplayPose } from './flightRecorder';

function pose(x: number, yaw = 0) {
    const p = newReplayPose();
    p.position.set(x, 100, 0);
    p.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    p.devices.gear = true;
    p.devices.throttle = 0.5;
    return p;
}

describe('FlightRecorder', () => {
    it('records the gear coming up part way, and the throttle with it', () => {
        const r = new FlightRecorder(10, 60);
        for (const [gear, gearShown, throttle] of [[true, 1, 0.5], [false, 0.8, 1], [false, 0, 1]] as const) {
            const p = pose(0);
            Object.assign(p.devices, { gear, gearShown, throttle });
            r.record(0.1, p);
        }
        const out = newReplayPose();
        r.sample(r.startTime + 0.05, out);
        assert.equal(out.devices.gear, true);
        assert.ok(Math.abs(out.devices.gearShown - 0.9) < 1e-9);
        assert.ok(Math.abs(out.devices.throttle - 0.75) < 1e-9);
        r.sample(r.startTime + 0.15, out);
        assert.equal(out.devices.gear, false);
        assert.ok(Math.abs(out.devices.gearShown - 0.4) < 1e-9);
        assert.equal(out.arrestorLatch, -1);
    });

    it('records the tailhook swinging down and the wire it takes, and lets go of it again', () => {
        const r = new FlightRecorder(10, 60);
        for (const [hook, latch] of [[0, -1], [1, -1], [1, 2], [1, -1]]) {
            const p = pose(0);
            p.devices.hook = hook;
            p.arrestorLatch = latch;
            r.record(0.1, p);
        }
        const out = newReplayPose();
        const at = (i: number) => (r.sample(r.startTime + i * 0.1 + 1e-9, out), [Math.round(out.devices.hook * 100) / 100, out.arrestorLatch]);
        assert.deepEqual([0, 0.5, 1, 1.5, 2, 2.5, 3].map(at), [[0, -1], [0.5, -1], [1, -1], [1, -1], [1, 2], [1, 2], [1, -1]]);
        assert.equal(out.camera.view, -1, 'the camera beside it untouched');
    });

    it('overwrites the camera over a span of samples', () => {
        const r = new FlightRecorder(10, 60);
        for (let i = 0; i < 5; i++) {
            const p = pose(i);
            p.camera = { ...newReplayCamera(), view: 1, subject: -1, yaw: 0, pitch: 0, zoom: 1 };
            r.record(0.1, p);
        }
        const t = (i: number) => r.startTime + i * 0.1;
        r.writeCamera(t(1), t(3) + 1e-9, { ...newReplayCamera(), view: 7, subject: 2, yaw: 0.5, pitch: 0, zoom: 1 });
        const out = newReplayPose();
        const views = [0, 1, 2, 3, 4].map(i => (r.sample(t(i) + 1e-9, out), out.camera.view));
        assert.deepEqual(views, [1, 1, 7, 7, 1]);
        r.sample(t(2) + 1e-9, out);
        assert.equal(out.camera.subject, 2);
        assert.ok(r.endTime > r.startTime); // times untouched
    });

    it('records the camera: view and subject switch, the orbit glides', () => {
        const r = new FlightRecorder(10, 60);
        const a = pose(0);
        a.camera = { ...newReplayCamera(), view: 12, subject: -1, yaw: 0, pitch: 0.2, zoom: 1 };
        const b = pose(10);
        b.camera = { ...newReplayCamera(), view: 13, subject: 4, yaw: 1, pitch: 0.4, zoom: 2 };
        r.record(0.1, a);
        r.record(0.1, b);
        const out = newReplayPose();
        assert.equal(out.camera.view, -1);
        r.sample(r.startTime + 0.025, out);
        assert.equal(out.camera.view, 12);
        assert.equal(out.camera.subject, -1);
        assert.ok(Math.abs(out.camera.yaw - 0.25) < 1e-9);
        assert.ok(Math.abs(out.camera.zoom - 1.25) < 1e-9);
        r.sample(r.endTime, out);
        assert.equal(out.camera.view, 13);
        assert.equal(out.camera.subject, 4);
    });

    it('records the free camera\'s path, cuts to another view, and carries a rebase', () => {
        const r = new FlightRecorder(10, 60);
        const cam = (view: number, x: number, look: THREE.Vector3) => {
            const p = pose(0);
            p.camera = { ...newReplayCamera(), view, eye: new THREE.Vector3(x, 5, 0), look };
            r.record(0.1, p);
        };
        cam(3, 0, new THREE.Vector3(0, 0, -1));
        cam(3, 10, new THREE.Vector3(1, 0, 0));
        cam(7, 99, new THREE.Vector3(1, 0, 0));
        const out = newReplayPose();
        r.sample(r.startTime + 0.05, out);
        assert.ok(Math.abs(out.camera.eye.x - 5) < 1e-6);
        assert.ok(Math.abs(out.camera.look.length() - 1) < 1e-9);
        assert.ok(Math.abs(out.camera.look.x + out.camera.look.z) < 1e-6); // halfway round
        r.sample(r.startTime + 0.15, out);
        assert.ok(Math.abs(out.camera.eye.x - 10) < 1e-6); // no glide across a cut
        r.rebase({
            point: (p: THREE.Vector3) => p.set(p.x - 1000, p.y, p.z),
            orientation: (q: THREE.Quaternion) => q,
            vector: (v: THREE.Vector3) => v,
        } as never);
        r.sample(r.startTime, out);
        assert.ok(Math.abs(out.camera.eye.x + 1000) < 1e-6);
    });

    it('records the control surface inputs', () => {
        const r = new FlightRecorder(10, 60);
        const a = pose(0);
        a.surfaces.yaw = -1;
        a.surfaces.fold = 0.2;
        const b = pose(10);
        b.surfaces.yaw = 1;
        b.surfaces.fold = 0.6;
        r.record(0.1, a);
        r.record(0.1, b);
        const out = newReplayPose();
        assert.ok(r.sample((r.startTime + r.endTime) / 2, out));
        assert.ok(Math.abs(out.surfaces.yaw) < 1e-9);
        assert.ok(Math.abs(out.surfaces.fold - 0.4) < 1e-9);
        // The time column must not have been overwritten by the surfaces.
        assert.ok(r.endTime > r.startTime);
    });

    it('interpolates between samples', () => {
        const r = new FlightRecorder(10, 60);
        r.record(0.1, pose(0));
        r.record(0.1, pose(10));
        const out = newReplayPose();
        assert.ok(r.sample((r.startTime + r.endTime) / 2, out));
        assert.ok(Math.abs(out.position.x - 5) < 1e-9);
        assert.equal(out.devices.gear, true);
    });

    it('slerps orientation', () => {
        const r = new FlightRecorder(10, 60);
        r.record(0.1, pose(0, 0));
        r.record(0.1, pose(0, Math.PI / 2));
        const out = newReplayPose();
        r.sample((r.startTime + r.endTime) / 2, out);
        const expected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
        assert.ok(out.quaternion.angleTo(expected) < 1e-9);
    });

    it('drops the oldest samples once full', () => {
        const r = new FlightRecorder(10, 1); // 10 slots
        for (let i = 0; i < 25; i++) r.record(0.1, pose(i));
        assert.equal(r.length, 10);
        const out = newReplayPose();
        r.sample(r.startTime, out);
        assert.equal(Math.round(out.position.x), 15);
        r.sample(r.endTime, out);
        assert.equal(Math.round(out.position.x), 24);
    });

    it('records nothing between sample ticks', () => {
        const r = new FlightRecorder(10, 60);
        for (let i = 0; i < 50; i++) r.record(0.01, pose(i));
        assert.ok(r.length >= 4 && r.length <= 6);
    });

    it('returns false when empty and clamps outside the span', () => {
        const r = new FlightRecorder(10, 60);
        const out = newReplayPose();
        assert.equal(r.sample(0, out), false);
        r.record(0.1, pose(1));
        r.record(0.1, pose(2));
        r.sample(1e6, out);
        assert.equal(Math.round(out.position.x), 2);
    });

    it('follows the recorded velocities through a turn', () => {
        // A 100 m/s circle of radius 200 m sampled at 5 Hz: the chord midpoint
        // sits ~1.6 m inside the arc; the Hermite curve should be on it.
        const r = new FlightRecorder(5, 60);
        const w = 100 / 200;
        let t = 0;
        for (let i = 0; i < 3; i++) {
            t += 0.2;
            const p = newReplayPose();
            p.position.set(200 * Math.cos(w * t), 0, 200 * Math.sin(w * t));
            p.velocity.set(-100 * Math.sin(w * t), 0, 100 * Math.cos(w * t));
            r.record(0.2, p);
        }
        const out = newReplayPose();
        const mid = r.startTime + 0.1;
        r.sample(mid, out);
        const radius = Math.hypot(out.position.x, out.position.z);
        assert.ok(Math.abs(radius - 200) < 0.05, `radius ${radius}`);
    });

    it('falls back to a straight blend when velocities do not fit', () => {
        const r = new FlightRecorder(10, 60);
        const a = pose(0);
        a.velocity.set(0, 500, 0); // nothing like the 10 m it moved
        r.record(0.1, a);
        r.record(0.1, pose(10));
        const out = newReplayPose();
        r.sample((r.startTime + r.endTime) / 2, out);
        assert.ok(Math.abs(out.position.x - 5) < 1e-9);
        assert.ok(Math.abs(out.position.y - 100) < 1e-9);
    });

    it('keeps every frame at its own rate despite jitter', () => {
        const r = new FlightRecorder(60, 60);
        for (let i = 0; i < 120; i++) r.record(i % 2 ? 0.0163 : 0.0170, pose(i));
        assert.ok(r.length >= 118, `kept ${r.length} of 120`);
    });

    it('applies a rebase to every stored pose', () => {
        const r = new FlightRecorder(10, 60);
        r.record(0.1, pose(1));
        r.record(0.1, pose(2));
        const shift = {
            point: (p: THREE.Vector3) => p.set(p.x - 1000, p.y, p.z),
            orientation: (q: THREE.Quaternion) => q,
            vector: (v: THREE.Vector3) => v,
        };
        r.rebase(shift as never);
        const out = newReplayPose();
        r.sample(r.endTime, out);
        assert.equal(Math.round(out.position.x), -998);
    });
});

describe('ReplayPlayer', () => {
    it('loops, pauses, seeks and changes speed', () => {
        const r = new FlightRecorder(10, 60);
        for (let i = 0; i < 11; i++) r.record(0.1, pose(i)); // ~1 s
        const p = new ReplayPlayer(r);
        p.start();
        assert.equal(p.time, r.startTime);
        p.advance(0.5);
        assert.ok(Math.abs(p.time - (r.startTime + 0.5)) < 1e-9);
        p.paused = true;
        p.advance(10);
        assert.ok(Math.abs(p.time - (r.startTime + 0.5)) < 1e-9);
        p.paused = false;
        p.changeSpeed(1);
        assert.equal(p.speed, 2);
        p.advance(10); // past the end -> loops
        assert.equal(p.time, r.startTime);
        p.seek(-100);
        assert.equal(p.time, r.startTime);
    });
});
