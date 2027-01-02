import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { SceneMaterialManager } from '../scene/materials/materials';
import { buildPatches } from './buildingBuild';
import { BuildingBuilder } from './buildingBuilder';
import { RoofForm, decodePbh, encodePbh } from './pbh';
import { PtmTile } from './ptm';
import { ScatterKeepOff, ScatterWorkerClient, scatterTests } from './scatterClient';
import { LEAF_CELLS, planScatter } from './treeScatter';
import { CoverMipper, buildCoverMips } from './coverMips';
import { scatterTileFromCover } from './coverScatter';
import { layPatches } from './scatterPatches';
import { PtxTile } from './ptx';

/** A Worker that runs its script in this process, messages cloned as a real one's are. */
class InProcessWorker {
    onmessage: ((e: { data: unknown }) => void) | undefined;
    /** By URL: a module runs once, however many workers are made of it. */
    private static readonly scripts = new Map<string, Promise<(e: { data: unknown }) => void>>();
    private readonly script: Promise<(e: { data: unknown }) => void>;

    constructor(url: URL) {
        const scope = {
            onmessage: undefined as unknown as (e: { data: unknown }) => void,
            postMessage: (data: unknown, o?: { transfer: ArrayBuffer[] }) => {
                this.onmessage?.({ data: structuredClone(data, o) });
            },
        };
        (globalThis as Record<string, unknown>).self = scope;
        this.script = InProcessWorker.scripts.get(url.href) ?? import(url.href).then(() => scope.onmessage);
        InProcessWorker.scripts.set(url.href, this.script);
        this.scope = scope;
    }

    private readonly scope: unknown;

    postMessage(data: unknown, transfer: ArrayBuffer[] = []): void {
        const copy = structuredClone(data, { transfer });
        void this.script.then(run => {
            (globalThis as Record<string, unknown>).self = this.scope;
            run({ data: copy });
        });
    }

