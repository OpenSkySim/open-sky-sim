import * as THREE from 'three';

const sphere = new THREE.Sphere();
const toTile = new THREE.Matrix4();

/**
 * `mesh`'s bounding sphere in the scene's own frame, `mesh` being a part of
 * the tile drawn by `tileGroup`, written to `out`.
 *
 * Not from the mesh's matrixWorld: the renderer draws camera-relative
 * (Renderer.submitCameraRelative), which leaves every matrixWorld relative to
 * whichever camera drew last. A tile group's own matrix is in the scene's
 * frame (the terrain root is the identity), set once and moved only by a
 * re-base (FrameShift.object), and what hangs off it does not move within it,
 * so the bounds are kept in the tile's frame.
 */
export function sphereInTile(mesh: THREE.Mesh, tileGroup: THREE.Object3D, out: THREE.Sphere): THREE.Sphere {
    return out.copy(tileSphereOf(mesh, tileGroup)).applyMatrix4(tileGroup.matrix);
}

/** `mesh`'s bounding sphere in the tile's own frame, kept on the mesh (see sphereInTile). */
function tileSphereOf(mesh: THREE.Mesh, tileGroup: THREE.Object3D): THREE.Sphere {
    let local = mesh.userData.tileSphere as THREE.Sphere | undefined;
    if (local === undefined) {
        const instanced = mesh as THREE.InstancedMesh;
        let bounds: THREE.Sphere | null;
        if (instanced.isInstancedMesh) {
            if (instanced.boundingSphere === null) {
                instanced.computeBoundingSphere();
            }
            bounds = instanced.boundingSphere;
        } else {
            if (mesh.geometry.boundingSphere === null) {
                mesh.geometry.computeBoundingSphere();
            }
            bounds = mesh.geometry.boundingSphere;
        }
        toTile.identity();
        for (let o: THREE.Object3D | null = mesh; o !== null && o !== tileGroup; o = o.parent) {
            if (o.matrixAutoUpdate) {
                o.updateMatrix();
            }
            toTile.premultiply(o.matrix);
        }
        local = (bounds ?? new THREE.Sphere()).clone().applyMatrix4(toTile);
        mesh.userData.tileSphere = local;
    }
    return local;
}

/**
 * An eye seen from one tile: worked out once, it measures any number of the
 * tile's parts without a matrix product each. A tile holds up to a few dozen
 * tree patches and a view a few thousand, measured several times a frame.
 * For tile groups scaled the same on every axis, as they all are.
 */
export class TileView {
    private readonly toTile = new THREE.Matrix4();
    private readonly up = new THREE.Vector3();
    /** The eye in the tile's frame. */
    readonly eye = new THREE.Vector3();
    /** Scene metres per unit of the tile's frame. */
    metresPerUnit = 1;
    private eyeY = 0;
    private originY = 0;

    constructor(private group: THREE.Object3D = new THREE.Object3D()) { }

    /** `eye` in the scene's frame. */
    set(tileGroup: THREE.Object3D, eye: THREE.Vector3): this {
        const m = tileGroup.matrix;
        this.group = tileGroup;
        this.eye.copy(eye).applyMatrix4(this.toTile.copy(m).invert());
        this.metresPerUnit = m.getMaxScaleOnAxis();
        this.up.set(m.elements[1], m.elements[5], m.elements[9]);
        this.originY = m.elements[13];
        this.eyeY = eye.y;
        return this;
    }

    /** `mesh`'s bounding sphere in the tile's frame. */
    sphereOf(mesh: THREE.Mesh): THREE.Sphere {
        return tileSphereOf(mesh, this.group);
    }

    /** Metres from the eye to the near edge of `sphere` (tile frame), 0 inside it. */
    nearM(sphere: THREE.Sphere): number {
        return Math.max(0, this.eye.distanceTo(sphere.center) - sphere.radius) * this.metresPerUnit;
    }

    /** Metres from the eye to the far edge of `sphere` (tile frame). */
    farM(sphere: THREE.Sphere): number {
        return (this.eye.distanceTo(sphere.center) + sphere.radius) * this.metresPerUnit;
    }

    /** Metres of height between the eye and the farther of the top and bottom of `sphere` (tile frame). */
    heightM(sphere: THREE.Sphere): number {
        return Math.abs(this.eyeY - this.originY - this.up.dot(sphere.center)) + sphere.radius * this.metresPerUnit;
    }
}

/**
 * Leave `o` out of the frame's matrix update while it is hidden. three moves
 * hidden objects too, and the camera-relative submit moves every one of them
 * every frame; most of a forested view's tree patches are hidden at any time.
 * The skipped update is owed: the first one after `o` shows again makes it.
 * For an object nothing reads the matrixWorld of while it is hidden.
 */
export function skipMatrixWhileHidden(o: THREE.Object3D): void {
    o.updateMatrixWorld = updateMatrixWorldIfShown;
}

