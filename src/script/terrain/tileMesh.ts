/**
 * Binds a decoded PTM1 tile to GPU buffers.
 *
 * This is the payoff for the format's layout: nothing here copies or
 * transforms vertex data. Quantised int16 positions are bound directly and
 * turned into metres by the mesh's scale; int8 normals are bound normalized
 * through an interleaved view that skips their pad byte. A tile goes from
 * bytes to drawable without touching a single vertex on the CPU, which is why
 * the runtime needs no mesh workers at all.
 *
 * Up to three meshes come out per tile — land, water and watercourse strokes —
 * because the streams have different vertex layouts. Water carries one draw
 * group per tone; land is a single group whose colour the shader resolves per
 * vertex from the baked cover attribute. The strokes are a centreline the
 * vertex program widens, so they need their own material as well as their own
 * attributes, and they are the one stream drawn after the surface rather than
 * as part of it.
 *
 * Tiles are placed by translation only, never rotation. The shaded vertex
 * program treats the normal attribute as world-space in the STATIC and DUOTONE
 * shading paths, so a rotated tile would shade wrong; the bake writes both
 * positions and normals in scene axes (x=east, y=up, z=south) for exactly this
 * reason. See `sceneFromEnu` for why z runs south.
 */

import * as THREE from 'three';
import { TerrainShading } from '../state/gameDefs';
import { EnuBasis, WGS84_A, ecefToEnu, geodeticToEcef, sceneFromEnu } from './geodesy';
import { PTM_FLAG_HEIGHT_ONLY, PTM_STROKE_KIND_OUTLINE, PTM_STROKE_KIND_WATER, PtmBorder, PtmTile } from './ptm';
import { flagLakes } from './lakeLevel';
import type { SeamState } from './seamStitch';
import type { SeamFillData } from './seamFillTail';
import { SmoothWeld, weldSmoothLand } from './smoothWeld';
import { leanEdgeNormals, regionSizes } from './landPrep';
import type { BridgeMeshSet } from './bridgeMeshes';
import type { BuildingMeshSet } from './buildingMeshes';
import type { PowerMeshSet } from './powerMeshes';
import type { RoadMeshes } from './roadStrokes';
import type { FarLandMeshes } from './farLandTiles';
import type { ScatterKeepOff } from './scatterClient';
import { ScatterCell, closeScatter, disposeScatterMesh } from './treeScatter';
import { TileKey, tileBounds } from './tiling';
import { LAND_TONE_BASE, TerrainTone } from './tones';

/** What the bake's beds give a drawn tile (see TerrainEntity.railBedJob). */
export interface TileRailBed {
    /** The beds and their batters, for what must keep off them. */
    beds: NonNullable<ScatterKeepOff['bed']>;
}

