import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { drawShownOnly, listShownUnder } from './shownOnly';

function mesh(name: string, x = 0): THREE.Mesh {
    const m = new THREE.Mesh();
    m.name = name;
    m.position.x = x;
    return m;
}

/** What three's projectObject would push, in its order, with the group order it would carry. */
function drawn(o: THREE.Object3D, groupOrder = 0, out: string[] = []): string[] {
    if (!o.visible) {
        return out;
    }
    if (o.layers.mask !== 0) {
        if ((o as THREE.Group).isGroup) {
            groupOrder = o.renderOrder;
        } else if ((o as THREE.Mesh).isMesh) {
            out.push(`${o.name}@${groupOrder}:${o.matrixWorld.elements[12]}`);
        }
    }
    for (const c of o.children) {
        drawn(c, groupOrder, out);
    }
    return out;
}

function build(): { scene: THREE.Scene; root: THREE.Group; hidden: THREE.Mesh } {
    const scene = new THREE.Scene();
    const root = new THREE.Group();
    root.position.x = 100;
    scene.add(mesh('before'), root, mesh('after'));
    const tile = new THREE.Group();
    tile.position.x = 10;
    const hidden = mesh('hidden', 5);
    hidden.visible = false;
    const batched = mesh('batched');
    batched.layers.disableAll();
    batched.add(mesh('underBatched', 2));
    const parent = mesh('parent', 1);
    const hiddenChild = mesh('hiddenChild');
    hiddenChild.visible = false;
    parent.add(mesh('child', 3), hiddenChild);
    const ordered = new THREE.Group();
    ordered.renderOrder = 7;
    ordered.add(mesh('ordered', 4));
    const own = new THREE.Group();
    own.updateMatrixWorld = function (force) { THREE.Object3D.prototype.updateMatrixWorld.call(this, force); };
    own.add(mesh('own', 6));
    const off = new THREE.Group();
    off.visible = false;
    off.add(mesh('off'));
    tile.add(mesh('land', 1), hidden, batched, parent, ordered, own, off);
    root.add(tile, mesh('direct', 8));
    return { scene, root, hidden };
}

describe('drawShownOnly', () => {
    it('shows a render the same draws, in the same order and place, as the whole scene', () => {
        const plain = build();
        plain.scene.updateMatrixWorld();
        const { scene, root } = build();
        listShownUnder(root);
        const children = root.children;
        let seen: string[] = [];
        drawShownOnly(scene, () => {
            assert.equal(scene.matrixWorldAutoUpdate, false);
            seen = drawn(scene);
        });
        assert.deepEqual(seen, drawn(plain.scene));
        assert.ok(seen.length > 8);
        assert.equal(root.children, children);
        assert.equal(scene.matrixWorldAutoUpdate, true);
    });

    it('moves an object by all it missed while hidden, and drops one that hides', () => {
        const { scene, root, hidden } = build();
        listShownUnder(root);
        drawShownOnly(scene, () => assert.ok(!drawn(scene).some(d => d.startsWith('hidden'))));
        root.position.x = 200;
        drawShownOnly(scene, () => undefined);
        hidden.visible = true;
        drawShownOnly(scene, () => assert.ok(drawn(scene).includes('hidden@0:215')));
        root.visible = false;
        drawShownOnly(scene, () => assert.deepEqual(drawn(scene).map(d => d.split('@')[0]), ['before', 'after']));
    });

    it('puts the scene back when the render throws, and leaves a root of another scene alone', () => {
        const { scene, root } = build();
        listShownUnder(root);
        const children = root.children;
        assert.throws(() => drawShownOnly(scene, () => { throw new Error('lost'); }), /lost/);
        assert.equal(root.children, children);
        drawShownOnly(new THREE.Scene(), () => assert.equal(root.children, children));
    });
});
