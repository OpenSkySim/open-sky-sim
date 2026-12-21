import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildPowerClearance, POWER_CLEARANCE_HALF_WIDTH_M } from './powerClearance';
import { MastClass, type PplMast, type PplTile } from './ppl';

const mast = (u: number, v: number, cls = MastClass.Lattice): PplMast => ({ u, v, h: 0, heading: 0, cls });
const tile = (spans: PplTile['spans']): PplTile => ({
    id: { z: 12, x: 0, y: 0 },
    frame: { origin: [0, 0, 0], a: [1, 0, 0], b: [0, 0, 1] } as unknown as PplTile['frame'],
    masts: [],
    spans,
});

describe('buildPowerClearance', () => {
    it('is nothing for a tile without lines', () => {
        assert.equal(buildPowerClearance(tile([])), undefined);
    });

    it('holds the strip along a span, by its class, and nothing past it or its ends', () => {
        const w = POWER_CLEARANCE_HALF_WIDTH_M[MastClass.Lattice];
        const inside = buildPowerClearance(tile([{ from: mast(-500, 100), to: mast(500, 100) }]))!;
        assert.equal(inside(0, 100), true);
        assert.equal(inside(300, 100 + w - 0.5), true);
        assert.equal(inside(300, 100 + w + 0.5), false);
        assert.equal(inside(500 + w + 1, 100), false);
        assert.equal(inside(-200, -300), false);
    });

    it('keeps a pole line narrow', () => {
        const near = buildPowerClearance(tile([{ from: mast(0, 0, MastClass.Pole), to: mast(0, 80, MastClass.Pole) }]))!;
        assert.equal(near(3, 40), true);
        assert.equal(near(8, 40), false);
    });
});
