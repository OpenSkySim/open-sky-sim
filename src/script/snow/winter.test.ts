import assert from 'node:assert';
import { describe, it } from 'node:test';
import './climate.testkit.test';
import { SNOW_BANDS, SNOW_BAND_M } from './snowModel';
import { WINTER_CHANNELS, winterColumn } from './winter';

const JAN = 25, APR = 110, MAY = 145, JUL = 200, OCT = 283, DEC = 345;

function at(lat: number, lon: number, day: number, heightM = 0) {
    const out = new Float32Array(SNOW_BANDS * WINTER_CHANNELS);
    winterColumn(lat, lon, day, out);
    const i = Math.round(heightM / SNOW_BAND_M) * WINTER_CHANNELS;
    return { brown: out[i], bare: out[i + 1], ice: out[i + 2] };
}

describe('winter', () => {
    it('bares the broadleaf trees of a temperate winter and leafs them out by the end of spring', () => {
        assert.ok(at(52.5, 13.4, JAN).bare > 0.95);
        assert.ok(at(52.5, 13.4, MAY).bare < 0.05);
        assert.ok(at(52.5, 13.4, JUL).bare < 0.01);
        assert.ok(at(52.5, 13.4, OCT).bare < 0.3);
        assert.ok(at(52.5, 13.4, DEC).bare > 0.9);
    });

    it('leaves the tropics and the Canaries green all year', () => {
        for (const day of [JAN, APR, JUL, DEC]) {
            for (const [lat, lon] of [[27.9, -15.4], [1.3, 104], [-3.1, -60]]) {
                const w = at(lat, lon, day);
                assert.ok(w.bare < 0.01 && w.brown < 0.01 && w.ice === 0, `${lat},${lon} day ${day}: ${JSON.stringify(w)}`);
            }
        }
    });

    it('browns the grass of a hard winter more than of a mild one', () => {
        assert.ok(at(55.8, 37.6, JAN).brown > 0.9, 'Moscow');
        assert.ok(at(51.5, -0.1, JAN).brown < 0.1, 'London');
        assert.ok(at(55.8, 37.6, JUL).brown < 0.01);
    });

    it('freezes lakes where it freezes hard, thicker the harder, and thaws them', () => {
        assert.strictEqual(at(51.5, -0.1, JAN).ice, 0, 'London');
        const stavropol = at(44.2, 43.1, JAN, 375).ice, moscow = at(55.8, 37.6, JAN).ice, yakutsk = at(62, 129.7, JAN).ice;
        assert.ok(stavropol > 0.04 && stavropol < moscow && moscow < yakutsk, `${stavropol} ${moscow} ${yakutsk}`);
        assert.ok(yakutsk < 2);
        assert.strictEqual(at(55.8, 37.6, MAY).ice, 0);
        assert.strictEqual(at(62, 129.7, JUL).ice, 0);
    });

    it('has trees in leaf in summer right up to where they stop growing', () => {
        assert.ok(at(43, 42.7, JUL, 2250).bare < 0.1);
    });

    it('turns the year round in the south', () => {
        assert.ok(at(-45, 168.7, JUL, 375).bare > 0.9);
        assert.ok(at(-45, 168.7, JAN, 375).bare < 0.05);
    });
});
