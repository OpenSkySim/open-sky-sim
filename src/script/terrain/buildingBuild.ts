/**
 * A tile's buildings extruded into vertex arrays: the part of BuildingMeshes
 * that touches no scene, so buildingWorker.ts can do it off the main thread.
 */

import * as THREE from 'three';
import { buildingTriangles } from './buildingRoofs';
import { PBH_FLAG_NO_WALLS, PBH_FLAG_ROOF_RGB, PbhTile, buildingProminence, pbhRings } from './pbh';
import { BUILDING_TONES } from './buildingTones';
import { sharedCorners, squareHouse } from './squareHouse';
import { ROOF_TILES_MARK, isTileSlope, isTiledRoof } from './roofTiles';
import { PaletteCategory } from '../config/palettes/palette';
/**
 * Patches a side a tile's buildings are split into. Two: the tile under the
 * camera loses the half behind it, for three more draws a tile at most.
 */
const BUILDING_PATCHES = 2;

/**
 * Growable triangle soup: positions, flat normals, a tone per vertex and an
 * sRGB colour of its own (alpha 255 when measured, 0 when the tone stands).
 */
class Soup {
    pos = new Float32Array(9 * 1024);
    nrm = new Int8Array(9 * 1024);
    tone = new Uint8Array(3 * 1024);
    raw = new Uint8Array(12 * 1024);
    /**
     * Per vertex: along the wall from its start and above the base (decimetres),
     * the building's seed (+16384 on brick; -1: no facade) and the wall's length
     * (decimetres); then the wall's top, the eaves (decimetres). On a tiled
     * roof: along the eaves and up the slope from them (centimetres), then
     * ROOF_TILES_MARK.
     */
    facade = new Int16Array(12 * 1024);
    facadeTop = new Int16Array(3 * 1024);
    tris = 0;

    private grow(): void {
        const pos = new Float32Array(this.pos.length * 2);
        pos.set(this.pos);
        this.pos = pos;
        const nrm = new Int8Array(this.nrm.length * 2);
        nrm.set(this.nrm);
        this.nrm = nrm;
        const tone = new Uint8Array(this.tone.length * 2);
        tone.set(this.tone);
        this.tone = tone;
        const raw = new Uint8Array(this.raw.length * 2);
        raw.set(this.raw);
        this.raw = raw;
        const facade = new Int16Array(this.facade.length * 2);
        facade.set(this.facade);
        this.facade = facade;
        const facadeTop = new Int16Array(this.facadeTop.length * 2);
        facadeTop.set(this.facadeTop);
        this.facadeTop = facadeTop;
    }

    /** `rgb` is 0xRRGGBB, or negative for none. */
    push(
        p: ArrayLike<number>, n: readonly [number, number, number], tone: number, rgb: number,
        facade: ArrayLike<number>, facadeTop: number,
    ): void {
        if ((this.tris + 1) * 9 > this.pos.length) {
            this.grow();
        }
        const o = this.tris * 9;
        for (let k = 0; k < 9; k++) {
            this.pos[o + k] = p[k];
        }
        for (let k = 0; k < 12; k++) {
            this.facade[this.tris * 12 + k] = facade[k];
        }
        for (let v = 0; v < 3; v++) {
            this.facadeTop[this.tris * 3 + v] = facadeTop;
        }
        for (let v = 0; v < 3; v++) {
            this.nrm[o + v * 3] = Math.round(n[0] * 127);
            this.nrm[o + v * 3 + 1] = Math.round(n[1] * 127);
            this.nrm[o + v * 3 + 2] = Math.round(n[2] * 127);
            this.tone[this.tris * 3 + v] = tone;
            const r = (this.tris * 3 + v) * 4;
            if (rgb >= 0) {
                this.raw[r] = (rgb >> 16) & 255;
                this.raw[r + 1] = (rgb >> 8) & 255;
                this.raw[r + 2] = rgb & 255;
                this.raw[r + 3] = 255;
            } else {
                this.raw[r] = this.raw[r + 1] = this.raw[r + 2] = this.raw[r + 3] = 0;
            }
        }
        this.tris++;
    }
}

/** A tile part way through extrusion. */
export interface BuildJob {
    tile: PbhTile;
    /** The next building to extrude. */
    next: number;
    soup: Soup;
    prefix: Uint32Array;
    prominence: Float32Array;
    /** Corners more than one building stands on (squareHouse.ts). */
    shared: ReadonlySet<number>;
}

