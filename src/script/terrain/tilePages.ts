/**
 * Draw-call batching for the two layers that are too big for a TileBatch's
 * arena (tileBatch.ts): the land itself, and the far trees' points.
 *
 * A drawn tile's land is some twenty thousand unindexed vertices, over a
 * hundred megabytes a view. An arena that grows would copy all of it at every
 * growth, and hold it on the CPU a second time. Here the vertices go straight
 * from the tile's own arrays into raw GL buffers of a fixed size (pages):
 * nothing is ever moved, and a page is freed when its last tile leaves. A
 * tile draws itself until it has settled (SETTLE_PASSES), then moves into a
 * page and three's copy of it goes. A draw is one page's tiles in one
 * multi-draw.
 *
 * What a tile's own draw set as uniforms (its matrix, LOD dissolve, cover
 * texture frame) is a row of a texture that the vertex program reads by
 * gl_DrawID (TILE_DRAW_PARS_VERTEX in shaders/tileBatch.ts). The cover
 * textures themselves are layers of array textures (CoverPages): a sampler
 * cannot change inside a draw, so a draw is really one vertex page with one
 * cover page.
 */

import * as THREE from 'three';
import { nearEdgeDistance } from '../render/opaqueOrder';
import { TILE_DRAW_TEXELS } from '../scene/materials/shaders/tileBatch';
import { LandWeld, weldLand } from './landWeld';
import { RangeAllocator } from './tileBatch';

/** Floats of a draw's row. */
export const TILE_DRAW_FLOATS = TILE_DRAW_TEXELS * 4;
const DRAW_TEXTURE_WIDTH = 256;
const DRAWS_PER_ROW = DRAW_TEXTURE_WIDTH / TILE_DRAW_TEXELS;

type TypedArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array;
type AnyAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type Backing = THREE.BufferAttribute | THREE.InterleavedBuffer;

