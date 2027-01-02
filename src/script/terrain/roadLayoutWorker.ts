import { LayRequest, LayReply } from './roadLayoutClient';
import { layRoads } from './roadLayout';

/** Lays out leaves' roads off the main thread; see RoadLayoutClient. */
self.onmessage = (event: MessageEvent<LayRequest>) => {
    const { job, tile, up, around } = event.data;
    try {
        const laid = layRoads(tile, up, around);
        const reply: LayReply = { job, laid };
        self.postMessage(reply, {
            transfer: laid ? [
                laid.tile.positions.buffer, laid.tile.directions.buffer, laid.tile.halfWidths.buffer, laid.tile.along.buffer,
                laid.tile.flags.buffer, laid.paint.buffer, laid.major.buffer, laid.minor.buffer,
                ...(laid.deckPositions ? [laid.deckPositions.buffer] : []),
            ] as ArrayBuffer[] : [],
        });
    } catch (err) {
        self.postMessage({ job, error: (err as Error).message } satisfies LayReply);
    }
};
