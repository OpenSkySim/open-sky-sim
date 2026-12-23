/** Aircraft on the Kuznetsov's lifts (assets/kuz.glb), in the sim the game flies in. */
import { describe } from 'node:test';
import { itCarriesAircraftOnLifts } from './carrierLiftAircraft.test-setup';

describe('Kuznetsov lifts under aircraft (assets/kuz.glb)', () => {
    itCarriesAircraftOnLifts('assets/kuz.glb', [
        { lift: 'fwd', inX: 8, outX: 32, door: [-50.5, -35.5], platform: [-50.99, -35.09] },
        { lift: 'aft', inX: 8, outX: 32, door: [46.25, 61.25], platform: [45.8, 61.71] },
    ]);
});
