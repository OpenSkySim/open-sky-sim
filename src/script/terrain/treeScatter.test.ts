import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describe, it } from 'node:test';
import { SceneMaterialManager } from '../scene/materials/materials';
import { Species, TEMPERATE_FOREST, TROPICAL_FOREST } from '../scene/vegetation/treeSprites';
import { PtmTile } from './ptm';
import { loneTreeSpecies, setTreeRangeM, sortedByScore, treeSpacingM, tropicalityAt } from './treeBillboards';
import { TileKey, tileAtLonLat } from './tiling';
import { ScatterCell, planScatter, scatterCellsPerSide } from './treeScatter';
import { radicalInverse } from './treeGenerate';

const materials = { build: () => new THREE.ShaderMaterial({ uniforms: {} }) } as unknown as SceneMaterialManager;
const textures = { tree: new THREE.Texture(), stone: new THREE.Texture() };
/** Ground metres per pixel per metre of range: a 60 degree view 1,440 px tall. */
const PIXEL_ANGLE = 2 * Math.tan(Math.PI / 6) / 1440;

/** Land triangles of the given classes and colours, each 18,000 m^2 and side by side along x unless placed. */
function tile(...tris: Array<{ cls: number; rgb?: [number, number, number]; x?: number; id?: TileKey }>): PtmTile {
    const positions: number[] = [];
    const attrs: number[] = [];
    tris.forEach(({ cls, rgb = [90, 120, 60], x }, k) => {
        x ??= k * 300;
        positions.push(x, 0, 0, x + 200, 0, 0, x, 0, 180);
        for (let c = 0; c < 3; c++) {
            attrs.push(...rgb, cls);
        }
    });
    return {
        id: tris.find(t => t.id)?.id,
        quantScale: 1,
        landPositions: new Float32Array(positions),
        landAttrs: new Uint8Array(attrs),
    } as unknown as PtmTile;
}

function built(cells: ScatterCell[], coverage = 1): THREE.InstancedMesh[] {
    return cells.flatMap(c => c.materialize(coverage).added);
}

function speciesCounts(cls: number, id?: TileKey): Map<Species, number> {
    const counts = new Map<Species, number>();
    for (const mesh of built(planScatter(tile({ cls, id }), 1, materials, textures).cells)) {
        const species = mesh.geometry.getAttribute('instanceSpecies').array;
        for (let i = 0; i < mesh.count; i++) {
            counts.set(species[i], (counts.get(species[i]) ?? 0) + 1);
        }
    }
    return counts;
}

/** A leaf-level tile at the given latitude. */
const tileAt = (lat: number): TileKey => tileAtLonLat(13, 10, lat);

