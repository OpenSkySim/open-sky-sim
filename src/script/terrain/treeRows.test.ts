import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { Species } from '../scene/vegetation/treeSprites';
import { SceneMaterialManager } from '../scene/materials/materials';
import { LeafType, PtwTile, decodePtw, encodePtw } from './ptw';
import { rowPatches, rowSpecies } from './treeRows';
import { rowCells } from './treeScatter';

/** Two rows of 64 trees, 8 m apart, 1 km from each other. */
const tile = (): PtwTile => ({
    id: { z: 12, x: 4391, y: 855 }, up: [0, 1, 0],
    trees: [0, 1000].flatMap((z, row) => Array.from({ length: 64 }, (_, i) =>
        ({ x: i * 8, y: 5, z, leaf: row === 0 ? LeafType.Broad : LeafType.Needle, pick: 4 + row }))),
});

describe('tree rows', () => {
    it('round-trip through the sidecar', () => {
        assert.deepEqual(decodePtw(encodePtw(tile())), tile());
        assert.throws(() => decodePtw(encodePtw(tile()).slice(0, 100)));
    });

    it('keep a row to one species, by its leaf type', () => {
        assert.equal(rowSpecies({ leaf: LeafType.Broad, pick: 4 }, 0), Species.LINDEN);
        assert.equal(rowSpecies({ leaf: LeafType.Unknown, pick: 5 }, 0), Species.MAPLE);
        assert.equal(rowSpecies({ leaf: LeafType.Needle, pick: 5 }, 0), Species.FIR);
        assert.equal(rowSpecies({ leaf: LeafType.Broad, pick: 4 }, 1), Species.PALM);
    });

    it('plant every tree once, and thin a row evenly', () => {
        const [patch] = rowPatches(tile(), 1, 0);
        const all: number[][] = [];
        patch.emit(0, patch.count, (_rock, x, _y, z, _s, _k, _a, _b, _c, _r, _g, _bl, _al, hash) => all.push([x, z, hash]));
        assert.equal(new Set(all.map(([x, z]) => `${x},${z}`)).size, 128);
        assert.ok(all.every(([, , h], i) => i === 0 || h > all[i - 1][2]), 'in hash order');
        const quarter = all.slice(0, 32).filter(([, z]) => z === 0).map(([x]) => x).sort((a, b) => a - b);
        assert.deepEqual(quarter, Array.from({ length: 16 }, (_, i) => i * 32));
    });

    it('leave out excluded trees, and split into patches', () => {
        const patches = rowPatches(tile(), 4, 0, x => x < 100);
        assert.equal(patches.reduce((n, p) => n + p.count, 0), 128 - 2 * 13);
        assert.ok(patches.length > 2);
        assert.deepEqual(rowPatches(tile(), 4, 0, () => true), []);
    });

    it('build meshes like a scatter patch', () => {
        const materials = { build: () => new THREE.ShaderMaterial() } as unknown as SceneMaterialManager;
        const [cell] = rowCells(tile(), 1, 1, materials, { tree: new THREE.Texture() });
        assert.equal(cell.materialize(0.25).added[0].count, 32);
        cell.materialize(1);
        assert.equal(cell.veg!.count, 128);
        assert.equal(cell.coverage, 1);
        assert.equal(rowCells(tile(), 1, 1, materials, {}).length, 0, 'no atlas, no trees');
    });
});