export interface TileMeshes {
    group: THREE.Group;
    /** The height (m above the ellipsoid) the group's local origin sits at; see tileOriginWorld. */
    centerHeightM?: number;
    /** The map mode's texture underlay, land and water sheets; see CoverTextures. */
    coverUnderlay?: THREE.Mesh[];
    /**
     * The tile's own LOD error, from its header. Kept on the GPU record so
     * the quadtree can read it after the decoded bytes are evicted.
     */
    geometricErrorM: number;
    /** How far its facets sag under the curve where that beats the header, else 0; see triangleSagM. */
    sagM: number;
    land?: THREE.Mesh;
    water?: THREE.Mesh;
    rivers?: THREE.Mesh;
    /** Landuse region edges; shares the rivers' vertex arrays. */
    outlines?: THREE.Mesh;
    /**
     * A tile's two possible land geometries, so a shading switch is a
     * geometry swap on `land` rather than a re-stream or re-mesh. FACETED
     * keeps the baked per-triangle replication (flat facets) and is always
     * built. SMOOTH is the same bytes welded into shared vertices, colour
     * within one land-use region only and normal across the whole corner,
     * so the unchanged shader interpolates colour inside a region, keeps a
     * hard colour edge between two, and lights the slope continuously
     * across it — it is only worth the
     * weld-and-average pass for a tile actually shown in SMOOTH mode, so it
     * is built only while SMOOTH is active, off the main thread, and swapped
     * in when it is back (see TerrainEntity.pumpSmooth).
     */
    landGeometryFaceted?: THREE.BufferGeometry;
    landGeometrySmooth?: THREE.BufferGeometry;
    /**
     * The tile's far cover texture, once attached (see CoverTextures):
     * undefined until asked for, 'pending' while its sidecar is fetched,
     * 'none' for a tile that has no sidecar, and the texture itself after
     * it is bound to the land mesh. Disposed with the tile.
     */
    cover?: THREE.DataTexture | 'pending' | 'none';
    /**
     * The tile's road strokes, once attached (see RoadStrokes): the same
     * three states as `cover`, then the bound meshes. Released with the tile.
     */
    roads?: RoadMeshes | 'pending' | 'none';
    /**
     * A leaf's far land (farLandTiles.ts): lighter levels its land mesh is
     * swapped to from far off. The same three states as `roads`.
     */
    far?: FarLandMeshes | 'pending' | 'none';
    /**
     * The tile's railway beds, once asked for by its roads or its trees,
     * whichever comes first: resolves after the land has been swapped for
     * the graded one; undefined for a tile with no track to grade.
     */
    railBed?: Promise<TileRailBed | undefined>;
    /** Concrete retaining walls the railway beds needed (railBed.ts retainingWalls); disposed with the tile. */
    railWalls?: THREE.Mesh;
    /** The tile's bridge geometry, once attached (see BridgeMeshes); same states as `roads`. */
    bridges?: BridgeMeshSet | 'pending' | 'none';
    /**
     * The leaf's buildings, extruded from its PBH1 sidecar: undefined until
     * first drawn, 'pending' while fetched or queued for extrusion, 'none'
     * when it has none or was released.
     */
    buildings?: BuildingMeshSet | 'pending' | 'none';
    /** The mesh carries heights only: its cover texture is all there is to show (PTM_FLAG_HEIGHT_ONLY). */
    heightOnly?: boolean;
    /** The leaf's pylons, poles and wires (see PowerMeshes); same states as `bridges`. */
    power?: PowerMeshSet | 'pending' | 'none';
    /**
     * Tree billboards, once attached (see treeBillboards.ts and
     * terrainEntity.ts's upload callback). One InstancedMesh per species
     * actually present in the tile's forest (a mixed stand, not a single
     * species per tile), each bound to that species' own atlas. Undefined
     * until every present species' atlas texture has loaded (or the tile
     * turned out to have no forest triangles) — trees pop in shortly after
     * the rest of a newly streamed tile, not with it.
     */
    trees?: THREE.InstancedMesh[];
    /**
     * The quantScale-cancelling wrapper `trees` is parented under (see
     * terrainEntity.ts's attachTrees) — kept so a later rebuild (e.g. the
     * tree edge-density setting changing) can remove exactly this and only
     * this from the tile group before attaching fresh ones, without
     * disturbing land/water/rivers/outlines.
     */
    treesGroup?: THREE.Group;
    /** Set once the draw loop has asked for this tile's trees, so it asks only once. */
    treesRequested?: boolean;
    /**
     * The decoded source tile, kept only when it has forest triangles. The
     * mesh store evicts raw tiles independently of their GPU meshes, so by the
     * time the draw loop asks for a tile's trees the source is routinely gone
     * (most of an Alps view found none) and the forest stayed bare forever.
     */
    treeSource?: PtmTile;
    /**
     * The tile's scatter patches (treeScatter.ts), each built only as far as
     * the camera needs it; `trees` holds the meshes built so far.
     */
    treeCells?: ScatterCell[];
    /** Bounds of everything {@link treeCells} can grow, in the tile group's frame. */
    treeBounds?: THREE.Sphere;
    /**
     * The tile's far trees in one draw (treeScatter.ts's mergedTreePoints),
     * shown instead of its patches' own once every patch is drawn as points;
     * `treeFarDirty` once a patch has been built again since.
     */
    treeFarPoints?: THREE.Points;
    treeFarDirty?: boolean;
    /**
     * Set by disposeTileMeshes. Tree attachment resolves asynchronously
     * (waiting on a shared species atlas texture) and must not touch a tile
     * that was evicted before that resolved.
     */
    disposed?: boolean;
    /** Where the land border lies, from the tile; see seamStitch.ts. */
    border?: PtmBorder;
    /** The stitcher's state for this tile, once it has been stitched. */
    seam?: SeamState;
    /** The stitcher's T-junction fill, while the tile has one. */
    seamFill?: THREE.Mesh;
    /** See StitchableTile.seamFillGap. */
    seamFillGap?: number;
    /** The fill as arrays, for a SMOOTH land geometry to carry (seamFillTail.ts). */
    seamFillData?: SeamFillData;
    /** Bytes of GPU buffer, for the cache budget. */
    bytes: number;
}

