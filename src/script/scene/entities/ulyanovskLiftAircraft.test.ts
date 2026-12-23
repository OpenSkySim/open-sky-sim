/** Aircraft on the Ulyanovsk's lifts (assets/ulyanovsk.glb), in the sim the game flies in. */
import './ulyanovskSession.test-setup';
import { describe } from 'node:test';
import { itCarriesAircraftOnLifts } from './carrierLiftAircraft.test-setup';

describe('Ulyanovsk lifts under aircraft (assets/ulyanovsk.glb)', () => {
    itCarriesAircraftOnLifts('assets/ulyanovsk.glb', [
        { lift: 'aft', inX: 6, outX: 28, door: [62.65, 78.2], platform: [58.6, 82.6] },
        { lift: 'fwd', inX: 6, outX: 28, door: [-27.6, -11.75], platform: [-32, -8.4] },
        { lift: 'port', inX: -10, outX: -32, door: [106.3, 120.15], platform: [103.2, 125] },
    ]);
});
