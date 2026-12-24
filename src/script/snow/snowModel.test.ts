import assert from 'node:assert';
import { describe, it } from 'node:test';
import './climate.testkit.test';
import { climateAt, onDay, LAPSE_C_PER_M } from './climate';
import {
    SNOW_BANDS, SNOW_BAND_M, SNOW_EXPOSURES, SnowDay, columnDepth, dailySunW, emptyPack, snowColumn, snowDepthM, snowShare,
    stepSnow, weatherOf,
} from './snowModel';

const JAN = 20, APR = 105, JUL = 200;

function column(lat: number, lon: number, day: number): Float32Array {
    const out = new Float32Array(SNOW_BANDS * SNOW_EXPOSURES.length);
    snowColumn(lat, lon, day, out);
    return out;
}

/** Lowest height with 5 cm of snow at an exposure. */
function snowLine(col: Float32Array, exposure: number): number {
    for (let h = 0; h < (SNOW_BANDS - 1) * SNOW_BAND_M; h += 25) {
        if (columnDepth(col, h, exposure) >= 0.05) return h;
    }
    return Infinity;
}

describe('climate', () => {
    it('tells a mild winter from a hard one at the same latitude', () => {
        const january = (lat: number, lon: number, h: number) => {
            return onDay(climateAt(lat, lon).tempC, JAN) - LAPSE_C_PER_M * h;
        };
        assert.ok(january(50, -97, 240) < january(50, 0, 50) - 15);
        assert.ok(Math.abs(january(52.5, 13.4, 40) - 0.5) < 2);
    });

    it('goes smoothly through the year and over the date line', () => {
        const moscow = climateAt(55.8, 37.6).tempC;
        for (let d = 1; d <= 365; d++) {
            assert.ok(Math.abs(onDay(moscow, d) - onDay(moscow, d % 365 + 1)) < 0.5, `day ${d}`);
        }
        assert.ok(Math.abs(onDay(moscow, 98) - onDay(moscow, 98 + 365)) < 1e-9);
        assert.ok(Math.abs(climateAt(66, 179.99).tempC[0] - climateAt(66, -179.99).tempC[0]) < 0.2);
    });

    it('has the monsoon in summer and the Mediterranean rain in winter', () => {
        const delhi = climateAt(28.6, 77.2).rainMm, haifa = climateAt(32.8, 35).rainMm;
        assert.ok(delhi[6] > 5 * delhi[0]);
        assert.ok(haifa[0] > 20 * haifa[6]);
    });
});

describe('snowpack', () => {
    it('keeps the books: what fell is what melted plus what is left', () => {
        const pack = emptyPack();
        const day: SnowDay = { snowfall: 0, melt: 0 };
        let fell = 0, melted = 0;
        for (let i = 0; i < 300; i++) {
            stepSnow(pack, 12 * Math.sin(i / 20), 3, 120, 1, day);
            fell += day.snowfall;
            melted += day.melt;
            assert.ok(pack.swe >= 0);
        }
        assert.ok(fell > 100);
        assert.ok(Math.abs(fell - melted - pack.swe) < 1e-6);
    });

    it('falls as rain when warm, snow when cold', () => {
        assert.strictEqual(snowShare(-1), 1);
        assert.strictEqual(snowShare(3), 0);
    });

    it('settles: old snow is lower than the same water fresh', () => {
        const pack = emptyPack();
        stepSnow(pack, -10, 50, 0, 1);
        const fresh = snowDepthM(pack);
        for (let i = 0; i < 30; i++) stepSnow(pack, -10, 0, 0, 1);
        assert.strictEqual(pack.swe, 50);
        assert.ok(snowDepthM(pack) < fresh * 0.7);
    });

    it('melts later in the shade', () => {
        const days = (exposure: number) => {
            const pack = emptyPack();
            stepSnow(pack, -5, 100, 0, 1);
            let n = 0;
            while (pack.swe > 0 && n < 1000) { stepSnow(pack, 2, 0, 180, exposure); n++; }
            return n;
        };
        assert.ok(days(0.2) > days(1.1) * 1.5, `${days(0.2)} against ${days(1.1)}`);
    });

    it('has weather that averages out', () => {
        let warm = 0, wet = 0;
        for (let d = 1; d <= 365; d++) { const w = weatherOf(d); warm += w.warm; wet += w.wet; }
        assert.ok(Math.abs(warm / 365) < 0.05);
        assert.ok(Math.abs(wet / 365 - 1) < 0.15, `${wet / 365}`);
    });

    it('gets no sun in the polar night and plenty in the polar day', () => {
        assert.ok(Math.abs(dailySunW(80, -23)) < 1e-9);
        assert.ok(dailySunW(80, 23) > 200);
    });
});

describe('snow line', () => {
    it('in the Caucasus climbs from winter to summer, and is higher in the sun', () => {
        const jan = column(43.3, 42.4, JAN), apr = column(43.3, 42.4, APR), jul = column(43.3, 42.4, JUL);
        const lines = [snowLine(jan, 1), snowLine(apr, 1), snowLine(jul, 1)];
        assert.ok(lines[0] < 1200, `January ${lines[0]}`);
        assert.ok(lines[1] > lines[0] && lines[1] < 3000, `April ${lines[1]}`);
        assert.ok(lines[2] > 3000 && lines[2] < 5000, `July ${lines[2]}`);
        assert.ok(snowLine(apr, 2.2) > snowLine(apr, 0.2) + 200);
        const depth = columnDepth(jan, 2500, 1);
        assert.ok(depth > 0.4 && depth < 5, `January at 2500 m: ${depth} m`);
    });

    it('leaves the Canary coast and the Red Sea bare, and Berlin bare in summer', () => {
        assert.strictEqual(columnDepth(column(28, -15.6, JAN), 1000, 1), 0);
        assert.strictEqual(columnDepth(column(13, 43, JAN), 1500, 1), 0);
        assert.strictEqual(columnDepth(column(52.5, 13.4, JUL), 50, 1), 0);
    });

    it('comes half a year later in the south', () => {
        assert.ok(snowLine(column(-43.7, 170.1, JUL), 1) < snowLine(column(-43.7, 170.1, JAN), 1) - 800);
    });
});
