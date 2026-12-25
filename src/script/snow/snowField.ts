import * as THREE from 'three';
import { SNOW_UNIFORMS } from '../scene/materials/shaders/snow';
import { sunDeclinationDeg } from '../scene/materials/shaders/sun';
import { EnuBasis, FrameShift, geodeticOnSurfaceAtEnu, northFromSceneZ } from '../terrain/geodesy';
import { LAPSE_C_PER_M } from './climate';
import { SNOW_BANDS, SNOW_CELL_M, SNOW_EXPOSURES, SNOW_GRID, columnDepth, snowShare } from './snowModel';
import { HeightGrid, ShadeSun, daySuns, gridCoordinate, sampleOn, shaderSuns } from './snowShade';
import { FALL_CELL_M, FALL_N, SnowRate, SnowfallMap } from './snowfall';
import { WINTER_CHANNELS } from './winter';
import type { SnowReply, SnowRequest } from './snowWorker';

/** The ground the field reads: scene heights, and which data answered. */
export interface SnowGround {
    readonly basis: EnuBasis;
    heightAtWorld(x: number, z: number): number;
    geodeticAltitudeAtWorld(x: number, y: number, z: number): number;
    /** True where the full-resolution heights are loaded. */
    isFineAt(x: number, z: number): boolean;
}

const SHADE_N = 192;
const FINE_CELL_M = 120;
const COARSE_CELL_M = 900;
/** The camera may stray this far from the middle of a grid before it is worked out anew. */
const FINE_STRAY_M = 4000;
const COARSE_STRAY_M = 35_000;
/** The same for the climate table, and how far from its middle it reaches, in its cells. */
const TABLE_STRAY_CELLS = 2.5;
const TABLE_REACH_CELLS = SNOW_GRID / 2;
/** The table's cells grow with how far is seen, to at most this many times their size. */
const TABLE_WIDEST = 8;
/** Reading the heights for the shade takes this much of a frame, ms, or this share of a slow one. */
const GATHER_MS = 1.5;
const GATHER_SHARE = 0.08;
/** How often finer heights are looked for, ms. */
const REFINE_EVERY_MS = 5000;

/** What lies today was melted at by the sun of the weeks before: the shade is that of this many days ago. */
const MELT_LAG_DAYS = 25;

/** How often the falling snow's map goes to the graphics card, ms. */
const FALL_UPLOAD_MS = 250;

const COLUMN = SNOW_BANDS * SNOW_EXPOSURES.length;

/**
 * Metres between the climate cells for a view `reachM` far: beyond the table
 * its rim's climate goes on, so it has to hold all that is in sight. `now`,
 * the present ones, stay until the view is well inside a finer table.
 */
export function tableCellM(reachM: number, now: number): number {
    let times = 1;
    while (times < TABLE_WIDEST && reachM > TABLE_REACH_CELLS * SNOW_CELL_M * times) {
        times *= 2;
    }
    const cell = SNOW_CELL_M * times;
    return cell < now && reachM > 0.8 * TABLE_REACH_CELLS * now / 2 ? now : cell;
}

interface Level {
    grid: HeightGrid;
    /** Share of probe points the full-resolution heights answered. */
    fineShare: number;
}

/** Heights being read, a slice a frame. */
interface Gather {
    level: 'fine' | 'coarse';
    grid: HeightGrid;
    next: number;
    fineShare: number;
}

/**
 * Keeps the snow round the camera: the table of snow heights by climate
 * cell, altitude and exposure, and the maps of terrain shade. Both come from
 * a worker; each is swapped in whole, with the place it was made for, so
 * what is on screen stays right until its successor is there.
 */