export function newBuildJob(tile: PbhTile): BuildJob {
    return {
        tile, next: 0, soup: new Soup(),
        prefix: new Uint32Array(tile.buildings.length), prominence: new Float32Array(tile.buildings.length),
        shared: sharedCorners(tile.verts),
    };
}

/** One patch of a tile's buildings as its mesh's vertex arrays; see BuildingPatch. */
export interface BuiltPatch {
    pos: Float32Array<ArrayBuffer>;
    nrm: Int8Array<ArrayBuffer>;
    tone: Uint8Array<ArrayBuffer>;
    raw: Uint8Array<ArrayBuffer>;
    site: Int16Array<ArrayBuffer>;
    facade: Int16Array<ArrayBuffer>;
    facadeTop: Int16Array<ArrayBuffer>;
    tris: number;
    prefix: Uint32Array<ArrayBuffer>;
    prominence: Float32Array<ArrayBuffer>;
    /** Bounding sphere: centre, then radius. */
    sphere: [number, number, number, number];
}

/** The whole of a tile at once. */
export function buildPatches(tile: PbhTile): BuiltPatch[] {
    const job = newBuildJob(tile);
    extrude(job, tile.buildings.length);
    return patchesOf(job);
}

/**
 * Extrude buildings [from, to) of a tile into `soup`, in the tile's own axes
 * (metres): a PBH1 point (u, v, h) is u*a + v*b + h*up.
 */