function backingOf(attr: AnyAttribute): Backing {
    return (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
        ? (attr as THREE.InterleavedBufferAttribute).data : attr as THREE.BufferAttribute;
}

function strideOf(b: Backing): number {
    return (b as THREE.InterleavedBuffer).isInterleavedBuffer
        ? (b as THREE.InterleavedBuffer).stride : (b as THREE.BufferAttribute).itemSize;
}

/** One GL buffer of a page, and which attributes read it. */
export interface Stream {
    /** The attribute whose backing array fills the stream. */
    from: string;
    /** Fills it instead. */
    pack?: (geometry: THREE.BufferGeometry) => TypedArray;
    ctor: new (n: number) => TypedArray;
    /** Array elements per vertex. */
    stride: number;
    attributes: Array<{ name: string; itemSize: number; offset: number; normalized: boolean }>;
}

/** The streams of a geometry: attributes interleaved in one array share one. */
export function streamsOf(geometry: THREE.BufferGeometry, skip: readonly string[] = []): Stream[] {
    const byBacking = new Map<Backing, Stream>();
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (skip.includes(name)) {
            continue;
        }
        const attr = attribute as AnyAttribute;
        const backing = backingOf(attr);
        let s = byBacking.get(backing);
        if (!s) {
            s = {
                from: name, stride: strideOf(backing), attributes: [],
                ctor: (backing.array as TypedArray).constructor as Stream['ctor'],
            };
            byBacking.set(backing, s);
        }
        s.attributes.push({
            name, itemSize: attr.itemSize, normalized: attr.normalized,
            offset: (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
                ? (attr as THREE.InterleavedBufferAttribute).offset : 0,
        });
    }
    return [...byBacking.values()];
}

/**
 * A land geometry's streams, or undefined for one laid out otherwise.
 *
 * Four-part attributes only. Direct3D has no three-part byte or short
 * formats, so the driver layer under WebGL on Windows (ANGLE) keeps a
 * converted copy of a buffer read that way and redoes it after a write, and
 * a page is written whenever a tile arrives. So position carries the region
 * size as its fourth short (terrainVP reads it back unsigned), and the
 * colour its class.
 */
export function landStreams(geometry: THREE.BufferGeometry): Stream[] | undefined {
    const position = geometry.getAttribute('position') as AnyAttribute | undefined;
    const region = geometry.getAttribute('regionSize') as AnyAttribute | undefined;
    const four = (name: string, ctor: unknown): boolean => {
        const a = geometry.getAttribute(name) as THREE.InterleavedBufferAttribute | undefined;
        return a?.isInterleavedBufferAttribute === true && a.offset === 0 && a.normalized
            && a.data.stride === 4 && a.data.array instanceof (ctor as typeof Int8Array);
    };
    if (!position || !region || !(position.array instanceof Int16Array) || !(region.array instanceof Uint16Array)
        || !four('normal', Int8Array) || !four('coverColor', Uint8Array)) {
        return undefined;
    }
    return [{
        from: 'position', ctor: Int16Array, stride: 4, pack: packLandPositions,
        attributes: [
            { name: 'position', itemSize: 4, offset: 0, normalized: false },
            { name: 'positionAndRegion', itemSize: 4, offset: 0, normalized: false },
        ],
    }, {
        from: 'normal', ctor: Int8Array, stride: 4,
        attributes: [{ name: 'normal', itemSize: 4, offset: 0, normalized: true }],
    }, {
        from: 'coverColor', ctor: Uint8Array, stride: 4,
        attributes: [{ name: 'coverTexel', itemSize: 4, offset: 0, normalized: true }],
    }];
}

let packed = new Int16Array(0);

/** Positions with the region size as the fourth short, its bits kept. Valid until the next call. */
export function packLandPositions(geometry: THREE.BufferGeometry): Int16Array {
    const position = geometry.getAttribute('position').array as Int16Array;
    const region = geometry.getAttribute('regionSize').array as Uint16Array;
    const n = geometry.getAttribute('position').count;
    if (packed.length < n * 4) {
        packed = new Int16Array(n * 4);
    }
    for (let v = 0, p = 0, o = 0; v < n; v++) {
        packed[o++] = position[p++];
        packed[o++] = position[p++];
        packed[o++] = position[p++];
        packed[o++] = region[v];
    }
    return packed;
}

/** The shared corners of a land geometry with landStreams; see landWeld.ts. */
export function weldLandGeometry(geometry: THREE.BufferGeometry, leaderLast: boolean): LandWeld {
    const array = (name: string) => backingOf(geometry.getAttribute(name) as AnyAttribute).array;
    return weldLand(array('position') as Int16Array, array('normal') as Int8Array, array('coverColor') as Uint8Array,
        array('regionSize') as Uint16Array, leaderLast);
}

const gathered = new Map<Stream['ctor'], TypedArray>();

/** The vertices `source` names, out of `array`. Valid until the next call for its type. */
function gather(array: TypedArray, stride: number, source: Int32Array, count: number): TypedArray {
    const ctor = array.constructor as Stream['ctor'];
    let out = gathered.get(ctor);
    if (!out || out.length < count * stride) {
        gathered.set(ctor, out = new ctor(count * stride * 2));
    }
    for (let i = 0, o = 0; i < count; i++) {
        for (let k = 0, at = source[i] * stride; k < stride; k++) {
            out[o++] = array[at++];
        }
    }
    return out;
}

/** Whether a geometry with streams `b` can go into pages laid out as `a`. */
export function sameStreams(a: readonly Stream[], b: readonly Stream[]): boolean {
    return a.length === b.length && a.every((s, i) => {
        const o = b[i];
        return s.ctor === o.ctor && s.stride === o.stride && s.attributes.length === o.attributes.length
            && s.attributes.every((x, k) => {
                const y = o.attributes[k];
                return x.name === y.name && x.itemSize === y.itemSize && x.offset === y.offset && x.normalized === y.normalized;
            });
    });
}

function glTypeOf(gl: WebGL2RenderingContext, ctor: Stream['ctor']): number {
    switch (ctor as unknown) {
        case Int8Array: return gl.BYTE;
        case Uint8Array: return gl.UNSIGNED_BYTE;
        case Int16Array: return gl.SHORT;
        case Uint16Array: return gl.UNSIGNED_SHORT;
        case Int32Array: return gl.INT;
        case Uint32Array: return gl.UNSIGNED_INT;
        default: return gl.FLOAT;
    }
}

function bytesOf(ctor: Stream['ctor']): number {
    return (ctor as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT;
}

/** The parts of three's state tracker that raw GL calls must go through. */
interface TrackedState {
    bindTexture(target: number, texture: WebGLTexture | null): void;
    pixelStorei(name: number, value: number | boolean): void;
}

/** A fixed run of vertices on the GPU, shared by the tiles whose blocks are in it. */
class VertexPage {
    readonly space: RangeAllocator;
    readonly geometry = new THREE.BufferGeometry();
    private readonly buffers: WebGLBuffer[] = [];
    /** Indices into the page's vertices, for tiles that share corners. */
    readonly indexSpace: RangeAllocator | undefined;
    private readonly indexBuffer: WebGLBuffer | undefined;
    blocks = 0;
    /** The pass it was last written in. */
    writtenIn = -Infinity;

    constructor(private readonly gl: WebGL2RenderingContext, readonly id: number,
        readonly streams: readonly Stream[], capacity: number, indexCapacity = 0) {
        this.space = new RangeAllocator(capacity);
        for (const s of streams) {
            const buffer = gl.createBuffer()!;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, capacity * s.stride * bytesOf(s.ctor), gl.STATIC_DRAW);
            this.buffers.push(buffer);
            const raw = new THREE.GLBufferAttribute(buffer, glTypeOf(gl, s.ctor), s.stride, bytesOf(s.ctor) as 1 | 2 | 4, capacity);
            // An InterleavedBuffer as far as three's binding code looks at one.
            (raw as unknown as { stride: number }).stride = s.stride;
            for (const a of s.attributes) {
                this.geometry.setAttribute(a.name,
                    new THREE.InterleavedBufferAttribute(raw as unknown as THREE.InterleavedBuffer, a.itemSize, a.offset, a.normalized));
            }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        // three skips a draw without an end; the multi-draw has its own ranges.
        this.geometry.setDrawRange(0, indexCapacity || capacity);
        if (indexCapacity > 0) {
            this.indexSpace = new RangeAllocator(indexCapacity);
            this.indexBuffer = gl.createBuffer()!;
            // WebGL holds a buffer to the kind its first binding made it. The
            // index binding belongs to whichever vertex array three has bound,
            // so that one is put back, and the writes go another way.
            const theirs = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, theirs);
            gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.indexBuffer);
            gl.bufferData(gl.COPY_WRITE_BUFFER, indexCapacity * 4, gl.STATIC_DRAW);
            gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
            this.buffers.push(this.indexBuffer);
            this.geometry.setIndex(new THREE.GLBufferAttribute(
                this.indexBuffer, gl.UNSIGNED_INT, 1, 4, indexCapacity) as unknown as THREE.BufferAttribute);
        }
        // Never computed (raw buffers, tiles in their own frames): see TileBatch.growArena.
        this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, -1e8, 0), 0);
    }

    write(stream: number, start: number, count: number, array: TypedArray): void {
        const s = this.streams[stream];
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[stream]);
        gl.bufferSubData(gl.ARRAY_BUFFER, start * s.stride * bytesOf(s.ctor), array, 0, count * s.stride);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    writeIndices(start: number, count: number, array: Uint32Array): void {
        const gl = this.gl;
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.indexBuffer!);
        gl.bufferSubData(gl.COPY_WRITE_BUFFER, start * 4, array, 0, count);
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
    }

    /** Room for a tile, or undefined. */
    alloc(vertices: number, indices: number): { start: number; indexStart: number } | undefined {
        const start = this.space.alloc(vertices);
        if (start < 0) {
            return undefined;
        }
        const indexStart = this.indexSpace?.alloc(indices) ?? 0;
        if (indexStart < 0) {
            this.space.release(start, vertices);
            return undefined;
        }
        return { start, indexStart };
    }

    free(at: { start: number; indexStart: number }, vertices: number, indices: number): void {
        this.space.release(at.start, vertices);
        this.indexSpace?.release(at.indexStart, indices);
    }

    dispose(): void {
        // three deletes the raw buffers with the geometry's attributes if it
        // has drawn them; deleting one twice is no error.
        this.geometry.dispose();
        for (const b of this.buffers) {
            this.gl.deleteBuffer(b);
        }
    }
}

