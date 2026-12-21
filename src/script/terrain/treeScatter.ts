/**
 * Progressive scatter of a tile's trees, shrubs and rocks: generated only as
 * far as the camera can see them, and grown as it comes closer.
 *
 * The shader keeps a tree while its hash is under a keep fraction that falls
 * with its distance (treeKeepAt; both the screen-space and the distance
 * thinning), so from any eye the trees it draws are those with the smallest
 * hashes. Scattering a whole tile and then thinning it built every tree once
 * - at the top density setting some 85,000 a forested tile, 60-70 ms of the
 * main thread - for the shader to drop nine in ten of them a kilometre out.
 *
 * Here a patch's instances are generated in hash order instead, so any
 * prefix of them is an evenly thinned scatter of the whole patch, and only
 * the prefix the nearest point of the patch can keep is ever built
 * (ScatterCell.materialize). Growing a patch adds only the instances past
 * the prefix it has, into buffers with room to spare, and uploads only
 * those: a patch costs its final count once, however often it grows, and
 * a growth can stop at a deadline and carry on next frame. Each patch keeps a table of its eligible triangles'
 * cumulative expected counts; instance i lands at the point a base-2
 * radical inverse of i (rotated per patch) picks along that table, so every
 * power-of-two prefix spreads over the triangles in proportion to their
 * expected counts, as the per-triangle scatter did, and instance i is the
 * same however long the prefix. Its hash is (i + 0.5) / count: the thinning
 * keeps a prefix, uniformly spread, exactly as with a shuffled full scatter.
 * Planning a tile is one pass over its triangles, whatever the density.
 */

import * as THREE from 'three';
import { PaletteCategory } from '../config/palettes/palette';
import { SceneMaterialManager, SceneMaterialPrimitiveType } from '../scene/materials/materials';
import { TreeBillboardPointFragProgram } from '../scene/materials/shaders/treeBillboardFP';
import { TreeBillboardPointVertProgram } from '../scene/materials/shaders/treeBillboardVP';
import { ROCK_SHAPE_COUNT } from '../scene/vegetation/stoneSprites';
import { Species, TREE_LEAF_GAIN } from '../scene/vegetation/treeSprites';
import { PtmTile } from './ptm';
import {
    CLUTTER_SPACING_M2, GREEN_DENSITY_BOOST, OPEN_GROUND_CLASSES, STONE_HEIGHT_M, STONE_SCALE_JITTER, STONE_SCALE_MIN,
    TOTAL_CLUTTER_SAFETY_CAP, buildStoneQuadGeometry, greenSplit,
} from './stones';
import {
    BUSH_SCALE, HEATH_CLASS, MANGROVE_CLASS, SHRUB_CLASS, SHRUB_SCALE, TOTAL_TREE_SAFETY_CAP, TREE_HEIGHT_M,
    TREE_MIN_SIZE_PX, TREE_RANGE_UNIFORM, buildTreeQuadGeometry, forestSpecies, grownSizeM, hash01, instancedMeshOver,
    loneTreeSpecies, spacingOf, tileTropicality, treeKeepAt, treeSpacingM, writeScaleTranslate,
} from './treeBillboards';

/**
 * Patches a side a leaf tile's scatter is split into: each is culled,
 * thinned and grown on its own. A coarser tile, drawn only far out, is
 * split into fewer (see scatterCellsPerSide): it is several leaves across,
 * and every patch with a tree in it is a draw call.
 */
export const LEAF_CELLS = 4;

/** Patches a side for a tile `levelsAboveLeaf` zoom levels coarser than the leaves: patches about a leaf's quarter or larger. */
export function scatterCellsPerSide(levelsAboveLeaf: number): number {
    return Math.max(1, LEAF_CELLS >> Math.max(0, levelsAboveLeaf));
}
/**
 * A patch is built for the keep fraction at this share of its current near
 * distance, so the camera can close in that far before it grows again - and
 * each growth is several times the last, its cost a geometric series.
 */
const GROW_REACH = 0.6;
/** A patch never builds fewer instances than this (or all it has): growing a handful at a time is all overhead. */
const MIN_BUILD = 64;
/** The tallest tree instance scale: jitter up to 1.15. */
const TREE_MAX_SCALE = 1.15;

export interface ScatterTextures {
    /** The species atlas; without it no vegetation is built. */
    tree?: THREE.Texture;
    /** The rock atlas; without it no rocks are built. */
    stone?: THREE.Texture;
}