describe('scatter biomes', () => {
    it('grows a forest of mangroves on mangrove, like any wood', () => {
        const counts = speciesCounts(10, tileAt(5));
        const total = [...counts.values()].reduce((a, b) => a + b, 0);
        assert.ok(total >= 85 && total <= 95, `${total} trees`);
        assert.deepEqual([...counts.keys()], [Species.MANGROVE]);
    });

    it('grows tropical forest near the equator and temperate forest beyond the tropics', () => {
        const tropical = speciesCounts(1, tileAt(3));
        assert.ok([...tropical.keys()].every(s => TROPICAL_FOREST.includes(s)), `${[...tropical.keys()]}`);
        assert.equal(new Set(tropical.keys()).size, new Set(TROPICAL_FOREST).size);
        const temperate = speciesCounts(1, tileAt(48));
        assert.ok([...temperate.keys()].every(s => TEMPERATE_FOREST.includes(s)), `${[...temperate.keys()]}`);
        assert.equal(temperate.size, TEMPERATE_FOREST.length);
    });

    it('mixes the two across the tropics\' edge', () => {
        assert.equal(tropicalityAt(0), 1);
        assert.equal(tropicalityAt(-20), 1);
        assert.equal(tropicalityAt(23.5), 0.5);
        assert.equal(tropicalityAt(27), 0);
        assert.equal(tropicalityAt(-60), 0);
        const mixed = speciesCounts(1, tileAt(23.5));
        assert.ok([...mixed.keys()].some(s => TROPICAL_FOREST.includes(s)) && [...mixed.keys()].some(s => TEMPERATE_FOREST.includes(s)));
    });

    it('makes half the lone trees on open tropical ground acacias, none in temperate ground', () => {
        let acacias = 0;
        for (let i = 0; i < 1000; i++) {
            const pick = (i + 0.5) / 1000;
            acacias += loneTreeSpecies(pick, 0.3, 1) === Species.ACACIA ? 1 : 0;
            assert.notEqual(loneTreeSpecies(pick, 0.3, 0), Species.ACACIA);
            assert.ok(TROPICAL_FOREST.includes(loneTreeSpecies(pick, 0.3, 1)) || loneTreeSpecies(pick, 0.3, 1) === Species.ACACIA);
        }
        assert.equal(acacias, 500);
    });

    it('grows sparse shrubs and the odd bush on heath, never a tree', () => {
        const counts = speciesCounts(14);
        const shrubs = counts.get(Species.SHRUB) ?? 0;
        const bushes = counts.get(Species.BUSH) ?? 0;
        assert.equal(counts.size, 2);
        assert.ok(shrubs + bushes >= 95 && shrubs + bushes <= 105, `${shrubs + bushes} plants`);
        assert.ok(bushes > 10 && bushes < shrubs, `${bushes} bushes, ${shrubs} shrubs`);
        // Thinner than scrub on the same ground.
        assert.ok(shrubs + bushes < (speciesCounts(2).get(Species.SHRUB) ?? 0) / 2);
    });

    it('grows nothing on sand or unclassified ground', () => {
        assert.equal(planScatter(tile({ cls: 12 }), 1, materials, textures).cells.length, 0);
        assert.equal(planScatter(tile({ cls: 0 }), 1, materials, textures).cells.length, 0);
    });

    it('grows no shrub, bush or tree on grass, however green, and leaves its bare patches their rocks', () => {
        const green: [number, number, number] = [60, 130, 50];
        assert.equal(built(planScatter(tile({ cls: 3, rgb: green }), 1, materials, textures).cells).length, 0);
        assert.ok(built(planScatter(tile({ cls: 13, rgb: green }), 1, materials, textures).cells).length > 0);
        const half = built(planScatter(tile({ cls: 3, rgb: [100, 104, 100] }), 1, materials, textures).cells);
        assert.equal(half.length, 1);
        assert.ok(half[0].userData.treeSizeM > 0, 'only rocks');
    });

    it('scatters rocks on bare grey ground, in a mesh of their own', () => {
        const meshes = built(planScatter(tile({ cls: 6, rgb: [128, 128, 128] }), 1, materials, textures).cells);
        assert.equal(meshes.length, 1);
        assert.ok(meshes[0].userData.treeSizeM > 0, 'rocks are cut off by size');
        assert.ok(meshes[0].count > 400, `${meshes[0].count} rocks`);
    });
});

