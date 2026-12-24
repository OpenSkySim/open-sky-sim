/**
 * Telling lakes from rivers and the sea in a tile's water mesh.
 *
 * The bake gives every still body of water one height and lets flowing water
 * follow its fall (tools/bake_osm_coast.py), so a connected piece of water
 * that is level and stands above the sea is a lake. A lake a river runs
 * through is one piece with it: there, the part of the water that lies in one
 * level over a wide area is the lake.
 *
 * In the meshes a lake is not quite level: its shallows often lie half a metre
 * off its deep water, and odd shore points further. So a piece as compact as a
 * pond, which no reach of river is, may be uneven by a few metres.
 */

/** Added to a lake vertex's tone in the `secondTone` attribute; read under LAKE_ICE in flatVP.ts. */
export const LAKE_TONE_FLAG = 2;

/** Water no higher than this is taken as the sea, metres. */
const SEA_M = 1.5;
/** A level this wide in all, within a sloping piece of water, is a lake: square metres. */
const LAKE_IN_RIVER_M2 = 300_000;
/** A piece is compact when the square of its extent is under this many times its area (a disc: 2.5). */
const COMPACT = 12;
/** How uneven a compact piece may be, metres. */
const COMPACT_UNEVEN_M = 4;

/**
 * The tones with LAKE_TONE_FLAG added on the lakes' vertices; the very array
 * given if there are none. `positions` are metres (east, height, south),
 * the height above sea level; `toleranceM` is how far off level a lake may
 * read after rounding.
 */
export function flagLakes(
    positions: Float64Array, indices: ArrayLike<number>, tones: Uint8Array, toleranceM: number,
): Uint8Array {
    const n = tones.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => {
        while (parent[i] !== i) {
            i = parent[i] = parent[parent[i]];
        }
        return i;
    };
    // Deep and shallow water keep vertices of their own along their border: one
    // piece of water all the same, or a lake's shallows would count as another.
    const firstAt = new Map<string, number>();
    for (let v = 0; v < n; v++) {
        const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`;
        const first = firstAt.get(key);
        if (first === undefined) {
            firstAt.set(key, v);
        } else {
            parent[find(v)] = find(first);
        }
    }
    for (let i = 0; i + 2 < indices.length; i += 3) {
        parent[find(indices[i])] = find(indices[i + 1]);
        parent[find(indices[i + 1])] = find(indices[i + 2]);
    }
    const low = new Float64Array(n).fill(Infinity), high = new Float64Array(n).fill(-Infinity);
    for (let i = 0; i < indices.length; i++) {
        const v = indices[i], r = find(v), h = positions[v * 3 + 1];
        low[r] = Math.min(low[r], h);
        high[r] = Math.max(high[r], h);
    }
    // Each piece's area, and its extent east and south.
    const pieceArea = new Float64Array(n), box = new Float64Array(n * 4);
    for (let r = 0; r < n; r++) box.set([Infinity, Infinity, -Infinity, -Infinity], r * 4);
    const areaOf = (a: number, b: number, c: number): number => {
        const x = (v: number) => positions[v * 3] - positions[a * 3], z = (v: number) => positions[v * 3 + 2] - positions[a * 3 + 2];
        return Math.abs(x(b) * z(c) - x(c) * z(b)) / 2;
    };
    for (let i = 0; i + 2 < indices.length; i += 3) {
        const r = find(indices[i]);
        pieceArea[r] += areaOf(indices[i], indices[i + 1], indices[i + 2]);
        for (let k = i; k < i + 3; k++) {
            const x = positions[indices[k] * 3], z = positions[indices[k] * 3 + 2];
            box[r * 4] = Math.min(box[r * 4], x);
            box[r * 4 + 1] = Math.min(box[r * 4 + 1], z);
            box[r * 4 + 2] = Math.max(box[r * 4 + 2], x);
            box[r * 4 + 3] = Math.max(box[r * 4 + 3], z);
        }
    }
    const compact = (r: number) =>
        (box[r * 4 + 2] - box[r * 4]) ** 2 + (box[r * 4 + 3] - box[r * 4 + 1]) ** 2 <= COMPACT * pieceArea[r];
    const level = (r: number) => high[r] - low[r] <= (compact(r) ? Math.max(COMPACT_UNEVEN_M, toleranceM) : toleranceM);
    // Within the sloping pieces: the area lying at each height, counted in overlapping steps.
    const step = toleranceM;
    const areas = new Map<string, number>();
    const flat = (a: number, b: number, c: number): number | undefined => {
        const ha = positions[a * 3 + 1], hb = positions[b * 3 + 1], hc = positions[c * 3 + 1];
        const lo = Math.min(ha, hb, hc);
        return Math.max(ha, hb, hc) - lo <= toleranceM ? lo : undefined;
    };
    const triangles = (visit: (a: number, b: number, c: number, r: number) => void) => {
        for (let i = 0; i + 2 < indices.length; i += 3) {
            const r = find(indices[i]);
            if (!level(r)) {
                visit(indices[i], indices[i + 1], indices[i + 2], r);
            }
        }
    };
    triangles((a, b, c, r) => {
        const h = flat(a, b, c);
        if (h === undefined) return;
        const k = `${r}:${Math.round(h / step)}`;
        areas.set(k, (areas.get(k) ?? 0) + areaOf(a, b, c));
    });
    const lake = new Uint8Array(n);
    triangles((a, b, c, r) => {
        const h = flat(a, b, c);
        if (h === undefined) return;
        const s = Math.round(h / step);
        const area = [s - 1, s, s + 1].reduce((sum, k) => sum + (areas.get(`${r}:${k}`) ?? 0), 0);
        // Most of a compact piece in one level: a pond with a ditch or a brook to it.
        if (area >= LAKE_IN_RIVER_M2 || (compact(r) && area >= pieceArea[r] / 2)) {
            lake[a] = lake[b] = lake[c] = 1;
        }
    });
    let out = tones;
    for (let v = 0; v < n; v++) {
        const r = find(v);
        if (high[r] >= low[r] && positions[v * 3 + 1] > SEA_M && (level(r) || lake[v] === 1)) {
            if (out === tones) {
                out = tones.slice();
            }
            out[v] += LAKE_TONE_FLAG;
        }
    }
    return out;
}