interface Block {
    page: VertexPage;
    start: number;
    /** Its first index in the page, where it has any. */
    indexStart: number;
    /** Vertices kept in the page. */
    held: number;
    /** What the tile's own draw counts: its indices, or its vertices without any. */
    count: number;
    /** The geometry's version (versionOf) it holds. */
    version: number;
}

/**
 * Passes a tile's vertices stay as they are before it goes into a page, and
 * passes between two writes to a page.
 *
 * A write to a page (bufferSubData) that queued frames still draw from makes
 * Direct3D wait for the GPU to get through them, 30 to 70 ms with the
 * browser's whole GPU process stopped: about three times a second over the
 * Caucasus when every arrival, stitched seam and grown tree went straight in.
 * A tile's own buffers have no such trouble, so it draws itself until it has
 * settled, and a page rests for longer than the frame queue is deep.
 */
const SETTLE_PASSES = 30;
const PAGE_REST_PASSES = 8;

/** Main-thread time a pass may spend sharing corners, ms; about 1 a tile. */
const WELD_MS = 1.5;

/** Room in a page of shared corners: a corner is kept about once a triangle. */
const INDICES_PER_VERTEX = 3;

/**
 * Layers of one cover array texture. Few, for the first write into a new
 * page has the driver clear all of it, ~0.7 ms a 512-texel layer on an
 * integrated GPU: 22 ms for 32 of them, a dropped frame, against 6 for these.
 */
