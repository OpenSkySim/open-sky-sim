import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PILOT_RUN_SPEED_MPS, PILOT_WALK_SPEED_MPS } from './pilotWalk';
import { insideObstacle, PilotWalkController, WalkWorld } from './pilotWalkController';

const FLAT: WalkWorld = { groundAt: () => 10 };
const DT = 1 / 60;

function run(c: PilotWalkController, seconds: number, forward = 1, turn = 0, runHeld = false): void {
    for (let t = 0; t < seconds; t += DT) c.update(DT, { forward, turn, run: runHeld });
}

describe('PilotWalkController', () => {
    it('stands on the ground where placed', () => {
        const c = new PilotWalkController(FLAT);
        c.place(3, 4, 0);
        assert.equal(c.y, 10);
        assert.equal(c.groundSpeed, 0);
    });

    it('walks and runs along its heading at the clip speeds', () => {
        const c = new PilotWalkController(FLAT);
        c.place(0, 0, 0); // facing +Z
        run(c, 2);
        assert.ok(Math.abs(c.speed - PILOT_WALK_SPEED_MPS) < 1e-6);
        assert.ok(c.z > 2 && Math.abs(c.x) < 1e-9, `${c.x}, ${c.z}`);
        run(c, 2, 1, 0, true);
        assert.ok(Math.abs(c.speed - PILOT_RUN_SPEED_MPS) < 1e-6);
        run(c, 2, 0);
        assert.equal(c.speed, 0, 'stops when let go');
    });

    it('turns on the spot and walks the new way', () => {
        const c = new PilotWalkController(FLAT);
        c.place(0, 0, 0);
        run(c, 0.6, 0, 1); // 90° left at 150°/s
        assert.ok(Math.abs(c.heading - Math.PI / 2) < 0.05, `${c.heading}`);
        run(c, 2);
        assert.ok(c.x > 2 && Math.abs(c.z) < 0.1, `${c.x}, ${c.z}`);
    });

    it('steps up a kerb but not a wall', () => {
        const kerb: WalkWorld = { groundAt: (_x, z) => (z > 1 ? 10.15 : 10) };
        const c = new PilotWalkController(kerb);
        c.place(0, 0, 0);
        run(c, 2);
        assert.ok(c.z > 2 && c.y === 10.15, 'up the kerb');

        const wall: WalkWorld = { groundAt: (_x, z) => (z > 1 ? 14 : 10) };
        const w = new PilotWalkController(wall);
        w.place(0, 0, 0);
        run(w, 2);
        assert.ok(w.z < 1 && w.y === 10, `stopped at the wall: ${w.z}`);
        assert.ok(w.blocked);
    });

    it('does not walk up a steep bank or off a high edge', () => {
        const bank: WalkWorld = { groundAt: (_x, z) => 10 + Math.max(0, z - 1) * 1.5 };
        const b = new PilotWalkController(bank);
        b.place(0, 0, 0);
        run(b, 3);
        assert.ok(b.y < 10.2, `${b.y}`);

        const roof: WalkWorld = { groundAt: (_x, z) => (z > 1 ? 4 : 10) };
        const r = new PilotWalkController(roof);
        r.place(0, 0, 0);
        run(r, 2);
        assert.ok(r.z < 1 && r.y === 10, 'held at the edge');
    });

    it('keeps out of water', () => {
        const c = new PilotWalkController({ groundAt: () => 0, isWater: (_x, z) => z > 1 });
        c.place(0, 0, 0);
        run(c, 3);
        assert.ok(c.z <= 1);
    });

    it('slides along a wall met at an angle', () => {
        const wall: WalkWorld = { groundAt: (x) => (x > 1 ? 14 : 10) };
        const c = new PilotWalkController(wall);
        c.place(0, 0, Math.PI / 4); // heading into the wall, 45° off it
        run(c, 3);
        assert.ok(c.x <= 1 && c.z > 2, `${c.x}, ${c.z}`);
    });

    it('keeps out of an obstacle box and can leave one it starts in', () => {
        const jet = { x: 0, z: 5, heading: 0, halfWidth: 1, halfLength: 3 };
        const c = new PilotWalkController({ ...FLAT, obstacles: [jet] });
        c.place(0, 0, 0);
        run(c, 3);
        assert.ok(c.z < 5 - 3 - 0.29, `${c.z}`);

        const inside = new PilotWalkController({ ...FLAT, obstacles: [jet] });
        inside.place(0, 5, Math.PI / 2);
        run(inside, 3);
        assert.ok(!insideObstacle(jet, inside.x, inside.z, 0.3), 'walked out');
    });

    it('walks over an obstacle that stands a deck below', () => {
        const jet = { x: 0, z: 5, heading: 0, halfWidth: 1, halfLength: 3, level: -9 };
        const c = new PilotWalkController({ ...FLAT, obstacles: [jet] });
        c.place(0, 0, 0);
        run(c, 10);
        assert.ok(c.z > 8, `${c.z}`);
    });
});

describe('insideObstacle', () => {
    it('turns with the box heading', () => {
        const box = { x: 0, z: 0, heading: Math.PI / 2, halfWidth: 1, halfLength: 4 }; // long axis along +X
        assert.ok(insideObstacle(box, 3.5, 0, 0));
        assert.ok(!insideObstacle(box, 0, 3.5, 0));
    });
});