/** What one tile scatters with: shared by its patches. */
interface ScatterSource {
    tile: PtmTile;
    materials: SceneMaterialManager;
    textures: ScatterTextures;
    onExcluded?: (x: number, z: number, y: number) => boolean;
    /** Where only low growth stands (under a power line, powerClearance.ts): trees there become shrubs. */
    onLowOnly?: (x: number, z: number) => boolean;
    /** Metres between the vegetation, for the screen-space thinning (treeSpacingM). */
    vegSpacingM: number;
    /** The tile's share of tropical forest (tileTropicality). */
    tropicality: number;
}

/** One patch of a tile's scatter, built as far as `coverage` of it. */
export class ScatterCell {
    /** Share of the patch's instances built: those with a hash under this. */
    coverage = 0;
    /** The vegetation built so far, if any. */
    veg: THREE.InstancedMesh | undefined;
    /** The rocks built so far, if any. */
    rocks: THREE.InstancedMesh | undefined;
    /** Instances generated so far (excluded ones included): the next to generate. */
    private built = 0;
    private vegArrays: InstanceArrays | undefined;
    private rockArrays: InstanceArrays | undefined;
    private vegMaterial: THREE.ShaderMaterial | undefined;
    private vegPointMaterial: THREE.ShaderMaterial | undefined;
    private rockMaterial: THREE.ShaderMaterial | undefined;

    constructor(
        private readonly source: ScatterSource,
        /** The patch's eligible triangles, by index into the tile's land. */
        readonly tris: Uint32Array,
        /** Expected instances up to and including each of `tris`, ascending. */
        readonly cdf: Float64Array,
        /** How many instances the whole patch has. */
        readonly count: number,
        /** The patch's rotation of the radical inverse. */
        private readonly offset: number,
        /** The patch's salt for its instances' random numbers. */
        private readonly seed: number,
        /** Bounds of everything the patch can grow, in the tile's metres. */
        readonly bounds: THREE.Sphere,
        /** Metres between the patch's rocks, 0 without any. */
        readonly rockSpacingM: number,
        readonly hasVeg: boolean,
    ) {}

    /**
     * The share of this patch the shader can keep anywhere in it with its
     * near edge `nearM` from the camera: the coverage it needs.
     */
    needAt(nearM: number, pixelAngle: number, graze = 1): number {
        let need = 0;
        if (this.hasVeg && this.source.textures.tree) {
            need = treeKeepAt(nearM, this.source.vegSpacingM, pixelAngle, graze);
        }
        if (this.rockSpacingM > 0 && this.source.textures.stone
            && nearM * pixelAngle * TREE_MIN_SIZE_PX <= ROCK_SIZE_M) {
            need = Math.max(need, treeKeepAt(nearM, this.rockSpacingM, pixelAngle, graze));
        }
        return need;
    }

    /**
     * The coverage to build for a camera `nearM` from the patch (seen at an
     * elevation sine up to `graze`), ahead of it closing in.
     */
    targetAt(nearM: number, pixelAngle: number, graze = 1): number {
        const n = Math.max(
            Math.ceil(this.needAt(nearM * GROW_REACH, pixelAngle, Math.min(1, graze / GROW_REACH)) * this.count),
            Math.min(this.count, MIN_BUILD),
        );
        return Math.min(1, n / Math.max(this.count, 1));
    }