/** Materials indexed by {@link TerrainTone}. */
export type ToneMaterials = readonly THREE.Material[];

export { leanEdgeNormals, regionSizes };

function vertexCountOf(g: THREE.BufferGeometry): number {
    return g.getAttribute('position').count;
}

/**
 * How far below the ellipsoid the tile's flattest-spanning triangle can sag
 * (m): a flat facet of longest edge L lies up to L^2 / 6R under the curve
 * between its corners (circumradius at most L / sqrt(3), sagitta r^2 / 2R).
 *
 * The header error measures heights only. A coarse tile over open sea is a
 * handful of facets 100-200 km long whose middles sit 300-700 m below sea
 * level, while the header says 70 m, so the quadtree kept it out to the
 * horizon: its sea fell short of the true horizon and a pale wedge of sky
 * showed under the skyline (Mallorca at 6 km, 2026-11-12). Ocean patches
 * already refine on their sagitta; this lets a baked tile do the same
 * (QuadNode.sagM).
 */
export function triangleSagM(tile: Pick<PtmTile,
    'landPositions' | 'waterPositions' | 'waterIndices' | 'quantScale' | 'boundingRadiusM' | 'geometricErrorM'>,
): number {
    // No chord is longer than the bounding sphere's diameter.
    const sagOf = (edgeSq: number) => edgeSq / (6 * WGS84_A);
    if (sagOf(4 * tile.boundingRadiusM * tile.boundingRadiusM) <= tile.geometricErrorM) {
        return 0;
    }
    const s = tile.quantScale;
    let worst = 0;
    const longest = (p: Int16Array, a: number, b: number, c: number) => {
        const d = (i: number, j: number) => {
            const x = p[i] - p[j];
            const y = p[i + 1] - p[j + 1];
            const z = p[i + 2] - p[j + 2];
            return x * x + y * y + z * z;
        };
        const e = Math.max(d(a, b), d(b, c), d(c, a));
        if (e > worst) {
            worst = e;
        }
    };
    const land = tile.landPositions;
    for (let i = 0; i + 8 < land.length; i += 9) {
        longest(land, i, i + 3, i + 6);
    }
    const water = tile.waterPositions;
    const idx = tile.waterIndices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
        longest(water, idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3);
    }
    return sagOf(worst * s * s);
}

function landGeometry(tile: PtmTile): THREE.BufferGeometry | undefined {
    return landGeometryFromArrays(tile.landPositions, tile.landNormals, tile.landAttrs, tile.quantScale, tile.landRegionSizes);
}

/**
 * The faceted land geometry over a soup's own arrays: what a tile is built
 * with, and what a runtime change to its land (railBed.ts) is rebuilt with.
 *
 * `prepared` is the arrays' region widths when the tile decode worker has
 * already run the preparation (prepareLand): its normals are leaned then,
 * and both are skipped here.
 */
