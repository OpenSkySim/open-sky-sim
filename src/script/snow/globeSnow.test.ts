import assert from 'node:assert/strict';
import { test } from 'node:test';
import './climate.testkit.test';
import { GLOBE_BANDS, GLOBE_CHANNELS, GLOBE_COLS, GLOBE_FULL_M, GLOBE_ROWS, globeAt, globeTable, mergeGlobePart } from './globeSnow';
import { SNOW_BANDS, SNOW_EXPOSURES, columnDepth, snowColumn } from './snowModel';

const january = globeTable(25), july = globeTable(200);
const SNOW = 0, GRASS = 1, BARE = 2, ICE = 3;

test('fills a byte for every cell, band and channel', () => {
    assert.equal(january.length, GLOBE_COLS * GLOBE_ROWS * GLOBE_BANDS * GLOBE_CHANNELS);
});

test('winter is in the north in January and in the south in July', () => {
    assert.ok(globeAt(january, 55.7, 37.6, 150, SNOW) > 0.5);
    assert.equal(globeAt(july, 55.7, 37.6, 150, SNOW), 0);
    assert.ok(globeAt(january, 55.7, 37.6, 150, BARE) > 0.9);
    assert.ok(globeAt(july, 55.7, 37.6, 150, BARE) < 0.1);
    assert.ok(globeAt(january, 55.7, 37.6, 150, ICE) > 0.5);
    assert.ok(globeAt(july, -40, -71, 1500, SNOW) > globeAt(january, -40, -71, 1500, SNOW));
});

test('parts put together are the whole', () => {
    const whole = globeTable(25, 1, 3);
    for (const part of [0, 2]) {
        mergeGlobePart(whole, globeTable(25, part, 3), part, 3);
    }
    assert.ok(Buffer.from(whole).equals(Buffer.from(january)));
});

test('the tropics stay green', () => {
    for (const table of [january, july]) {
        for (const channel of [SNOW, GRASS, BARE, ICE]) {
            assert.equal(globeAt(table, -3, -60, 50, channel), 0);
        }
    }
});

test('the date line is no seam', () => {
    for (const channel of [SNOW, GRASS, BARE, ICE]) {
        assert.ok(Math.abs(globeAt(january, 66, 179.99, 0, channel) - globeAt(january, 66, -179.99, 0, channel)) < 0.01);
    }
});

/** Lowest height with snow half hiding the ground. */
const snowLine = (depth: (h: number) => number) => {
    for (let h = 0; h < 7500; h += 25) {
        if (depth(h) >= 0.015) return h;
    }
    return Infinity;
};

test('its snow line is the terrain\'s, but for the coarser grid', () => {
    const column = new Float32Array(SNOW_BANDS * SNOW_EXPOSURES.length);
    const places = [[46, 9], [43, 42.7], [52.5, 13.4], [29.65, 91.1], [47.4, 11], [41.9, -87.6], [55.7, 37.6], [-41.1, -71.3]];
    let sum = 0;
    for (const [day, table] of [[25, january], [200, july]] as const) {
        for (const [lat, lon] of places) {
            snowColumn(lat, lon, day, column);
            const near = snowLine(h => columnDepth(column, h, 1));
            const far = snowLine(h => globeAt(table, lat, lon, h, SNOW) * GLOBE_FULL_M);
            sum += Math.abs(near - far);
            // At the foot of a range the climate changes within one of its cells.
            assert.ok(Math.abs(near - far) <= 500, `${lat} ${lon} day ${day}: ${near} m near, ${far} m on the globe`);
        }
    }
    assert.ok(sum / places.length / 2 < 200, `${sum / places.length / 2} m on average`);
});