    /**
     * Grow the patch to its first `coverage` share of instances (never
     * shrinks), stopping early once `deadlineMs` (performance.now()) has
     * passed: coverage says how far it got. New instances go after the ones
     * built, uploaded on their own; returns the meshes made new - when a
     * buffer ran out of room - and those they replace (their geometry is the
     * caller's to dispose once out of the scene; the materials carry over).
     */
    materialize(coverage: number, deadlineMs = Infinity): { added: THREE.InstancedMesh[]; removed: THREE.InstancedMesh[] } {
        const n = Math.min(this.count, Math.ceil(coverage * this.count));
        if (n <= this.built) {
            return { added: [], removed: [] };
        }
        const { tile, onExcluded } = this.source;
        const total = this.cdf.length > 0 ? this.cdf[this.cdf.length - 1] : 0;
        const veg = this.vegArrays ??= new InstanceArrays(this.count);
        const rocks = this.rockArrays ??= new InstanceArrays(this.count);
        const vegFrom = veg.length;
        const rocksFrom = rocks.length;
        const pos = tile.landPositions;
        const attrs = tile.landAttrs;
        const q = tile.quantScale;
        const wantVeg = this.source.textures.tree !== undefined;
        const wantRocks = this.source.textures.stone !== undefined;
        const tropicality = this.source.tropicality;
        let i = this.built;
        for (; i < n; i++) {
            if (((i - this.built) & 255) === 255 && performance.now() >= deadlineMs) {
                break;
            }
            const u = fract(radicalInverse(i) + this.offset) * total;
            const k = upperBound(this.cdf, u);
            const lo = k > 0 ? this.cdf[k - 1] : 0;
            const r1 = Math.min(Math.max((u - lo) / Math.max(this.cdf[k] - lo, 1e-12), 0), 1);
            // Per-instance random numbers: one integer hash of the
            // instance, salted per use - a sine hash each was most of the cost.
            const s = Math.imul(i + 1, 0x9e3779b1) ^ this.seed;
            const r2 = rand(s, 1);
            const t = this.tris[k];
            const v = t * 9;
            const ax = pos[v] * q, ay = pos[v + 1] * q, az = pos[v + 2] * q;
            const bx = pos[v + 3] * q, by = pos[v + 4] * q, bz = pos[v + 5] * q;
            const cx = pos[v + 6] * q, cy = pos[v + 7] * q, cz = pos[v + 8] * q;
            // Uniform in the triangle (Osada et al.).
            const sr1 = Math.sqrt(r1);
            const wa = 1 - sr1, wb = sr1 * (1 - r2), wc = sr1 * r2;
            const x = wa * ax + wb * bx + wc * cx;
            const y = wa * ay + wb * by + wc * cy;
            const z = wa * az + wb * bz + wc * cz;
            if (onExcluded && onExcluded(x, z, y)) {
                continue;
            }
            const a = t * 12;
            const cls = attrs[a + 3];
            const tr = attrs[a] / 255, tg = attrs[a + 1] / 255, tb = attrs[a + 2] / 255;
            const pick = rand(s, 2);
            let species = -1;
            let shape = -1;
            if (spacingOf(cls) > 0) {
                // Heath: mostly heather-sized shrubs, one clump in four a
                // gorse or broom bush.
                species = cls === SHRUB_CLASS ? Species.SHRUB
                    : cls === HEATH_CLASS ? (pick < 0.25 ? Species.BUSH : Species.SHRUB)
                        : cls === MANGROVE_CLASS ? Species.MANGROVE
                            : forestSpecies(pick, rand(s, 8), tropicality);
            } else {
                const { pGreen, pTreeGivenGreen, pBushGivenNotTree } = greenSplit(tr, tg, tb);
                if (rand(s, 3) < pGreen) {
                    // A tree, else a bush or a plain shrub: a gradient from
                    // bare ground through scrub to the odd lone tree.
                    species = rand(s, 4) < pTreeGivenGreen
                        ? loneTreeSpecies(pick, rand(s, 8), tropicality)
                        : rand(s, 5) < pBushGivenNotTree ? Species.BUSH : Species.SHRUB;
                } else {
                    shape = Math.min(Math.floor(pick * ROCK_SHAPE_COUNT), ROCK_SHAPE_COUNT - 1);
                }
            }
            // Under a power line nothing grows past POWER_CLEARANCE_MAX_M: a shrub is about 3 m.
            if (species >= 0 && species !== Species.SHRUB && this.source.onLowOnly?.(x, z)) {
                species = Species.SHRUB;
            }
            // Facet normal, pointing up (tile axes: +X east, +Y up, +Z south).
            let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
            let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
            let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
            const nSign = (ny < 0 ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1);
            nx *= nSign; ny *= nSign; nz *= nSign;
            const hash = (i + 0.5) / this.count;
            const jitter = rand(s, 6);
            const shade = rand(s, 7);
            if (species >= 0 && wantVeg) {
                // A little scale jitter reads as size variation without
                // per-species geometry.
                const scale = (0.85 + jitter * 0.3)
                    * (species === Species.SHRUB ? SHRUB_SCALE : species === Species.BUSH ? BUSH_SCALE : 1);
                // a = lighter/darker variation; the shader mixes the ground
                // colour 50:50 with the palette green.
                veg.push(x, y, z, scale, species, nx, ny, nz, tr, tg, tb, (0.3 + shade * 0.3) * 0.72, hash);
            } else if (shape >= 0 && wantRocks) {
                rocks.push(x, y, z, STONE_SCALE_MIN + jitter * STONE_SCALE_JITTER, shape, nx, ny, nz, tr, tg, tb,
                    (0.35 + shade * 0.35) * 0.9, hash);
            }
        }
        this.built = i;
        this.coverage = i / Math.max(this.count, 1);
        const added: THREE.InstancedMesh[] = [];
        const removed: THREE.InstancedMesh[] = [];
        const vegMesh = veg.publish(this.veg, vegFrom, () => buildTreeQuadGeometry(), () => this.vegMaterialFor(), this.bounds);
        if (vegMesh !== this.veg) {
            if (this.veg) removed.push(this.veg);
            this.veg = vegMesh;
            if (vegMesh) {
                vegMesh.userData.treeSpacingM = this.source.vegSpacingM;
                vegMesh.userData.treePoints = pointsOver(vegMesh, this.vegPointMaterialFor(), this.bounds);
                added.push(vegMesh);
            }
        }
        const rockMesh = rocks.publish(this.rocks, rocksFrom, () => buildStoneQuadGeometry(), () => this.rockMaterialFor(),
            this.bounds);
        if (rockMesh !== this.rocks) {
            if (this.rocks) removed.push(this.rocks);
            this.rocks = rockMesh;
            if (rockMesh) {
                rockMesh.userData.treeSpacingM = this.rockSpacingM;
                rockMesh.userData.treeSizeM = ROCK_SIZE_M;
                added.push(rockMesh);
            }
        }
        return { added, removed };
    }

