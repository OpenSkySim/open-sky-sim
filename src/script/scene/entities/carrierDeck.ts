/**
 * Carrier collision from the kuz triangle mesh: gear springs and solid-world
 * contacts sample surface height from the baked soup (highest triangle under
 * each XZ query — works for flat deck and ski-jump ramp alike).
 */
import * as THREE from 'three';
import { AircraftCollisionMesh } from './aircraftDef';
import { Model } from '../models/models';

const EPS = 1e-8;

/**
 * Sentinel for "no surface of this kind here".
 *
 * It has to be -Infinity rather than 0. Every one of these samplers is folded
 * into a `Math.max` that decides the ground, and scene Y = 0 is not the
 * ground — it is the tangent plane at the play area's origin, which the
 * terrain curves away from. Returning 0 for a miss therefore clamped the
 * ground to Y >= 0 across the whole world: a hard invisible floor that an
 * aircraft hit in clear air, tens of metres up near the home airfield and
 * over a hundred at an imported one. See `HeightSampler.heightAtEnu`.
 */
export const NO_SURFACE_Y = -Infinity;

/** Static carrier collider: local triangle soup + world origin. */

export interface CarrierMeshCollider {
    /** World origin of the local mesh frame (carrier placement). */
    originX: number;
    originY: number;
    originZ: number;
    /** Local-frame triangle soup (same layout as {@link AircraftCollisionMesh}). */
    triangles: number[];
    aabb: { min: [number, number, number]; max: [number, number, number] };
    /** A carrier's lifts, each solid where it is now (not part of `triangles`). */
    lifts?: CarrierLiftCollider[];
    /**
     * The hangar floor an aircraft let down on a lift stands on, and the way
     * to it through each lift doorway: the ground there for an aircraft below
     * the flight deck (see {@link carrierBelowDeck}).
     */
    hangarFloor?: CarrierSoup;
}

/** A triangle soup in its collider's local frame. */
export interface CarrierSoup {
    triangles: number[];
    aabb: { min: [number, number, number]; max: [number, number, number] };
}

/** One lift: its platform as built (down), and how far up it is. */
export interface CarrierLiftCollider extends CarrierSoup {
    /** Unit direction it rises along, in the collider's frame. */
    up: [number, number, number];
    /** How far up it is now (m), and at the deck. */
    rise: number;
    fullRise: number;
    /** In the sim: where `rise` is on its way to (see SceneWorldQuery.stepCarrierLifts). */
    riseTarget?: number;
}

/**
 * An aircraft on a lift counts as below deck once its centre is this far under
 * the flight deck (m): from there nothing of it is held up by the deck's edge.
 */
const BELOW_DECK_M = 1.3;

/** Height of a lift's platform at (worldX, worldZ), where it is now, or {@link NO_SURFACE_Y} beside it. */
function liftSurfaceY(worldX: number, worldZ: number, c: CarrierMeshCollider, lift: CarrierLiftCollider): number {
    const { rise } = lift;
    const y = soupSurfaceY(worldX - c.originX - lift.up[0] * rise, worldZ - c.originZ - lift.up[2] * rise, lift);
    return c.originY + lift.up[1] * rise + y;
}

/** The lift platform over (worldX, worldZ), where it is now; {@link NO_SURFACE_Y} where there is none. */
export function sampleCarrierLiftY(worldX: number, worldZ: number, c: CarrierMeshCollider): number {
    let best = NO_SURFACE_Y;
    for (const lift of c.lifts ?? []) best = Math.max(best, liftSurfaceY(worldX, worldZ, c, lift));
    return best;
}

/**
 * Is an aircraft centred at (x, y, z) in the hangar or on a lift under the
 * flight deck? It gets there only on a lift: `was` says it already was. One
 * that flies at the ship's side meets the deck above, the hull being solid.
 */
export function carrierBelowDeck(x: number, y: number, z: number, c: CarrierMeshCollider, was: boolean): boolean {
    const floor = c.hangarFloor;
    if (!floor || !c.lifts) return false;
    for (const lift of c.lifts) {
        const top = liftSurfaceY(x, z, c, lift);
        if (top === NO_SURFACE_Y) continue;
        return y > top - 1 && y < top + lift.up[1] * (lift.fullRise - lift.rise) - BELOW_DECK_M;
    }
    if (!was) return false;
    const floorY = c.originY + soupSurfaceY(x - c.originX, z - c.originZ, floor);
    const fullRise = c.lifts.length > 0 ? c.lifts[0].fullRise : 0;
    return y > floorY - 1 && y < floorY + fullRise - BELOW_DECK_M;
}

