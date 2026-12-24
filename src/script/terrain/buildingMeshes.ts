/**
 * Buildings at runtime: fetching a leaf's PBH1 sidecar, extruding its
 * buildings (buildingRoofs.ts) into one lit mesh in the tile's own group,
 * and drawing as much of it as the frame can afford.
 *
 * Modelled on BridgeMeshes: the sidecar has its own store, gated by
 * index_buildings.bin, and is attached to a drawn leaf whenever it lands.
 * Unlike a bridge set the mesh is built here, not baked - parameters are a
 * tenth of the triangles' bytes - by a worker (buildingWorker.ts), or without
 * one on a main-thread budget of BUILDING_BUILD_MS a frame, a tile at a time,
 * most prominent building first.
 *
 * A mesh per patch of the tile (BUILDING_PATCHES a side), one draw each:
 * every face carries its palette tone index (BUILDING_TONES) and the
 * material looks it up (`vertexTones`). The records arrive most prominent
 * first, so a far patch draws a prefix of its mesh - every building at least
 * BUILDING_MIN_PIXELS across at the patch's own near edge - and a frame that
 * would draw more than BUILDING_TRIANGLE_BUDGET raises that floor for every
 * patch alike until it fits. Inside that prefix the vertex shader holds each
 * building to the same floor at its own distance (the material's
 * `prominenceCut`), so a house appears the frame its size earns it a place,
 * big ones far out and small ones close in, never a whole patch at once.
 * A patch out of view is not drawn and does not
 * count: the tile round the camera is mostly behind it. The terrain's own budget never counts
 * buildings: dropping a house must never coarsen the ground under it.
 */

import * as THREE from 'three';
import { BuildJob, BuiltPatch, extrude, newBuildJob, patchesOf } from './buildingBuild';
import { BuildingBuilder } from './buildingBuilder';
import { TerrainManifest, buildingTileUrl } from './manifest';
import { PbhTile, decodePbh } from './pbh';
import { TileIndex } from './tileIndex';
import { TileMeshes } from './tileMesh';
import { TileStore } from './tileStore';
import { TileKey } from './tiling';
import { sphereInTile } from './tileFrameBounds';
import { LeafZoomOf, leafZoomOf } from './leafZoom';

/** Decoded sidecars kept; a bound tile no longer needs its record bytes. */
const BUILDING_CACHE_BYTES = 24 * 1024 * 1024;
/** Triangles every drawn building together may cost a frame. */
export const BUILDING_TRIANGLE_BUDGET = 300_000;
/** A building is drawn while its prominence spans at least this many pixels at its tile's near edge. */
export const BUILDING_MIN_PIXELS = 2.5;
/** Main-thread time a frame may spend extruding buildings. */
export const BUILDING_BUILD_MS = 3;
/** Main-thread time a frame may spend extruding buildings on the map; see setBuildingsAtOnce. */
const MAP_BUILDING_BUILD_MS = 12;

/** Tiles the worker has at a time: few, for one released meanwhile is built for nothing. */
const BUILDS_IN_FLIGHT = 2;
/** The same under the loading screen: enough to last the worker from one of its rare frames to the next. */
const HOLD_BUILDS_IN_FLIGHT = 16;

let atOnce = false;

/**
 * The map mode: buildings extrude at MAP_BUILDING_BUILD_MS a frame. The
 * flight's pace is there to keep it smooth; on the map nobody is flying and a
 * town trickling in reads as the map being slow.
 */
export function setBuildingsAtOnce(on: boolean): void {
    atOnce = on;
}
/** The buildings of one patch of a tile, most prominent first. */
export interface BuildingPatch {
    mesh: THREE.Mesh;
    /** Triangles after the first i + 1 buildings. */
    prefix: Uint32Array;
    /** Per building, most prominent first (pbh.ts buildingProminence). */
    prominence: Float32Array;
    /** Triangles drawn now (the draw range). */
    shown: number;
    /** Buildings drawn now: the prefix `shown` is the triangles of. */
    count: number;
}

export interface BuildingMeshSet {
    group: THREE.Group;
    patches: BuildingPatch[];
    /** Triangles bound, every patch. */
    triangles: number;
    /** GPU bytes bound, for the cache budget. */
    bytes: number;
}

export interface BuildingMeshesOptions {
    manifest: TerrainManifest;
    baseUrl: string;
    /** A shaded material with `vertexTones: BUILDING_TONES`. */
    material: THREE.Material;
    onBeforeRender?: THREE.Mesh['onBeforeRender'];
}

