import { buildBuildingExclusion } from './buildingExclusion';
import { decodePbh } from './pbh';
import { buildPowerClearance } from './powerClearance';
import { PplTile } from './ppl';
import { buildRailBedExclusion } from './railBed';
import { RoadStrokeSource, buildRoadExclusion } from './roadExclusion';
import type { PatchSpec } from './treeGenerate';

/** What a tile's scatter keeps off, as plain data a worker can be sent. */
export interface ScatterKeepOff {
    road?: RoadStrokeSource;
    /** buildRailBedExclusion's arguments. */
    bed?: { beds: Float64Array; up: [number, number, number]; cellM: number };
    /** The buildings' PBH1 sidecar. */
    buildings?: ArrayBuffer;
    /** Under these only shrubs grow. */
    power?: PplTile;
}

export interface ScatterTests {
    excluded?: (x: number, z: number, y: number) => boolean;
    lowOnly?: (x: number, z: number) => boolean;
}

export function scatterTests(k: ScatterKeepOff): ScatterTests {
    const onRoad = k.road && buildRoadExclusion(k.road);
    const onBed = k.bed && buildRailBedExclusion(k.bed.beds, k.bed.up, k.bed.cellM);
    const onBuilding = k.buildings && buildBuildingExclusion(decodePbh(k.buildings));
    return {
        excluded: onRoad || onBed || onBuilding
            ? (x, z, y) => (onRoad?.(x, z) ?? false) || (onBed?.(x, y, z) ?? false) || (onBuilding?.(x, y, z) ?? false)
            : undefined,
        lowOnly: k.power && buildPowerClearance(k.power),
    };
}

/** Numbers an instance takes in a batch: whether it is a rock, then InstanceArrays.push's. */
export const INSTANCE_FLOATS = 14;

/** A run of a patch's instances, those excluded left out. */
export interface ScatterBatch {
    /** Where the run ends, excluded ones counted. */
    to: number;
    data: Float64Array;
}

export type ScatterRequest =
    | { kind: 'tile'; tile: number; keepOff: ScatterKeepOff }
    | { kind: 'patch'; tile: number; patch: number; spec: PatchSpec }
    | { kind: 'generate'; patch: number; from: number; to: number; positions: Int16Array }
    | { kind: 'close'; tile: number };

export interface ScatterReply {
    patch: number;
    batch?: ScatterBatch;
    error?: string;
}

/** Runs the worker has at a time: about a frame's worth, so the nearest patches stay first in line. */
const RUNS_IN_FLIGHT = 8;

/**
 * Generates trees, shrubs and rocks on a worker (scatterWorker.ts): with the
 * tests for roads, beds and houses they took 2 ms of every frame of a flight
 * over a city. `working` is false where there is no worker (node tests, a
 * browser that refuses one, one that failed); the caller then does it in place.
 */
export class ScatterWorkerClient {
    private worker: Worker | undefined;
    private readonly pending = new Map<number, { resolve: (b: ScatterBatch) => void; reject: (e: Error) => void }>();
    private nextId = 1;

    constructor() {
        if (typeof Worker === 'undefined') {
            return;
        }
        try {
            this.worker = new Worker(new URL('./scatterWorker.ts', import.meta.url));
            this.worker.onmessage = (event: MessageEvent<ScatterReply>) => this.finish(event.data);
            this.worker.onerror = () => this.fail('scatter worker failed');
        } catch {
            this.worker = undefined;
        }
    }

    get working(): boolean {
        return this.worker !== undefined;
    }

    get busy(): boolean {
        return this.pending.size >= RUNS_IN_FLIGHT;
    }

    /** A tile to generate patches of, until closed. */
    openTile(keepOff: ScatterKeepOff): number {
        const tile = this.nextId++;
        this.post({ kind: 'tile', tile, keepOff });
        return tile;
    }

    /** A patch of an open tile, its positions to come with each run; its attributes are given up. */
    open(tile: number, spec: PatchSpec): number {
        const patch = this.nextId++;
        this.post({ kind: 'patch', tile, patch, spec }, [spec.attrs.buffer as ArrayBuffer]);
        return patch;
    }

    /** Instances [from, to) of a patch, on land at `positions` (given up); one run of a patch at a time. */
    generate(patch: number, from: number, to: number, positions: Int16Array): Promise<ScatterBatch> {
        return new Promise((resolve, reject) => {
            this.pending.set(patch, { resolve, reject });
            this.post({ kind: 'generate', patch, from, to, positions }, [positions.buffer as ArrayBuffer]);
        });
    }

    close(tile: number): void {
        this.post({ kind: 'close', tile });
    }

    private post(request: ScatterRequest, transfer: Transferable[] = []): void {
        this.worker?.postMessage(request, transfer);
    }

    private finish(reply: ScatterReply): void {
        const run = this.pending.get(reply.patch);
        this.pending.delete(reply.patch);
        if (reply.batch) {
            run?.resolve(reply.batch);
        } else {
            this.fail(reply.error ?? 'scatter failed', run);
        }
    }

    private fail(why: string, first?: { reject: (e: Error) => void }): void {
        console.warn(`Trees are scattered on the main thread: ${why}`);
        this.worker?.terminate();
        this.worker = undefined;
        for (const run of [...(first ? [first] : []), ...this.pending.values()]) {
            run.reject(new Error(why));
        }
        this.pending.clear();
    }
}
