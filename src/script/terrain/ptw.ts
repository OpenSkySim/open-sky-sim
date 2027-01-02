/**
 * PTW1 - "Planet Trees in roWs", the tree-row sidecar of a leaf tile: every
 * tree of the OSM natural=tree_row ways standing in it, on its drawn land.
 * Written by tools/bake_planet_tree_rows.ts; planted by treeRows.ts.
 *
 * Positions are in the tile's own axes, metres, like the scatter's. Little-endian:
 *
 *    0  u32 magic 'PTW1' | u8 version = 1 | u8 z | u16 reserved | u32 x | u32 y
 *   16  f32 up.x up.y up.z | u32 count
 *   32  per tree: f32 x y z | u8 LeafType | u8 pick | u16 reserved
 */

import { TileKey } from './tiling';

const MAGIC = 0x31575450; // 'PTW1' little-endian
const HEADER_BYTES = 32;
const TREE_BYTES = 16;

/** Keep in step with tools/bake_osm_tree_rows.py LEAF_*. A plain enum: the test runner cannot import a const one. */
export enum LeafType {
    Unknown = 0,
    Broad = 1,
    Needle = 2,
}

export interface RowTree {
    x: number;
    y: number;
    z: number;
    leaf: LeafType;
    /** 0..255, the same for a whole row: which species it is of. */
    pick: number;
}

export interface PtwTile {
    id: TileKey;
    /** The tile's up, in its own axes. */
    up: [number, number, number];
    trees: RowTree[];
}

export function encodePtw(t: PtwTile): Uint8Array {
    const out = new Uint8Array(HEADER_BYTES + t.trees.length * TREE_BYTES);
    const v = new DataView(out.buffer);
    v.setUint32(0, MAGIC, true);
    v.setUint8(4, 1);
    v.setUint8(5, t.id.z);
    v.setUint32(8, t.id.x, true);
    v.setUint32(12, t.id.y, true);
    t.up.forEach((c, i) => v.setFloat32(16 + i * 4, c, true));
    v.setUint32(28, t.trees.length, true);
    t.trees.forEach((tree, i) => {
        const at = HEADER_BYTES + i * TREE_BYTES;
        v.setFloat32(at, tree.x, true);
        v.setFloat32(at + 4, tree.y, true);
        v.setFloat32(at + 8, tree.z, true);
        v.setUint8(at + 12, tree.leaf);
        v.setUint8(at + 13, tree.pick);
    });
    return out;
}

export function decodePtw(bytes: ArrayBuffer | Uint8Array): PtwTile {
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.byteLength < HEADER_BYTES || v.getUint32(0, true) !== MAGIC || v.getUint8(4) !== 1) {
        throw new Error('not a PTW1 file');
    }
    const count = v.getUint32(28, true);
    if (raw.byteLength < HEADER_BYTES + count * TREE_BYTES) {
        throw new Error(`PTW1 truncated: ${raw.byteLength} bytes for ${count} trees`);
    }
    const trees: RowTree[] = [];
    for (let i = 0, at = HEADER_BYTES; i < count; i++, at += TREE_BYTES) {
        trees.push({
            x: v.getFloat32(at, true), y: v.getFloat32(at + 4, true), z: v.getFloat32(at + 8, true),
            leaf: v.getUint8(at + 12), pick: v.getUint8(at + 13),
        });
    }
    return {
        id: { z: v.getUint8(5), x: v.getUint32(8, true), y: v.getUint32(12, true) },
        up: [v.getFloat32(16, true), v.getFloat32(20, true), v.getFloat32(24, true)],
        trees,
    };
}