export function landGeometryFromArrays(
    landPositions: Int16Array, landNormals: Int8Array, landAttrs: Uint8Array, quantScale: number,
    prepared?: Uint16Array,
): THREE.BufferGeometry | undefined {
    const tile = { landPositions, landNormals, landAttrs, quantScale };
    const vertexCount = tile.landPositions.length / 3;
    if (vertexCount === 0) {
        return undefined;
    }
    if (!prepared) {
        leanEdgeNormals(tile.landPositions, tile.landNormals);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(tile.landPositions, 3));

    // Normals are stored xyz + one pad byte so each vertex stays 4-byte
    // aligned. Interleaving reads the three we want without repacking.
    const normalBuffer = new THREE.InterleavedBuffer(tile.landNormals as unknown as Int8Array, 4);
    g.setAttribute(
        'normal',
        new THREE.InterleavedBufferAttribute(normalBuffer, 3, 0, true),
    );

    // One buffer, two views: the colour wants normalising to 0..1, the class
    // index does not. Splitting them into separate attributes would mean two
    // uploads of data that is already interleaved on the wire.
    const attrBuffer = new THREE.InterleavedBuffer(tile.landAttrs, 4);
    g.setAttribute('coverColor', new THREE.InterleavedBufferAttribute(attrBuffer, 3, 0, true));
    g.setAttribute('coverClass', new THREE.InterleavedBufferAttribute(attrBuffer, 1, 3, false));
    // Metres, not normalised: the shader compares it with a distance.
    g.setAttribute('regionSize', new THREE.BufferAttribute(
        prepared ?? regionSizes(tile.landPositions, tile.landAttrs, tile.quantScale), 1, false,
    ));

    // Land is one draw: the shader resolves colour per vertex from coverColor
    // and coverClass, so there is nothing left to bucket into tone groups.
    g.addGroup(0, vertexCount, LAND_TONE_BASE);
    return g;
}

/**
 * Which region a land vertex belongs to, for the smooth weld. On a tile with
 * land-use a non-ground vertex is its whole cover word, colour and class,
 * the same notion of a region as `regionSizes`; Ground keys on class alone,
 * since its colour is the blended regional field and is meant to
 * interpolate. On a raster-only tile the classes are the ground and every
 * facet carries its own sample, so keying on colour there would split the
 * weld back into facets: class alone tells the region.
 */

/**
 * The FACETED land geometry welded into shared vertices, with `coverColor`
 * averaged (mean) over the triangles of the *same region* that touch the
 * vertex and `normal` averaged (mean, renormalized) over every triangle
 * that touches the position, whatever its region.
 *
 * Welding is by exact match of the quantised int16 position plus the region
 * the vertex belongs to (see `regionKeyOf`), so a corner where a field meets
 * a forest is two vertices, one per region, each keeping its own colour:
 * colour smoothing happens inside a land-use region, never across the edge
 * between two. Lighting is the ground's, not the region's, so both vertices
 * share the one normal averaged over the whole corner and a slope shades
 * continuously across the edge. The class is the same for every contributor
 * to a colour and needs no vote. The position match is exact for two
 * triangles that share a corner in the bake — nothing here does
 * distance-based merging, so a genuine crack in the bake stays a crack. Only
 * within one tile: a seam at the tile boundary is not welded and stays
 * faceted, which is an accepted seam rather than a bug.
 *
 * Takes raw arrays rather than a `PtmTile` so it can also run lazily, long
 * after the tile's decoded value is gone — see `buildSmoothLandGeometryFromFaceted`,
 * which pulls the same arrays back out of the already-built FACETED geometry.
 * A few milliseconds a leaf, but only ever worth paying for tiles actually
 * shown in SMOOTH mode, which is why callers gate it instead of it being run
 * unconditionally per tile upload.
 */
export function buildSmoothLandGeometry(
    positions: Int16Array, normals: Int8Array, attrs: Uint8Array,
    /** Per-vertex region width (see regionSizes); the weld keeps the largest. */
    sizes?: Uint16Array,
): THREE.BufferGeometry | undefined {
    const weld = weldSmoothLand(positions, normals, attrs, sizes);
    return weld && smoothGeometryFromWeld(weld);
}

