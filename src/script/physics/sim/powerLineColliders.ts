/**
 * Power-line masts and wires as obstacles in the sim, per terrain tile.
 *
 * The terrain sends a leaf's masts (upright cylinders) and wire segments in
 * the scene frame when it binds the leaf's power lines, and drops them when
 * it releases the leaf (PowerMeshes). They are kept in a coarse grid on the
 * ground plane, so an aircraft tests only the few within its reach. A re-base
 * moves them with everything else.
 */

import * as THREE from 'three';
import { FrameShift } from '../../terrain/geodesy';

/** Floats per mast: x y z (foot), radius, height. */
export const POWER_MAST_FLOATS = 5;
/** Floats per wire segment: x y z, x y z. */
export const POWER_WIRE_FLOATS = 6;

/** One tile's colliders, structured-clone-safe. */
export interface SerializedPowerTile {
    key: string;
    masts: Float32Array;
    wires: Float32Array;
}

export interface PowerLineUpdate {
    add: SerializedPowerTile[];
    remove: string[];
}

const CELL_M = 250;

interface Entry {
    tile: SerializedPowerTile;
    cells: number[];
}

const cellKey = (cx: number, cz: number) => (cx + 0x8000) * 0x10000 + (cz + 0x8000);

export class PowerLineColliders {
    private readonly tiles = new Map<string, Entry>();
    /** Cell -> [tile, kind (0 mast, 1 wire), index] triples. */
    private readonly grid = new Map<number, Array<[SerializedPowerTile, number, number]>>();

    get size(): number {
        return this.tiles.size;
    }

    apply(update: PowerLineUpdate): void {
        for (const key of update.remove) {
            this.drop(key);
        }
        for (const tile of update.add) {
            this.drop(tile.key);
            this.insert(tile);
        }
    }

    private drop(key: string): void {
        const e = this.tiles.get(key);
        if (!e) {
            return;
        }
        for (const c of e.cells) {
            const list = this.grid.get(c);
            if (!list) continue;
            const kept = list.filter(r => r[0] !== e.tile);
            if (kept.length > 0) {
                this.grid.set(c, kept);
            } else {
                this.grid.delete(c);
            }
        }
        this.tiles.delete(key);
    }

    private insert(tile: SerializedPowerTile): void {
        const cells = new Set<number>();
        const add = (minX: number, minZ: number, maxX: number, maxZ: number, kind: number, i: number) => {
            for (let cx = Math.floor(minX / CELL_M); cx <= Math.floor(maxX / CELL_M); cx++) {
                for (let cz = Math.floor(minZ / CELL_M); cz <= Math.floor(maxZ / CELL_M); cz++) {
                    const c = cellKey(cx, cz);
                    let list = this.grid.get(c);
                    if (!list) {
                        list = [];
                        this.grid.set(c, list);
                    }
                    list.push([tile, kind, i]);
                    cells.add(c);
                }
            }
        };
        const m = tile.masts;
        for (let i = 0; i + POWER_MAST_FLOATS <= m.length; i += POWER_MAST_FLOATS) {
            const r = m[i + 3];
            add(m[i] - r, m[i + 2] - r, m[i] + r, m[i + 2] + r, 0, i);
        }
        const w = tile.wires;
        for (let i = 0; i + POWER_WIRE_FLOATS <= w.length; i += POWER_WIRE_FLOATS) {
            add(Math.min(w[i], w[i + 3]), Math.min(w[i + 2], w[i + 5]), Math.max(w[i], w[i + 3]), Math.max(w[i + 2], w[i + 5]), 1, i);
        }
        this.tiles.set(tile.key, { tile, cells: [...cells] });
    }

    /** Move every collider with a re-base of the scene frame. */
    rebase(shift: FrameShift): void {
        const tiles = [...this.tiles.values()].map(e => e.tile);
        this.tiles.clear();
        this.grid.clear();
        const p = new THREE.Vector3();
        for (const t of tiles) {
            for (let i = 0; i + POWER_MAST_FLOATS <= t.masts.length; i += POWER_MAST_FLOATS) {
                shift.point(p.fromArray(t.masts, i)).toArray(t.masts, i);
            }
            for (let i = 0; i + 3 <= t.wires.length; i += 3) {
                shift.point(p.fromArray(t.wires, i)).toArray(t.wires, i);
            }
            this.insert(t);
        }
    }

    /**
     * Every mast and wire segment whose cell is within `reach` (plan) of
     * (x, z), each once. Masts as (x, y, z, radius, height), wires as two ends.
     */
    near(
        x: number, z: number, reach: number,
        mast: (x: number, y: number, z: number, radius: number, height: number) => boolean | void,
        wire: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean | void,
    ): void {
        const seen = new Set<string>();
        for (let cx = Math.floor((x - reach) / CELL_M); cx <= Math.floor((x + reach) / CELL_M); cx++) {
            for (let cz = Math.floor((z - reach) / CELL_M); cz <= Math.floor((z + reach) / CELL_M); cz++) {
                for (const [t, kind, i] of this.grid.get(cellKey(cx, cz)) ?? []) {
                    const id = `${t.key}:${kind}:${i}`;
                    if (seen.has(id)) continue;
                    seen.add(id);
                    const stop = kind === 0
                        ? mast(t.masts[i], t.masts[i + 1], t.masts[i + 2], t.masts[i + 3], t.masts[i + 4])
                        : wire(t.wires[i], t.wires[i + 1], t.wires[i + 2], t.wires[i + 3], t.wires[i + 4], t.wires[i + 5]);
                    if (stop === true) {
                        return;
                    }
                }
            }
        }
    }
}