const COVER_PAGE_LAYERS = 8;

/** An array texture of cover rasters, one size, one tile a layer. */
class CoverPage {
    readonly texture: THREE.ExternalTexture;
    readonly free: number[] = Array.from({ length: COVER_PAGE_LAYERS }, (_, i) => COVER_PAGE_LAYERS - 1 - i);
    private readonly raw: WebGLTexture;

    constructor(private readonly gl: WebGL2RenderingContext, private readonly state: TrackedState,
        readonly id: number, readonly size: number, readonly levels: number) {
        this.raw = gl.createTexture()!;
        const target = gl.TEXTURE_2D_ARRAY;
        state.bindTexture(target, this.raw);
        gl.texStorage3D(target, levels, gl.RGBA8, size, size, COVER_PAGE_LAYERS);
        // As buildCoverTexture samples a tile's own.
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        state.bindTexture(target, null);
        this.texture = new THREE.ExternalTexture(this.raw);
    }

    write(layer: number, texture: THREE.DataTexture): void {
        const gl = this.gl;
        const target = gl.TEXTURE_2D_ARRAY;
        this.state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        this.state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        this.state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        this.state.bindTexture(target, this.raw);
        (texture.mipmaps as Array<{ data: Uint8Array; width: number; height: number }>).forEach((m, level) => {
            gl.texSubImage3D(target, level, 0, 0, layer, m.width, m.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, m.data);
        });
        this.state.bindTexture(target, null);
    }

    dispose(): void {
        this.texture.dispose();
        this.gl.deleteTexture(this.raw);
    }
}

/** A tile's cover raster on the GPU. */
export interface CoverLayer {
    page: CoverPage;
    layer: number;
}

/** Every batched tile's cover raster, as a layer of an array of its size. */
class CoverPages {
    private readonly layers = new Map<THREE.DataTexture, CoverLayer>();
    private pages: CoverPage[] = [];
    private nextId = 1;

    layerOf(gl: WebGL2RenderingContext, state: TrackedState, texture: THREE.DataTexture): CoverLayer {
        let at = this.layers.get(texture);
        if (at) {
            return at;
        }
        const size = texture.image.width;
        const levels = texture.mipmaps!.length;
        let page = this.pages.find(p => p.size === size && p.levels === levels && p.free.length > 0);
        if (!page) {
            page = new CoverPage(gl, state, this.nextId++, size, levels);
            this.pages.push(page);
        }
        at = { page, layer: page.free.pop()! };
        page.write(at.layer, texture);
        this.layers.set(texture, at);
        const release = () => {
            texture.removeEventListener('dispose', release);
            this.release(texture);
        };
        texture.addEventListener('dispose', release);
        return at;
    }

    private release(texture: THREE.DataTexture): void {
        const at = this.layers.get(texture);
        if (!at) {
            return;
        }
        this.layers.delete(texture);
        at.page.free.push(at.layer);
        if (at.page.free.length === COVER_PAGE_LAYERS) {
            this.pages = this.pages.filter(p => p !== at.page);
            at.page.dispose();
        }
    }
}

interface Member {
    mesh: THREE.Object3D;
    block: Block;
    start: number;
    count: number;
    cover: CoverLayer | undefined;
    /** Near edge from the camera, once sorted (sortDraw). */
    nearM?: number;
}

/** One multi-draw: a vertex page with a cover page. */
interface Draw {
    mesh: THREE.Mesh | THREE.Points;
    members: Member[];
    cover: CoverPage | undefined;
    base: number;
}

