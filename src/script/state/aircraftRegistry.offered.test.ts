import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AircraftRegistry, DEFAULT_AIRCRAFT_ID, OFFERED_AIRCRAFT, isOffered, liveryAircraftId } from './aircraftRegistry';
import { BUILTIN_PACKS } from './builtinPacks';

describe('the aircraft the menus offer', () => {
    it('are all shipped, the default among them', () => {
        const shipped = new Set(BUILTIN_PACKS.map(p => p.id));
        for (const id of OFFERED_AIRCRAFT) assert.ok(shipped.has(id) || id === 'f22', id);
        assert.ok(isOffered(DEFAULT_AIRCRAFT_ID));
    });

    it('include their liveries and packs the player brings, not the other shipped ones', () => {
        assert.ok(isOffered(liveryAircraftId('mig35', 'swifts')));
        assert.ok(isOffered('my_imported_jet'));
        for (const id of ['f22m1', 'su33d', 'su33d_v2', 'su25utg', 'su25t', 'lp_su33', 'fl_su27', liveryAircraftId('su25utg', 'any')]) {
            assert.ok(!isOffered(id), id);
        }
    });

    it('leave the others loadable by id', () => {
        const registry = new AircraftRegistry();
        assert.ok(registry.get('f14'));
        assert.deepEqual(registry.offered().map(d => d.id), ['f22']);
    });
});
