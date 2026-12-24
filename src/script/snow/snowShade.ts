/**
 * How much of the day's sun the ground gets, for the snow on it.
 *
 * The slope's own part - facing the sun or away from it - is worked out per
 * vertex by the land shader, against four stand-in suns that share the
 * daylight between them. What the shader cannot see is a ridge in the way:
 * that is worked out here, off the main thread, as the share of each of the
 * four that clears the terrain round about.
 */

/** The stand-in suns, and how many positions of the real one each averages. */
export const SHADE_SUNS = 4;
const SUB_SUNS = 3;
/** Share of a day's sunlight that comes from the whole sky, not the sun's disc: it reaches the shade too. */
export const SKY_SHARE = 0.25;

export type Vec3 = readonly [number, number, number];

export interface ShadeSun {
    /** Towards the sun, scene axes (x east, y up, z south). */
    dir: Vec3;
    /** Strength of its beam, after the air. */
    beam: number;
}

/** The day's sun in SHADE_SUNS x SUB_SUNS positions, morning to evening; empty in the polar night. */
export function daySuns(latitudeDeg: number, declinationDeg: number): ShadeSun[] {
    const la = Math.min(89.9, Math.max(-89.9, latitudeDeg)) * Math.PI / 180, de = declinationDeg * Math.PI / 180;
    const sinLa = Math.sin(la), cosLa = Math.cos(la), sinDe = Math.sin(de), cosDe = Math.cos(de);
    const half = Math.acos(Math.min(1, Math.max(-1, -Math.tan(la) * Math.tan(de))));
    if (half < 0.02) {
        return [];
    }
    const n = SHADE_SUNS * SUB_SUNS;
    const suns: ShadeSun[] = [];
    for (let i = 0; i < n; i++) {
        const hour = ((i + 0.5) / n * 2 - 1) * half;
        const up = Math.max(1e-3, sinLa * sinDe + cosLa * cosDe * Math.cos(hour));
        suns.push({
            dir: [-cosDe * Math.sin(hour), up, sinLa * cosDe * Math.cos(hour) - cosLa * sinDe],
            beam: Math.exp(-0.2 / up),
        });
    }
    return suns;
}

/**
 * The four stand-in suns for the shader, 3 floats each: a surface's exposure
 * is SKY_SHARE plus, over the four, the dot of its normal with them (never
 * negative) times the share of each that gets through. Level open ground
 * comes to 1.
 */
export function shaderSuns(suns: readonly ShadeSun[]): Float32Array {
    const out = new Float32Array(SHADE_SUNS * 3);
    let level = 0;
    for (const s of suns) {
        level += s.beam * s.dir[1];
    }
    suns.forEach((s, i) => {
        const at = Math.floor(i / SUB_SUNS) * 3;
        for (let k = 0; k < 3; k++) {
            out[at + k] += (1 - SKY_SHARE) * s.beam * s.dir[k] / level;
        }
    });
    return out;
}

/** The exposure the shader works out: of a unit normal, with shares of the four suns let through. */
export function exposureOf(normal: Vec3, suns: Float32Array, through: ArrayLike<number> = [1, 1, 1, 1]): number {
    let e = SKY_SHARE;
    for (let i = 0; i < SHADE_SUNS; i++) {
        e += Math.max(0, normal[0] * suns[i * 3] + normal[1] * suns[i * 3 + 1] + normal[2] * suns[i * 3 + 2]) * through[i];
    }
    return e;
}

/** Ground heights on a square grid: `n` samples a side, `cell` metres apart, row 0 the north edge, centred on (cx, cz). */
export interface HeightGrid {
    n: number;
    cell: number;
    cx: number;
    cz: number;
    /** Scene y, so the earth's curve is in it. */
    heights: Float32Array;
}

export function gridCoordinate(grid: Omit<HeightGrid, 'heights'>, i: number): number {
    return (i - (grid.n - 1) / 2) * grid.cell;
}

/**
 * The share of the day's sun the ground gets at each sample: by its slope
 * over the samples about it, and `shade`, computeShade's. It has no facets,
 * so what is read between its samples changes little by little.
 */
