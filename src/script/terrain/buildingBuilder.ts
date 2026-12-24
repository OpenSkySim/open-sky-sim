import { BuiltPatch } from './buildingBuild';
import { PbhTile } from './pbh';

export interface BuildingRequest {
    id: number;
    /** The tile's PBH1 sidecar. */
    bytes: ArrayBuffer;
}

export interface BuildingReply {
    id: number;
    patches?: BuiltPatch[];
    error?: string;
}

/**
 * Extrudes tiles' buildings on a worker. Over a city that took 2 ms of the
 * main thread in every frame of a flight. `working` is false where there is
 * no worker (node tests, a browser that refuses one, one that failed): the
 * caller then builds in place.
 */
export class BuildingBuilder {
    private worker: Worker | undefined;
    private readonly pending = new Map<number, { resolve: (p: BuiltPatch[]) => void; reject: (e: Error) => void }>();
    private nextId = 1;

    constructor() {
        if (typeof Worker === 'undefined') {
            return;
        }
        try {
            this.worker = new Worker(new URL('./buildingWorker.ts', import.meta.url));
            this.worker.onmessage = (event: MessageEvent<BuildingReply>) => this.finish(event.data);
            this.worker.onerror = () => this.fail('building worker failed');
        } catch {
            this.worker = undefined;
        }
    }

    get working(): boolean {
        return this.worker !== undefined;
    }

    build(tile: PbhTile): Promise<BuiltPatch[]> {
        if (!this.worker || !tile.bytes) {
            return Promise.reject(new Error('no building worker'));
        }
        const id = this.nextId++;
        const request: BuildingRequest = { id, bytes: tile.bytes };
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.worker!.postMessage(request);
        });
    }

    private finish(reply: BuildingReply): void {
        const job = this.pending.get(reply.id);
        this.pending.delete(reply.id);
        if (reply.patches) {
            job?.resolve(reply.patches);
        } else {
            // Not to be asked the same again: the main thread takes over.
            this.fail(reply.error ?? 'build failed', job);
        }
    }

    private fail(why: string, first?: { reject: (e: Error) => void }): void {
        console.warn(`Buildings are built on the main thread: ${why}`);
        this.worker?.terminate();
        this.worker = undefined;
        for (const job of [...(first ? [first] : []), ...this.pending.values()]) {
            job.reject(new Error(why));
        }
        this.pending.clear();
    }
}