export interface PagedBatchOptions {
    name: string;
    /** Vertices of a page; a bigger tile gets a page of its own size. */
    pageVertices: number;
    points?: boolean;
    /** The pages' layout, if not the geometry's own; undefined for a geometry that cannot be packed. */
    streams?: (geometry: THREE.BufferGeometry) => Stream[] | undefined;
    /** Share a geometry's corners on its way into a page, which then draws by index. */
    weld?: (geometry: THREE.BufferGeometry, leaderLast: boolean) => LandWeld;
    /** The geometries have an index of their own, which the pages keep. */
    indexed?: boolean;
    /** Attributes the program does not read. */
    skip?: readonly string[];
    /** The cover raster a mesh is drawn with, if any. */
    coverOf?: (mesh: THREE.Object3D) => THREE.DataTexture | undefined;
    /** Fill a draw's row after its matrix: `out[at]` on, TILE_DRAW_FLOATS - 16 floats. */
    describe: (mesh: THREE.Object3D, layer: number, out: Float32Array, at: number) => void;
}

/**
 * Which draw each member goes in: one for each pair of vertex page and cover
 * page. A tile without a cover raster rides along in any draw of its page.
 */
export function groupMembers<M extends { page: number; cover: number | undefined }>(members: readonly M[]): M[][] {
    const groups = new Map<number, Map<number, M[]>>();
    const bare: M[] = [];
    for (const m of members) {
        if (m.cover === undefined) {
            bare.push(m);
            continue;
        }
        let page = groups.get(m.page);
        if (!page) {
            groups.set(m.page, page = new Map());
        }
        const g = page.get(m.cover);
        if (g) {
            g.push(m);
        } else {
            page.set(m.cover, [m]);
        }
    }
    for (const m of bare) {
        let page = groups.get(m.page);
        if (!page) {
            groups.set(m.page, page = new Map([[-1, []]]));
        }
        (page.values().next().value as M[]).push(m);
    }
    return [...groups.values()].flatMap(p => [...p.values()]);
}

/** One material's tiles, in as few multi-draws as their pages allow. Per pass: begin, offer, end. */
export class PagedBatch {
    readonly root = new THREE.Group();
    private readonly material: THREE.ShaderMaterial;
    private materialVersion = -1;
    private renderer: THREE.WebGLRenderer | undefined;
    private streams: Stream[] | undefined;
    private pages: VertexPage[] = [];
    private nextPage = 1;
    private readonly blocks = new Map<Backing, Block>();
    private readonly unfit = new WeakSet<THREE.BufferGeometry>();
    /** Tiles outside the pages: the version last seen, the pass it was new in, and its corners once shared. */
    private readonly settling = new WeakMap<THREE.BufferGeometry, { version: number; since: number; weld?: LandWeld }>();
    /** Time this pass has spent sharing corners, ms. */
    private weldMs = 0;
    /** Geometries whose disposal frees their block. */
    private readonly watched = new WeakSet<THREE.BufferGeometry>();
    private pass = 0;
    /** The one page written in this pass, for a write has the driver copy all of it. */
    private open: VertexPage | undefined;
    /** Set while three is told to drop its copy of a tile the pages now hold. */
    private moving = false;
    private readonly covers = new CoverPages();
    private members: Member[] = [];
    private readonly draws: Draw[] = [];
    private rows: THREE.DataTexture;
    private rowsWritten = false;
    private firstLeads: boolean | undefined;
    enabled = true;

    constructor(readonly source: THREE.ShaderMaterial, private readonly opts: PagedBatchOptions) {
        this.root.name = opts.name;
        this.root.matrixAutoUpdate = false;
        this.material = source.clone();
        this.syncMaterial();
        this.rows = PagedBatch.makeRows(64);
    }

    /** The GL context comes with the first draw; until then tiles draw on their own. */
    use(renderer: THREE.WebGLRenderer): void {
        this.renderer = renderer;
    }

    begin(): void {
        this.pass++;
        this.open = undefined;
        this.weldMs = 0;
        this.members = [];
        this.rowsWritten = false;
        for (const d of this.draws) {
            d.mesh.visible = false;
            d.members = [];
        }
    }

    /**
     * Draw `mesh` with this pass's batch; one that cannot be goes on drawing
     * itself. One not `inView` is drawn neither way, but still settles into a
     * page, to be there when the view turns to it.
     */
    offer(mesh: THREE.Mesh | THREE.Points | undefined, inView = true): void {
        if (!mesh || !mesh.visible) {
            return;
        }
        const batched = this.enabled && this.add(mesh, inView);
        if (batched || !inView) {
            if (!mesh.userData.tileBatched) {
                mesh.layers.disableAll();
                mesh.userData.tileBatched = true;
            }
        } else if (mesh.userData.tileBatched) {
            mesh.layers.enable(0);
            mesh.userData.tileBatched = false;
        }
    }