    /** The meshes the patch has built, vegetation then rocks. */
    meshes(): THREE.InstancedMesh[] {
        return [this.veg, this.rocks].filter((m): m is THREE.InstancedMesh => m !== undefined);
    }

    private vegMaterialFor(): THREE.ShaderMaterial {
        if (!this.vegMaterial) {
            this.vegMaterial = this.source.materials.build({
                type: SceneMaterialPrimitiveType.TREE_BILLBOARD,
                // The canopy is neutral grey in the atlas, its shading (see
                // treeSprites.ts), and gets tinted in the fragment shader by
                // this category's resolved colour, so trees read as the same
                // forest green the ground is painted - and follow the same
                // palette/time-of-day changes.
                category: PaletteCategory.TERRAIN_FOREST,
                depthWrite: true,
                map: this.source.textures.tree!,
                leafGain: TREE_LEAF_GAIN,
            }) as THREE.ShaderMaterial;
            this.vegMaterial.uniforms.uTreeSpacingM = { value: this.source.vegSpacingM };
            this.vegMaterial.uniforms.uTreeRangeM = TREE_RANGE_UNIFORM;
        }
        return this.vegMaterial;
    }

    /** The vegetation's far material: the same, drawn as point sprites (see pointsOver). */
    private vegPointMaterialFor(): THREE.ShaderMaterial {
        if (!this.vegPointMaterial) {
            this.vegPointMaterial = this.source.materials.build({
                type: SceneMaterialPrimitiveType.TREE_BILLBOARD,
                category: PaletteCategory.TERRAIN_FOREST,
                depthWrite: true,
                map: this.source.textures.tree!,
                leafGain: TREE_LEAF_GAIN,
            }) as THREE.ShaderMaterial;
            this.vegPointMaterial.vertexShader = TreeBillboardPointVertProgram;
            this.vegPointMaterial.fragmentShader = TreeBillboardPointFragProgram;
            this.vegPointMaterial.uniforms.uTreeSpacingM = { value: this.source.vegSpacingM };
            this.vegPointMaterial.uniforms.uTreeRangeM = TREE_RANGE_UNIFORM;
        }
        return this.vegPointMaterial;
    }

    private rockMaterialFor(): THREE.ShaderMaterial {
        if (!this.rockMaterial) {
            this.rockMaterial = this.source.materials.build({
                type: SceneMaterialPrimitiveType.TREE_BILLBOARD,
                // Tinted like the trees, by the bare-ground colour.
                category: PaletteCategory.TERRAIN_BARE,
                depthWrite: true,
                map: this.source.textures.stone!,
            }) as THREE.ShaderMaterial;
            this.rockMaterial.uniforms.uTreeSpacingM = { value: this.rockSpacingM };
            this.rockMaterial.uniforms.uTreeRangeM = TREE_RANGE_UNIFORM;
        }
        return this.rockMaterial;
    }
}