export function groundSun(grid: HeightGrid, suns: Float32Array, shade: Uint8Array): Float32Array {
    const { n, cell, heights } = grid;
    const out = new Float32Array(n * n), through = [0, 0, 0, 0];
    for (let j = 0; j < n; j++) {
        const j0 = Math.max(0, j - 1), j1 = Math.min(n - 1, j + 1);
        for (let i = 0; i < n; i++) {
            const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1), k = j * n + i;
            const dx = (heights[j * n + i1] - heights[j * n + i0]) / ((i1 - i0) * cell);
            const dz = (heights[j1 * n + i] - heights[j0 * n + i]) / ((j1 - j0) * cell);
            const l = Math.hypot(dx, 1, dz);
            for (let s = 0; s < SHADE_SUNS; s++) {
                through[s] = shade[k * SHADE_SUNS + s] / 255;
            }
            out[k] = exposureOf([-dx / l, 1 / l, -dz / l], suns, through);
        }
    }
    return out;
}

/** Bilinear height, or -Infinity off the grid. */
function heightOn(grid: HeightGrid, x: number, z: number): number {
    return sampleOn(grid, grid.heights, x, z) ?? -Infinity;
}

/** `values`, one a sample of the grid, at a scene point between them; undefined off the grid. */
export function sampleOn(
    grid: Omit<HeightGrid, 'heights'>, h: ArrayLike<number>, x: number, z: number,
): number | undefined {
    const u = (x - grid.cx) / grid.cell + (grid.n - 1) / 2, v = (z - grid.cz) / grid.cell + (grid.n - 1) / 2;
    if (!(u >= 0 && v >= 0 && u < grid.n - 1 && v < grid.n - 1)) {
        return undefined;
    }
    const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, at = j * grid.n + i;
    return (h[at] * (1 - fu) + h[at + 1] * fu) * (1 - fv) + (h[at + grid.n] * (1 - fu) + h[at + grid.n + 1] * fu) * fv;
}

/**
 * Four bytes per sample of `grid`: the share of each stand-in sun that
 * reaches it, 255 all of it. `outer` is a wider grid the search goes on in
 * past this one's edge.
 */
export function computeShade(grid: HeightGrid, suns: readonly ShadeSun[], outer?: HeightGrid): Uint8Array {
    const { n, cell, heights } = grid;
    const out = new Uint8Array(n * n * SHADE_SUNS);
    let top = -Infinity;
    for (const g of [grid, outer]) {
        for (const h of g?.heights ?? []) {
            top = Math.max(top, h);
        }
    }
    const weight = new Float64Array(SHADE_SUNS);
    suns.forEach((s, i) => { weight[Math.floor(i / SUB_SUNS)] += s.beam * s.dir[1]; });
    const lit = new Float64Array(SHADE_SUNS);
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const x0 = grid.cx + gridCoordinate(grid, i), z0 = grid.cz + gridCoordinate(grid, j), y0 = heights[j * n + i];
            lit.fill(0);
            for (let k = 0; k < suns.length; k++) {
                const { dir, beam } = suns[k];
                const flat = Math.hypot(dir[0], dir[2]);
                let blocked = false;
                if (flat > 1e-6) {
                    const dx = dir[0] / flat, dz = dir[2] / flat, rise = dir[1] / flat;
                    // The first step is a cell out: the slope itself is the shader's business.
                    for (let t = cell; ; t += Math.max(cell * 0.75, t * 0.06)) {
                        const y = y0 + rise * t;
                        if (y > top) break;
                        let h = heightOn(grid, x0 + dx * t, z0 + dz * t);
                        if (h === -Infinity) {
                            h = outer ? heightOn(outer, x0 + dx * t, z0 + dz * t) : -Infinity;
                            if (h === -Infinity) break;
                        }
                        if (h > y) {
                            blocked = true;
                            break;
                        }
                    }
                }
                if (!blocked) {
                    lit[Math.floor(k / SUB_SUNS)] += beam * dir[1];
                }
            }
            for (let k = 0; k < SHADE_SUNS; k++) {
                out[(j * n + i) * SHADE_SUNS + k] = weight[k] > 0 ? Math.round(255 * lit[k] / weight[k]) : 0;
            }
        }
    }
    return out;
}