    private add(mesh: THREE.Mesh | THREE.Points, inView: boolean): boolean {
        const geometry = mesh.geometry as THREE.BufferGeometry;
        if (!this.renderer || !geometry.getIndex() !== !this.opts.indexed || this.unfit.has(geometry)) {
            return false;
        }
        const block = this.blockOf(geometry);
        if (!block) {
            return false;
        }
        const start = this.opts.points ? 0 : geometry.drawRange.start;
        const count = this.opts.points ? block.count : Math.min(block.count - start, geometry.drawRange.count);
        if (count <= 0) {
            return true;
        }
        const texture = this.opts.coverOf?.(mesh);
        const cover = texture && this.covers.layerOf(this.renderer.getContext() as WebGL2RenderingContext, this.trackedState(), texture);
        if (inView) {
            this.members.push({ mesh, block, start, count, cover });
        }
        return true;
    }

    /** Sort what was offered into draws. */
    end(): void {
        const groups = groupMembers(this.members.map(m => ({ m, page: m.block.page.id, cover: m.cover?.page.id })));
        let base = 0;
        groups.forEach((g, i) => {
            const d = this.draws[i] ?? this.makeDraw();
            d.members = g.map(x => x.m);
            d.cover = d.members.find(m => m.cover)?.cover?.page;
            d.base = base;
            base += g.length;
            d.mesh.geometry = d.members[0].block.page.geometry;
            d.mesh.visible = true;
            const flags = d.mesh as unknown as { _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array; _multiDrawCount: number };
            if (flags._multiDrawStarts.length < g.length) {
                flags._multiDrawStarts = new Int32Array(g.length * 2);
                flags._multiDrawCounts = new Int32Array(g.length * 2);
            }
            this.fillRanges(d);
            flags._multiDrawCount = g.length;
        });
        if (base > this.rows.image.height * DRAWS_PER_ROW) {
            this.rows.dispose();
            this.rows = PagedBatch.makeRows(base * 2);
        }
    }

    private fillRanges(d: Draw): void {
        const flags = d.mesh as unknown as { _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array };
        d.members.forEach((m, k) => {
            // Indexed, three passes these on as bytes into the index.
            flags._multiDrawStarts[k] = this.opts.weld || this.opts.indexed ? (m.block.indexStart + m.start) * 4 : m.block.start + m.start;
            flags._multiDrawCounts[k] = m.count;
        });
    }

    /**
     * Put a draw's tiles nearest first, for the GPU to throw away what they
     * hide (NearFirstOpaqueSort), and say where the draw itself belongs. Asked
     * for in the pass's own sort, when the matrices are relative to the camera
     * and before writeRows.
     */
    private sortDraw(d: Draw): number {
        for (const m of d.members) {
            m.nearM = nearEdgeDistance(m.mesh, (m.mesh as THREE.Mesh).geometry);
        }
        d.members.sort((a, b) => a.nearM! - b.nearM!);
        this.fillRanges(d);
        return d.members[0]?.nearM ?? 0;
    }

    /** Tiles and draws of this pass, and vertices the pages hold. */
    get stats(): { tiles: number; draws: number; pages: number; vertices: number } {
        return {
            tiles: this.members.length,
            draws: this.draws.filter(d => d.mesh.visible).length,
            pages: this.pages.length,
            vertices: this.pages.reduce((n, p) => n + p.space.capacity - p.space.freeUnits, 0),
        };
    }

    private trackedState(): TrackedState {
        return this.renderer!.state as unknown as TrackedState;
    }

