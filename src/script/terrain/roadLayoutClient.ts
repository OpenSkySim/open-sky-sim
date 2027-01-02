import { PtrTile } from './ptr';
import { LaidRoads, LaySurroundings, layRoads } from './roadLayout';

export interface LayRequest {
    job: number;
    tile: PtrTile;
    up: readonly [number, number, number];
    around?: LaySurroundings;
}

export interface LayReply {
    job: number;
    laid?: LaidRoads;
    error?: string;
}

/**
 * Lays out leaves' roads (roadLayout.ts) on a worker: a city tile takes tens
 * of milliseconds. Where there is no worker (node tests, a browser that
 * refuses one, one that failed) it is done in place.
 */
export class RoadLayoutClient {
    private worker: Worker | undefined;
    private readonly pending = new Map<number, { request: LayRequest; resolve: (laid: LaidRoads | undefined) => void }>();
    private nextJob = 1;

    constructor() {
        if (typeof Worker === 'undefined') {
            return;
        }
        try {
            this.worker = new Worker(new URL('./roadLayoutWorker.ts', import.meta.url));
            this.worker.onmessage = (event: MessageEvent<LayReply>) => this.finish(event.data);
            this.worker.onerror = () => this.fail();
        } catch {
            this.worker = undefined;
        }
    }

    /** `tile`'s roads laid out, or undefined when it has none or they cannot be. */
    lay(tile: PtrTile, up: readonly [number, number, number], around?: LaySurroundings): Promise<LaidRoads | undefined> {
        const request: LayRequest = { job: this.nextJob++, tile, up, around };
        if (!this.worker) {
            return Promise.resolve(layInPlace(request));
        }
        return new Promise(resolve => {
            this.pending.set(request.job, { request, resolve });
            this.worker!.postMessage(request);
        });
    }

    private finish({ job, laid, error }: LayReply): void {
        const waiting = this.pending.get(job);
        this.pending.delete(job);
        if (error) {
            console.warn(`Roads drawn as baked: ${error}`);
        }
        waiting?.resolve(laid);
    }

    private fail(): void {
        console.warn('Roads are laid out on the main thread: the worker failed');
        this.worker?.terminate();
        this.worker = undefined;
        const jobs = [...this.pending.values()];
        this.pending.clear();
        for (const { request, resolve } of jobs) {
            resolve(layInPlace(request));
        }
    }
}

function layInPlace({ tile, up, around }: LayRequest): LaidRoads | undefined {
    try {
        return layRoads(tile, up, around);
    } catch (err) {
        console.warn(`Roads drawn as baked: ${(err as Error).message}`);
        return undefined;
    }
}
