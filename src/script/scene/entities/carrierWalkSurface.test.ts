import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { PilotWalkController } from './pilotWalkController';

/** A flat quad x0..x1, z0..z1 at height y, as two triangles. */
function floor(x0: number, x1: number, z0: number, z1: number, y: number): number[] {
    return [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z0, x1, y, z1, x0, y, z1];
}

/** A wall in the plane x = x, from z0..z1 and y0..y1. */
function wallX(x: number, z0: number, z1: number, y0: number, y1: number): number[] {
    return [x, y0, z0, x, y1, z0, x, y1, z1, x, y0, z0, x, y1, z1, x, y0, z1];
}

/**
 * A hangar floor (y 0) under a deck (y 7) over x 0..20, z 0..20; a wall at
 * x 10 with a doorway at z 8..10; on the deck at x 30..32 a low shelter (roof
 * at y 8, too low to stand under); a stair of 0.2 m steps up from the hangar
 * floor along x 2..3 to a gallery at y 1 at z 25..30.
 */
function ship(): CarrierWalkSurface {
    const soup = [
        ...floor(0, 20, 0, 20, 0),
        ...floor(-5, 40, -5, 25, 7),
        ...wallX(10, 0, 8, 0, 7),
        ...wallX(10, 10, 20, 0, 7),
        ...floor(30, 32, 0, 2, 8),
    ];
    for (let i = 0; i < 5; i++) soup.push(...floor(2, 3, 20 + i, 21 + i, 0.2 * (i + 1)));
    soup.push(...floor(0, 5, 25, 30, 1.0));
    return new CarrierWalkSurface(soup);
}

describe('CarrierWalkSurface', () => {
    it('sorts faces into floors and walls', () => {
        const s = ship();
        assert.equal(s.wallCount, 4);
        assert.ok(s.floorCount > 4);
    });

    it('gives the floor at the pilot level, not the deck overhead', () => {
        const s = ship();
        assert.equal(s.floorAt(5, 5, 0), 0, 'in the hangar');
        assert.equal(s.floorAt(5, 5, 7), 7, 'on the deck above it');
        assert.equal(s.floorAt(5, 5, 6.7), 7, 'a step below the deck still reaches it');
        assert.ok(Number.isNaN(s.floorAt(100, 100, 0)), 'off the ship');
    });

    it('wants headroom over a floor', () => {
        const s = ship();
        // The shelter's roof is 1 m over the deck: not stood under, and not stood on from the deck.
        assert.ok(Number.isNaN(s.floorAt(31, 1, 7)));
        assert.equal(s.floorAt(35, 1, 7), 7);
    });

    it('finds walls along a move, and the doorway through them', () => {
        const s = ship();
        assert.equal(s.blocked(8, 5, 9.9, 5, 0), true, 'the wall, body radius included');
        assert.equal(s.blocked(8, 9, 12, 9, 0), false, 'through the doorway');
        assert.equal(s.blocked(8, 5, 9.9, 5, 7), false, 'the wall is under the deck, not on it');
    });

    it('reports how far a ray gets before a wall, a ceiling or a floor', () => {
        const s = ship();
        const share = s.clearShare(5, 1.5, 5, 15, 1.5, 5);
        assert.ok(Math.abs(share - 0.5) < 1e-9, `${share}`);
        assert.equal(s.clearShare(5, 1.5, 9, 15, 1.5, 9), 1);
        // Up into the deck over the hangar (y 7), and down through the hangar floor (y 0).
        assert.ok(Math.abs(s.clearShare(5, 5, 5, 5, 9, 5) - 0.5) < 1e-9);
        assert.ok(Math.abs(s.clearShare(5, 1, 5, 5, -1, 5) - 0.5) < 1e-9);
        assert.equal(s.clearShare(5, 1, 5, 5, 6, 5), 1);
    });

    it('gives the ceiling over a point', () => {
        const s = ship();
        assert.equal(s.ceilingAbove(5, 5, 0.5), 7);
        assert.equal(s.ceilingAbove(5, 5, 7.5), Infinity);
    });

    it('lets a pilot walk in the hangar, through the doorway, and up the stair', () => {
        const s = ship();
        const c = new PilotWalkController({
            groundAt: (x, z, fromY) => s.floorAt(x, z, fromY ?? Infinity),
            blocked: (x0, z0, x1, z1, y) => s.blocked(x0, z0, x1, z1, y),
        });
        c.place(5, 9, Math.PI / 2, 0); // facing +X, at the doorway's z
        assert.equal(c.y, 0, 'placed on the hangar floor, not the deck');
        for (let t = 0; t < 6; t += 1 / 60) c.update(1 / 60, { forward: 1, turn: 0, run: false });
        assert.ok(c.x > 10.5, `through the doorway: ${c.x}`);
        assert.equal(c.y, 0);

        c.place(5, 5, Math.PI / 2, 0);
        for (let t = 0; t < 4; t += 1 / 60) c.update(1 / 60, { forward: 1, turn: 0, run: false });
        assert.ok(c.x < 10 - 0.29 && c.x > 9, `stopped by the wall: ${c.x}`);

        c.place(2.5, 18, 0, 0); // facing +Z, up the stair
        for (let t = 0; t < 6; t += 1 / 60) c.update(1 / 60, { forward: 1, turn: 0, run: false });
        assert.equal(c.y, 1, `on the gallery: z ${c.z}`);
    });
});
