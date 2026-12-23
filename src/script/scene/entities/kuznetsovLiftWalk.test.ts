/** Walking on and off the Kuznetsov's lifts (assets/kuz.glb), with the walk controller the game uses. */
import { describe } from 'node:test';
import { itWalksOnAndOffLifts } from './carrierLiftWalk.test-setup';

describe('Kuznetsov lifts on foot (assets/kuz.glb)', () => {
    // Doorways: tools/build_kuz_hangar.py DOORS; platforms: RECESSES.
    itWalksOnAndOffLifts('assets/kuz.glb', [
        { lift: 'fwd', inX: 14, outX: 30, door: [-50.5, -35.5], platform: [-50.99, -35.09] },
        { lift: 'aft', inX: 14, outX: 30, door: [46.25, 61.25], platform: [45.8, 61.71] },
    ]);
});
