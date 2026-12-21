/**
 * Power lines at runtime: fetching the PPL1 sidecar a leaf tile has and
 * binding its masts as one shaded mesh and its wires as one line set, in the
 * tile's own group.
 *
 * Modelled on BridgeMeshes: the sidecar arrives on its own store, gated by
 * index_power.bin, and is attached to the resident tile whenever it lands.
 * Power lines are scenery like the buildings and follow the Buildings
 * setting.
 */

import * as THREE from 'three';
import { TerrainManifest, powerTileUrl } from './manifest';
import { PplTile, decodePpl } from './ppl';
import { POWER_MAST_FLOATS, PowerLineUpdate, SerializedPowerTile } from '../physics/sim/powerLineColliders';
import { buildMastGeometry, buildPowerGeometry, mastTemplate, place, type PowerGeometry } from './powerMasts';
import { nearDistanceInTile } from './tileFrameBounds';
import { TileIndex } from './tileIndex';
import { TileMeshes } from './tileMesh';
import { TileStore } from './tileStore';
import { TileKey } from './tiling';

/** Decoded sidecars kept; a bound tile no longer needs its bytes. */
const POWER_CACHE_BYTES = 4 * 1024 * 1024;

/**
 * Ground metres a pixel may cover at a tile's near edge before its masts are
 * hidden: a 45 m pylon is then about three pixels tall.
 */
const MAST_HIDE_PIXEL_M = 15;
/**
 * Ground metres a pixel may cover at a tile's near edge before its masts
 * change to the far level of detail. From here on the far masts differ from
 * the near ones by about as much as a near mast differs from itself moved a
 * quarter pixel (data/power_lod_scan.html), which flight does every frame.
 */
const MAST_FAR_PIXEL_M = 1.2;
/**
 * Metres from the camera over which the wires fade out: whole to the first,
 * gone at the second. A wire is a pixel wide at any range, so without it the
 * far lines read as a dark web drawn over the land.
 */
export const POWER_WIRE_FADE_M: readonly [number, number] = [100, 1000];
/** The same for the wires, a pixel-wide line: they go first (after they have faded out, at usual fields of view). */
const WIRE_HIDE_PIXEL_M = 3;

export interface PowerMeshSet {
    group: THREE.Group;
    /** The sidecar it was built from, for its colliders. */
    tile: PplTile;
    masts?: THREE.Mesh;
    /** The same masts at the far level of detail, drawn instead of `masts` from MAST_FAR_PIXEL_M. */
    mastsFar?: THREE.Mesh;
    wires?: THREE.LineSegments;
    /** Triangles of the level of detail drawn: near, then far once showLevel has picked it. */
    triangles: number;
    nearTriangles: number;
    farTriangles: number;
    /** GPU bytes bound, for the cache budget. */
    bytes: number;
    /** Drawn under its dissolving leaves this pass: hidden, see setUnder. */
    under?: boolean;
}

export interface PowerMeshesOptions {
    manifest: TerrainManifest;
    baseUrl: string;
    /** Shaded, double-sided, taking a palette tone per vertex in MastTone order. */
    mastMaterial: THREE.Material;
    wireMaterial: THREE.Material;
    onBeforeRender?: THREE.Mesh['onBeforeRender'];
}

export interface PowerMeshesStats {
    attached: number;
    triangles: number;
}

/** Bind a decoded sidecar as a group for a tile whose group scale is `tileScale`. */
export function buildPowerMeshes(
    tile: PplTile, tileScale: number,
    mastMaterial: THREE.Material, wireMaterial: THREE.Material,
    onBeforeRender?: THREE.Mesh['onBeforeRender'],
): PowerMeshSet {
    const group = new THREE.Group();
    group.name = `power:${tile.id.z}/${tile.id.x}/${tile.id.y}`;
    // Positions are metres; the tile group scales its quantised land up.
    group.scale.setScalar(1 / tileScale);
    group.updateMatrix();
    group.matrixAutoUpdate = false;
    const geo = buildPowerGeometry(tile);
    const set: PowerMeshSet = { group, tile, triangles: 0, nearTriangles: 0, farTriangles: 0, bytes: 0 };
    const mastMesh = (m: Pick<PowerGeometry, 'positions' | 'normals' | 'tones'>): THREE.Mesh => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
        g.setAttribute('tone', new THREE.BufferAttribute(m.tones, 1));
        // No colour of its own: the tone always (an unbound rawColor reads black).
        g.setAttribute('rawColor', new THREE.BufferAttribute(new Uint8Array(m.tones.length * 4), 4, true));
        const mesh = new THREE.Mesh(g, mastMaterial);
        mesh.matrixAutoUpdate = false;
        if (onBeforeRender) {
            mesh.onBeforeRender = onBeforeRender;
        }
        group.add(mesh);
        set.bytes += m.positions.byteLength + m.normals.byteLength + m.tones.byteLength * 5;
        return mesh;
    };
    if (geo.positions.length > 0) {
        set.masts = mastMesh(geo);
        set.nearTriangles = set.triangles = geo.positions.length / 9;
        const far = buildMastGeometry(tile, true);
        set.mastsFar = mastMesh(far);
        set.mastsFar.visible = false;
        set.farTriangles = far.positions.length / 9;
    }
    if (geo.wires.length > 0) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(geo.wires, 3));
        const lines = new THREE.LineSegments(g, wireMaterial);
        lines.matrixAutoUpdate = false;
        if (onBeforeRender) {
            lines.onBeforeRender = onBeforeRender;
        }
        group.add(lines);
        set.wires = lines;
        set.bytes += geo.wires.byteLength;
    }
    return set;
}

