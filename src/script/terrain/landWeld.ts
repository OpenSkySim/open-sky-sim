/**
 * Shares the corners of a tile's faceted land.
 *
 * The bake's land is a soup: every triangle brings its own three corners, so
 * that each can carry the triangle's normal. The GPU then runs the vertex
 * program three times a triangle. Most corners differ from their neighbours'
 * in the normal alone (the colour and class blend across a facet and agree
 * where facets meet), and a normal is wanted once a triangle: declared flat,
 * it is read from one corner of the three, the one that leads. So a corner is
 * kept once for each leader it has to be, and any triangle may use it for its
 * other two: 1.2 to 1.4 runs a triangle instead of 3 (2026-12-24).
 */

export interface LandWeld {
    /** The soup vertex each kept vertex is. Valid until the next weld. */
    source: Int32Array;
    /** How many of them there are. */
    vertices: number;
    /** Into the kept vertices, three a triangle, in the soup's own order. Valid until the next weld. */
    indices: Uint32Array;
}

/** Per soup vertex: the position it stands at, the next kept vertex there, its number among the kept. */
let placeOf = new Int32Array(0);
let nextAt = new Int32Array(0);
let source = new Int32Array(0);
let indices = new Uint32Array(0);
/** Per place: a soup vertex that stands there, the first vertex kept there and how many are. */
let sample = new Int32Array(0);
let keptAt = new Int32Array(0);
let keptCount = new Uint16Array(0);
let table = new Int32Array(0);

function reserve(n: number): void {
    if (placeOf.length >= n) {
        return;
    }
    let size = 1024;
    while (size < n) {
        size *= 2;
    }
    placeOf = new Int32Array(size);
    nextAt = new Int32Array(size);
    source = new Int32Array(size);
    indices = new Uint32Array(size);
    sample = new Int32Array(size);
    keptAt = new Int32Array(size);
    keptCount = new Uint16Array(size);
    table = new Int32Array(size * 2);
}

/** `a` as whole vertices of four bytes. */
function words(a: Int8Array | Uint8Array): Int32Array {
    return a.byteOffset % 4 === 0 ? new Int32Array(a.buffer, a.byteOffset, a.length >> 2)
        : new Int32Array(a.slice().buffer);
}

/**
 * Weld a soup of `positions` (3 a vertex), `normals` and `attrs` (4 bytes a
 * vertex) and `sizes` (1). Two corners are one place when everything but the
 * normal is the same. The leader is a triangle's first index, or with
 * `leaderLast` its last; the winding is kept.
 */
export function weldLand(
    positions: Int16Array, normals: Int8Array, attrs: Uint8Array, sizes: Uint16Array, leaderLast = false,
): LandWeld {
    const n = positions.length / 3;
    reserve(n);
    const normal = words(normals);
    const attr = words(attrs);

    // Corners to places, by open addressing.
    let slots = 1024;
    while (slots < n * 2) {
        slots *= 2;
    }
    table.fill(-1, 0, slots);
    let places = 0;
    for (let v = 0; v < n; v++) {
        const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
        let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
            ^ Math.imul(attr[v], 19260817) ^ sizes[v];
        h = (h ^ h >>> 15) & slots - 1;
        for (; ; h = h + 1 & slots - 1) {
            const p = table[h];
            if (p < 0) {
                table[h] = places;
                sample[places] = v;
                keptAt[places] = -1;
                keptCount[places] = 0;
                placeOf[v] = places++;
                break;
            }
            const s = sample[p];
            if (positions[s * 3] === x && positions[s * 3 + 1] === y && positions[s * 3 + 2] === z
                && attr[s] === attr[v] && sizes[s] === sizes[v]) {
                placeOf[v] = p;
                break;
            }
        }
    }

    // Every triangle's leader: a vertex kept already with its normal, or its
    // corner at the place that has the fewest. `indices` holds, until the
    // pass below, the leader's number and which corner it is.
    let vertices = 0;
    const keep = (v: number): number => {
        const p = placeOf[v];
        source[vertices] = v;
        nextAt[vertices] = keptAt[p];
        keptAt[p] = vertices;
        keptCount[p]++;
        return vertices++;
    };
    for (let t = 0; t < n; t += 3) {
        let leader = -1;
        let corner = 0;
        for (let k = 0; k < 3 && leader < 0; k++) {
            for (let e = keptAt[placeOf[t + k]]; e >= 0; e = nextAt[e]) {
                if (normal[source[e]] === normal[t + k]) {
                    leader = e;
                    corner = k;
                    break;
                }
            }
        }
        if (leader < 0) {
            for (let k = 1; k < 3; k++) {
                if (keptCount[placeOf[t + k]] < keptCount[placeOf[t + corner]]) {
                    corner = k;
                }
            }
            leader = keep(t + corner);
        }
        indices[t] = leader;
        indices[t + 1] = corner;
    }

    // The other two corners: whichever vertex of the place was used last,
    // which the GPU is likeliest to still have.
    const at = leaderLast ? 2 : 0;
    for (let t = 0; t < n; t += 3) {
        const leader = indices[t];
        const corner = indices[t + 1];
        for (let j = 1; j < 3; j++) {
            const v = t + (corner + j) % 3;
            const p = placeOf[v];
            indices[t + (at + j) % 3] = keptAt[p] < 0 ? keep(v) : keptAt[p];
        }
        indices[t + at] = leader;
        keptAt[placeOf[t + corner]] = leader;
    }
    return { source, vertices, indices };
}