export class SnowField {
    private readonly worker: Worker;
    private day: number | undefined;
    private nextId = 1;
    private columns: Float32Array | undefined;
    private winter: Float32Array | undefined;
    readonly falling: SnowfallMap;
    private readonly fallTexture = fallTexture();
    private fallUploadAt = 0;
    private readonly tableCentre = new THREE.Vector3();
    /** Metres between its cells. */
    private tableCell = SNOW_CELL_M;
    private tableJob: { id: number; day: number; centre: THREE.Vector3; cell: number } | undefined;
    private tableDay: number | undefined;
    private gather: Gather | undefined;
    private readonly levels: { fine?: Level; coarse?: Level } = {};
    private shadeJob: { id: number; fine: THREE.Vector3; coarse: THREE.Vector3; day: number; suns: Float32Array } | undefined;
    private shadeWanted = false;
    private shadeDay: number | undefined;
    private refineAt = 0;
    private lastMs = 0;
    private gatherMs = GATHER_MS;
    private readonly fineCentre = new THREE.Vector3();
    private readonly coarseCentre = new THREE.Vector3();
    /** groundSun over the two squares, as the shader has it. */
    private sun: { fine: Float32Array; coarse: Float32Array } | undefined;
    /** Timings of the last jobs, ms; a dev aid. */
    readonly stats = { tableMs: 0, shadeMs: 0, tables: 0, shades: 0 };

    /** `rateAt`: how hard the clouds over a scene point snow, 0..1. */
    constructor(private readonly ground: SnowGround, rateAt: SnowRate) {
        this.falling = new SnowfallMap(rateAt);
        this.worker = new Worker(new URL('./snowWorker.ts', import.meta.url));
        this.worker.onmessage = (event: MessageEvent<SnowReply>) => this.receive(event.data);
    }

    /** The day of the year, 1..365; undefined for no season and no snow. */
    setDay(day: number | undefined): void {
        if (day !== this.day) {
            // Another day's snow already holds what fell before it.
            this.falling.clear();
            this.fallUploadAt = 0;
        }
        this.day = day;
        if (day === undefined) {
            SNOW_UNIFORMS.uSnowOn.value = 0;
        } else if (this.tableDay === day && this.columns) {
            SNOW_UNIFORMS.uSnowOn.value = 1;
        }
    }

    /** Once a frame, with the camera's scene position and how far off ground is seen, metres. */
    update(cam: THREE.Vector3, nowMs: number, reachM = 0): void {
        const day = this.day;
        this.gatherMs = Math.min(20, Math.max(GATHER_MS, (nowMs - this.lastMs) * GATHER_SHARE));
        this.lastMs = nowMs;
        if (day === undefined) {
            return;
        }
        SNOW_UNIFORMS.uSnowOriginAlt.value = this.ground.geodeticAltitudeAtWorld(0, 0, 0);
        const strayed = (c: THREE.Vector3, m: number) => Math.max(Math.abs(cam.x - c.x), Math.abs(cam.z - c.z)) > m;
        const cell = tableCellM(reachM, this.tableCell);
        if (!this.tableJob && (this.tableDay !== day || cell !== this.tableCell
            || strayed(this.tableCentre, TABLE_STRAY_CELLS * this.tableCell))) {
            this.requestTable(day, cam, cell);
        }
        // Past the table's edge it would be the snow of another country.
        SNOW_UNIFORMS.uSnowOn.value = this.columns && !strayed(this.tableCentre, TABLE_REACH_CELLS * this.tableCell) ? 1 : 0;
        this.updateShade(cam, day, nowMs, strayed);
    }

    /** Lets it snow round the camera for `seconds`; the clouds' field must stand for this frame. */
    fall(cam: THREE.Vector3, seconds: number, nowMs: number): void {
        this.falling.update(cam.x, cam.z, seconds);
        // The map moves by whole cells, and place and picture must change together.
        const at = SNOW_UNIFORMS.uFallAt.value;
        if (nowMs < this.fallUploadAt && at.x === this.falling.cx && at.y === this.falling.cz) {
            return;
        }
        this.fallUploadAt = nowMs + FALL_UPLOAD_MS;
        const data = this.fallTexture.image.data as unknown as Uint16Array;
        const veil = this.falling.veil();
        for (let k = 0; k < FALL_N * FALL_N; k++) {
            data[k * 2] = THREE.DataUtils.toHalfFloat(this.falling.fallen[k]);
            data[k * 2 + 1] = THREE.DataUtils.toHalfFloat(veil[k]);
        }
        this.fallTexture.needsUpdate = true;
        SNOW_UNIFORMS.uFallMap.value = this.fallTexture;
        at.set(this.falling.cx, this.falling.cz, FALL_N * FALL_CELL_M, 1);
    }