    /** Where the pages hold `geometry` as it is now; undefined while it must draw itself. */
    private blockOf(geometry: THREE.BufferGeometry): Block | undefined {
        const first = this.streams?.[0].from ?? Object.keys(geometry.attributes).find(n => !this.opts.skip?.includes(n))!;
        const lead = geometry.attributes[first] as AnyAttribute | undefined;
        if (!lead) {
            this.unfit.add(geometry);
            return undefined;
        }
        const key = backingOf(lead);
        const version = this.versionOf(geometry);
        const known = this.blocks.get(key);
        if (known?.version === version) {
            return known;
        }
        this.release(key);
        const seen = this.settling.get(geometry);
        if (seen?.version !== version) {
            this.settling.set(geometry, { version, since: this.pass });
            return undefined;
        }
        if (this.pass - seen.since < SETTLE_PASSES) {
            return undefined;
        }
        const streams = this.opts.streams ? this.opts.streams(geometry) : streamsOf(geometry, this.opts.skip);
        this.streams ??= streams;
        if (!streams || !sameStreams(this.streams!, streams)) {
            this.unfit.add(geometry);
            return undefined;
        }
        // Kept from one pass to the next: most wait for a page that has rested.
        const weld = this.opts.weld && (seen.weld ??= this.weldOf(geometry));
        if (this.opts.weld && !weld) {
            return undefined;
        }
        const index = geometry.getIndex();
        const held = weld?.vertices ?? lead.count;
        const count = index?.count ?? lead.count;
        const at = this.place(held, weld || index ? count : 0);
        if (!at) {
            return undefined;
        }
        const block: Block = { ...at, held, count, version };
        streams.forEach((s, i) => {
            const array = s.pack ? s.pack(geometry) : backingOf(geometry.attributes[s.from] as AnyAttribute).array as TypedArray;
            block.page.write(i, block.start, held, weld ? gather(array, s.stride, weld.source, held) : array);
        });
        if (weld) {
            for (let i = 0; i < lead.count; i++) {
                weld.indices[i] += block.start;
            }
            block.page.writeIndices(block.indexStart, lead.count, weld.indices);
        } else if (index) {
            block.page.writeIndices(block.indexStart, count, Uint32Array.from(index.array, i => i + block.start));
        }
        this.settling.delete(geometry);
        block.page.blocks++;
        this.blocks.set(key, block);
        // three's copy, from when the tile drew itself: made again if it does.
        this.moving = true;
        geometry.dispatchEvent({ type: 'dispose' } as never);
        this.moving = false;
        if (!this.watched.has(geometry)) {
            this.watched.add(geometry);
            const release = () => {
                if (!this.moving) {
                    geometry.removeEventListener('dispose', release);
                    this.watched.delete(geometry);
                    this.release(key);
                }
            };
            geometry.addEventListener('dispose', release);
        }
        return block;
    }

    /** Changes with any write to what the pages hold of `geometry`: versions only go up. */
    private versionOf(geometry: THREE.BufferGeometry): number {
        let sum = geometry.getIndex()?.version ?? 0;
        for (const name in geometry.attributes) {
            if (!this.opts.skip?.includes(name)) {
                sum += backingOf(geometry.attributes[name] as AnyAttribute).version;
            }
        }
        return sum;
    }

    /**
     * Whether a flat varying is read from a triangle's first corner. That is
     * Direct3D's way; WebGL's own is the last, which the driver layer has to
     * work around on every draw. Nothing else drawn here has flat varyings.
     */
    private leaderFirst(): boolean {
        if (this.firstLeads === undefined) {
            const ext = this.renderer!.getContext().getExtension('WEBGL_provoking_vertex') as
                { provokingVertexWEBGL(mode: number): void; FIRST_VERTEX_CONVENTION_WEBGL: number } | null;
            ext?.provokingVertexWEBGL(ext.FIRST_VERTEX_CONVENTION_WEBGL);
            this.firstLeads = !!ext;
        }
        return this.firstLeads;
    }

    /** The tile's shared corners, a copy of its own; undefined when this pass has done enough of them. */
    private weldOf(geometry: THREE.BufferGeometry): LandWeld | undefined {
        if (this.weldMs >= WELD_MS) {
            return undefined;
        }
        const from = performance.now();
        const w = this.opts.weld!(geometry, !this.leaderFirst());
        const count = geometry.getAttribute('position').count;
        const kept = { source: w.source.slice(0, w.vertices), vertices: w.vertices, indices: w.indices.slice(0, count) };
        this.weldMs += performance.now() - from;
        return kept;
    }

