/**
 * The snow that is falling, and what of it has come down while flying.
 *
 * A map round the camera, one value a cell: how hard the clouds overhead are
 * snowing now, and the height of the snow they have dropped so far. It knows
 * the clouds only; whether it is cold enough for snow at a spot's altitude is
 * for whoever reads it (snowDepthAt in shaders/snow.ts, SnowField.depthAt).
 */

/** Cells a side, and metres between them. */
export const FALL_N = 96;
export const FALL_CELL_M = 1500;
/** Height of new snow from a cloud at its hardest, metres a second: 3 cm an hour. */
export const FALL_M_PER_S = 0.03 / 3600;
/** New snow lies no deeper than this, metres. */
const FALLEN_CAP_M = 0.6;
/** Cells the middle may be off the camera before the map moves along. */
const STRAY_CELLS = 4;
function smoothstep(a: number, b: number, v: number): number {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/**
 * How hard a cloud snows, 0..1, by the cover round it (0..1) and its shape
 * field there: a cloud stands where the shape is over 1 - cover, and only a
 * broad, thick one gives snow.
 */
export function cloudSnow(cover: number, shape: number): number {
    return smoothstep(0.02, 0.3, shape - (1 - cover)) * smoothstep(0.35, 0.75, cover);
}

/** How hard it snows at a scene point, 0..1. */
export type SnowRate = (x: number, z: number) => number;

export class SnowfallMap {
    readonly rate = new Float32Array(FALL_N * FALL_N);
    /** Metres. */
    readonly fallen = new Float32Array(FALL_N * FALL_N);
    /** Scene x, z of the middle. */
    cx = 0;
    cz = 0;
    private placed = false;
    private row = 0;
    /** Snow a place under the hardest snow has had since it last snowed nowhere, metres: what a cell new to the map is taken to have had its share of. */
    private hardest = 0;

    constructor(private readonly rateAt: SnowRate) { }

    /** The ground as the season left it: none of the new snow. */
    clear(): void {
        this.fallen.fill(0);
        this.hardest = 0;
    }

    /** `seconds` of snow, on the map about a scene point. */
    update(x: number, z: number, seconds: number): void {
        const di = Math.round((x - this.cx) / FALL_CELL_M), dj = Math.round((z - this.cz) / FALL_CELL_M);
        if (!this.placed || Math.abs(di) >= FALL_N || Math.abs(dj) >= FALL_N) {
            this.cx = x;
            this.cz = z;
            this.placed = true;
            for (let k = 0; k < this.rate.length; k++) {
                this.look(k);
                this.fallen[k] = this.rate[k] * this.hardest;
            }
        } else if (Math.max(Math.abs(di), Math.abs(dj)) > STRAY_CELLS) {
            this.move(di, dj);
        }
        // The clouds move slowly: a row of them an update is soon enough.
        for (let i = 0; i < FALL_N; i++) {
            this.look(this.row * FALL_N + i);
        }
        this.row = (this.row + 1) % FALL_N;
        if (this.row === 0 && this.hardest > 0 && this.rate.every(r => r === 0)) {
            // The snow is over. When it comes back, ground out of sight has had the new snow only.
            this.hardest = 0;
        }
        if (seconds > 0) {
            const most = seconds * FALL_M_PER_S;
            this.hardest = Math.min(FALLEN_CAP_M, this.hardest + most);
            for (let k = 0; k < this.rate.length; k++) {
                this.fallen[k] = Math.min(FALLEN_CAP_M, this.fallen[k] + this.rate[k] * most);
            }
        }
    }

    /** The scene's frame moved, and the ground under the map with it. */
    moveTo(x: number, z: number): void {
        this.cx = x;
        this.cz = z;
    }

    /**
     * How hard it snows, as seen from far off: spread over the cells about.
     * A shower thins out to its sides; the map's own edge looks like a wall.
     */
    veil(): Float32Array {
        let from = this.rate;
        for (const step of [1, FALL_N, 1, FALL_N]) {
            const to = new Float32Array(from.length);
            for (let k = 0; k < to.length; k++) {
                const along = step === 1 ? k % FALL_N : Math.floor(k / FALL_N);
                to[k] = (from[along > 0 ? k - step : k] + 2 * from[k] + from[along < FALL_N - 1 ? k + step : k]) / 4;
            }
            from = to;
        }
        return from;
    }

    /** One of the two maps between its cells, at a scene point. */
    sample(map: Float32Array, x: number, z: number): number {
        const at = (v: number, c: number) => Math.min(FALL_N - 1, Math.max(0, (v - c) / FALL_CELL_M + (FALL_N - 1) / 2));
        const u = at(x, this.cx), v = at(z, this.cz);
        const i = Math.min(FALL_N - 2, Math.floor(u)), j = Math.min(FALL_N - 2, Math.floor(v));
        const fu = u - i, fv = v - j, k = j * FALL_N + i;
        return (map[k] * (1 - fu) + map[k + 1] * fu) * (1 - fv) + (map[k + FALL_N] * (1 - fu) + map[k + FALL_N + 1] * fu) * fv;
    }

    private look(k: number): void {
        const i = k % FALL_N, j = (k - i) / FALL_N, mid = (FALL_N - 1) / 2;
        this.rate[k] = this.rateAt(this.cx + (i - mid) * FALL_CELL_M, this.cz + (j - mid) * FALL_CELL_M);
    }

    /** Moves the map by whole cells, so what lies stays on its ground. */
    private move(di: number, dj: number): void {
        const rate = this.rate.slice(), fallen = this.fallen.slice();
        this.cx += di * FALL_CELL_M;
        this.cz += dj * FALL_CELL_M;
        for (let j = 0; j < FALL_N; j++) {
            for (let i = 0; i < FALL_N; i++) {
                const k = j * FALL_N + i, oi = i + di, oj = j + dj;
                if (oi >= 0 && oi < FALL_N && oj >= 0 && oj < FALL_N) {
                    this.rate[k] = rate[oj * FALL_N + oi];
                    this.fallen[k] = fallen[oj * FALL_N + oi];
                } else {
                    // It has been snowing there too, out of sight.
                    this.look(k);
                    this.fallen[k] = this.rate[k] * this.hardest;
                }
            }
        }
    }
}