export interface BuildingMeshesStats {
    attached: number;
    inflight: number;
    queued: number;
    failed: number;
    /** Building triangles bound on the GPU. */
    triangles: number;
    /** Of those, drawn in the last main pass. */
    shownTriangles: number;
    /** Tiles waiting to be extruded. */
    building: number;
    /** The pixel floor the budget raised BUILDING_MIN_PIXELS to, or it. */
    minPixels: number;
}

interface PendingBuild {
    id: TileKey;
    meshes: TileMeshes;
    tile: PbhTile;
    /** Its extrusion so far, where the main thread does it. */
    job?: BuildJob;
}

/** The number of buildings, most prominent first, at least `minProminence` tall or wide. */
function countAtLeast(prominence: Float32Array, minProminence: number): number {
    let lo = 0, hi = prominence.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (prominence[mid] >= minProminence) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

function trianglesFor(patch: BuildingPatch, minProminence: number): number {
    const n = countAtLeast(patch.prominence, minProminence);
    return n > 0 ? patch.prefix[n - 1] : 0;
}

const patchSphere = new THREE.Sphere();

/** Per building geometry, its walls in plan (wallsOf). Built once: the geometry never changes. */
const wallCache = new WeakMap<THREE.BufferGeometry, Float32Array>();

/**
 * The upright triangles of `geometry` as lines in plan, six floats each,
 * start x y z then end x y z (y the triangle's lowest), in its own frame.
 * The tile frame is level up to the curve of a tile, so "upright" is read there.
 */
function wallsOf(geometry: THREE.BufferGeometry): Float32Array {
    const cached = wallCache.get(geometry);
    if (cached) {
        return cached;
    }
    const pos = geometry.getAttribute('position');
    const out: number[] = [];
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    for (let t = 0; pos !== undefined && t + 2 < pos.count; t += 3) {
        for (let k = 0; k < 3; k++) {
            v[k].fromBufferAttribute(pos, t + k);
        }
        // A wall stands upright: its normal is level.
        e1.subVectors(v[1], v[0]);
        e2.subVectors(v[2], v[0]);
        e1.cross(e2);
        const n = e1.length();
        if (n < 1e-9 || Math.abs(e1.y) > 0.2 * n) {
            continue;
        }
        // In plan the triangle is a line: its two corners furthest apart.
        let best = -1, ia = 0, ib = 1;
        for (const [i, j] of [[0, 1], [1, 2], [2, 0]] as const) {
            const d = (v[i].x - v[j].x) ** 2 + (v[i].z - v[j].z) ** 2;
            if (d > best) {
                best = d; ia = i; ib = j;
            }
        }
        if (best < 1e-4) {
            continue;
        }
        const y = Math.min(v[0].y, v[1].y, v[2].y);
        out.push(v[ia].x, y, v[ia].z, v[ib].x, y, v[ib].z);
    }
    const walls = new Float32Array(out);
    wallCache.set(geometry, walls);
    return walls;
}

export class BuildingMeshes {
    private readonly store: TileStore<PbhTile> | undefined;
    private readonly zoom: number;
    /** The leaves this is baked on: `zoom`, or higher up in an area capped short of it (leafZoom.ts). */
    private readonly leafZoomAt: LeafZoomOf;
    private readonly material: THREE.Material;
    private readonly onBeforeRender: THREE.Mesh['onBeforeRender'] | undefined;
    private index: TileIndex | undefined;
    private on = true;
    private readonly attached = new Set<BuildingMeshSet>();
    private readonly pending: PendingBuild[] = [];
    private readonly builder = new BuildingBuilder();
    /** Tiles with the worker, and those back from it waiting to be bound. */
    private building = 0;
    private readonly ready: Array<{ p: PendingBuild; patches: BuiltPatch[] }> = [];
    private tris = 0;
    private shownTris = 0;
    private minPixels = BUILDING_MIN_PIXELS;
    /** This frame's patches of drawn leaves: their near-edge and centre distances, and whether in view. */
    private readonly frame: Array<{ patch: BuildingPatch; nearM: number; midM: number; inView: boolean }> = [];
    budget = BUILDING_TRIANGLE_BUDGET;

    constructor(opts: BuildingMeshesOptions) {
        const spec = opts.manifest.buildings;
        this.zoom = spec?.maxZoom ?? -1;
        this.leafZoomAt = leafZoomOf(opts.manifest.areas, this.zoom);
        this.material = opts.material;
        this.onBeforeRender = opts.onBeforeRender;
        this.store = spec === undefined ? undefined : new TileStore<PbhTile>({
            baseUrl: opts.baseUrl,
            url: (id) => buildingTileUrl(opts.manifest, id.z, id.x, id.y, opts.baseUrl),
            decode: (buf) => ({ ...decodePbh(buf), bytes: buf }),
            sizeOf: (t) => t.bytes!.byteLength + t.verts.byteLength + t.ringSizes.byteLength + t.buildings.length * 64,
            maxBytes: BUILDING_CACHE_BYTES,
            exists: (id) => this.has(id),
        });
    }

    /** Whether the pyramid ships buildings at all. */
    get enabled(): boolean {
        return this.store !== undefined;
    }

    /** The player's buildings view range (m): patches whose near edge is further out draw nothing. */
    rangeM = Infinity;

    /** The Buildings setting: off hides what is attached and stops new fetches and builds. */
    setEnabled(on: boolean): void {
        this.on = on;
        for (const set of this.attached) {
            set.group.visible = on;
        }
    }

    setIndex(index: TileIndex | undefined): void {
        this.index = index;
    }

    /** Whether the bake wrote a sidecar for this tile. */
    has(id: TileKey): boolean {
        if (id.z !== this.leafZoomAt(id)) {
            return false;
        }
        return this.index ? this.index.has(id) : true;
    }

    /** The decoded sidecar for a tile, or null when it has none; whatever the setting. Trees read it. */
    async load(id: TileKey, priority: number): Promise<PbhTile | null> {
        if (!this.store || !this.has(id) || this.store.isAbsent(id)) {
            return null;
        }
        return this.store.get(id) ?? this.store.request(id, priority).catch(() => null);
    }

    /**
     * Give a drawn leaf its buildings: queued for extrusion now if the
     * sidecar is decoded, otherwise when it arrives. Called for every drawn
     * tile every reconcile; past the first call it is a field read.
     */
    attach(id: TileKey, meshes: TileMeshes, priority: number): void {
        if (meshes.buildings !== undefined || !this.store || !this.on || !this.has(id)) {
            return;
        }
        if (this.store.isAbsent(id)) {
            meshes.buildings = 'none';
            return;
        }
        meshes.buildings = 'pending';
        const cached = this.store.get(id);
        if (cached) {
            this.queue(id, meshes, cached);
            return;
        }
        void this.store.request(id, priority).then(tile => {
            if (meshes.buildings !== 'pending') {
                return;
            }
            if (tile === null) {
                meshes.buildings = 'none';
                return;
            }
            this.queue(id, meshes, tile);
        });
    }

    private queue(id: TileKey, meshes: TileMeshes, tile: PbhTile): void {
        if (tile.buildings.length === 0) {
            meshes.buildings = 'none';
            return;
        }
        this.pending.push({ id, meshes, tile });
    }

    /**
     * Have queued tiles extruded, nearest first by the order they were
     * attached in, and bind those that are done: by the worker, a tile bound
     * a frame, or without one here, for up to `budgetMs`. Under the loading
     * screen (`hold`) nobody sees a frame run long and flying waits for the
     * last house, so as many are bound as `budgetMs` allows.
     */
    buildPending(budgetMs: number, hold = false): void {
        if (!this.on) {
            return;
        }
        const start = performance.now();
        if (atOnce) {
            budgetMs = Math.max(budgetMs, MAP_BUILDING_BUILD_MS);
        }
        const gone = (p: PendingBuild) => p.meshes.disposed || p.meshes.buildings !== 'pending';
        if (this.builder.working) {
            while (this.ready.length > 0) {
                const { p, patches } = this.ready.shift()!;
                if (gone(p)) {
                    continue;
                }
                this.bind(p, patches);
                if (!(atOnce || hold) || performance.now() - start >= budgetMs) {
                    break;
                }
            }
            while (this.pending.length > 0 && this.building < (hold ? HOLD_BUILDS_IN_FLIGHT : BUILDS_IN_FLIGHT)) {
                const p = this.pending.shift()!;
                if (gone(p)) {
                    continue;
                }
                this.building++;
                void this.builder.build(p.tile).then(
                    patches => this.ready.push({ p, patches }),
                    () => this.pending.unshift(p),
                ).finally(() => this.building--);
            }
            return;
        }
        while (this.pending.length > 0 && performance.now() - start < budgetMs) {
            const p = this.pending[0];
            if (gone(p)) {
                this.pending.shift();
                continue;
            }
            const job = p.job ??= newBuildJob(p.tile);
            const total = p.tile.buildings.length;
            while (job.next < total && performance.now() - start < budgetMs) {
                extrude(job, Math.min(total, job.next + 64));
            }
            if (job.next >= total) {
                this.pending.shift();
                this.bind(p, patchesOf(job));
            }
        }
    }

    private bind(job: PendingBuild, built: BuiltPatch[]): void {
        const { meshes } = job;
        const group = new THREE.Group();
        group.name = `buildings:${job.id.z}/${job.id.x}/${job.id.y}`;
        // Positions are metres; the tile group scales its quantised land up.
        group.scale.setScalar(1 / meshes.group.scale.x);
        group.updateMatrix();
        group.matrixAutoUpdate = false;
        const patches = built.map(p => this.patchMesh(p));
        const tris = built.reduce((n, p) => n + p.tris, 0);
        for (const patch of patches) {
            group.add(patch.mesh);
        }
        group.visible = this.on;
        const set: BuildingMeshSet = {
            group, patches, triangles: tris, bytes: tris * 3 * (12 + 3 + 1 + 4 + 8),
        };
        meshes.group.add(group);
        meshes.buildings = set;
        meshes.bytes += set.bytes;
        this.attached.add(set);
        this.tris += tris;
    }

    private patchMesh(p: BuiltPatch): BuildingPatch {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(p.pos, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(p.nrm, 3, true));
        geometry.setAttribute('tone', new THREE.BufferAttribute(p.tone, 1));
        geometry.setAttribute('rawColor', new THREE.BufferAttribute(p.raw, 4, true));
        geometry.setAttribute('site', new THREE.BufferAttribute(p.site, 4, false));
        geometry.setAttribute('facade', new THREE.BufferAttribute(p.facade, 4, false));
        geometry.setAttribute('facadeTop', new THREE.BufferAttribute(p.facadeTop, 1, false));
        const [x, y, z, r] = p.sphere;
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), r);
        const mesh = new THREE.Mesh(geometry, this.material);
        // Culled by the budget pass (endFrame), against its own bounds.
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        if (this.onBeforeRender) {
            mesh.onBeforeRender = this.onBeforeRender;
        }
        // Hidden until the next frame's budget pass gives it a draw range.
        mesh.visible = false;
        return { mesh, prefix: p.prefix, prominence: p.prominence, shown: p.tris, count: 0 };
    }

    /**
     * The walls of the built buildings within `radiusM` of `p`, as their
     * footprint in plan: six floats each, start x y z then end x y z (y the
     * lower of the two), scene frame. Every built building, whatever its
     * draw range. A walk over the resident meshes: not for every frame.
     */
    wallSegmentsNear(p: THREE.Vector3, radiusM: number): Float32Array {
        const out: number[] = [];
        const a = new THREE.Vector3();
        const b = new THREE.Vector3();
        const local = new THREE.Vector3();
        const sphere = new THREE.Sphere();
        const world = new THREE.Matrix4();
        const inverse = new THREE.Matrix4();
        const part = new THREE.Matrix4();
        for (const set of this.attached) {
            for (const patch of set.patches) {
                const mesh = patch.mesh;
                // Tile groups keep no matrix of their own: compose the chain.
                world.identity();
                for (let o: THREE.Object3D | null = mesh; o !== null; o = o.parent) {
                    part.compose(o.position, o.quaternion, o.scale);
                    world.premultiply(part);
                }
                if (mesh.geometry.boundingSphere === null) {
                    mesh.geometry.computeBoundingSphere();
                }
                sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(world);
                if (sphere.distanceToPoint(p) > radiusM) {
                    continue;
                }
                const walls = wallsOf(mesh.geometry);
                // Near in the mesh's own frame (scaled the same on every axis).
                local.copy(p).applyMatrix4(inverse.copy(world).invert());
                const r = radiusM / world.getMaxScaleOnAxis();
                const r2 = r * r;
                for (let i = 0; i + 5 < walls.length; i += 6) {
                    if ((walls[i] - local.x) ** 2 + (walls[i + 2] - local.z) ** 2 > r2
                        && (walls[i + 3] - local.x) ** 2 + (walls[i + 5] - local.z) ** 2 > r2) {
                        continue;
                    }
                    a.set(walls[i], walls[i + 1], walls[i + 2]).applyMatrix4(world);
                    b.set(walls[i + 3], walls[i + 4], walls[i + 5]).applyMatrix4(world);
                    out.push(a.x, Math.min(a.y, b.y), a.z, b.x, Math.min(a.y, b.y), b.z);
                }
            }
        }
        return new Float32Array(out);
    }

    /** A tile is being released; drop its buildings. */
    release(meshes: TileMeshes): void {
        const set = meshes.buildings;
        if (set !== undefined && set !== 'pending' && set !== 'none') {
            this.attached.delete(set);
            this.tris -= set.triangles;
            for (const patch of set.patches) {
                patch.mesh.geometry.dispose();
            }
            set.group.clear();
        }
        // A sidecar in flight or a build in the queue must not bind to a released tile.
        meshes.buildings = 'none';
    }

    /** Start of the main pass's per-tile detail walk. */
    beginFrame(): void {
        this.frame.length = 0;
    }

    /** A passive pass (the target MFD) looks elsewhere: every patch the main view gave a draw range. */
    showAll(meshes: TileMeshes): void {
        const set = meshes.buildings;
        if (set !== undefined && set !== 'pending' && set !== 'none') {
            for (const patch of set.patches) {
                patch.mesh.visible = this.on && patch.shown > 0 && patch.count > 0;
            }
        }
    }

    /**
     * A drawn tile, seen from `eye` (scene frame) through `frustum`; the draw
     * ranges are set in endFrame.
     */
    want(meshes: TileMeshes, eye: THREE.Vector3, frustum: THREE.Frustum): void {
        if (!this.on) {
            return;
        }
        const set = meshes.buildings;
        if (set !== undefined && set !== 'pending' && set !== 'none') {
            for (const patch of set.patches) {
                const s = sphereInTile(patch.mesh, meshes.group, patchSphere);
                this.frame.push({
                    patch, nearM: Math.max(0, s.distanceToPoint(eye)), midM: s.center.distanceTo(eye),
                    inView: frustum.intersectsSphere(s),
                });
            }
        }
    }

    /**
     * Set every wanted tile's draw range: buildings at least `minPixels`
     * across, the floor raised for all tiles alike until the frame fits the
     * budget. `pixelAngle` is ground metres per pixel per metre of range.
     */
    endFrame(pixelAngle: number): void {
        // Costed at each patch's centre: the shader cuts every building at its
        // own distance, and the near edge of the patch round the camera is 0 m,
        // where no floor would ever bring it inside the budget.
        const total = (px: number) => {
            let sum = 0;
            for (const { patch, nearM, midM, inView } of this.frame) {
                if (inView && nearM <= this.rangeM) {
                    sum += trianglesFor(patch, px * midM * pixelAngle);
                }
            }
            return sum;
        };
        let px = BUILDING_MIN_PIXELS;
        if (total(px) > this.budget) {
            let lo = px, hi = px * 2;
            while (total(hi) > this.budget && hi < 4096) {
                lo = hi;
                hi *= 2;
            }
            for (let i = 0; i < 12; i++) {
                const mid = (lo + hi) / 2;
                if (total(mid) > this.budget) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            px = hi;
        }
        this.minPixels = px;
        let shown = 0;
        if (!this.on) {
            this.shownTris = 0;
            return;
        }
        // Each building against the floor at its own distance, in the shader.
        const u = (this.material as THREE.ShaderMaterial).uniforms;
        if (u?.uProminencePerM) {
            u.uProminencePerM.value = px * pixelAngle;
            u.uProminenceRangeM.value = Math.min(this.rangeM, 1e30);
        }
        for (const { patch, nearM, inView } of this.frame) {
            // The patch's near edge is as close as any of its buildings gets,
            // so this prefix holds every building the shader may keep.
            patch.count = nearM > this.rangeM ? 0 : countAtLeast(patch.prominence, px * nearM * pixelAngle);
            const tris = patch.count > 0 ? patch.prefix[patch.count - 1] : 0;
            if (tris !== patch.shown) {
                patch.shown = tris;
                patch.mesh.geometry.setDrawRange(0, tris * 3);
            }
            patch.mesh.visible = inView && tris > 0;
            if (inView) {
                shown += tris;
            }
        }
        this.shownTris = shown;
    }

    /** Sidecars nobody drew this generation may be evicted from the byte budget. */
    nextGeneration(): void {
        this.store?.nextGeneration();
    }

    get stats(): BuildingMeshesStats {
        const s = this.store?.stats;
        return {
            attached: this.attached.size,
            inflight: s?.inflight ?? 0,
            queued: s?.queued ?? 0,
            failed: s?.failed ?? 0,
            triangles: this.tris,
            shownTriangles: this.shownTris,
            building: this.pending.length + this.building + this.ready.length,
            minPixels: this.minPixels,
        };
    }
}
