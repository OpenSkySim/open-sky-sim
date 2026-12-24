import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describe, it } from 'node:test';
import { nearEdgeDistance } from '../render/opaqueOrder';
import { PagedBatch, groupMembers, landStreams, packLandPositions, sameStreams, streamsOf, weldLandGeometry } from './tilePages';

/** A land geometry as tileMesh.ts lays it out, `n` vertices. */
function landGeometry(n: number, seed = 1): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Int16Array(n * 3).map((_, i) => seed * 100 + i), 3));
    g.setAttribute('normal', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(new Int8Array(n * 4), 4), 3, 0, true));
    const attrs = new THREE.InterleavedBuffer(new Uint8Array(n * 4).fill(seed), 4);
    g.setAttribute('coverColor', new THREE.InterleavedBufferAttribute(attrs, 3, 0, true));
    g.setAttribute('coverClass', new THREE.InterleavedBufferAttribute(attrs, 1, 3, false));
    g.setAttribute('regionSize', new THREE.BufferAttribute(new Uint16Array(n).fill(40000 + seed), 1));
    return g;
}

/** Just enough GL to hold buffers, and a renderer round it. */
function fakeRenderer() {
    const buffers = new Map<object, Uint8Array>();
    const writes: object[] = [];
    let bound: object | null = null;
    const gl = {
        ARRAY_BUFFER: 1, STATIC_DRAW: 2, BYTE: 3, UNSIGNED_BYTE: 4, SHORT: 5, UNSIGNED_SHORT: 6, FLOAT: 7,
        createBuffer: () => { const b = {}; buffers.set(b, new Uint8Array(0)); return b; },
        bindBuffer: (_: number, b: object | null) => { bound = b; },
        bufferData: (_: number, size: number) => { buffers.set(bound!, new Uint8Array(size)); },
        bufferSubData: (_: number, at: number, src: Int16Array, from: number, count: number) => {
            const part = src.subarray(from, from + count);
            buffers.get(bound!)!.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), at);
            writes.push(bound!);
        },
        getExtension: () => null,
        getParameter: () => null,
        deleteBuffer: (b: object) => { buffers.delete(b); },
    };
    return { renderer: { getContext: () => gl, state: {} } as unknown as THREE.WebGLRenderer, buffers, writes };
}

function landBatch(pageVertices: number) {
    const batch = new PagedBatch(new THREE.ShaderMaterial(), { name: 'test', pageVertices, streams: landStreams, describe: () => { } });
    const fake = fakeRenderer();
    batch.use(fake.renderer);
    return { batch, buffers: fake.buffers, writes: fake.writes };
}

function pass(batch: PagedBatch, meshes: THREE.Mesh[]): void {
    batch.begin();
    meshes.forEach(m => batch.offer(m));
    batch.end();
}

/** Passes enough for every tile to have settled into a page. */
function settle(batch: PagedBatch, meshes: THREE.Mesh[]): void {
    for (let i = 0; i < 80; i++) {
        pass(batch, meshes);
    }
}

const material = new THREE.MeshBasicMaterial();

describe('groupMembers', () => {
    it('makes one draw of each vertex page and cover page, bare tiles riding along', () => {
        const m = (page: number, cover?: number) => ({ page, cover });
        const groups = groupMembers([m(1), m(1, 7), m(1, 8), m(1, 7), m(2), m(2), m(3, 7)]);
        assert.deepEqual(groups.map(g => g.map(x => `${x.page}:${x.cover ?? '-'}`)), [
            ['1:7', '1:7', '1:-'], ['1:8'], ['3:7'], ['2:-', '2:-'],
        ]);
    });
});

describe('page layouts', () => {
    it('shares one stream between attributes interleaved in one array', () => {
        const streams = streamsOf(landGeometry(3), ['position']);
        assert.deepEqual(streams.map(s => s.attributes.map(a => `${a.name}@${a.offset}`)),
            [['normal@0'], ['coverColor@0', 'coverClass@3'], ['regionSize@0']]);
        assert.ok(sameStreams(streams, streamsOf(landGeometry(9), ['position'])));
        assert.ok(!sameStreams(streams, streamsOf(landGeometry(3))));
    });

    it('packs the region size beside the position without losing its top bit', () => {
        const g = landGeometry(2);
        const out = packLandPositions(g);
        assert.deepEqual([...out.subarray(0, 3)], [100, 101, 102]);
        // As the vertex program reads it back.
        assert.equal(out[3] < 0 ? out[3] + 65536 : out[3], 40001);
    });

    it('turns down land laid out any other way', () => {
        const g = landGeometry(3);
        g.setAttribute('regionSize', new THREE.BufferAttribute(new Float32Array(3), 1));
        assert.equal(landStreams(g), undefined);
    });
});

