import { loadClimate } from './climateFile';
import { globeTable } from './globeSnow';

/** Work out the planet's winter on a day of the year, or one part of its rows. */
export interface GlobeSnowRequest {
    dayOfYear: number;
    part: number;
    parts: number;
}

export interface GlobeSnowReply {
    part: number;
    parts: number;
    dayOfYear: number;
    table: Uint8Array;
    ms: number;
}

const climate = loadClimate();

self.onmessage = async (event: MessageEvent<GlobeSnowRequest>) => {
    await climate;
    const from = performance.now(), { dayOfYear, part, parts } = event.data;
    const table = globeTable(dayOfYear, part, parts);
    const reply: GlobeSnowReply = { dayOfYear, part, parts, table, ms: performance.now() - from };
    self.postMessage(reply, { transfer: [table.buffer] });
};