/**
 * The ground for an aircraft below deck: the lift or the hangar floor, not the
 * flight deck over it. Outside them the hull is solid as ever.
 */
export function sampleCarrierBelowDeckY(worldX: number, worldZ: number, c: CarrierMeshCollider): number {
    const lift = sampleCarrierLiftY(worldX, worldZ, c);
    if (lift !== NO_SURFACE_Y) return lift;
    const floor = c.hangarFloor ? soupSurfaceY(worldX - c.originX, worldZ - c.originZ, c.hangarFloor) : NO_SURFACE_Y;
    return floor !== NO_SURFACE_Y ? c.originY + floor : sampleCarrierMeshSurfaceY(worldX, worldZ, c);
}

export function createCarrierMeshCollider(
    originX: number,
    originY: number,
    originZ: number,
    mesh: AircraftCollisionMesh,
): CarrierMeshCollider {
    return {
        originX,
        originY,
        originZ,
        triangles: mesh.triangles,
        aabb: mesh.aabb,
    };
}

/**
 * Bake a collision soup from a loaded {@link Model} (volumes + flats).
 * Uses each mesh's local TRS (already world-baked by ModelManager for nested groups).
 * An optional `root` transform (e.g. the placed entity's rotation/scale) is
 * applied on top, keeping the soup in the entity-local frame around its origin.
 * `maxLods` limits the bake to the most detailed levels (default: all of them).
 * `include`, if given, picks the meshes by node name (the carrier's moving
 * lifts and doors are baked apart from the rest; see carrierMachinery.ts).
 */
