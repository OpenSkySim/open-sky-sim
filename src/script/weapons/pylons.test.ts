import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateMission } from '../mission/flightPlan';
import { pylonsOf } from './pylons';
import { STORES, storeById } from './stores';

describe('pylonsOf', () => {
    it('numbers the Station empties left to right, once each, and skips the rest', () => {
        const pylons = pylonsOf({
            attachments: [
                { name: 'Station4', position: [-3, -0.2, -1.6] },
                { name: 'CockpitCam', position: [0, 1.4, 5.2] },
                { name: 'Station11', position: [0, -0.67, -0.34] },
                { name: 'Station2', position: [6, -0.02, -2.8] },
                // Listed twice by the mod.
                { name: 'Station2', position: [6, -0.02, -2.8] },
            ],
        });
        assert.deepEqual(pylons.map(p => p.id), ['p1', 'p2', 'p3']);
        assert.deepEqual(pylons.map(p => p.label), ['1 · left', '2 · centre', '3 · right']);
        assert.deepEqual(pylons[0].position, [6, -0.02, -2.8]);
        // Station4 at -3 m has no twin near +3 m, and the centreline one has none.
        assert.deepEqual(pylons.map(p => p.mirror), [undefined, undefined, undefined]);
    });

    it("takes only the airframe's own stations when the importer marked them", () => {
        const pylons = pylonsOf({
            attachments: [
                { name: 'Station1', position: [-5.5, -0.28, -0.86], own: true },
                { name: 'Station1', position: [-6, 0, -2.8] },
                { name: 'Station10', position: [5.5, -0.28, -0.86], own: true },
            ],
        });
        assert.deepEqual(pylons.map(p => p.position[0]), [5.5, -5.5]);
        assert.deepEqual(pylons.map(p => p.mirror), ['p2', 'p1']);
    });

    it('has none without attachments', () => {
        assert.deepEqual(pylonsOf({}), []);
        assert.deepEqual(pylonsOf({ attachments: null }), []);
    });
});

describe('stores', () => {
    it('has unique ids that a mission loadout accepts', () => {
        assert.equal(new Set(STORES.map(s => s.id)).size, STORES.length);
        assert.equal(storeById('r60')?.name, 'R-60');
        const mission = (loadout: unknown) => ({
            version: 1, name: 'm', flights: [{
                name: 'F', aircraftId: 'su25', control: 'player', waypoints: [], loadout,
                start: { kind: 'air', lat: 1, lon: 1, altM: 1000, speedMps: 150, headingDeg: 0 },
            }],
        });
        assert.deepEqual(validateMission(mission(Object.fromEntries(STORES.map((s, i) => [`p${i + 1}`, s.id])))), []);
        assert.notDeepEqual(validateMission(mission({ p1: 3 })), []);
        assert.notDeepEqual(validateMission(mission(['r60'])), []);
        assert.notDeepEqual(validateMission(mission({ 'bad key!': 'r60' })), []);
    });
});