    /** Takes what has fallen along with the camera while nothing falls: past the map's edge its last cells would go on for ever. */
    keepFallen(cam: THREE.Vector3, nowMs: number): void {
        if (SNOW_UNIFORMS.uFallAt.value.w > 0) {
            this.fall(cam, 0, nowMs);
        }
    }

    /** The day's air temperature (degC) at sea level under a scene point; undefined until it is worked out. */
    seaLevelTempAt(x: number, z: number): number | undefined {
        return this.winter?.[this.cellAt(x, z) * SNOW_BANDS * WINTER_CHANNELS + 3];
    }

    /** The scene's frame moved: everything in it moves along. Heights being read are read again. */
    rebase(shift: FrameShift): void {
        for (const v of [this.tableCentre, this.fineCentre, this.coarseCentre,
            this.tableJob?.centre, this.shadeJob?.fine, this.shadeJob?.coarse]) {
            if (v) {
                shift.point(v);
            }
        }
        const fall = shift.point(new THREE.Vector3(this.falling.cx, 0, this.falling.cz));
        this.falling.moveTo(fall.x, fall.z);
        SNOW_UNIFORMS.uFallAt.value.x = fall.x;
        SNOW_UNIFORMS.uFallAt.value.y = fall.z;
        this.gather = undefined;
        this.levels.fine = undefined;
        this.levels.coarse = undefined;
        this.placeUniforms();
    }

    /** Height of the snow (m) on the ground at a scene point. */
    depthAt(x: number, z: number): number {
        if (SNOW_UNIFORMS.uSnowOn.value === 0 || !this.columns) {
            return 0;
        }
        const at = this.cellAt(x, z) * COLUMN;
        const altitude = this.ground.geodeticAltitudeAtWorld(x, this.ground.heightAtWorld(x, z), z);
        const degC = (this.seaLevelTempAt(x, z) ?? 0) - LAPSE_C_PER_M * Math.max(0, altitude);
        return this.falling.sample(this.falling.fallen, x, z) * snowShare(degC) + columnDepth(this.columns, altitude, this.groundSunAt(x, z), at);
    }

    /** The share of the day's sun the ground gets at a scene point; as on open level ground where it is not known. */
    private groundSunAt(x: number, z: number): number {
        const on = (c: THREE.Vector3, cell: number, values: Float32Array | undefined) =>
            values && sampleOn({ n: SHADE_N, cell, cx: c.x, cz: c.z }, values, x, z);
        return on(this.fineCentre, FINE_CELL_M, this.sun?.fine) ?? on(this.coarseCentre, COARSE_CELL_M, this.sun?.coarse) ?? 1;
    }

    /** The climate cell a scene point is in. */
    private cellAt(x: number, z: number): number {
        const cell = (v: number, c: number) => Math.min(SNOW_GRID - 1, Math.max(0,
            Math.round((v - c) / this.tableCell + (SNOW_GRID - 1) / 2)));
        return cell(z, this.tableCentre.z) * SNOW_GRID + cell(x, this.tableCentre.x);
    }

    private requestTable(day: number, cam: THREE.Vector3, cell: number): void {
        const centre = new THREE.Vector3(cam.x, 0, cam.z);
        const places = new Float64Array(SNOW_GRID * SNOW_GRID * 2);
        for (let j = 0; j < SNOW_GRID; j++) {
            for (let i = 0; i < SNOW_GRID; i++) {
                const x = centre.x + (i - (SNOW_GRID - 1) / 2) * cell;
                const z = centre.z + (j - (SNOW_GRID - 1) / 2) * cell;
                const g = geodeticOnSurfaceAtEnu(this.ground.basis, x, northFromSceneZ(z));
                places[(j * SNOW_GRID + i) * 2] = g.lat;
                places[(j * SNOW_GRID + i) * 2 + 1] = g.lon;
            }
        }
        this.tableJob = { id: this.nextId++, day, centre, cell };
        this.send({ kind: 'table', id: this.tableJob.id, places, dayOfYear: day }, [places.buffer]);
    }