/** The SMOOTH land geometry over a weld (weldSmoothLand), made here or in a worker (SmoothWelder). */
export function smoothGeometryFromWeld(weld: SmoothWeld): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(weld.positions, 3));
    const normalBuffer = new THREE.InterleavedBuffer(weld.normals as unknown as Int8Array, 4);
    g.setAttribute('normal', new THREE.InterleavedBufferAttribute(normalBuffer, 3, 0, true));
    const attrBuffer = new THREE.InterleavedBuffer(weld.attrs, 4);
    g.setAttribute('coverColor', new THREE.InterleavedBufferAttribute(attrBuffer, 3, 0, true));
    g.setAttribute('coverClass', new THREE.InterleavedBufferAttribute(attrBuffer, 1, 3, false));
    g.setAttribute('regionSize', new THREE.BufferAttribute(weld.sizes, 1, false));
    g.setIndex(new THREE.BufferAttribute(weld.indices, 1));
    g.addGroup(0, weld.indices.length, LAND_TONE_BASE);
    return g;
}

/**
 * Build the SMOOTH land geometry on demand from an already-resident FACETED
 * one, for a tile that was uploaded before SMOOTH became the active setting.
 *
 * `landGeometry()` binds its attributes directly to the tile's decoded arrays
 * (see the file header), so those arrays are still alive here even though the
 * `PtmTile` itself is long gone — this just reads them back out.
 */
export function buildSmoothLandGeometryFromFaceted(faceted: THREE.BufferGeometry): THREE.BufferGeometry | undefined {
    const position = faceted.getAttribute('position') as THREE.BufferAttribute;
    const normal = faceted.getAttribute('normal') as THREE.InterleavedBufferAttribute;
    const coverColor = faceted.getAttribute('coverColor') as THREE.InterleavedBufferAttribute;
    const regionSize = faceted.getAttribute('regionSize') as THREE.BufferAttribute | undefined;
    return buildSmoothLandGeometry(
        position.array as Int16Array,
        normal.data.array as Int8Array,
        coverColor.data.array as Uint8Array,
        regionSize?.array as Uint16Array | undefined,
    );
}

/** The water's tones with its lakes marked; `turn` takes the tile's axes to the scene's, as its group does. */
function waterTones(tile: PtmTile, basis: EnuBasis, turn?: THREE.Quaternion): Uint8Array {
    const n = tile.waterPositions.length / 3, metres = new Float64Array(n * 3);
    const up = tileOriginWorld(tile.id, tile.centerHeightM + 1, basis).sub(tileOriginWorld(tile.id, tile.centerHeightM, basis));
    const v = new THREE.Vector3();
    let far2 = 0;
    for (let i = 0; i < n; i++) {
        v.fromArray(tile.waterPositions, i * 3).multiplyScalar(tile.quantScale);
        if (turn) {
            v.applyQuaternion(turn);
        }
        const h = v.dot(up), out2 = v.lengthSq() - h * h;
        far2 = Math.max(far2, out2);
        // Height over the curved earth, from the tangent plane at the tile's centre.
        metres.set([v.x, tile.centerHeightM + h + out2 / (2 * WGS84_A), v.z], i * 3);
    }
    // Rounding, and the ellipsoid's curve against the sphere's further out.
    const tolerance = 0.4 + 2 * tile.quantScale + far2 / (2 * WGS84_A) * 0.007;
    return flagLakes(metres, tile.waterIndices, tile.waterTones, tolerance);
}

function waterGeometry(tile: PtmTile, basis: EnuBasis, turn?: THREE.Quaternion): THREE.BufferGeometry | undefined {
    if (tile.waterIndices.length === 0) {
        return undefined;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(tile.waterPositions, 3));
    g.setIndex(new THREE.BufferAttribute(tile.waterIndices, 1));
    // Deep and shallow in one draw: the water material takes the shallow
    // tone per vertex (its secondTone), and a vertex belongs to one tone only.
    g.setAttribute('secondTone', new THREE.BufferAttribute(waterTones(tile, basis, turn), 1));
    g.addGroup(0, tile.waterIndices.length, TerrainTone.Water);
    return g;
}

