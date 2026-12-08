import * as THREE from 'three';
import { Palette } from '../config/palettes/palette';
import { LODHelper } from '../render/helpers';
import { ModelManager } from '../scene/models/models';
import { SceneLayers } from '../scene/scene';
import { pylonsOf, PylonSource } from './pylons';
import { storeById } from './stores';

/** The store models' frame (X forward) into the aircraft's (Z forward, +X left). */
const STORE_TO_BODY = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
const ONE = new THREE.Vector3(1, 1, 1);

interface Hung {
    model: LODHelper;
    /** Body frame: the pylon point, the store's axis its radius below. */
    offset: THREE.Vector3;
}

/**
 * The stores a loadout hangs on an airframe, drawn with it. Pylons the
 * airframe does not have and stores nobody knows are left off.
 */
export class StoresRack {
    private hung: Hung[] = [];
    private readonly _p = new THREE.Vector3();
    private readonly _q = new THREE.Quaternion();

    constructor(private readonly models: ModelManager) {}

    get empty(): boolean {
        return this.hung.length === 0;
    }

    /** Hang `loadout` (store id by pylon id) on `def`'s pylons, replacing what hung before. */
    set(def: PylonSource, loadout: Readonly<Record<string, string>> | undefined): void {
        this.hung = [];
        if (!loadout) {
            return;
        }
        for (const pylon of pylonsOf(def)) {
            const store = storeById(loadout[pylon.id]);
            if (!store) {
                continue;
            }
            this.hung.push({
                model: new LODHelper(this.models.getModel(store.model)),
                offset: new THREE.Vector3(pylon.position[0], pylon.position[1] - store.radiusM, pylon.position[2]),
            });
        }
    }

    /** Draw them on an aircraft whose origin is at `position`, turned by `quaternion`. */
    render(
        position: THREE.Vector3, quaternion: THREE.Quaternion, scale: THREE.Vector3 | undefined,
        targetWidth: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette,
    ): void {
        const s = scale ?? ONE;
        this._q.copy(quaternion).multiply(STORE_TO_BODY);
        for (const h of this.hung) {
            this._p.copy(h.offset).multiply(s).applyQuaternion(quaternion).add(position);
            h.model.addToRenderList(
                this._p, this._q, s,
                targetWidth, camera, palette,
                SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists, 0);
        }
    }
}