    /** Room for a tile in this pass's page; undefined to ask again in a later pass. */
    private place(count: number, indices: number): { page: VertexPage; start: number; indexStart: number } | undefined {
        let resting = false;
        for (const page of this.open ? [this.open] : this.pages) {
            const at = page.alloc(count, indices);
            if (!at) {
                continue;
            }
            if (page !== this.open && this.pass - page.writtenIn < PAGE_REST_PASSES) {
                page.free(at, count, indices);
                resting = true;
                continue;
            }
            this.open = page;
            page.writtenIn = this.pass;
            return { page, ...at };
        }
        if (this.open || resting) {
            return undefined;
        }
        const page = new VertexPage(this.renderer!.getContext() as WebGL2RenderingContext, this.nextPage++, this.streams!,
            Math.max(this.opts.pageVertices, count),
            indices > 0 ? Math.max(this.opts.pageVertices * INDICES_PER_VERTEX, indices) : 0);
        this.pages.push(page);
        this.open = page;
        page.writtenIn = this.pass;
        return { page, ...page.alloc(count, indices)! };
    }

    private release(key: Backing): void {
        const block = this.blocks.get(key);
        if (!block) {
            return;
        }
        this.blocks.delete(key);
        const page = block.page;
        page.free(block, block.held, block.count);
        if (--page.blocks === 0) {
            this.pages = this.pages.filter(p => p !== page);
            this.open = this.open === page ? undefined : this.open;
            page.dispose();
        }
    }

    private makeDraw(): Draw {
        const mesh = this.opts.points ? new THREE.Points(new THREE.BufferGeometry(), this.material)
            : new THREE.Mesh(new THREE.BufferGeometry(), this.material);
        mesh.name = this.opts.name;
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        // three's multi-draw path without a BatchedMesh: see TileBatch.
        const flags = mesh as unknown as Record<string, unknown>;
        flags.isBatchedMesh = true;
        flags._colorsTexture = null;
        flags.colorTexture = null;
        flags._multiDrawStarts = new Int32Array(64);
        flags._multiDrawCounts = new Int32Array(64);
        flags._multiDrawCount = 0;
        const draw: Draw = { mesh, members: [], cover: undefined, base: 0 };
        mesh.userData.nearEdgeM = () => this.sortDraw(draw);
        mesh.onBeforeRender = (renderer, scene, camera, _geometry, _material, group) => {
            const first = draw.members[0].mesh;
            first.onBeforeRender(renderer, scene, camera, (first as THREE.Mesh).geometry, this.source, group);
            this.syncMaterial();
            mesh.matrixWorld.identity();
            this.writeRows();
            const u = this.material.uniforms;
            u.uTileDraws.value = this.rows;
            u.uTileDrawBase.value = draw.base;
            u.uCoverPages.value = draw.cover?.texture ?? null;
            this.material.uniformsNeedUpdate = true;
        };
        this.draws.push(draw);
        this.root.add(mesh);
        return draw;
    }

    /** Every draw's rows, once a pass: at the first draw, when the matrices are this pass's. */
    private writeRows(): void {
        if (this.rowsWritten) {
            return;
        }
        this.rowsWritten = true;
        const data = this.rows.image.data as Float32Array;
        for (const d of this.draws) {
            for (let i = 0; i < d.members.length; i++) {
                const m = d.members[i];
                const at = (d.base + i) * TILE_DRAW_FLOATS;
                data.set(m.mesh.matrixWorld.elements, at);
                this.opts.describe(m.mesh, m.cover?.layer ?? -1, data, at + 16);
            }
        }
        this.rows.needsUpdate = true;
    }

    /** As TileBatch.syncMaterial: a program variant of its own over the source's uniforms. */
    private syncMaterial(): void {
        if (this.materialVersion === this.source.version) {
            return;
        }
        this.material.copy(this.source);
        this.material.uniforms = this.source.uniforms;
        // three defines USE_BATCHING for the vertex program only; the fragment
        // program needs to know too (terrainFP's cover texture).
        this.material.defines = { ...this.source.defines, TILE_PAGES: '' };
        this.material.uniforms.uTileDraws ??= { value: null };
        this.material.uniforms.uTileDrawBase ??= { value: 0 };
        this.material.uniforms.uCoverPages ??= { value: null };
        this.material.needsUpdate = true;
        this.materialVersion = this.source.version;
    }

    private static makeRows(draws: number): THREE.DataTexture {
        const rows = Math.max(1, Math.ceil(draws / DRAWS_PER_ROW));
        const t = new THREE.DataTexture(
            new Float32Array(DRAW_TEXTURE_WIDTH * rows * 4), DRAW_TEXTURE_WIDTH, rows, THREE.RGBAFormat, THREE.FloatType);
        t.magFilter = THREE.NearestFilter;
        t.minFilter = THREE.NearestFilter;
        t.generateMipmaps = false;
        t.needsUpdate = true;
        return t;
    }
}