export function bakeCollisionMeshFromModel(
    model: Model,
    root?: THREE.Matrix4,
    maxLods = Infinity,
    include?: (name: string) => boolean,
): AircraftCollisionMesh | undefined {
    const flat: number[] = [];
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const tri = new THREE.Triangle();
    const mat = new THREE.Matrix4();

    const pushVert = (v: THREE.Vector3) => {
        flat.push(v.x, v.y, v.z);
    };

    const consumeMesh = (obj: THREE.Object3D) => {
        if (!('isMesh' in obj) || !obj.isMesh) {
            return;
        }
        const mesh = obj as THREE.Mesh;
        if (include && !include(mesh.name)) {
            return;
        }
        const geom = mesh.geometry;
        const pos = geom.getAttribute('position');
        if (!pos) {
            return;
        }
        mat.compose(mesh.position, mesh.quaternion, mesh.scale);
        if (root) {
            mat.premultiply(root);
        }
        const index = geom.index;
        const triCount = index ? index.count / 3 : pos.count / 3;
        for (let t = 0; t < triCount; t++) {
            let i0: number;
            let i1: number;
            let i2: number;
            if (index) {
                i0 = index.getX(t * 3);
                i1 = index.getX(t * 3 + 1);
                i2 = index.getX(t * 3 + 2);
            } else {
                i0 = t * 3;
                i1 = t * 3 + 1;
                i2 = t * 3 + 2;
            }
            vA.fromBufferAttribute(pos, i0).applyMatrix4(mat);
            vB.fromBufferAttribute(pos, i1).applyMatrix4(mat);
            vC.fromBufferAttribute(pos, i2).applyMatrix4(mat);
            // Skip degenerate / vertical-edge scraps with no XZ area.
            tri.set(vA, vB, vC);
            if (tri.getArea() < 1e-6) {
                continue;
            }
            pushVert(vA);
            pushVert(vB);
            pushVert(vC);
        }
    };

    for (let lod = 0; lod < Math.min(model.lod.length, maxLods); lod++) {
        const level = model.lod[lod];
        for (let i = 0; i < level.volumes.length; i++) {
            consumeMesh(level.volumes[i]);
        }
        for (let i = 0; i < level.flats.length; i++) {
            consumeMesh(level.flats[i]);
        }
    }

    if (flat.length < 9) {
        return undefined;
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < flat.length; i += 3) {
        const x = flat[i], y = flat[i + 1], z = flat[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
    }
    return {
        triangles: flat,
        aabb: {
            min: [minX, minY, minZ],
            max: [maxX, maxY, maxZ],
        },
    };
}

/** Barycentric test: is (px,pz) inside triangle projected on XZ? */
function pointInTriangleXZ(
    px: number, pz: number,
    ax: number, az: number,
    bx: number, bz: number,
    cx: number, cz: number,
): boolean {
    const v0x = cx - ax;
    const v0z = cz - az;
    const v1x = bx - ax;
    const v1z = bz - az;
    const v2x = px - ax;
    const v2z = pz - az;
    const dot00 = v0x * v0x + v0z * v0z;
    const dot01 = v0x * v1x + v0z * v1z;
    const dot02 = v0x * v2x + v0z * v2z;
    const dot11 = v1x * v1x + v1z * v1z;
    const dot12 = v1x * v2x + v1z * v2z;
    const denom = dot00 * dot11 - dot01 * dot01;
    if (Math.abs(denom) < EPS) {
        return false;
    }
    const inv = 1 / denom;
    const u = (dot11 * dot02 - dot01 * dot12) * inv;
    const v = (dot00 * dot12 - dot01 * dot02) * inv;
    return u >= -EPS && v >= -EPS && u + v <= 1 + EPS;
}

/** Plane Y at (px,pz) for triangle ABC (non-vertical). */
function planeYAtXZ(
    px: number, pz: number,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
): number | null {
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    // n = e1 × e2
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (Math.abs(ny) < EPS) {
        return null; // vertical face — no unique height
    }
    // n·(p-a)=0 → y = ay - (nx*(px-ax) + nz*(pz-az)) / ny
    return ay - (nx * (px - ax) + nz * (pz - az)) / ny;
}

/**
 * Highest mesh surface Y at (worldX, worldZ), or 0 if no triangle covers that XZ.
 * Uses XZ coverage + plane interpolation so ski-jump ramps are included.
 */
export function sampleCarrierMeshSurfaceY(
    worldX: number,
    worldZ: number,
    carrier: CarrierMeshCollider,
): number {
    const fixed = carrier.originY + soupSurfaceY(worldX - carrier.originX, worldZ - carrier.originZ, carrier);
    return carrier.lifts ? Math.max(fixed, sampleCarrierLiftY(worldX, worldZ, carrier)) : fixed;
}

/** The triangles over each square of a soup's plan, by their offset in `triangles`. */
interface SoupGrid {
    nx: number;
    nz: number;
    /** Cell c holds items[start[c]] up to items[start[c + 1]]. */
    start: Uint32Array;
    items: Uint32Array;
}

const SOUP_CELL_M = 2;
/** Under this many triangles a scan is as quick. */
const SOUP_GRID_MIN_TRIANGLES = 64;
/** Wider than the edge tolerance of {@link pointInTriangleXZ} on the largest triangle (m). */
const SOUP_CELL_PAD_M = 1e-3;

/** By the triangle array, which is never changed once baked: a soup's copies share it. */
const soupGrids = new WeakMap<number[], SoupGrid>();

/**
 * A ship is tens of thousands of triangles and is asked for its height dozens
 * of times a frame (shadows, the barricade, the gear), so each asks only the
 * triangles over its own square.
 */
function soupGrid(soup: CarrierSoup): SoupGrid | undefined {
    const tris = soup.triangles;
    if (tris.length < SOUP_GRID_MIN_TRIANGLES * 9) {
        return undefined;
    }
    let grid = soupGrids.get(tris);
    if (grid) {
        return grid;
    }
    const { min, max } = soup.aabb;
    const nx = Math.max(1, Math.ceil((max[0] - min[0]) / SOUP_CELL_M));
    const nz = Math.max(1, Math.ceil((max[2] - min[2]) / SOUP_CELL_M));
    const eachCell = (visit: (cell: number, i: number) => void) => {
        const at = (v: number, from: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor((v - from) / SOUP_CELL_M)));
        for (let i = 0; i + 8 < tris.length; i += 9) {
            const x0 = at(Math.min(tris[i], tris[i + 3], tris[i + 6]) - SOUP_CELL_PAD_M, min[0], nx);
            const x1 = at(Math.max(tris[i], tris[i + 3], tris[i + 6]) + SOUP_CELL_PAD_M, min[0], nx);
            const z0 = at(Math.min(tris[i + 2], tris[i + 5], tris[i + 8]) - SOUP_CELL_PAD_M, min[2], nz);
            const z1 = at(Math.max(tris[i + 2], tris[i + 5], tris[i + 8]) + SOUP_CELL_PAD_M, min[2], nz);
            for (let z = z0; z <= z1; z++) {
                for (let x = x0; x <= x1; x++) {
                    visit(z * nx + x, i);
                }
            }
        }
    };
    const start = new Uint32Array(nx * nz + 1);
    eachCell(c => { start[c + 1]++; });
    for (let c = 0; c < nx * nz; c++) {
        start[c + 1] += start[c];
    }
    const items = new Uint32Array(start[nx * nz]);
    const next = start.slice();
    eachCell((c, i) => { items[next[c]++] = i; });
    grid = { nx, nz, start, items };
    soupGrids.set(tris, grid);
    return grid;
}