/**
 * The watercourse strokes: a centreline, doubled, plus what the vertex program
 * needs to widen it.
 *
 * Both vertices of a pair sit at the same position and differ only in
 * `riverDir`, so nothing here says how wide the ribbon is on screen — that is
 * settled per frame, in pixels, by RiverVertProgram.
 */
export function strokeGeometry(tile: PtmTile, kind: number): THREE.BufferGeometry | undefined {
    if (tile.riverIndices.length === 0) {
        return undefined;
    }
    // Watercourses and landuse outlines share the one stroke stream and differ
    // only in the kind byte riding in riverDir's padding (see
    // PtmRiverInput.kinds), so each gets its own index list over the same
    // vertices. Both vertices of a pair, and every vertex of one stroke, carry
    // the same kind, so a triangle's first vertex speaks for all three.
    const all = tile.riverIndices;
    const dirs = tile.riverDirections;
    const half = tile.riverHalfWidths;
    const triangles: number[] = [];
    for (let i = 0; i < all.length; i += 3) {
        if (dirs[all[i] * 4 + 3] === kind) {
            triangles.push(i);
        }
    }
    if (triangles.length === 0) {
        return undefined;
    }
    // Narrowest first, so the triangles a frame draws are one range of the
    // index list (riverStrokeRange): the sub-pixel narrow end and the wide
    // end the far texture already carries both drop off by draw range.
    // Same colour, no depth write: the order between strokes never shows.
    const widthOf = (i: number) => Math.max(half[all[i]], half[all[i + 1]], half[all[i + 2]]);
    triangles.sort((a, b) => widthOf(a) - widthOf(b));
    const indices = new Uint16Array(triangles.length * 3);
    const halfM = new Float32Array(triangles.length);
    triangles.forEach((i, t) => {
        indices[t * 3] = all[i];
        indices[t * 3 + 1] = all[i + 1];
        indices[t * 3 + 2] = all[i + 2];
        halfM[t] = widthOf(i) * 0.1;
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(tile.riverPositions, 3));
    // Directions are stored xyz + one pad byte, like land normals, so each
    // vertex stays 4-byte aligned.
    const dirBuffer = new THREE.InterleavedBuffer(tile.riverDirections as unknown as Int8Array, 4);
    g.setAttribute('riverDir', new THREE.InterleavedBufferAttribute(dirBuffer, 3, 0, true));
    // Raw, not normalised: the shader wants decimetres, not a 0..1 fraction.
    g.setAttribute('riverHalf', new THREE.BufferAttribute(tile.riverHalfWidths, 1, false));
    // The filtered list, not the whole stream: with every index the water
    // material drew the landuse outlines too, as blue lines round each field.
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g.userData.strokeHalfM = halfM;
    return g;
}

/**
 * The triangles of a watercourse stroke geometry worth drawing, as an index
 * draw range: those at least `minHalfM` and under `maxHalfM` half-wide.
 * `halfM` is the geometry's `userData.strokeHalfM`, the triangles'
 * half-widths in metres, ascending (strokeGeometry sorts them so).
 */
export function riverStrokeRange(
    halfM: Float32Array, minHalfM: number, maxHalfM: number,
): { start: number; count: number } {
    const lowerBound = (v: number) => {
        let lo = 0, hi = halfM.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (halfM[mid] < v) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        return lo;
    };
    const first = lowerBound(minHalfM);
    const end = Math.max(first, lowerBound(maxHalfM));
    return { start: first * 3, count: (end - first) * 3 };
}

/** Scene position of a tile's local frame origin. */
export function tileOriginWorld(
    id: TileKey, centerHeightM: number, basis: EnuBasis,
): THREE.Vector3 {
    const b = tileBounds(id);
    const lon = (b.west + b.east) / 2;
    const lat = (b.south + b.north) / 2;
    // Scene axes are x=east, y=up, z=south; see sceneFromEnu.
    return sceneFromEnu(ecefToEnu(basis, geodeticToEcef(lat, lon, centerHeightM)));
}

export function buildTileMeshes(
    tile: PtmTile,
    basis: EnuBasis,
    materials: ToneMaterials,
    riverMaterial?: THREE.Material,
    onBeforeRender?: THREE.Mesh['onBeforeRender'],
    /**
     * Rotation from the frame the tile was baked in into the one being drawn.
     * Identity whenever they are the same, which is every session flying in
     * the area the bake was centred on. See `enuFrameRotation`.
     */
    frameFix?: THREE.Quaternion,
    /** Which land geometry `land` starts on. A later switch swaps geometry, not tiles. */
    shading: TerrainShading = TerrainShading.FACETED,
    /** Landuse region edges. Omit and they are not drawn. */
    outlineMaterial?: THREE.Material,
    /**
     * The pyramid's finest zoom: a tile there carries land-use regions as
     * exact fills lifted over the ground; coarser tiles carry them as votes
     * painted onto it. See LANDUSE_REVEAL_MIN_PX for why the shader cares.
     */
    leafZoom: number = Infinity,
): TileMeshes {
    const group = new THREE.Group();
    group.name = `tile:${tile.id.z}/${tile.id.x}/${tile.id.y}`;
    group.position.copy(tileOriginWorld(tile.id, tile.centerHeightM, basis));
    if (frameFix) {
        // Vertices are offsets from the tile centre in the bake's axes; the
        // position above is already in the drawing frame, so only the offsets
        // need turning. Normals ride along via the object's world matrix.
        group.quaternion.copy(frameFix);
    }
    // Positions are quantised; the mesh transform turns them into metres.
    // The scale must stay uniform: updateUniforms builds normalModelMatrix
    // from matrixWorld with getNormalMatrix (inverse transpose), so a
    // non-uniform scale would skew the baked world-space normals and wash out
    // the per-facet shading. See PtmTile.quantScale.
    group.scale.setScalar(tile.quantScale);
    // A tile's position/rotation/scale are set exactly once, right here, and
    // never change again for its lifetime - only its parent's matrixWorld
    // moves it, via the camera-relative rebase every frame (see
    // submitCameraRelative). Composing position+quaternion+scale into a local
    // matrix is real trig-and-multiply work three.js otherwise redoes for
    // every resident tile on every single frame for nothing; disabling it
    // here still leaves matrixWorld tracking the moving parent correctly
    // (matrixWorldAutoUpdate is untouched), it just stops recomputing the
    // static local matrix that world matrix is built from.
    group.updateMatrix();
    group.matrixAutoUpdate = false;

    let bytes = 0;
    const meshes: TileMeshes = {
        group, bytes: 0, geometricErrorM: tile.geometricErrorM, sagM: triangleSagM(tile), border: tile.border,
        centerHeightM: tile.centerHeightM,
        heightOnly: (tile.flags & PTM_FLAG_HEIGHT_ONLY) !== 0,
    };

    const lg = landGeometry(tile);
    if (lg) {
        // Only pay the weld-and-average pass for tiles that will actually be
        // drawn in SMOOTH mode. A later switch to SMOOTH builds it lazily for
        // whatever is resident at the time — see
        // TerrainEntity.setTerrainShading — rather than every tile upload
        // paying it up front regardless of the active setting.
        const smoothLg = shading === TerrainShading.SMOOTH
            ? buildSmoothLandGeometry(
                tile.landPositions, tile.landNormals, tile.landAttrs,
                (lg.getAttribute('regionSize') as THREE.BufferAttribute).array as Uint16Array,
            )
            : undefined;
        const mesh = new THREE.Mesh(
            shading === TerrainShading.SMOOTH && smoothLg ? smoothLg : lg,
            materials as THREE.Material[],
        );
        mesh.frustumCulled = false;   // the quadtree already culled this tile
        mesh.matrixAutoUpdate = false; // identity local transform, never moves
        // Read per draw into uLodFills (see TerrainEntity).
        mesh.userData.landuseFills = tile.id.z >= leafZoom;
        if (onBeforeRender) {
            mesh.onBeforeRender = onBeforeRender;
        }
        group.add(mesh);
        meshes.land = mesh;
        meshes.landGeometryFaceted = lg;
        meshes.landGeometrySmooth = smoothLg;
        bytes += tile.landPositions.byteLength + tile.landNormals.byteLength
            + tile.landAttrs.byteLength + vertexCountOf(lg) * 2;   // regionSize
        if (smoothLg) {
            bytes += smoothLg.getIndex()?.array.byteLength ?? 0;
        }
    }

    const wg = waterGeometry(tile, basis, frameFix);
    if (wg) {
        const mesh = new THREE.Mesh(wg, materials as THREE.Material[]);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false; // identity local transform, never moves
        if (onBeforeRender) {
            mesh.onBeforeRender = onBeforeRender;
        }
        group.add(mesh);
        meshes.water = mesh;
        bytes += tile.waterPositions.byteLength + tile.waterIndices.byteLength;
    }

    const og = outlineMaterial ? strokeGeometry(tile, PTM_STROKE_KIND_OUTLINE) : undefined;
    if (og) {
        const mesh = new THREE.Mesh(og, outlineMaterial);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        // Same ordering argument as the rivers below, and before them, so a
        // river crossing a field edge draws over the edge rather than under it.
        mesh.renderOrder = 1;
        if (onBeforeRender) {
            mesh.onBeforeRender = onBeforeRender;
        }
        group.add(mesh);
        meshes.outlines = mesh;
        bytes += og.getIndex()?.array.byteLength ?? 0;
    }

    const rg = riverMaterial ? strokeGeometry(tile, PTM_STROKE_KIND_WATER) : undefined;
    if (rg) {
        const mesh = new THREE.Mesh(rg, riverMaterial);
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false; // identity local transform, never moves
        // After the surface it lies on, always. The stroke is lifted off the
        // ground by the pixel floor rather than sunk into it, so it has to win
        // ties against the terrain it covers rather than lose them. And after
        // the road strokes (ROAD_RENDER_ORDER), so a bridge over a canal
        // still shows the water.
        mesh.renderOrder = 2;
        if (onBeforeRender) {
            mesh.onBeforeRender = onBeforeRender;
        }
        group.add(mesh);
        meshes.rivers = mesh;
        bytes += tile.riverPositions.byteLength + tile.riverDirections.byteLength
            + tile.riverHalfWidths.byteLength + tile.riverIndices.byteLength;
    }

    meshes.bytes = bytes;
    return meshes;
}

export function disposeTileMeshes(m: TileMeshes): void {
    // `land.geometry` is only ever one of these two — dispose both directly
    // rather than through it, or the one not currently mounted would leak.
    m.landGeometryFaceted?.dispose();
    m.landGeometrySmooth?.dispose();
    m.water?.geometry.dispose();
    m.seamFill?.geometry.dispose();
    m.rivers?.geometry.dispose();
    m.outlines?.geometry.dispose();
    m.railWalls?.geometry.dispose();
    for (const sheet of m.coverUnderlay ?? []) {
        sheet.geometry.dispose();
    }
    if (m.cover instanceof THREE.DataTexture) {
        m.cover.dispose();
    }
    for (const trees of m.trees ?? []) {
        disposeScatterMesh(trees);
    }
    // Its material is one of the patches'.
    m.treeFarPoints?.geometry.dispose();
    m.treeFarPoints = undefined;
    // A sidecar still in flight must not bind to a released tile.
    m.cover = 'none';
    // Tree attachment is the one part of a tile still resolving
    // asynchronously (an in-flight species atlas fetch) after this runs.
    m.disposed = true;
    m.treeSource = undefined;
    closeScatter(m.treeCells);
    m.treeCells = undefined;
    m.group.clear();
}