/**
 * A tree mesh's far stand-in: the same instances as one point sprite each
 * (TreeBillboardPointVertProgram), one vertex run per tree instead of four.
 * Its geometry holds the mesh's own instance attributes - the same objects,
 * so the same GPU buffers, uploaded once, reordered together
 * (orderTreesFor) - and draws as many as the mesh would
 * (geometry.instanceCount). Not in the scene by itself: terrainEntity.ts
 * shows it in the mesh's place once the mesh's trees are a few pixels tall.
 */
function pointsOver(mesh: THREE.InstancedMesh, material: THREE.Material, bounds: THREE.Sphere): THREE.Points {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    geometry.setAttribute('instanceMatrix', mesh.instanceMatrix);
    for (const name of ['instanceShade', 'instanceNormal', 'instanceSpecies', 'instanceHash']) {
        geometry.setAttribute(name, mesh.geometry.getAttribute(name));
    }
    geometry.instanceCount = mesh.count;
    geometry.boundingSphere = bounds.clone();
    const points = new THREE.Points(geometry, material);
    points.frustumCulled = true;
    points.matrixAutoUpdate = false;
    points.visible = false;
    return points;
}

/**
 * One draw for a far tile: every point-sprite stand-in of its patches
 * (`meshes`' pointsOver) copied into one instance buffer, all of them drawn
 * - the shader thins them (a far patch holds a few thousand at most) - in
 * place of a draw per patch. Uses the first mesh's point material; null
 * without any instances.
 */
export function mergedTreePoints(meshes: THREE.InstancedMesh[]): THREE.Points | null {
    const parts = meshes.filter(m => treePointsOf(m) !== undefined && m.userData.treeTotal > 0);
    if (parts.length === 0) {
        return null;
    }
    const total = parts.reduce((n, m) => n + (m.userData.treeTotal as number), 0);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    const sizes: Array<[string, number]> = [
        ['instanceMatrix', 16], ['instanceShade', 4], ['instanceNormal', 3], ['instanceSpecies', 1], ['instanceHash', 1],
    ];
    for (const [name, size] of sizes) {
        const out = new Float32Array(total * size);
        let at = 0;
        for (const m of parts) {
            const src = (name === 'instanceMatrix' ? m.instanceMatrix : m.geometry.getAttribute(name)).array as Float32Array;
            const n = (m.userData.treeTotal as number) * size;
            out.set(src.subarray(0, n), at);
            at += n;
        }
        geometry.setAttribute(name, new THREE.InstancedBufferAttribute(out, size));
    }
    geometry.instanceCount = total;
    const bounds = new THREE.Box3();
    for (const m of parts) {
        bounds.union(new THREE.Box3().setFromCenterAndSize(m.boundingSphere!.center,
            new THREE.Vector3().setScalar(2 * m.boundingSphere!.radius)));
    }
    geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
    const points = new THREE.Points(geometry, treePointsOf(parts[0])!.material);
    points.frustumCulled = true;
    points.matrixAutoUpdate = false;
    return points;
}

/** A scatter mesh's point-sprite stand-in, if it has one (pointsOver). */
export function treePointsOf(mesh: THREE.InstancedMesh): THREE.Points | undefined {
    return mesh.userData.treePoints as THREE.Points | undefined;
}

/**
 * Let go of a scatter mesh and its stand-in: their geometry, and their
 * materials unless `keepMaterials` (a patch's next build reuses them).
 */
export function disposeScatterMesh(mesh: THREE.InstancedMesh, keepMaterials = false): void {
    const points = treePointsOf(mesh);
    points?.removeFromParent();
    points?.geometry.dispose();
    mesh.geometry.dispose();
    if (!keepMaterials) {
        (points?.material as THREE.Material | undefined)?.dispose();
        (mesh.material as THREE.Material).dispose();
    }
    // The per-instance buffers (instanceMatrix) are the renderer's to free,
    // and it does on this event only.
    mesh.dispose();
}

/** The tallest a rock is drawn, grown included: under TREE_MIN_SIZE_PX none of a patch's are. */
const ROCK_SIZE_M = grownSizeM(STONE_HEIGHT_M, STONE_SCALE_MIN + STONE_SCALE_JITTER);