/** Highest surface of a soup at (lx, lz) in its own frame, or {@link NO_SURFACE_Y}. */
function soupSurfaceY(lx: number, lz: number, soup: CarrierSoup): number {
    const { min, max } = soup.aabb;
    if (lx < min[0] || lx > max[0] || lz < min[2] || lz > max[2]) {
        return NO_SURFACE_Y;
    }
    const tris = soup.triangles;
    const grid = soupGrid(soup);
    const cell = grid && Math.min(grid.nz - 1, Math.floor((lz - min[2]) / SOUP_CELL_M)) * grid.nx
        + Math.min(grid.nx - 1, Math.floor((lx - min[0]) / SOUP_CELL_M));
    const from = grid ? grid.start[cell!] : 0;
    const to = grid ? grid.start[cell! + 1] : Math.floor(tris.length / 9);
    let bestY = -Infinity;
    for (let n = from; n < to; n++) {
        const i = grid ? grid.items[n] : n * 9;
        const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
        const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
        const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
        if (!pointInTriangleXZ(lx, lz, ax, az, bx, bz, cx, cz)) {
            continue;
        }
        const y = planeYAtXZ(lx, lz, ax, ay, az, bx, by, bz, cx, cy, cz);
        if (y !== null && y > bestY) {
            bestY = y;
        }
    }
    return bestY;
}

/** Highest carrier-mesh surface among colliders, or 0. */
export function sampleCarrierMeshSurfaceYMax(
    worldX: number,
    worldZ: number,
    carriers: readonly CarrierMeshCollider[],
): number {
    let maxY = NO_SURFACE_Y;
    for (let i = 0; i < carriers.length; i++) {
        const y = sampleCarrierMeshSurfaceY(worldX, worldZ, carriers[i]);
        if (y > maxY) {
            maxY = y;
        }
    }
    return maxY;
}

/** Side of the cells {@link MeshColliderIndex} buckets colliders into (m). */
const MESH_CELL_M = 128;
const meshCellKey = (cx: number, cz: number) => (cx + (1 << 20)) * (1 << 21) + (cz + (1 << 20));

/**
 * Static mesh colliders bucketed into a grid by their boxes, so a ground
 * query tests only the few whose box can hold it. An airfield's pavement is
 * hundreds of them (pavementColliders.ts), and the sim asks for the ground
 * under every hull point of every aircraft each step.
 */
export class MeshColliderIndex {
    private readonly list: CarrierMeshCollider[] = [];
    private readonly grid = new Map<number, number[]>();

    constructor(colliders: readonly CarrierMeshCollider[] = []) {
        this.add(colliders);
    }

    add(colliders: readonly CarrierMeshCollider[]): void {
        for (const c of colliders) {
            const i = this.list.length;
            this.list.push(c);
            const x0 = Math.floor((c.originX + c.aabb.min[0]) / MESH_CELL_M);
            const x1 = Math.floor((c.originX + c.aabb.max[0]) / MESH_CELL_M);
            const z0 = Math.floor((c.originZ + c.aabb.min[2]) / MESH_CELL_M);
            const z1 = Math.floor((c.originZ + c.aabb.max[2]) / MESH_CELL_M);
            for (let cx = x0; cx <= x1; cx++) {
                for (let cz = z0; cz <= z1; cz++) {
                    const k = meshCellKey(cx, cz);
                    const cell = this.grid.get(k);
                    if (cell) {
                        cell.push(i);
                    } else {
                        this.grid.set(k, [i]);
                    }
                }
            }
        }
    }

    /** {@link sampleCarrierMeshSurfaceYMax} over this index. */
    sampleYMax(worldX: number, worldZ: number): number {
        const cell = this.grid.get(meshCellKey(Math.floor(worldX / MESH_CELL_M), Math.floor(worldZ / MESH_CELL_M)));
        let maxY = NO_SURFACE_Y;
        if (cell === undefined) {
            return maxY;
        }
        for (let n = 0; n < cell.length; n++) {
            const y = sampleCarrierMeshSurfaceY(worldX, worldZ, this.list[cell[n]]);
            if (y > maxY) {
                maxY = y;
            }
        }
        return maxY;
    }
}
