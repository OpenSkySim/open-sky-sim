import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AirfieldBuilding } from '../../terrain/airfields';
import { parkedCarSpots } from './airfieldCars';

const building = (kind: AirfieldBuilding['kind'], lat: number, depthM: number): AirfieldBuilding =>
    ({ kind, lat, lon: -15.39, headingDeg: 20, widthM: 30, depthM });

describe('parkedCarSpots', () => {
    it('parks beside terminals and hangars, never towers or sheds', () => {
        assert.equal(parkedCarSpots([building('tower', 27.93, 40), building('hangar', 27.94, 8)]).length, 0);
        assert.ok(parkedCarSpots([building('terminal', 27.93, 100)]).length > 0);
    });

    it('keeps every car outside the building footprint', () => {
        const b = building('terminal', 27.93, 100);
        for (const s of parkedCarSpots([b])) {
            const dn = (s.lat - b.lat) * 110540;
            const de = (s.lon - b.lon) * 111320 * Math.cos(b.lat * Math.PI / 180);
            const r = b.headingDeg * Math.PI / 180;
            const across = -dn * Math.sin(r) + de * Math.cos(r);
            assert.ok(Math.abs(across) > b.widthM / 2 + 2.6, `car ${across.toFixed(1)} m off the axis`);
        }
    });

    it('is the same on every visit', () => {
        const bs = [building('terminal', 27.93, 100), building('hangar', 27.94, 60)];
        assert.deepEqual(parkedCarSpots(bs), parkedCarSpots(bs));
    });
});
