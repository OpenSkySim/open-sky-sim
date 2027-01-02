/**
 * Mapped tree rows at runtime: the store of their sidecars (ptw.ts), and the
 * patches they are planted as, beside a tile's scatter (treeScatter.ts), so
 * they are drawn, thinned, swayed and merged far off as its trees are.
 */

import { Species } from '../scene/vegetation/treeSprites';
import { TerrainManifest, treeRowTileUrl } from './manifest';
import { LeafType, PtwTile, RowTree, decodePtw } from './ptw';
import { TREE_HEIGHT_M, grownSizeM, hash01 } from './treeBillboards';
import { EmitInstance, radicalInverse } from './treeGenerate';
import { TileIndex } from './tileIndex';
import { TileStore } from './tileStore';
import { TileKey } from './tiling';

const CACHE_BYTES = 4 * 1024 * 1024;
/** Bytes a decoded tree is counted as. */
const TREE_BYTES = 80;
/** Its ground's colour, which a tree is half tinted by: woodland's (tools/bake_planet_cover.py CLASS_COLORS). */
const GROUND_RGB = [0x2e / 255, 0x4a / 255, 0x2a / 255] as const;

/** The tree-row sidecars, gated by index_treerows.bin. */
export class TreeRowStore {
    private readonly store: TileStore<PtwTile> | undefined;
    private index: TileIndex | undefined;

    constructor(opts: { manifest: TerrainManifest; baseUrl: string }) {
        this.store = opts.manifest.treeRows && new TileStore<PtwTile>({
            baseUrl: opts.baseUrl,
            url: id => treeRowTileUrl(opts.manifest, id.z, id.x, id.y, opts.baseUrl),
            decode: buf => decodePtw(buf),
            sizeOf: t => t.trees.length * TREE_BYTES,
            maxBytes: CACHE_BYTES,
            exists: id => this.has(id),
        });
    }

    setIndex(index: TileIndex | undefined): void {
        this.index = index;
    }

    private has(id: TileKey): boolean {
        return this.index?.has(id) ?? false;
    }

    /** A tile's rows, or null when it has none. */
    async load(id: TileKey, priority: number): Promise<PtwTile | null> {
        if (!this.store || !this.has(id) || this.store.isAbsent(id)) {
            return null;
        }
        return this.store.get(id) ?? this.store.request(id, priority).catch(() => null);
    }

    nextGeneration(): void {
        this.store?.nextGeneration();
    }
}

/** A row's species: all its trees are the same, broadleaved unless tagged otherwise. */
export function rowSpecies(tree: Pick<RowTree, 'leaf' | 'pick'>, tropicality: number): Species {
    const first = tree.pick % 2 === 0;
    if (tree.leaf === LeafType.Needle) {
        return first ? Species.PINE : Species.FIR;
    }
    if ((tree.pick >> 1) / 128 < tropicality) {
        return first ? Species.PALM : Species.TROPICAL;
    }
    return first ? Species.LINDEN : Species.MAPLE;
}

/** Some of a tile's row trees, planted as one patch. */
export interface RowPatch {
    count: number;
    centre: [number, number, number];
    radius: number;
    /** Emits trees [from, to), in the order the thinning keeps them. */
    emit(from: number, to: number, emit: EmitInstance): void;
}

/** A tile's rows as at most `cellsPerSide` squared patches, but for the trees `excluded`. */
export function rowPatches(
    tile: PtwTile, cellsPerSide: number, tropicality: number,
    excluded?: (x: number, z: number, y: number) => boolean,
): RowPatch[] {
    const trees = excluded ? tile.trees.filter(t => !excluded(t.x, t.z, t.y)) : tile.trees;
    if (trees.length === 0) {
        return [];
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const t of trees) {
        minX = Math.min(minX, t.x); maxX = Math.max(maxX, t.x);
        minZ = Math.min(minZ, t.z); maxZ = Math.max(maxZ, t.z);
    }
    const cell = (v: number, lo: number, hi: number) =>
        Math.min(cellsPerSide - 1, Math.floor((v - lo) / Math.max(hi - lo, 1e-6) * cellsPerSide));
    const cells = new Map<number, RowTree[]>();
    for (const t of trees) {
        const key = cell(t.x, minX, maxX) + cellsPerSide * cell(t.z, minZ, maxZ);
        const list = cells.get(key);
        if (list) {
            list.push(t);
        } else {
            cells.set(key, [t]);
        }
    }
    return [...cells.values()].map(list => rowPatch(list, tile.up, tropicality));
}

function rowPatch(trees: RowTree[], up: PtwTile['up'], tropicality: number): RowPatch {
    // A row's trees come one after the other: taken by the mirrored bits of
    // their number, any first part of them is every row thinned out evenly.
    const order = trees.map((_, i) => i).sort((a, b) => radicalInverse(a) - radicalInverse(b));
    const mid = (pick: (t: RowTree) => number): number => {
        let lo = Infinity, hi = -Infinity;
        for (const t of trees) {
            lo = Math.min(lo, pick(t));
            hi = Math.max(hi, pick(t));
        }
        return (lo + hi) / 2;
    };
    const centre: [number, number, number] = [mid(t => t.x), mid(t => t.y), mid(t => t.z)];
    let reach = 0;
    for (const t of trees) {
        reach = Math.max(reach, Math.hypot(t.x - centre[0], t.y - centre[1], t.z - centre[2]));
    }
    return {
        count: trees.length, centre, radius: reach + grownSizeM(TREE_HEIGHT_M, 1.15),
        emit(from, to, emit) {
            for (let i = from; i < to; i++) {
                const t = trees[order[i]];
                // Planted together: they differ less than a wood's.
                const size = hash01(t.x * 1.31 + t.z * 2.17), shade = hash01(t.x * 2.71 + t.z * 1.13);
                emit(false, t.x, t.y, t.z, 0.9 + size * 0.2, rowSpecies(t, tropicality), up[0], up[1], up[2],
                    GROUND_RGB[0], GROUND_RGB[1], GROUND_RGB[2], (0.3 + shade * 0.3) * 0.72, (i + 0.5) / trees.length);
            }
        },
    };
}
