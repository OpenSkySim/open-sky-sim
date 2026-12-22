import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CarState, DriveInput, collideWalls, stepCar } from './playerCar';

const run = (s: CarState, input: DriveInput, seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 60) stepCar(s, input, 1 / 60);
};
const fresh = (): CarState => ({ x: 0, z: 0, heading: 0, speed: 0, wheel: 0 });

describe('stepCar', () => {
    it('drives ahead along its heading on throttle', () => {
        const s = fresh();
        run(s, { throttle: 1, steer: 0, handbrake: false }, 3);
        assert.ok(s.speed > 10, `speed ${s.speed}`);
        assert.ok(s.z > 15 && Math.abs(s.x) < 1e-6);
    });

    it('tops out at a sane speed', () => {
        const s = fresh();
        run(s, { throttle: 1, steer: 0, handbrake: false }, 120);
        assert.ok(s.speed * 3.6 > 150 && s.speed * 3.6 < 200, `${(s.speed * 3.6).toFixed(0)} km/h`);
    });

    it('brakes to a stop, then backs up slowly', () => {
        const s = { ...fresh(), speed: 20 };
        run(s, { throttle: -1, steer: 0, handbrake: false }, 2.5);
        assert.ok(s.speed <= 0);
        run(s, { throttle: -1, steer: 0, handbrake: false }, 10);
        assert.ok(s.speed < 0 && s.speed >= -8.01);
    });

    it('turns right (clockwise from above) on right steer', () => {
        const s = { ...fresh(), speed: 10 };
        run(s, { throttle: 0, steer: 1, handbrake: false }, 1);
        assert.ok(s.heading < 0);
        assert.ok(s.x < 0, 'heading +Z, right is -X');
    });

    it('rolls to a stop with nothing pressed', () => {
        const s = { ...fresh(), speed: 5 };
        run(s, { throttle: 0, steer: 0, handbrake: true }, 3);
        assert.equal(s.speed, 0);
    });
});

describe('collideWalls', () => {
    // A wall across the road 20 m ahead, x -10..10 at z = 20.
    const wall = new Float32Array([-10, 0, 20, 10, 0, 20]);
    const drive = (s: CarState, walls: Float32Array, seconds: number, maxFootY = Infinity) => {
        for (let t = 0; t < seconds; t += 1 / 60) {
            stepCar(s, { throttle: 1, steer: 0, handbrake: false }, 1 / 60);
            collideWalls(s, walls, maxFootY);
        }
    };

    it('stops the car at a wall it drives into', () => {
        const s = fresh();
        drive(s, wall, 10);
        // Nose (1.65 + 1.05 ahead of the centre) at the wall, not through it.
        assert.ok(s.z < 20 - 2.6 && s.z > 15, `z ${s.z}`);
        assert.ok(Math.abs(s.speed) < 3, `speed ${s.speed}`);
    });

    it('slides along a wall it grazes', () => {
        // Heading 30° off the wall's line, into it.
        const s: CarState = { x: 0, z: 17, heading: Math.PI / 2 - 0.5, speed: 20, wheel: 0 };
        const x0 = s.x;
        drive(s, wall, 1);
        assert.ok(s.z < 20 - 1, `z ${s.z}`);
        assert.ok(s.x - x0 > 5, `slid ${s.x - x0}`);
    });

    it('passes under a wall whose foot is above the car', () => {
        const s = fresh();
        const high = new Float32Array([-10, 5, 20, 10, 5, 20]);
        drive(s, high, 6, 1.5);
        assert.ok(s.z > 25, `z ${s.z}`);
    });
});

