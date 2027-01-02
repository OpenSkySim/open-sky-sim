import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeEnuBasis } from './geodesy';
import { tileSides, tilesUnderDecks } from './roadBorder';
import { tileOriginWorld } from './tileMesh';

const BASIS = makeEnuBasis(52.5, 13.3, 30);
const ID = { z: 12, x: 4398, y: 853 };

describe('roadBorder', () => {
    it('has two neighbours agree on the border between them', () => {
        const east = { ...ID, x: ID.x + 1 };
        const shift = tileOriginWorld(east, 50, BASIS).sub(tileOriginWorld(ID, 50, BASIS));
        const mine = tileSides(ID, 50, BASIS)[3], theirs = tileSides(east, 50, BASIS)[2];
        mine.forEach((p, i) => {
            const q = theirs[i];
            assert.ok(Math.hypot(q[0] + shift.x - p[0], q[1] + shift.y - p[1], q[2] + shift.z - p[2]) < 0.01);
        });
    });

    it('finds the tile a deck reaches into, once, and none for a deck that stays', () => {
        const [, [x, y, z]] = tileSides(ID, 50, BASIS)[3];
        const ends = Float32Array.from([
            0, 0, 0, 1, 0, 0, 0,
            x + 20, y, z, 1, 0, 0, 0,
            x + 30, y, z, 1, 0, 0, 0,
        ]);
        const found = tilesUnderDecks(ID, ends, 50, BASIS);
        assert.deepEqual(found.map(f => f.id), [{ ...ID, x: ID.x + 1 }]);
        assert.ok(Math.abs(found[0].offset[0] - 2 * x) < 5);
        assert.deepEqual(tilesUnderDecks(ID, undefined, 50, BASIS), []);
    });
});
