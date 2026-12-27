import { PtmTile } from './ptm';
import { PTX_WATER } from './ptx';
import { OPEN_GROUND_CLASSES } from './stones';
import { TREE_SCATTER_CLASSES } from './treeBillboards';

/** Longest edge of a scatter facet, in texels, near enough: how finely a wood's edge is followed. */
const FACET_TEXELS = 8;
/**
 * Facets a side merged into one where all grow the same: a wood's inside
 * needs no more of them than it has shades worth telling apart. Unmerged, a
 * z10 tile had 24 times the facets of an ordinary mesh, and its trees came
 * late for all the copying.
 */
const MAX_MERGE = 8;

/** By class byte: whether anything grows on it. Water and no data are no class. */
const GROWS = Uint8Array.from({ length: 256 }, (_, cls) =>
    cls < PTX_WATER && (TREE_SCATTER_CLASSES.has(cls) || OPEN_GROUND_CLASSES.has(cls)) ? 1 : 0);

/** No class: ground of several, or that nothing grows on. */
const MIXED = -1;

/** Where a texture lies on its tile: CoverBinding's part of the shader's vCoverUv. */
export interface CoverPlacement {
    /** Quantised position to texture u and v (see CoverFrame). */
    east: { x: number; y: number; z: number };
    north: { x: number; y: number; z: number };
    k: number;
    texels: Uint8Array;
    /** Texels a side. */
    size: number;
}

/**
 * A height-only tile as the scatter wants it: facets that know what grows on
 * them. Its mesh does not - every facet is Ground in one colour - so each is
 * split down to a few texels, takes the class and colour of the texel at its
 * middle, and is merged again with its neighbours of the same class. Facets nothing grows on, water included, are left out. Only
 * positions and attributes are made; the ground drawn stays the tile's own.
 */
export function scatterTileFromCover<T extends Pick<PtmTile, 'landPositions' | 'landAttrs'>>(tile: T, cover: CoverPlacement): T & Pick<PtmTile, 'landNormals'> {
    const { east, north, k, texels, size } = cover;
    const pos = tile.landPositions;
    // Corners in texels, and from them how finely each facet is split.
    const u = new Float32Array(pos.length / 3);
    const w = new Float32Array(pos.length / 3);
    for (let i = 0, p = 0; i < u.length; i++, p += 3) {
        const e = pos[p] * east.x + pos[p + 1] * east.y + pos[p + 2] * east.z;
        const n = pos[p] * north.x + pos[p + 1] * north.y + pos[p + 2] * north.z;
        u[i] = (0.5 + e / (1 - k * n)) * size;
        w[i] = (0.5 - n) * size;
    }
    const splits = new Uint16Array(pos.length / 9);
    let most = 0;
    for (let t = 0, a = 0; t < splits.length; t++, a += 3) {
        const longest = Math.sqrt(Math.max(
            (u[a + 1] - u[a]) ** 2 + (w[a + 1] - w[a]) ** 2, (u[a + 2] - u[a]) ** 2 + (w[a + 2] - w[a]) ** 2,
            (u[a + 2] - u[a + 1]) ** 2 + (w[a + 2] - w[a + 1]) ** 2,
        ));
        // A power of two, for the merging.
        splits[t] = 2 ** Math.max(0, Math.round(Math.log2(longest / FACET_TEXELS)));
        most += splits[t] ** 2;
    }
    const positions = new Int16Array(most * 9);
    const attrs = new Uint8Array(most * 12);
    let made = 0;
    let n = 1, a = 0, p = 0;
    /**
     * The small facet with its right corner at (i, j) of the big one's grid
     * of `n`, `m` steps a side, turned over for a negative `m`: written as
     * one facet if it is of one class, which is returned, else as several.
     */
    const lay = (i: number, j: number, m: number): number => {
        const size1 = Math.abs(m);
        const s = (i + m / 3) / n;
        const r = (j + m / 3) / n;
        const x = Math.floor(u[a] + (u[a + 1] - u[a]) * s + (u[a + 2] - u[a]) * r);
        const y = Math.floor(w[a] + (w[a + 1] - w[a]) * s + (w[a + 2] - w[a]) * r);
        const o = (y * size + x) * 4;
        let cls = MIXED;
        if (size1 === 1) {
            // Off the texture: the skirt, or a sliver over the tile's edge.
            if (x < 0 || y < 0 || x >= size || y >= size || GROWS[texels[o + 3]] === 0) {
                return MIXED;
            }
            cls = texels[o + 3];
        } else {
            const from = made;
            const h = m / 2;
            cls = lay(i + h, j + h, -h);
            for (const other of [lay(i, j, h), lay(i + h, j, h), lay(i, j + h, h)]) {
                cls = other === cls ? cls : MIXED;
            }
            if (cls === MIXED || size1 > MAX_MERGE) {
                return MIXED;
            }
            made = from;
        }
        const out = made * 9;
        for (let c = 0; c < 3; c++) {
            const at = pos[p + c];
            const di = (pos[p + 3 + c] - at) / n;
            const dj = (pos[p + 6 + c] - at) / n;
            positions[out + c] = Math.round(at + di * i + dj * j);
            positions[out + 3 + c] = Math.round(at + di * (i + m) + dj * j);
            positions[out + 6 + c] = Math.round(at + di * i + dj * (j + m));
        }
        for (let v = made * 12; v < made * 12 + 12; v += 4) {
            attrs[v] = texels[o];
            attrs[v + 1] = texels[o + 1];
            attrs[v + 2] = texels[o + 2];
            attrs[v + 3] = cls;
        }
        made++;
        return cls;
    };
    for (let t = 0; t < splits.length; t++, a += 3, p += 9) {
        n = splits[t];
        lay(0, 0, n);
    }
    return {
        ...tile, landPositions: positions.slice(0, made * 9), landAttrs: attrs.slice(0, made * 12), landNormals: new Int8Array(0),
    };
}