/** Instance attributes and the floats each holds per instance. */
const INSTANCE_ATTRIBUTES: ReadonlyArray<[string, number]> = [
    ['instanceMatrix', 16], ['instanceShade', 4], ['instanceNormal', 3], ['instanceSpecies', 1], ['instanceHash', 1],
];
/** The fewest instances a patch's buffers are made for. */
const MIN_CAPACITY = 64;

/**
 * A patch's per-instance buffers, filled in hash order, with room to spare:
 * the arrays its mesh draws from (the mesh's own, reordered with it -
 * orderTreesFor), doubled - and the mesh remade - when they run out.
 */
class InstanceArrays {
    length = 0;
    private capacity = 0;
    private matrices = new Float32Array(0);
    private kind = new Float32Array(0);
    private normal = new Float32Array(0);
    private shade = new Float32Array(0);
    private hash = new Float32Array(0);

    constructor(private readonly maxCapacity: number) {}

    push(
        x: number, y: number, z: number, scale: number, kind: number, nx: number, ny: number, nz: number,
        r: number, g: number, b: number, a: number, hash: number,
    ): void {
        if (this.length === this.capacity) {
            this.reserve(Math.min(Math.max(this.maxCapacity, this.length + 1), Math.max(MIN_CAPACITY, this.capacity * 2)));
        }
        const s = this.length++;
        writeScaleTranslate(this.matrices, s, scale, x, y, z);
        this.kind[s] = kind;
        this.normal[s * 3] = nx;
        this.normal[s * 3 + 1] = ny;
        this.normal[s * 3 + 2] = nz;
        this.shade[s * 4] = r;
        this.shade[s * 4 + 1] = g;
        this.shade[s * 4 + 2] = b;
        this.shade[s * 4 + 3] = a;
        this.hash[s] = hash;
    }

    /** Room for `capacity` instances, the ones there kept (in their current order). */
    private reserve(capacity: number): void {
        const grow = (old: Float32Array, size: number): Float32Array<ArrayBuffer> => {
            const out = new Float32Array(capacity * size);
            out.set(old.subarray(0, this.length * size));
            return out;
        };
        this.matrices = grow(this.matrices, 16);
        this.kind = grow(this.kind, 1);
        this.normal = grow(this.normal, 3);
        this.shade = grow(this.shade, 4);
        this.hash = grow(this.hash, 1);
        this.capacity = capacity;
    }

    /**
     * The mesh that draws these instances: `mesh`, with instances `from` on
     * uploaded, while it still draws from these arrays; else a new one over
     * them (carrying `mesh`'s order); undefined while there are none.
     */
    publish(
        mesh: THREE.InstancedMesh | undefined, from: number, geometry: () => THREE.BufferGeometry,
        material: () => THREE.Material, bounds: THREE.Sphere,
    ): THREE.InstancedMesh | undefined {
        const n = this.length;
        if (n === 0) {
            return mesh;
        }
        if (mesh && mesh.instanceMatrix.array === this.matrices) {
            if (n > from) {
                for (const [name, size] of INSTANCE_ATTRIBUTES) {
                    const attr = (name === 'instanceMatrix'
                        ? mesh.instanceMatrix : mesh.geometry.getAttribute(name)) as THREE.BufferAttribute;
                    // Only the new ones: a reorder pending in the same frame
                    // adds a range of its own (permuteInstances).
                    attr.addUpdateRange(from * size, (n - from) * size);
                    attr.needsUpdate = true;
                }
                mesh.userData.treeTotal = n;
                mesh.count = n;
            }
            return mesh;
        }
        const g = geometry();
        const out = instancedMeshOver(g, material(), this.matrices);
        g.setAttribute('instanceShade', new THREE.InstancedBufferAttribute(this.shade, 4));
        g.setAttribute('instanceNormal', new THREE.InstancedBufferAttribute(this.normal, 3));
        g.setAttribute('instanceSpecies', new THREE.InstancedBufferAttribute(this.kind, 1));
        g.setAttribute('instanceHash', new THREE.InstancedBufferAttribute(this.hash, 1));
        out.instanceMatrix.needsUpdate = true;
        // The patch's bounds, not the instances': the same however far it is
        // built, so culling and the thinning's near edge do not shift as it grows.
        out.boundingSphere = bounds.clone();
        out.frustumCulled = true;
        out.matrixAutoUpdate = false;
        out.count = n;
        out.userData.treeTotal = n;
        if (mesh?.userData.treeOrder !== undefined) {
            // The copied prefix is in that order still.
            out.userData.treeOrder = mesh.userData.treeOrder;
        }
        return out;
    }
}

