import * as THREE from 'three';

type Kinds = Partial<Record<'isMesh' | 'isPoints' | 'isLine' | 'isSprite' | 'isLight' | 'isLOD' | 'isLightProbeGrid', boolean>>;

/** Each root that is drawn from a list, and the list its last matrix update left. */
const shownUnder = new Map<THREE.Object3D, THREE.Object3D[]>();

/**
 * Have everything under `root` moved and listed for the draw in one walk.
 *
 * three walks a scene once to move it and once to find what to draw, and the
 * shader warm-up walks it before that. Over Berlin the terrain holds 8,000
 * objects of which some 700 are drawn: the rest are hidden, or drawn by a
 * batch and hidden by their layers. Here the walk that moves them also lists
 * the ones to draw, and drawShownOnly() shows the other two walks that list.
 *
 * Hidden objects are not moved. That update is owed: the first one after an
 * object shows again makes it. So nothing may read the matrixWorld of an
 * object under `root` while it is hidden.
 */
export function listShownUnder(root: THREE.Object3D): void {
    const shown: THREE.Object3D[] = [];
    shownUnder.set(root, shown);
    root.updateMatrixWorld = function (force = false) {
        shown.length = 0;
        moveShown(this, force, this.visible ? shown : undefined, true);
    };
}

/** Whether three does more with `o` than descend into it and draw it, so that its own subtree must stay whole. */
function keepsSubtree(o: THREE.Object3D): boolean {
    const k = o as THREE.Object3D & Kinds;
    if (k.isLight || k.isLOD || k.isSprite || k.isLightProbeGrid || o.renderOrder !== 0 && (o as THREE.Group).isGroup) {
        return true;
    }
    return o.children.length > 0 && o.layers.mask !== 0 && (k.isMesh || k.isPoints || k.isLine) === true;
}

function isDrawn(o: THREE.Object3D): boolean {
    const k = o as THREE.Object3D & Kinds;
    return o.layers.mask !== 0 && (k.isMesh || k.isPoints || k.isLine) === true;
}

/** Most parts of a tile sit in its frame as it is: a copy, not a product. */
function placeUnder(o: THREE.Object3D, parent: THREE.Matrix4): void {
    const e = o.matrix.elements;
    if (e[12] === 0 && e[13] === 0 && e[14] === 0 && e[0] === 1 && e[5] === 1 && e[10] === 1
        && e[1] === 0 && e[2] === 0 && e[4] === 0 && e[6] === 0 && e[8] === 0 && e[9] === 0
        && e[3] === 0 && e[7] === 0 && e[11] === 0 && e[15] === 1) {
        o.matrixWorld.copy(parent);
    } else {
        o.matrixWorld.multiplyMatrices(parent, o.matrix);
    }
}

function moveShown(o: THREE.Object3D, force: boolean, out: THREE.Object3D[] | undefined, isRoot: boolean): void {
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
                placeUnder(o, o.parent.matrixWorld);
            }
        }
        o.matrixWorldNeedsUpdate = false;
        force = true;
    }
    if (out !== undefined && !isRoot) {
        if (keepsSubtree(o)) {
            out.push(o);
            out = undefined;
        } else if (isDrawn(o)) {
            out.push(o);
        }
    }
    const children = o.children;
    for (let i = 0; i < children.length; i++) {
        const c = children[i];
        if (!c.visible) {
            c.matrixWorldNeedsUpdate = true;
        } else if (c.updateMatrixWorld === THREE.Object3D.prototype.updateMatrixWorld) {
            moveShown(c, force, out, false);
        } else {
            // It moves its subtree in its own way, so that stays whole too.
            c.updateMatrixWorld(force);
            out?.push(c);
        }
    }
}

function isUnder(o: THREE.Object3D, scene: THREE.Object3D): boolean {
    for (let at: THREE.Object3D | null = o; at !== null; at = at.parent) {
        if (at === scene) {
            return true;
        }
    }
    return false;
}

/**
 * Move `scene` and run `draw`, a render of it, with each listShownUnder() root
 * in it holding just what it shows. `draw` must neither add to nor take from
 * such a root.
 */
export function drawShownOnly(scene: THREE.Object3D, draw: () => void): void {
    const auto = scene.matrixWorldAutoUpdate;
    if (auto) {
        scene.updateMatrixWorld();
    }
    const whole: [THREE.Object3D, THREE.Object3D[]][] = [];
    if (auto) {
        for (const [root, shown] of shownUnder) {
            if (isUnder(root, scene)) {
                whole.push([root, root.children]);
                root.children = shown;
            }
        }
    }
    scene.matrixWorldAutoUpdate = false;
    try {
        draw();
    } finally {
        scene.matrixWorldAutoUpdate = auto;
        for (const [root, children] of whole) {
            root.children = children;
        }
    }
}