function updateMatrixWorldIfShown(this: THREE.Object3D, force?: boolean): void {
    if (!this.visible) {
        this.matrixWorldNeedsUpdate = true;
        return;
    }
    THREE.Object3D.prototype.updateMatrixWorld.call(this, force);
}

/**
 * {@link skipMatrixWhileHidden} for everything under `root`, in one walk: over
 * Berlin two in three of the terrain's 8,000 objects are hidden, and moving
 * them was about a third of the frame's matrix work.
 */
export function skipHiddenMatricesUnder(root: THREE.Object3D): void {
    root.updateMatrixWorld = function (force = false) {
        updateShown(this, force);
    };
}

function updateShown(o: THREE.Object3D, force: boolean): void {
    if (!o.visible) {
        o.matrixWorldNeedsUpdate = true;
        return;
    }
    if (o.matrixAutoUpdate) {
        o.updateMatrix();
    }
    if (o.matrixWorldNeedsUpdate || force) {
        if (o.matrixWorldAutoUpdate) {
            if (o.parent === null) {
                o.matrixWorld.copy(o.matrix);
            } else {
                o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
            }
        }
        o.matrixWorldNeedsUpdate = false;
        force = true;
    }
    const children = o.children;
    for (let i = 0; i < children.length; i++) {
        const c = children[i];
        const own = c.updateMatrixWorld;
        if (own === THREE.Object3D.prototype.updateMatrixWorld || own === updateMatrixWorldIfShown) {
            updateShown(c, force);
        } else {
            c.updateMatrixWorld(force);
        }
    }
}

/** Share of the view's half-width let past its edges: a vertex is snapped by up to half a pixel. */
const VIEW_SLACK = 1.01;

const boxes = new WeakMap<THREE.BufferGeometry, { version: number; box: THREE.Box3 }>();
const toClip = new THREE.Matrix4();

/** The box round `geometry`'s positions, measured again after a write to them (a stitched edge). */
function boxOf(geometry: THREE.BufferGeometry): THREE.Box3 {
    const position = geometry.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const version = 'data' in position ? position.data.version : position.version;
    let held = boxes.get(geometry);
    if (held?.version !== version) {
        held = { version, box: (held?.box ?? new THREE.Box3()).setFromBufferAttribute(position as THREE.BufferAttribute) };
        boxes.set(geometry, held);
    }
    return held.box;
}

/**
 * Whether nothing of `mesh`, a part of the tile drawn by `tileGroup`, can land
 * on screen: the box round it lies wholly past one edge of the view, or behind
 * the eye. Far tighter than the tile's sphere, which for a flat tile reaches
 * as high as the tile is wide. `viewProjection` is the camera's projection
 * times its inverse world matrix, both in the scene's frame. The near and far
 * planes are left out, as both move after the lists are built.
 */
export function offScreen(mesh: THREE.Mesh, tileGroup: THREE.Object3D, viewProjection: THREE.Matrix4): boolean {
    const box = boxOf(mesh.geometry);
    if (box.isEmpty()) {
        return false;
    }
    toTile.identity();
    for (let o: THREE.Object3D | null = mesh; o !== null && o !== tileGroup; o = o.parent) {
        if (o.matrixAutoUpdate) {
            o.updateMatrix();
        }
        toTile.premultiply(o.matrix);
    }
    const e = toClip.multiplyMatrices(viewProjection, tileGroup.matrix).multiply(toTile).elements;
    // Clip space keeps x and y within -w..w: each edge is a plane in the box's own frame.
    return beyond(box, e, 0, 1, VIEW_SLACK) || beyond(box, e, 0, -1, VIEW_SLACK)
        || beyond(box, e, 1, 1, VIEW_SLACK) || beyond(box, e, 1, -1, VIEW_SLACK)
        || beyond(box, e, 0, 0, 1);
}

/** Whether all of `box` has `sign * row + slack * w` negative, `row` being clip x (0) or y (1). */
function beyond(box: THREE.Box3, e: number[], row: number, sign: number, slack: number): boolean {
    const x = sign * e[row] + slack * e[3];
    const y = sign * e[row + 4] + slack * e[7];
    const z = sign * e[row + 8] + slack * e[11];
    const at = sign * e[row + 12] + slack * e[15];
    // The corner farthest inside the plane decides.
    return at + x * (x > 0 ? box.max.x : box.min.x) + y * (y > 0 ? box.max.y : box.min.y)
        + z * (z > 0 ? box.max.z : box.min.z) < 0;
}

/** How far `mesh` is from `eye` at its near edge, both in the scene's own frame (see sphereInTile). */
export function nearDistanceInTile(mesh: THREE.Mesh, tileGroup: THREE.Object3D, eye: THREE.Vector3): number {
    return Math.max(0, sphereInTile(mesh, tileGroup, sphere).distanceToPoint(eye));
}