/** A tile's scatter split into patches, none of them built yet. */
export interface ScatterPlan {
    cells: ScatterCell[];
}

/**
 * Plan a tile's scatter at `densityScale` (the user's density setting):
 * which triangles grow what and how many, split into `cellsPerSide` squared patches
 * by triangle centroid. Builds nothing; see ScatterCell.materialize. Forest
 * and scrub classes scatter at their spacingOf, open ground at
 * CLUTTER_SPACING_M2 boosted by how green it is (see stones.ts), each family
 * capped at its safety cap by thinning every triangle alike.
 */
export function planScatter(
    tile: PtmTile,
    densityScale: number,
    materials: SceneMaterialManager,
    textures: ScatterTextures,
    onExcluded?: (x: number, z: number, y: number) => boolean,
    cellsPerSide = LEAF_CELLS,
    onLowOnly?: (x: number, z: number) => boolean,
): ScatterPlan {
    const CELLS = cellsPerSide;
    const triCount = tile.landAttrs.length / 12;
    const weight = new Float64Array(triCount);
    const rockWeight = new Float64Array(triCount);
    const area = new Float64Array(triCount);
    const forest = new Uint8Array(triCount);
    let forestSum = 0, clutterSum = 0;
    const pos = tile.landPositions;
    const q = tile.quantScale;
    for (let t = 0; t < triCount; t++) {
        const a = t * 12;
        const cls = tile.landAttrs[a + 3];
        const spacing = spacingOf(cls);
        const open = OPEN_GROUND_CLASSES.has(cls);
        if (spacing === 0 && !open) {
            continue;
        }
        const v = t * 9;
        const abx = (pos[v + 3] - pos[v]) * q, aby = (pos[v + 4] - pos[v + 1]) * q, abz = (pos[v + 5] - pos[v + 2]) * q;
        const acx = (pos[v + 6] - pos[v]) * q, acy = (pos[v + 7] - pos[v + 1]) * q, acz = (pos[v + 8] - pos[v + 2]) * q;
        const crx = aby * acz - abz * acy, cry = abz * acx - abx * acz, crz = abx * acy - aby * acx;
        area[t] = 0.5 * Math.sqrt(crx * crx + cry * cry + crz * crz);
        if (spacing > 0) {
            weight[t] = area[t] / spacing * densityScale;
            forest[t] = 1;
            forestSum += weight[t];
        } else {
            const { pGreen } = greenSplit(tile.landAttrs[a] / 255, tile.landAttrs[a + 1] / 255, tile.landAttrs[a + 2] / 255);
            weight[t] = area[t] / CLUTTER_SPACING_M2 * densityScale * (1 + pGreen * GREEN_DENSITY_BOOST);
            rockWeight[t] = weight[t] * (1 - pGreen);
            clutterSum += weight[t];
        }
    }
    // The caps grow with the user's density so the slider still changes
    // dense tiles instead of all clamping to the same count.
    const forestCap = TOTAL_TREE_SAFETY_CAP * Math.max(1, densityScale);
    const clutterCap = TOTAL_CLUTTER_SAFETY_CAP * Math.max(1, densityScale);
    const forestScale = forestSum > forestCap ? forestCap / forestSum : 1;
    const clutterScale = clutterSum > clutterCap ? clutterCap / clutterSum : 1;

    // Patches over the bounding box of the scattering triangles' centroids.
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const centroidX = new Float64Array(triCount);
    const centroidZ = new Float64Array(triCount);
    for (let t = 0; t < triCount; t++) {
        if (weight[t] <= 0) {
            continue;
        }
        const scale = forest[t] ? forestScale : clutterScale;
        weight[t] *= scale;
        rockWeight[t] *= scale;
        const v = t * 9;
        centroidX[t] = (pos[v] + pos[v + 3] + pos[v + 6]) * q / 3;
        centroidZ[t] = (pos[v + 2] + pos[v + 5] + pos[v + 8]) * q / 3;
        minX = Math.min(minX, centroidX[t]);
        maxX = Math.max(maxX, centroidX[t]);
        minZ = Math.min(minZ, centroidZ[t]);
        maxZ = Math.max(maxZ, centroidZ[t]);
    }
    if (minX > maxX) {
        return { cells: [] };
    }
    const sx = CELLS / Math.max(maxX - minX, 1e-6), sz = CELLS / Math.max(maxZ - minZ, 1e-6);
    const cellOf = new Int32Array(triCount).fill(-1);
    const sizes = new Uint32Array(CELLS * CELLS);
    for (let t = 0; t < triCount; t++) {
        if (weight[t] <= 0) {
            continue;
        }
        const c = Math.min(CELLS - 1, Math.floor((centroidX[t] - minX) * sx))
            + CELLS * Math.min(CELLS - 1, Math.floor((centroidZ[t] - minZ) * sz));
        cellOf[t] = c;
        sizes[c]++;
    }
    const source: ScatterSource = {
        // The safety cap thins a dense forest out: the screen-space thinning
        // has to know the spacing it left, or it thins the far trees out
        // again for spacing they no longer have.
        tile, materials, textures, onExcluded, onLowOnly, vegSpacingM: treeSpacingM(densityScale) / Math.sqrt(forestScale),
        tropicality: tileTropicality(tile.id),
    };
    const vegHeightM = grownSizeM(TREE_HEIGHT_M, TREE_MAX_SCALE);
    const cells: ScatterCell[] = [];
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    // Each patch's triangles, in mesh order: a counting sort by patch.
    const start = new Uint32Array(CELLS * CELLS + 1);
    for (let c = 0; c < CELLS * CELLS; c++) {
        start[c + 1] = start[c] + sizes[c];
    }
    const byCell = new Uint32Array(start[CELLS * CELLS]);
    const cursor = start.slice(0, CELLS * CELLS);
    for (let t = 0; t < triCount; t++) {
        if (cellOf[t] >= 0) {
            byCell[cursor[cellOf[t]]++] = t;
        }
    }
    for (let c = 0; c < CELLS * CELLS; c++) {
        if (sizes[c] === 0) {
            continue;
        }
        const tris = new Uint32Array(sizes[c]);
        const cdf = new Float64Array(sizes[c]);
        let n = 0, sum = 0, rockSum = 0, openArea = 0, vegSum = 0;
        box.makeEmpty();
        for (let j = start[c]; j < start[c + 1]; j++) {
            const t = byCell[j];
            sum += weight[t];
            rockSum += rockWeight[t];
            vegSum += weight[t] - rockWeight[t];
            if (!forest[t]) {
                openArea += area[t];
            }
            tris[n] = t;
            cdf[n++] = sum;
            for (let k = 0; k < 3; k++) {
                box.expandByPoint(p.set(pos[t * 9 + k * 3] * q, pos[t * 9 + k * 3 + 1] * q, pos[t * 9 + k * 3 + 2] * q));
            }
        }
        const seed = c * 97.13 + 13.7;
        const whole = Math.floor(sum);
        const count = whole + (hash01(seed) < sum - whole ? 1 : 0);
        if (count === 0) {
            continue;
        }
        box.max.y += vegSum > 0 ? vegHeightM : ROCK_SIZE_M;
        cells.push(new ScatterCell(
            source, tris, cdf, count, hash01(seed + 0.37), Math.floor(hash01(seed + 0.71) * 0x7fffffff),
            box.getBoundingSphere(new THREE.Sphere()),
            rockSum > 0 ? Math.sqrt(openArea / rockSum) : 0, vegSum > 0,
        ));
    }
    return { cells };
}

/** The base-2 radical inverse of `i`: its bits mirrored about the binary point, in [0, 1). */
export function radicalInverse(i: number): number {
    let b = i >>> 0;
    b = ((b & 0x55555555) << 1) | ((b >>> 1) & 0x55555555);
    b = ((b & 0x33333333) << 2) | ((b >>> 2) & 0x33333333);
    b = ((b & 0x0f0f0f0f) << 4) | ((b >>> 4) & 0x0f0f0f0f);
    b = ((b & 0x00ff00ff) << 8) | ((b >>> 8) & 0x00ff00ff);
    b = (b << 16) | (b >>> 16);
    return (b >>> 0) / 4294967296;
}

/** A uniform number in [0, 1) from instance hash `s` and a per-use `salt` (a murmur3 finaliser). */
function rand(s: number, salt: number): number {
    let h = (s ^ Math.imul(salt, 0x85ebca6b)) >>> 0;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function fract(x: number): number {
    return x - Math.floor(x);
}

/** The first index of `cdf` (ascending) above `u`, clamped to the last. */
function upperBound(cdf: Float64Array, u: number): number {
    let lo = 0, hi = cdf.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cdf[mid] > u) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    return lo;
}
