import * as THREE from 'three';

/**
 * The two looks of the plain clouds (cumulus field and cirrus): stippled, or
 * blended while the clouds' edges are set to blur. Every model carries the
 * meshes of both and only one set's materials are visible. Materials, not
 * meshes: entities draw clones of a model's meshes, which share them.
 */
const stippled: THREE.Material[] = [];
const blended: THREE.Material[] = [];
let softOn = false;

export function setCloudsSoft(on: boolean): void {
    softOn = on;
    for (const m of stippled) {
        m.visible = !on;
    }
    for (const m of blended) {
        m.visible = on;
    }
}

export function registerCloudLooks(stipple: THREE.Material, ...soft: THREE.Material[]): void {
    stippled.push(stipple);
    blended.push(...soft);
    setCloudsSoft(softOn);
}