    private updateShade(
        cam: THREE.Vector3, day: number, nowMs: number, strayed: (c: THREE.Vector3, m: number) => boolean,
    ): void {
        if (this.gather) {
            this.readHeights(this.gather);
            return;
        }
        const { fine, coarse } = this.levels;
        const at = (l: Level) => new THREE.Vector3(l.grid.cx, 0, l.grid.cz);
        if (!coarse || strayed(at(coarse), COARSE_STRAY_M)) {
            this.startGather('coarse', cam);
        } else if (!fine || strayed(at(fine), FINE_STRAY_M)) {
            this.startGather('fine', cam);
        } else if (nowMs > this.refineAt) {
            this.refineAt = nowMs + REFINE_EVERY_MS;
            if (this.fineShareOf(fine.grid) > fine.fineShare + 0.1) {
                this.startGather('fine', cam);
            }
        }
        if (!this.gather && !this.shadeJob && fine && coarse && (this.shadeWanted || this.shadeDay !== day)) {
            this.requestShade(day, fine.grid, coarse.grid);
        }
    }

    private startGather(level: 'fine' | 'coarse', cam: THREE.Vector3): void {
        const cell = level === 'fine' ? FINE_CELL_M : COARSE_CELL_M;
        // On whole cells, so the samples of successive grids fall on the same ground.
        const grid: HeightGrid = {
            n: SHADE_N, cell, cx: Math.round(cam.x / cell) * cell, cz: Math.round(cam.z / cell) * cell,
            heights: new Float32Array(SHADE_N * SHADE_N),
        };
        this.gather = { level, grid, next: 0, fineShare: this.fineShareOf(grid) };
    }

    private fineShareOf(grid: HeightGrid): number {
        let hits = 0;
        const side = 8;
        for (let k = 0; k < side * side; k++) {
            const i = Math.round((k % side + 0.5) / side * grid.n), j = Math.round((Math.floor(k / side) + 0.5) / side * grid.n);
            hits += this.ground.isFineAt(grid.cx + gridCoordinate(grid, i), grid.cz + gridCoordinate(grid, j)) ? 1 : 0;
        }
        return hits / (side * side);
    }

    private readHeights(g: Gather): void {
        const { grid } = g, end = performance.now() + this.gatherMs, total = grid.n * grid.n;
        while (g.next < total) {
            const j = Math.floor(g.next / grid.n), z = grid.cz + gridCoordinate(grid, j);
            // Half a row between looks at the clock.
            const stop = Math.min(total, g.next + grid.n / 2);
            for (; g.next < stop; g.next++) {
                grid.heights[g.next] = this.ground.heightAtWorld(grid.cx + gridCoordinate(grid, g.next - j * grid.n), z);
            }
            if (performance.now() > end) {
                break;
            }
        }
        if (g.next >= total) {
            this.levels[g.level] = { grid, fineShare: g.fineShare };
            this.gather = undefined;
            this.shadeWanted = true;
        }
    }

    private requestShade(day: number, fine: HeightGrid, coarse: HeightGrid): void {
        const latitudeDeg = geodeticOnSurfaceAtEnu(this.ground.basis, fine.cx, northFromSceneZ(fine.cz)).lat;
        const declinationDeg = sunDeclinationDeg(day - MELT_LAG_DAYS);
        this.shadeWanted = false;
        this.shadeJob = {
            id: this.nextId++, day, suns: shaderSuns(daySuns(latitudeDeg, declinationDeg)),
            fine: new THREE.Vector3(fine.cx, 0, fine.cz), coarse: new THREE.Vector3(coarse.cx, 0, coarse.cz),
        };
        this.send({ kind: 'shade', id: this.shadeJob.id, fine, coarse, latitudeDeg, declinationDeg });
    }

    /** The suns that melted what lies at a place on a day. */
    private meltSuns(day: number, at: THREE.Vector3): ShadeSun[] {
        return daySuns(geodeticOnSurfaceAtEnu(this.ground.basis, at.x, northFromSceneZ(at.z)).lat,
            sunDeclinationDeg(day - MELT_LAG_DAYS));
    }

    private send(request: SnowRequest, transfer: Transferable[] = []): void {
        this.worker.postMessage(request, transfer);
    }