describe('PagedBatch', () => {
    it('draws tiles by page, and hides the meshes it took', () => {
        const { batch } = landBatch(10);
        const tiles = [1, 2, 3].map(i => new THREE.Mesh(landGeometry(4, i), material));
        pass(batch, tiles);
        assert.equal(batch.stats.draws, 0, 'new tiles draw themselves');
        assert.ok(tiles.every(t => t.layers.mask === 1));
        settle(batch, tiles);
        assert.deepEqual(batch.stats, { tiles: 3, draws: 2, pages: 2, vertices: 12 });
        assert.ok(tiles.every(t => t.layers.mask === 0));
        // Not offered again: not drawn, but kept.
        pass(batch, [tiles[2]]);
        assert.deepEqual(batch.stats, { tiles: 1, draws: 1, pages: 2, vertices: 12 });
    });

    it('lets a stitched tile draw itself until it has settled again', () => {
        const { batch, buffers, writes } = landBatch(10);
        const tile = new THREE.Mesh(landGeometry(4), material);
        settle(batch, [tile]);
        const position = tile.geometry.getAttribute('position') as THREE.BufferAttribute;
        const first = () => new Int16Array([...buffers.values()][0].buffer)[0];
        assert.equal(first(), 100);
        const sent = writes.length;
        settle(batch, [tile]);
        assert.equal(writes.length, sent, 'unchanged, nothing sent');
        position.setX(0, 555);
        position.needsUpdate = true;
        pass(batch, [tile]);
        assert.equal(tile.layers.mask, 1);
        assert.equal(batch.stats.tiles, 0);
        settle(batch, [tile]);
        assert.equal(tile.layers.mask, 0);
        assert.equal(first(), 555);
    });

    it('writes one page a pass and none that was written a few passes ago', () => {
        const { batch, writes } = landBatch(40);
        const tiles: THREE.Mesh[] = [];
        const last = new Map<object, number>();
        for (let i = 0; i < 200; i++) {
            // One arrives every pass, as in fast flight.
            if (i < 100) {
                tiles.push(new THREE.Mesh(landGeometry(4, i), material));
            }
            const before = writes.length;
            pass(batch, tiles);
            const written = new Set(writes.slice(before));
            assert.ok(written.size <= 3, 'the three streams of one page');
            for (const b of written) {
                assert.ok(i - (last.get(b) ?? -Infinity) >= 8, `rested ${i - last.get(b)!} passes`);
                last.set(b, i);
            }
        }
        assert.equal(batch.stats.tiles, 100);
    });

    it("has three drop its copy of a tile it takes, and keeps the tile", () => {
        const { batch } = landBatch(10);
        const tile = new THREE.Mesh(landGeometry(4), material);
        let dropped = 0;
        tile.geometry.addEventListener('dispose', () => dropped++);
        settle(batch, [tile]);
        assert.equal(dropped, 1);
        assert.equal(batch.stats.tiles, 1);
    });

    it('draws a tile out of view neither way, and has it ready when it is back', () => {
        const { batch } = landBatch(10);
        const tile = new THREE.Mesh(landGeometry(4), material);
        for (let i = 0; i < 80; i++) {
            batch.begin();
            batch.offer(tile, false);
            batch.end();
            assert.equal(tile.layers.mask, 0);
            assert.equal(batch.stats.draws, 0);
        }
        pass(batch, [tile]);
        assert.equal(tile.layers.mask, 0);
        assert.equal(batch.stats.tiles, 1);
        // One the pages cannot take draws itself again once it is back.
        const smooth = new THREE.Mesh(landGeometry(3), material);
        smooth.geometry.setIndex([0, 1, 2]);
        batch.offer(smooth, false);
        assert.equal(smooth.layers.mask, 0);
        batch.offer(smooth);
        assert.equal(smooth.layers.mask, 1);
    });

    it('draws a tile with shared corners by index, wherever in the page it lies', () => {
        const fake = fakeRenderer();
        const batch = new PagedBatch(new THREE.ShaderMaterial(),
            { name: 'test', pageVertices: 64, streams: landStreams, weld: weldLandGeometry, describe: () => { } });
        batch.use(fake.renderer);
        // Two triangles over one edge, each with a normal of its own.
        const quad = (at: number) => {
            const g = landGeometry(6, at);
            const p = [[0, 0], [0, 9], [9, 0], [9, 0], [0, 9], [9, 9]];
            p.forEach(([x, z], v) => g.getAttribute('position').setXYZ(v, at * 100 + x, at, z));
            const words = (name: string) => (g.getAttribute(name) as THREE.InterleavedBufferAttribute).data.array;
            words('coverColor').fill(7);
            words('normal').fill(1, 0, 12).fill(2, 12, 24);
            (g.getAttribute('regionSize').array as Uint16Array).fill(0);
            return new THREE.Mesh(g, material);
        };
        const tiles = [quad(1), quad(2)];
        settle(batch, tiles);
        assert.deepEqual(batch.stats, { tiles: 2, draws: 1, pages: 1, vertices: 8 });
        const [positions, normals, , index] = [...fake.buffers.values()];
        const mesh = batch.root.children[0] as unknown as { _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array };
        tiles.forEach((tile, k) => {
            assert.equal(mesh._multiDrawCounts[k], 6);
            const drawn = new Uint32Array(index.buffer, mesh._multiDrawStarts[k], 6);
            const at = new Int16Array(positions.buffer), n = new Int8Array(normals.buffer);
            const p = tile.geometry.getAttribute('position');
            for (let t = 0; t < 6; t += 3) {
                const corners = (get: (i: number) => string) => [0, 1, 2].map(i => get(t + i)).sort();
                assert.deepEqual(corners(i => [...at.subarray(drawn[i] * 4, drawn[i] * 4 + 3)].join()),
                    corners(i => [p.getX(i), p.getY(i), p.getZ(i)].join()));
                // The fake context has no first-corner extension: the last leads.
                assert.equal(n[drawn[t + 2] * 4], t === 0 ? 1 : 2);
            }
        });
        tiles.forEach(t => t.geometry.dispose());
        assert.equal(fake.buffers.size, 0);
    });

    it("keeps a tile's own index, moved to where its corners lie", () => {
        const fake = fakeRenderer();
        const batch = new PagedBatch(new THREE.ShaderMaterial(),
            { name: 'test', pageVertices: 64, streams: streamsOf, indexed: true, describe: () => { } });
        batch.use(fake.renderer);
        const own = [0, 1, 2, 2, 1, 3];
        const tiles = [1, 2].map(i => {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12).map((_, k) => i * 100 + k), 3));
            g.setIndex(own);
            return new THREE.Mesh(g, material);
        });
        settle(batch, tiles);
        assert.equal(batch.stats.tiles, 2);
        assert.equal(batch.stats.draws, 1);
        const [positions, index] = [...fake.buffers.values()];
        const at = new Float32Array(positions.buffer);
        const mesh = batch.root.children[0] as unknown as { _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array };
        tiles.forEach((_, k) => {
            assert.equal(mesh._multiDrawCounts[k], own.length);
            const drawn = [...new Uint32Array(index.buffer, mesh._multiDrawStarts[k], own.length)];
            assert.deepEqual(drawn.map(v => at[v * 3]), own.map(v => (k + 1) * 100 + v * 3));
        });
    });

    it('frees a page when its last tile is disposed', () => {
        const { batch, buffers } = landBatch(8);
        const tiles = [1, 2, 3].map(i => new THREE.Mesh(landGeometry(4, i), material));
        settle(batch, tiles);
        assert.equal(buffers.size, 6);
        tiles[0].geometry.dispose();
        assert.equal(batch.stats.pages, 2);
        tiles[2].geometry.dispose();
        assert.equal(batch.stats.pages, 1);
        assert.equal(buffers.size, 3);
        // The hole is used again.
        settle(batch, [tiles[1], new THREE.Mesh(landGeometry(4, 9), material)]);
        assert.equal(batch.stats.pages, 1);
    });

    it('leaves indexed land, and everything when off, to draw itself', () => {
        const { batch } = landBatch(10);
        const smooth = new THREE.Mesh(landGeometry(3), material);
        smooth.geometry.setIndex([0, 1, 2]);
        const tile = new THREE.Mesh(landGeometry(3), material);
        settle(batch, [smooth, tile]);
        assert.equal(smooth.layers.mask, 1);
        assert.equal(tile.layers.mask, 0);
        batch.enabled = false;
        pass(batch, [smooth, tile]);
        assert.equal(tile.layers.mask, 1);
        assert.equal(batch.stats.draws, 0);
    });
});

describe('PagedBatch order', () => {
    it('draws a page\'s tiles nearest first, and is sorted by the nearest', () => {
        const { batch } = landBatch(100);
        const tiles = [900, 100, 500].map((z, i) => {
            const g = landGeometry(3, i + 1);
            g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);
            const mesh = new THREE.Mesh(g, material);
            mesh.position.z = -z;
            mesh.updateMatrixWorld();
            return mesh;
        });
        settle(batch, tiles);
        const draw = (batch as unknown as { draws: { mesh: THREE.Mesh; members: { mesh: THREE.Object3D; start: number; block: { start: number; indexStart: number } }[] }[] }).draws[0];
        assert.equal(nearEdgeDistance(draw.mesh, draw.mesh.geometry), 90);
        assert.deepEqual(draw.members.map(m => m.mesh.position.z), [-100, -500, -900]);
        const starts = (draw.mesh as unknown as { _multiDrawStarts: Int32Array })._multiDrawStarts;
        assert.deepEqual([...starts.subarray(0, 3)], draw.members.map(m => m.block.start + m.start));
    });
});
