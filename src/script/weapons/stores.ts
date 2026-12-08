/**
 * What can hang on a pylon: the low-poly missiles built in
 * blender/lowpoly_aircraft/examples, copied to assets/stores. Pure data, no
 * three.js, so the mission validation and the editor panel can read it.
 *
 * They are drawn only: the combat sim fires guns, not stores.
 *
 * The models are in the builders' frame (X forward, nose at +X; Y up),
 * centred on their length; storesRack.ts turns them into the aircraft's.
 */

export interface StoreDef {
    /** Stable id, as missions save it. */
    id: string;
    name: string;
    model: string;
    /** Body radius (m): how far below the pylon point its axis hangs. */
    radiusM: number;
}

const store = (id: string, name: string, radiusM: number): StoreDef =>
    ({ id, name, model: `assets/stores/${id}.glb`, radiusM });

export const STORES: readonly StoreDef[] = [
    store('r60', 'R-60', 0.06),
    store('r73', 'R-73', 0.085),
    store('r27r', 'R-27R', 0.115),
    store('r27t', 'R-27T', 0.115),
    store('r27er', 'R-27ER', 0.13),
    store('r27et', 'R-27ET', 0.13),
    store('r27ea', 'R-27EA', 0.13),
    store('r77', 'R-77', 0.1),
    store('r77m', 'R-77M', 0.1),
    store('r37m', 'R-37M', 0.19),
    store('ks172', 'KS-172', 0.2),
    store('aim9p', 'AIM-9P', 0.064),
    store('aim9m', 'AIM-9M', 0.064),
    store('aim9x', 'AIM-9X', 0.064),
    store('aim7m', 'AIM-7M', 0.1),
    store('aim120a', 'AIM-120A', 0.09),
    store('aim120c', 'AIM-120C', 0.09),
    store('aim54c', 'AIM-54C', 0.19),
    store('aim174b', 'AIM-174B', 0.17),
    store('asraam', 'AIM-132 ASRAAM', 0.083),
    store('irist', 'AIM-2000 IRIS-T', 0.064),
];

const BY_ID = new Map(STORES.map(s => [s.id, s]));

export function storeById(id: string | undefined): StoreDef | undefined {
    return id === undefined ? undefined : BY_ID.get(id);
}