    private receive(reply: SnowReply): void {
        if (reply.kind === 'table') {
            const job = this.tableJob;
            if (job?.id !== reply.id) return;
            this.tableJob = undefined;
            this.columns = reply.columns;
            this.winter = reply.winter;
            this.tableCentre.copy(job.centre);
            this.tableCell = job.cell;
            this.tableDay = job.day;
            this.stats.tableMs = reply.ms;
            this.stats.tables++;
            for (const [uniform, columns] of [
                [SNOW_UNIFORMS.uSnowTable, reply.columns], [SNOW_UNIFORMS.uWinterTable, reply.winter],
                [SNOW_UNIFORMS.uLeafStageTable, reply.leafStage],
            ] as const) {
                uniform.value?.dispose();
                uniform.value = tableTexture(columns);
            }
            // The shade takes longer, and with no suns all ground would lie as in deep shade.
            SNOW_UNIFORMS.uSnowSuns.value.set(shaderSuns(this.meltSuns(job.day, job.centre)));
            this.placeUniforms();
            SNOW_UNIFORMS.uSnowOn.value = this.day === undefined ? 0 : 1;
            return;
        }
        const job = this.shadeJob;
        if (job?.id !== reply.id) return;
        this.shadeJob = undefined;
        this.shadeDay = job.day;
        this.fineCentre.copy(job.fine);
        this.coarseCentre.copy(job.coarse);
        this.stats.shadeMs = reply.ms;
        this.stats.shades++;
        SNOW_UNIFORMS.uSnowSuns.value.set(job.suns);
        for (const [uniform, bytes] of [
            [SNOW_UNIFORMS.uSnowShadeFine, reply.fine], [SNOW_UNIFORMS.uSnowShadeCoarse, reply.coarse],
        ] as const) {
            uniform.value?.dispose();
            uniform.value = shadeTexture(bytes);
        }
        this.sun = { fine: reply.sunFine, coarse: reply.sunCoarse };
        for (const [uniform, values] of [
            [SNOW_UNIFORMS.uSnowSunFine, reply.sunFine], [SNOW_UNIFORMS.uSnowSunCoarse, reply.sunCoarse],
        ] as const) {
            uniform.value?.dispose();
            uniform.value = sunTexture(values);
        }
        this.placeUniforms();
    }

    private placeUniforms(): void {
        SNOW_UNIFORMS.uSnowCentre.value.set(this.tableCentre.x, this.tableCentre.z, this.tableCell * SNOW_GRID);
        if (SNOW_UNIFORMS.uSnowShadeFine.value) {
            SNOW_UNIFORMS.uSnowFineAt.value.set(this.fineCentre.x, this.fineCentre.z, SHADE_N * FINE_CELL_M);
            SNOW_UNIFORMS.uSnowCoarseAt.value.set(this.coarseCentre.x, this.coarseCentre.z, SHADE_N * COARSE_CELL_M);
        }
    }
}

/** Height of the new snow and how hard it snows, a cell each. */
function fallTexture(): THREE.DataTexture {
    const t = new THREE.DataTexture(new Uint16Array(FALL_N * FALL_N * 2), FALL_N, FALL_N, THREE.RGFormat, THREE.HalfFloatType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    return t;
}

function shadeTexture(bytes: Uint8Array): THREE.DataTexture {
    const t = new THREE.DataTexture(bytes as Uint8Array<ArrayBuffer>, SHADE_N, SHADE_N, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
}

/** groundSun's shares, as half floats: they go past 1. */
function sunTexture(values: Float32Array): THREE.DataTexture {
    const data = Uint16Array.from(values, v => THREE.DataUtils.toHalfFloat(v));
    const t = new THREE.DataTexture(data, SHADE_N, SHADE_N, THREE.RedFormat, THREE.HalfFloatType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.unpackAlignment = 2;
    t.needsUpdate = true;
    return t;
}

/** The columns, band by band, as half floats: 32-bit ones cannot be filtered everywhere. */
function tableTexture(columns: Float32Array): THREE.Data3DTexture {
    const channels = 4, cells = SNOW_GRID * SNOW_GRID;
    const data = new Uint16Array(columns.length);
    for (let band = 0; band < SNOW_BANDS; band++) {
        for (let c = 0; c < cells; c++) {
            for (let e = 0; e < channels; e++) {
                data[(band * cells + c) * channels + e] = THREE.DataUtils.toHalfFloat(columns[(c * SNOW_BANDS + band) * channels + e]);
            }
        }
    }
    const t = new THREE.Data3DTexture(data, SNOW_GRID, SNOW_GRID, SNOW_BANDS);
    t.format = THREE.RGBAFormat;
    t.type = THREE.HalfFloatType;
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
}
