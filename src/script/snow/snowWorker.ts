import { loadClimate } from './climateFile';
import { SNOW_BANDS, SNOW_BAND_M, SNOW_EXPOSURES, snowColumn } from './snowModel';
import { WINTER_CHANNELS, winterColumn } from './winter';
import { HeightGrid, computeShade, daySuns, groundSun, shaderSuns } from './snowShade';

/** Work out the snow of every climate cell: a [lat, lon] pair each. */
export interface SnowTableRequest {
    kind: 'table';
    id: number;
    places: Float64Array;
    dayOfYear: number;
}

/** Work out the terrain shade over two nested height grids. */
export interface SnowShadeRequest {
    kind: 'shade';
    id: number;
    fine: HeightGrid;
    coarse: HeightGrid;
    latitudeDeg: number;
    declinationDeg: number;
}

export type SnowRequest = SnowTableRequest | SnowShadeRequest;

export type SnowReply =
    | { kind: 'table'; id: number; columns: Float32Array; winter: Float32Array; leafStage: Float32Array; ms: number }
    | { kind: 'shade'; id: number; fine: Uint8Array; coarse: Uint8Array; sunFine: Float32Array; sunCoarse: Float32Array; ms: number };

const climate = loadClimate();

self.onmessage = async (event: MessageEvent<SnowRequest>) => {
    const r = event.data;
    if (r.kind === 'table') {
        await climate;
    }
    const from = performance.now();
    if (r.kind === 'table') {
        const size = SNOW_BANDS * SNOW_EXPOSURES.length, cells = r.places.length / 2;
        const columns = new Float32Array(cells * size), winter = new Float32Array(cells * SNOW_BANDS * WINTER_CHANNELS);
        const leafStage = new Float32Array(cells * SNOW_BANDS * WINTER_CHANNELS);
        for (let c = 0; c < cells; c++) {
            snowColumn(r.places[c * 2], r.places[c * 2 + 1], r.dayOfYear, columns, c * size);
            winterColumn(r.places[c * 2], r.places[c * 2 + 1], r.dayOfYear, winter, c * SNOW_BANDS * WINTER_CHANNELS,
                SNOW_BANDS, SNOW_BAND_M, leafStage, c * SNOW_BANDS * WINTER_CHANNELS);
        }
        const reply: SnowReply = { kind: 'table', id: r.id, columns, winter, leafStage, ms: performance.now() - from };
        self.postMessage(reply, { transfer: [columns.buffer, winter.buffer, leafStage.buffer] });
        return;
    }
    const suns = daySuns(r.latitudeDeg, r.declinationDeg);
    const fine = computeShade(r.fine, suns, r.coarse), coarse = computeShade(r.coarse, suns);
    const beams = shaderSuns(suns);
    const sunFine = groundSun(r.fine, beams, fine), sunCoarse = groundSun(r.coarse, beams, coarse);
    const reply: SnowReply = { kind: 'shade', id: r.id, fine, coarse, sunFine, sunCoarse, ms: performance.now() - from };
    self.postMessage(reply, { transfer: [fine.buffer, coarse.buffer, sunFine.buffer, sunCoarse.buffer] });
};