    terminate(): void { /* nothing to stop */ }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

describe('terrain workers', () => {
    for (const still of [false, true]) it(`scatters what the main thread would, off roads and man-made ground${still ? ', on still land' : ''}`, async () => {
        (globalThis as Record<string, unknown>).Worker = InProcessWorker;
        const positions: number[] = [], attrs: number[] = [];
        for (let k = 0; k < 40; k++) {
            const x = (k % 8) * 200, z = Math.floor(k / 8) * 200;
            positions.push(x, 0, z, x + 200, 4, z, x, 0, z + 180);
            const cls = [1, 2, 6, 14][k % 4];
            for (let c = 0; c < 3; c++) attrs.push(90 + k, 120, 60, cls);
        }
        const tile = {
            id: { z: 12, x: 2200, y: 670 }, quantScale: 1,
            landPositions: new Float32Array(positions), landAttrs: new Uint8Array(attrs),
        } as unknown as PtmTile;
        const materials = { build: () => new THREE.ShaderMaterial({ uniforms: {} }) } as unknown as SceneMaterialManager;
        const textures = { tree: new THREE.Texture(), stone: new THREE.Texture() };
        const keepOff: ScatterKeepOff = {
            road: {
                quantScale: 1, positions: Int16Array.from([0, 0, 0, 0, 0, 0, 1500, 0, 900, 1500, 0, 900]),
                indices: Uint16Array.from([0, 1, 2, 1, 3, 2]), halfWidths: Uint16Array.from([200, 200, 200, 200]), directions: new Int8Array(16),
            },
        };
        const manMade = (x: number, z: number) => Math.hypot(x - 400, z - 400) < 90;
        const tests = scatterTests(keepOff);
        const here = planScatter(tile, 30, materials, textures, (x, z, y) => tests.excluded!(x, z, y) || manMade(x, z));
        const worker = new ScatterWorkerClient();
        const there = planScatter(tile, 30, materials, textures, manMade, LEAF_CELLS, undefined,
            { worker, tileId: worker.openTile(keepOff), still, local: () => tests });
        assert.equal(there.cells.length, here.cells.length);
        for (let k = 0; k < here.cells.length; k++) {
            const a = here.cells[k], b = there.cells[k];
            a.materialize(1);
            for (let i = 0; i < 50 && b.generated < b.count; i++) {
                b.materialize(1);
                await settle();
            }
            assert.equal(b.generated, b.count);
            assert.equal(b.meshes().length, a.meshes().length);
            a.meshes().forEach((m, n) => {
                const o = b.meshes()[n];
                assert.equal(o.count, m.count);
                assert.deepEqual(o.instanceMatrix.array.slice(0, m.count * 16), m.instanceMatrix.array.slice(0, m.count * 16));
                for (const [name, size] of [['instanceShade', 4], ['instanceNormal', 3], ['instanceSpecies', 1], ['instanceHash', 1]] as const) {
                    assert.deepEqual(o.geometry.getAttribute(name).array.slice(0, m.count * size),
                        m.geometry.getAttribute(name).array.slice(0, m.count * size), name);
                }
            });
        }
        assert.ok(here.cells.some(c => c.meshes().some(m => m.count > 0) && c.generated > c.meshes().reduce((s, m) => s + m.count, 0)),
            'something was kept off');
    });

    it('plans a height-only tile as the main thread would, and leaves its arrays alone', async () => {
        (globalThis as Record<string, unknown>).Worker = InProcessWorker;
        const size = 32;
        const texels = new Uint8Array(size * size * 4);
        for (let i = 0; i < size * size; i++) {
            texels.set([90 + i % 50, 120, 60, [1, 2, 6, 254][(i >> 3) % 4]], i * 4);
        }
        const ground = {
            landPositions: Int16Array.from([-1000, 0, -1000, -1000, 5, 1000, 1000, 9, 1000, -1000, 0, -1000, 1000, 9, 1000, 1000, 3, -1000]),
            landAttrs: new Uint8Array(24), quantScale: 1,
        };
        const cover = { east: { x: 1 / 2000, y: 0, z: 0 }, north: { x: 0, y: 0, z: -1 / 2000 }, k: 0, size, texels };
        const here = scatterTileFromCover(ground, cover);
        const plan = await new ScatterWorkerClient().planCover(ground, cover, 30, 2);
        assert.ok(plan && plan.layout.patches.length > 1);
        assert.deepEqual(plan.ground.landPositions, here.landPositions);
        assert.deepEqual(plan.ground.landAttrs, here.landAttrs);
        assert.deepEqual(plan.layout, layPatches(here, 30, 2));
        assert.equal(ground.landPositions.length, 18);
        assert.equal(texels.length, size * size * 4);
    });

    it('builds the mips the main thread would', async () => {
        (globalThis as Record<string, unknown>).Worker = InProcessWorker;
        const texels = Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => (i * 37) % 256);
        const tile: PtxTile = { id: { z: 10, x: 1, y: 2 }, size: 16, texels, flags: 0 };
        const made = await new CoverMipper().withMips(tile);
        assert.deepEqual(made.mips, buildCoverMips(texels, 16));
        assert.equal(made.mips![0].data, texels);
    });

    it('extrudes the buildings the main thread would', async () => {
        (globalThis as Record<string, unknown>).Worker = InProcessWorker;
        const buildings = Array.from({ length: 30 }, (_, k) => {
            const u = (k % 6) * 40, v = Math.floor(k / 6) * 40, s = 8 + k % 5;
            return {
                baseM: 0, eaveM: 6 + k % 4, ridgeM: 9 + k % 4, form: k % 2 ? RoofForm.Gabled : RoofForm.Flat,
                ridgeAngle: 0, roofTone: 1, wallTone: 2, flags: 0,
                rings: [[[u, v], [u + s, v], [u + s, v + s], [u, v + s]] as Array<[number, number]>],
            };
        });
        const raw = encodePbh({ z: 12, x: 1, y: 2 }, { a: [1, 0, 0], b: [0, 0, -1], up: [0, 1, 0] }, buildings);
        const bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
        const tile = { ...decodePbh(bytes), bytes };
        const patches = await new BuildingBuilder().build(tile);
        assert.ok(patches.length > 1 && patches.every(p => p.tris > 0));
        assert.deepEqual(patches, buildPatches(tile));
    });
});
