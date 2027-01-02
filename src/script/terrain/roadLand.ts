/**
 * The height of a tile's drawn land under its roads. The bake drapes a road
 * along its centreline only, and draws it level across: where the land slopes
 * sideways it comes up through the uphill edge, and the road looks cut off or
 * stepped there. The street layout (roadLayout.ts) lifts each edge clear by this.
 */

/** A tile's faceted land: three vertices a triangle, quantised (PtmTile.landPositions). */
export interface RoadLandTile {
    positions: Int16Array;
    quantScale: number;
}

type Vec = readonly [number, number, number];

const CELLS = 128;
/** Triangles smaller than this in plan are skirts and walls, square metres. */
const LEAST_AREA_M2 = 0.01;
/** A place this near the tile's land still counts as on it, metres. */
const BESIDE_M = 0.6;

export class RoadLand {
    /** Per triangle: u, v, h of its corners. */
    private readonly tri: Float32Array;
    /** Triangles by cell: `list` from `start[cell]` to `start[cell + 1]`. */
    private readonly start = new Uint32Array(CELLS * CELLS + 1);
    private readonly list: Uint32Array;
    private u0 = Infinity;
    private v0 = Infinity;
    private readonly perU: number;
    private readonly perV: number;

    /** `e1`, `e2` and `up` as roadLayout.ts has its plan. */
    constructor({ positions: P, quantScale: q }: RoadLandTile, e1: Vec, e2: Vec, up: Vec) {
        const tri = new Float32Array(P.length);
        let n = 0, u1 = -Infinity, v1 = -Infinity;
        for (let i = 0; i + 8 < P.length; i += 9) {
            for (let k = 0; k < 9; k += 3) {
                const x = P[i + k] * q, y = P[i + k + 1] * q, z = P[i + k + 2] * q;
                tri[n + k] = x * e1[0] + y * e1[1] + z * e1[2];
                tri[n + k + 1] = x * e2[0] + y * e2[1] + z * e2[2];
                tri[n + k + 2] = x * up[0] + y * up[1] + z * up[2];
            }
            const twice = (tri[n + 3] - tri[n]) * (tri[n + 7] - tri[n + 1]) - (tri[n + 6] - tri[n]) * (tri[n + 4] - tri[n + 1]);
            if (Math.abs(twice) < 2 * LEAST_AREA_M2) {
                continue;
            }
            for (let k = 0; k < 9; k += 3) {
                this.u0 = Math.min(this.u0, tri[n + k]);
                u1 = Math.max(u1, tri[n + k]);
                this.v0 = Math.min(this.v0, tri[n + k + 1]);
                v1 = Math.max(v1, tri[n + k + 1]);
            }
            n += 9;
        }
        this.tri = tri.subarray(0, n);
        this.perU = CELLS / Math.max(1, u1 - this.u0);
        this.perV = CELLS / Math.max(1, v1 - this.v0);
        // Counted first, then filled.
        this.eachCell((cell) => { this.start[cell + 1]++; });
        for (let c = 0; c < CELLS * CELLS; c++) {
            this.start[c + 1] += this.start[c];
        }
        this.list = new Uint32Array(this.start[CELLS * CELLS]);
        const next = this.start.slice();
        this.eachCell((cell, t) => { this.list[next[cell]++] = t; });
    }

    private eachCell(visit: (cell: number, tri: number) => void): void {
        const T = this.tri;
        for (let t = 0; t < T.length; t += 9) {
            const i0 = this.column(Math.min(T[t], T[t + 3], T[t + 6])), i1 = this.column(Math.max(T[t], T[t + 3], T[t + 6]));
            const j0 = this.row(Math.min(T[t + 1], T[t + 4], T[t + 7])), j1 = this.row(Math.max(T[t + 1], T[t + 4], T[t + 7]));
            for (let j = j0; j <= j1; j++) {
                for (let i = i0; i <= i1; i++) {
                    visit(j * CELLS + i, t);
                }
            }
        }
    }

    private column(u: number): number {
        return Math.min(CELLS - 1, Math.max(0, Math.floor((u - this.u0) * this.perU)));
    }

    private row(v: number): number {
        return Math.min(CELLS - 1, Math.max(0, Math.floor((v - this.v0) * this.perV)));
    }

    /** The highest land over (u, v), or right beside it at the tile's very border; -Infinity off its land. */
    at(u: number, v: number): number {
        const here = this.over(u, v);
        return here > -Infinity ? here : Math.max(
            this.over(u - BESIDE_M, v), this.over(u + BESIDE_M, v), this.over(u, v - BESIDE_M), this.over(u, v + BESIDE_M),
        );
    }

    private over(u: number, v: number): number {
        const cell = this.row(v) * CELLS + this.column(u);
        const T = this.tri;
        let best = -Infinity;
        for (let k = this.start[cell]; k < this.start[cell + 1]; k++) {
            const t = this.list[k];
            const au = T[t] - T[t + 6], av = T[t + 1] - T[t + 7], bu = T[t + 3] - T[t + 6], bv = T[t + 4] - T[t + 7];
            const pu = u - T[t + 6], pv = v - T[t + 7];
            const det = au * bv - bu * av;
            const a = (pu * bv - bu * pv) / det, b = (au * pv - pu * av) / det;
            if (a >= -1e-4 && b >= -1e-4 && a + b <= 1.0001) {
                best = Math.max(best, a * T[t + 2] + b * T[t + 5] + (1 - a - b) * T[t + 8]);
            }
        }
        return best;
    }
}
