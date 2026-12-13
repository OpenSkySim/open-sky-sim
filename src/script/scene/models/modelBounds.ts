import * as THREE from 'three';
import { Model } from './models';

/** Bounds of a body model's LOD 0 meshes, in its own frame; a 10 x 4 x 10 m box until it has any. */
export function bodyBounds(model: Model): THREE.Box3 {
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    for (const obj of model.lod[0]?.volumes ?? []) {
        const geometry = (obj as THREE.Mesh).geometry;
        if (!geometry) continue;
        geometry.computeBoundingBox();
        if (!geometry.boundingBox) continue;
        obj.updateMatrix();
        box.union(part.copy(geometry.boundingBox).applyMatrix4(obj.matrix));
    }
    return box.isEmpty() ? new THREE.Box3(new THREE.Vector3(-5, -2, -5), new THREE.Vector3(5, 2, 5)) : box;
}