export function extrude(job: BuildJob, to: number): void {
    const { tile, soup } = job;
    const { a, b, up } = tile.frame;
    const p = new Float64Array(9);
    const facade = new Int16Array(12);
    const along = new Float64Array(3);
    let tone = 0;
    let anchor: readonly [number, number] = [0, 0];
    let tiled = false;
    // The walls of the building being extruded that get a door: a point on
    // each (its middle) and its direction.
    const doors: Array<[number, number, number, number]> = [];
    const isDoorWall = (q: ArrayLike<number>, tu: number, tw: number, start: number, end: number): boolean => {
        for (const [mu, mw, du, dw] of doors) {
            if (Math.abs(du * tu + dw * tw) < 0.999) {
                continue; // not parallel
            }
            // On the wall's line, and within this piece of it.
            const off = (mu - q[0]) * -tw + (mw - q[1]) * tu;
            const at = mu * tu + mw * tw;
            if (Math.abs(off) < 0.3 && at > start && at < end) {
                return true;
            }
        }
        return false;
    };
    const emit = (
        q: ArrayLike<number>, n: readonly [number, number, number], roof: boolean, roofTone: number, wallTone: number,
        roofRgb: number, baseM: number, eaveM: number, seed: number, brick: boolean,
    ) => {
        // Windows and doors (constantFP): walls only; the shader keeps them
        // under the eaves, so a gable end gets them in its lower part.
        const plain = roof || Math.abs(n[2]) > 0.1;
        const len = Math.hypot(n[0], n[1]) || 1;
        const tu = -n[1] / len, tw = n[0] / len;
        // Measured from the wall's own start, so windows fit between its corners.
        for (let v = 0; v < 3; v++) {
            along[v] = q[v * 3] * tu + q[v * 3 + 1] * tw;
        }
        const start = Math.min(along[0], along[1], along[2]);
        const length = Math.max(along[0], along[1], along[2]) - start;
        for (let v = 0; v < 3; v++) {
            facade[v * 4] = clampInt16(Math.round((along[v] - start) * 10));
            facade[v * 4 + 1] = clampInt16(Math.round((q[v * 3 + 2] - baseM) * 10));
            facade[v * 4 + 2] = plain ? -1 : (seed & 0x3fff) + (brick ? 16384 : 0);
            facade[v * 4 + 3] = clampInt16(Math.round(length * 10));
        }
        if (roof && tiled && isTileSlope(n[2])) {
            // From a corner of the building, not of the triangle: the waves run
            // on across a face's triangles.
            const from = anchor[0] * tu + anchor[1] * tw;
            for (let v = 0; v < 3; v++) {
                facade[v * 4] = clampInt16((along[v] - from) * 100);
                facade[v * 4 + 1] = clampInt16((q[v * 3 + 2] - eaveM) / len * 100);
                facade[v * 4 + 2] = ROOF_TILES_MARK;
            }
        }
        // Negative: this wall has the building's door (or one of them).
        const door = !plain && isDoorWall(q, tu, tw, start, start + length);
        const top = clampInt16(Math.round((eaveM - baseM) * 10)) * (door ? -1 : 1);
        for (let v = 0; v < 3; v++) {
            const u = q[v * 3], w = q[v * 3 + 1], h = q[v * 3 + 2];
            p[v * 3] = u * a[0] + w * b[0] + h * up[0];
            p[v * 3 + 1] = u * a[1] + w * b[1] + h * up[1];
            p[v * 3 + 2] = u * a[2] + w * b[2] + h * up[2];
        }
        const nx = n[0] * a[0] + n[1] * b[0] + n[2] * up[0];
        const ny = n[0] * a[1] + n[1] * b[1] + n[2] * up[1];
        const nz = n[0] * a[2] + n[1] * b[2] + n[2] * up[2];
        tone = roof ? roofTone : wallTone;
        soup.push(p, [nx, ny, nz], tone, roof ? roofRgb : -1, facade, top);
    };
    for (let i = job.next; i < to; i++) {
        const bld = tile.buildings[i];
        const baked = pbhRings(tile, bld);
        const { rings, ridgeAngle } = squareHouse(baked, bld.ridgeAngle, job.shared);
        let area = 0;
        const outer = rings[0] ?? [];
        anchor = outer[0] ?? [0, 0];
        for (let k = 0, j = outer.length - 1; k < outer.length; j = k++) {
            area += (outer[j][0] - outer[k][0]) * (outer[j][1] + outer[k][1]);
        }
        tiled = isTiledRoof(bld.roofTone, (bld.flags & PBH_FLAG_ROOF_RGB) !== 0, Math.abs(area / 2));
        job.prominence[i] = buildingProminence(Math.abs(area / 2), bld.ridgeM - bld.baseM);
        // Doors: a house has one, on its longest wall; a big building
        // (over 200 m²) two or three, on its longest walls.
        const edges: Array<[number, number, number, number, number]> = [];
        for (let k = 0; k < outer.length; k++) {
            const p0 = outer[k], p1 = outer[(k + 1) % outer.length];
            const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
            if (len >= 2.5) {
                // Ranked by the length as baked: squared, a house's two long walls tie.
                const b0 = baked[0][k], b1 = baked[0][(k + 1) % outer.length];
                edges.push([Math.hypot(b1[0] - b0[0], b1[1] - b0[1]), (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p1[0] - p0[0]) / len, (p1[1] - p0[1]) / len]);
            }
        }
        edges.sort((x, y) => y[0] - x[0]);
        const doorCount = Math.abs(area / 2) < 200 ? 1 : 2 + ((i * 2654435761) >>> 31);
        doors.length = 0;
        for (const [, mu, mw, du, dw] of edges.slice(0, doorCount)) {
            doors.push([mu, mw, du, dw]);
        }
        buildingTriangles({
            rings, baseM: bld.baseM, eaveM: bld.eaveM, ridgeM: bld.ridgeM, form: bld.form,
            ridgeAngle, noWalls: (bld.flags & PBH_FLAG_NO_WALLS) !== 0,
        }, (q, n, roof) => emit(q, n, roof, bld.roofTone, bld.wallTone,
            (bld.flags & PBH_FLAG_ROOF_RGB) !== 0 ? bld.roofRgb : -1, bld.baseM, bld.eaveM, i, BUILDING_TONES[bld.wallTone] === PaletteCategory.SCENERY_WALL_BRICK));
        job.prefix[i] = soup.tris;
    }
    job.next = to;
}

function clampInt16(v: number): number {
    return Math.max(-32768, Math.min(32767, Math.round(v)));
}

/**
 * Split a tile's extruded buildings into BUILDING_PATCHES^2 parts by
 * where each one stands, keeping their order (most prominent first).
 */