const keyOf = (t: PplTile) => `${t.id.z}/${t.id.x}/${t.id.y}`;

/**
 * A bound tile's masts and wires in the scene frame, for the sim: `tileGroup`
 * is the tile's own group, its matrix in the scene frame.
 */
export function powerColliders(set: PowerMeshSet, tileGroup: THREE.Object3D): SerializedPowerTile {
    const toScene = new THREE.Matrix4().multiplyMatrices(tileGroup.matrix, set.group.matrix);
    const p = new THREE.Vector3();
    const masts = new Float32Array(set.tile.masts.length * POWER_MAST_FLOATS);
    set.tile.masts.forEach((m, i) => {
        const { o } = place(set.tile, m);
        p.set(o[0], o[1], o[2]).applyMatrix4(toScene).toArray(masts, i * POWER_MAST_FLOATS);
        masts[i * POWER_MAST_FLOATS + 3] = mastTemplate(m).radiusM;
        masts[i * POWER_MAST_FLOATS + 4] = mastTemplate(m).heightM + (m.extendM ?? 0);
    });
    const src = set.wires?.geometry.getAttribute('position');
    const wires = new Float32Array(src ? src.count * 3 : 0);
    for (let i = 0; src && i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(toScene).toArray(wires, i * 3);
    }
    return { key: keyOf(set.tile), masts, wires };
}

export class PowerMeshes {
    private readonly store: TileStore<PplTile> | undefined;
    private readonly minZoom: number;
    private readonly maxZoom: number;
    private readonly mastMaterial: THREE.Material;
    private readonly wireMaterial: THREE.Material;
    private readonly onBeforeRender: THREE.Mesh['onBeforeRender'] | undefined;
    private index: TileIndex | undefined;
    private on = true;
    private readonly attached = new Set<PowerMeshSet>();
    private tris = 0;
    /** Where bound tiles' colliders go (the sim worker); undefined until set. */
    private sink: ((update: PowerLineUpdate) => void) | undefined;
    private readonly groups = new Map<PowerMeshSet, THREE.Object3D>();

    constructor(opts: PowerMeshesOptions) {
        const spec = opts.manifest.power;
        this.minZoom = spec?.minZoom ?? 0;
        this.maxZoom = spec?.maxZoom ?? -1;
        this.mastMaterial = opts.mastMaterial;
        this.wireMaterial = opts.wireMaterial;
        this.onBeforeRender = opts.onBeforeRender;
        this.store = spec === undefined ? undefined : new TileStore<PplTile>({
            baseUrl: opts.baseUrl,
            url: (id) => powerTileUrl(opts.manifest, id.z, id.x, id.y, opts.baseUrl),
            decode: (buf) => decodePpl(buf),
            sizeOf: (t) => 64 + t.masts.length * 20 + t.spans.length * 40,
            maxBytes: POWER_CACHE_BYTES,
            exists: (id) => this.has(id),
        });
    }

    /** Off hides what is attached and stops new fetches. */
    setEnabled(on: boolean): void {
        this.on = on;
        for (const set of this.attached) {
            this.apply(set);
        }
    }

    private apply(set: PowerMeshSet): void {
        set.group.visible = this.on && set.under !== true;
    }

    /** A parent drawn under its dissolving leaves shows no power lines: the leaves draw their own. */
    setUnder(meshes: TileMeshes, under: boolean): void {
        const set = meshes.power;
        if (set !== undefined && set !== 'pending' && set !== 'none' && (set.under === true) !== under) {
            set.under = under;
            this.apply(set);
        }
    }