describe('progressive scatter', () => {
    it('builds a prefix: the same instances, in the same order, however far it is built', () => {
        const plan = planScatter(tile({ cls: 1 }, { cls: 3 }, { cls: 1 }), 20, materials, textures);
        for (const cell of plan.cells) {
            cell.materialize(0.3);
            const part = cell.meshes();
            const parts = part.map(m => ({
                matrices: Array.from(m.instanceMatrix.array.slice(0, m.count * 16)),
                hash: Array.from(m.geometry.getAttribute('instanceHash').array.slice(0, m.count)),
            }));
            cell.materialize(1);
            const whole = cell.meshes();
            assert.equal(whole.length, part.length);
            whole.forEach((m, k) => {
                const n = parts[k].hash.length;
                assert.ok(n < m.count, 'a part is shorter');
                assert.deepEqual(Array.from(m.geometry.getAttribute('instanceHash').array.slice(0, n)), parts[k].hash);
                assert.deepEqual(Array.from(m.instanceMatrix.array.slice(0, n * 16)), parts[k].matrices);
            });
        }
    });

    it('grows in place, uploading only the new instances, and stops at a deadline', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        const [first] = cell.materialize(0.1).added;
        const before = first.count;
        // Room to spare: the next growth fits and keeps the mesh.
        const grown = cell.materialize(0.12);
        assert.equal(grown.added.length, 0);
        assert.equal(cell.veg, first);
        assert.ok(first.count > before);
        assert.deepEqual(first.instanceMatrix.updateRanges, [{ start: before * 16, count: (first.count - before) * 16 }]);
        // Out of room: a new mesh over bigger buffers, the old one let go of.
        const { added, removed } = cell.materialize(1);
        assert.deepEqual(removed, [first]);
        assert.equal(added[0].count, cell.count);
        // A deadline already past still makes some progress, and stops.
        const [other] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        other.materialize(1, 0);
        assert.ok(other.coverage > 0 && other.coverage < 1, `${other.coverage}`);
    });

    it('gives hashes in ascending order, spread over [0, 1)', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        const [mesh] = cell.materialize(1).added;
        const hash = mesh.geometry.getAttribute('instanceHash').array;
        for (let i = 1; i < mesh.count; i++) {
            assert.ok(hash[i] > hash[i - 1]);
        }
        assert.ok(hash[0] < 0.01 && hash[mesh.count - 1] > 0.99);
    });

    it('spreads every prefix over the triangles by their expected counts', () => {
        // Forest at 200 m^2 a tree under scrub at 60, in one patch: 3.33
        // times as many shrubs as trees.
        const [cell] = planScatter(tile({ cls: 1, x: 0 }, { cls: 2, x: 0 }), 1, materials, textures).cells;
        const [mesh] = cell.materialize(64 / cell.count).added;
        const species = mesh.geometry.getAttribute('instanceSpecies').array;
        let first = 0;
        for (let i = 0; i < mesh.count; i++) {
            first += species[i] !== Species.SHRUB ? 1 : 0;
        }
        const expected = 64 * 90 / (90 + 300);
        assert.ok(Math.abs(first - expected) <= 2, `${first} on the forest, ${expected.toFixed(1)} expected`);
    });

    it('needs less of a patch the further off it is, and builds ahead of the camera', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        let last = Infinity;
        for (const nearM of [100, 1000, 2000, 4000, 8000]) {
            const need = cell.needAt(nearM, PIXEL_ANGLE);
            assert.ok(need <= last, `${nearM} m`);
            assert.ok(cell.targetAt(nearM, PIXEL_ANGLE) >= need);
            last = need;
        }
        assert.equal(cell.needAt(100, PIXEL_ANGLE), 1);
    });

    it('needs none of a patch past the trees view range, and thins out over its last stretch', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 1, materials, textures).cells;
        setTreeRangeM(20000);
        try {
            assert.equal(cell.needAt(20001, PIXEL_ANGLE), 0);
            assert.ok(cell.needAt(19000, PIXEL_ANGLE) > 0);
            assert.ok(cell.needAt(19000, PIXEL_ANGLE) < cell.needAt(14000, PIXEL_ANGLE));
        } finally {
            setTreeRangeM(Infinity);
        }
    });

    it('thins far trees by the spacing the safety cap left, not the nominal one', () => {
        // 18,000 m^2 at 20x is 1,800 trees nominal, so a cap of 160,000 never
        // bites; a 9 km^2 forest does, to about a ninth.
        const big = {
            quantScale: 1,
            landPositions: new Float32Array([0, 0, 0, 3000, 0, 0, 0, 0, 6000]),
            landAttrs: new Uint8Array([90, 120, 60, 1, 90, 120, 60, 1, 90, 120, 60, 1]),
        } as unknown as PtmTile;
        const [small] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        const [capped] = planScatter(big, 20, materials, textures).cells;
        const [a] = small.materialize(0.01).added;
        const [b] = capped.materialize(0.001).added;
        assert.equal(a.userData.treeSpacingM, treeSpacingM(20));
        assert.ok(Math.abs(b.userData.treeSpacingM - Math.sqrt(9e6 / 160000)) < 0.01, `${b.userData.treeSpacingM} m`);
    });

    it('gives each tree mesh a point-sprite stand-in on the same instance buffers', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        const [mesh] = cell.materialize(1).added;
        const points = mesh.userData.treePoints;
        assert.ok(points.isPoints);
        assert.equal(points.geometry.getAttribute('instanceMatrix'), mesh.instanceMatrix);
        assert.equal(points.geometry.getAttribute('instanceHash'), mesh.geometry.getAttribute('instanceHash'));
    });

    it('splits coarser tiles into fewer patches', () => {
        assert.deepEqual([0, 1, 2, 3].map(scatterCellsPerSide), [4, 2, 1, 1]);
        const tris = [];
        for (let k = 0; k < 16; k++) {
            tris.push({ cls: 1, x: (k % 4) * 1000 + Math.floor(k / 4) * 0.5 });
        }
        assert.equal(planScatter(tile(...tris), 1, materials, textures, undefined, 1).cells.length, 1);
    });

    it('keeps the patch bounds, not the instances\', however little is built', () => {
        const [cell] = planScatter(tile({ cls: 1 }), 20, materials, textures).cells;
        const [mesh] = cell.materialize(0.01).added;
        assert.ok(mesh.boundingSphere!.radius >= cell.bounds.radius - 1e-9);
    });

    it('sorts indices by score, ties by index', () => {
        const scores = new Float32Array([3, 0.5, 1e6, 0, 0.5, 2.25e-7]);
        assert.deepEqual([...sortedByScore(scores)], [3, 5, 1, 4, 0, 2]);
    });

    it('mirrors the bits of the index', () => {
        assert.deepEqual([0, 1, 2, 3, 4].map(radicalInverse), [0, 0.5, 0.25, 0.75, 0.125]);
    });
});