export function patchesOf(job: BuildJob): BuiltPatch[] {
    // The bake sorted by its own measure of prominence; this one reads the
    // ground a little differently, so hold it non-increasing for the
    // binary search in countAtLeast.
    for (let i = 1; i < job.prominence.length; i++) {
        job.prominence[i] = Math.min(job.prominence[i], job.prominence[i - 1]);
    }
    const { soup, prefix, prominence } = job;
    const n = prefix.length;
    const startOf = (i: number) => (i === 0 ? 0 : prefix[i - 1]);
    // Each building's place in plan: the mean of its first triangle (x, z).
    const cx = new Float32Array(n), cz = new Float32Array(n);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
        const o = startOf(i) * 9;
        if (prefix[i] === startOf(i)) {
            continue;
        }
        cx[i] = (soup.pos[o] + soup.pos[o + 3] + soup.pos[o + 6]) / 3;
        cz[i] = (soup.pos[o + 2] + soup.pos[o + 5] + soup.pos[o + 8]) / 3;
        x0 = Math.min(x0, cx[i]);
        x1 = Math.max(x1, cx[i]);
        z0 = Math.min(z0, cz[i]);
        z1 = Math.max(z1, cz[i]);
    }
    const p = BUILDING_PATCHES;
    const cell = (i: number) =>
        Math.min(p - 1, Math.floor(((cx[i] - x0) / Math.max(x1 - x0, 1e-6)) * p))
        + p * Math.min(p - 1, Math.floor(((cz[i] - z0) / Math.max(z1 - z0, 1e-6)) * p));
    const members: number[][] = Array.from({ length: p * p }, () => []);
    for (let i = 0; i < n; i++) {
        members[cell(i)].push(i);
    }
    const patches: BuiltPatch[] = [];
    for (const list of members) {
        let tris = 0;
        for (const i of list) {
            tris += prefix[i] - startOf(i);
        }
        if (tris === 0) {
            continue;
        }
        const pos = new Float32Array(tris * 9), nrm = new Int8Array(tris * 9);
        const tone = new Uint8Array(tris * 3), raw = new Uint8Array(tris * 12);
        // Per vertex, its building's centre (whole metres) and prominence
        // (decimetres): the shader's own cut (prominenceCut).
        const site = new Int16Array(tris * 3 * 4);
        const facade = new Int16Array(tris * 12), facadeTop = new Int16Array(tris * 3);
        const patchPrefix = new Uint32Array(list.length), patchProminence = new Float32Array(list.length);
        let at = 0;
        list.forEach((i, k) => {
            const a = startOf(i), b = prefix[i];
            pos.set(soup.pos.subarray(a * 9, b * 9), at * 9);
            nrm.set(soup.nrm.subarray(a * 9, b * 9), at * 9);
            tone.set(soup.tone.subarray(a * 3, b * 3), at * 3);
            raw.set(soup.raw.subarray(a * 12, b * 12), at * 12);
            facade.set(soup.facade.subarray(a * 12, b * 12), at * 12);
            facadeTop.set(soup.facadeTop.subarray(a * 3, b * 3), at * 3);
            let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
            for (let o = a * 9; o < b * 9; o += 3) {
                const x = soup.pos[o], y = soup.pos[o + 1], z = soup.pos[o + 2];
                lx = Math.min(lx, x); hx = Math.max(hx, x);
                ly = Math.min(ly, y); hy = Math.max(hy, y);
                lz = Math.min(lz, z); hz = Math.max(hz, z);
            }
            const sx = clampInt16((lx + hx) / 2), sy = clampInt16((ly + hy) / 2), sz = clampInt16((lz + hz) / 2);
            const sw = clampInt16(prominence[i] * 10);
            for (let v = at * 3; v < (at + b - a) * 3; v++) {
                site[v * 4] = sx;
                site[v * 4 + 1] = sy;
                site[v * 4 + 2] = sz;
                site[v * 4 + 3] = sw;
            }
            at += b - a;
            patchPrefix[k] = at;
            patchProminence[k] = prominence[i];
        });
        const position = new THREE.BufferAttribute(pos, 3);
        const sphere = new THREE.BufferGeometry().setAttribute('position', position);
        sphere.computeBoundingSphere();
        const { center, radius } = sphere.boundingSphere!;
        patches.push({
            pos, nrm, tone, raw, site, facade, facadeTop, tris, prefix: patchPrefix, prominence: patchProminence,
            sphere: [center.x, center.y, center.z, radius],
        });
    }
    return patches;
}