    /** Send every bound tile's colliders to `sink` from now on, those bound already first. */
    setColliderSink(sink: ((update: PowerLineUpdate) => void) | undefined): void {
        this.sink = sink;
        if (sink && this.groups.size > 0) {
            sink({ add: [...this.groups].map(([set, g]) => powerColliders(set, g)), remove: [] });
        }
    }

    setIndex(index: TileIndex | undefined): void {
        this.index = index;
    }

    /** Whether the bake wrote a sidecar for this tile. */
    /** A leaf's power lines, decoded, for the tree clearance; null where it has none. */
    async load(id: TileKey, priority: number): Promise<PplTile | null> {
        if (!this.store || !this.has(id) || this.store.isAbsent(id)) {
            return null;
        }
        return this.store.get(id) ?? this.store.request(id, priority).catch(() => null);
    }

    has(id: TileKey): boolean {
        if (id.z < this.minZoom || id.z > this.maxZoom) {
            return false;
        }
        return this.index ? this.index.has(id) : true;
    }

    /**
     * Give a resident tile its power lines, now if the sidecar is decoded and
     * otherwise when it arrives. Called for every drawn tile every reconcile.
     */
    attach(id: TileKey, meshes: TileMeshes, priority: number): void {
        if (meshes.power !== undefined || !this.store || !this.on || !this.has(id)) {
            return;
        }
        if (this.store.isAbsent(id)) {
            meshes.power = 'none';
            return;
        }
        meshes.power = 'pending';
        const cached = this.store.get(id);
        if (cached) {
            this.bind(meshes, cached);
            return;
        }
        void this.store.request(id, priority).then(tile => {
            if (meshes.power !== 'pending') {
                return;
            }
            if (tile === null) {
                meshes.power = 'none';
                return;
            }
            this.bind(meshes, tile);
        }).catch(() => {
            if (meshes.power === 'pending') {
                meshes.power = 'none';
            }
        });
    }

    private bind(meshes: TileMeshes, tile: PplTile): void {
        const set = buildPowerMeshes(tile, meshes.group.scale.x, this.mastMaterial, this.wireMaterial, this.onBeforeRender);
        this.apply(set);
        meshes.group.add(set.group);
        meshes.power = set;
        meshes.bytes += set.bytes;
        this.attached.add(set);
        this.tris += set.triangles;
        this.groups.set(set, meshes.group);
        this.sink?.({ add: [powerColliders(set, meshes.group)], remove: [] });
    }

    /** A tile is being released; drop its power lines. */
    release(meshes: TileMeshes): void {
        const set = meshes.power;
        if (set !== undefined && set !== 'pending' && set !== 'none') {
            this.attached.delete(set);
            this.tris -= set.triangles;
            this.groups.delete(set);
            this.sink?.({ add: [], remove: [keyOf(set.tile)] });
            set.masts?.geometry.dispose();
            set.mastsFar?.geometry.dispose();
            set.wires?.geometry.dispose();
            set.group.clear();
        }
        // A sidecar still in flight must not bind to a released tile.
        meshes.power = 'none';
    }

    /** What the tile's masts cost the triangle budget. */
    trianglesOf(meshes: TileMeshes): number {
        const set = meshes.power;
        if (set === undefined || set === 'pending' || set === 'none' || !set.group.visible) {
            return 0;
        }
        return set.triangles;
    }

    /**
     * Hide a tile's masts and wires once they are too few pixels to read,
     * seen from `eye` (world) with `pixelAngle` ground metres per pixel per
     * metre of range.
     */
    showLevel(meshes: TileMeshes, eye: THREE.Vector3, pixelAngle: number): void {
        const set = meshes.power;
        if (set === undefined || set === 'pending' || set === 'none') {
            return;
        }
        const tile = meshes.group;
        if (set.masts && set.mastsFar) {
            const px = nearDistanceInTile(set.masts, tile, eye) * pixelAngle;
            const far = px > MAST_FAR_PIXEL_M;
            set.masts.visible = !far;
            set.mastsFar.visible = far && px <= MAST_HIDE_PIXEL_M;
            set.triangles = far ? set.farTriangles : set.nearTriangles;
        }
        if (set.wires) {
            set.wires.visible = nearDistanceInTile(set.wires as unknown as THREE.Mesh, tile, eye) * pixelAngle <= WIRE_HIDE_PIXEL_M;
        }
    }

    /** Sidecars nobody drew this generation may be evicted from the byte budget. */
    nextGeneration(): void {
        this.store?.nextGeneration();
    }

    get stats(): PowerMeshesStats {
        return { attached: this.attached.size, triangles: this.tris };
    }
}
