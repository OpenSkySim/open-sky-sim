import assert from 'node:assert';
import { describe, it } from 'node:test';
import { KUZ_HANGAR_FLOOR_Y, kuzIndoors, kuzLampShare } from './carrierParkedAircraft';

/** On the hangar floor at the forward lift's door, along the ship (the recess runs z -51.0..-35.1). */
const FWD_LIFT_Z = -43;
const FLOOR = KUZ_HANGAR_FLOOR_Y;

describe('kuzLampShare: the lamps against the sun', () => {
    it('is all lamps in the hangar and in the island, all sun on deck', () => {
        assert.strictEqual(kuzLampShare(5, FLOOR, 0), 1);
        assert.strictEqual(kuzLampShare(30, 14, 0), 1, 'the island vestibule');
        assert.strictEqual(kuzLampShare(0, 14, 0), 0, 'the flight deck');
    });

    it('fades from the lamps to daylight across a lift door, smoothly', () => {
        assert.strictEqual(kuzLampShare(18, FLOOR, FWD_LIFT_Z), 1, 'inside the door');
        assert.strictEqual(kuzLampShare(24, FLOOR, FWD_LIFT_Z), 0, 'past the hull line');
        assert.strictEqual(kuzLampShare(34.8, FLOOR, FWD_LIFT_Z), 0, 'on the lowered lift');
        assert.ok(kuzIndoors(34.8, FLOOR, FWD_LIFT_Z), 'still below deck, which kuzIndoors counts as inside');
        let last = 1;
        for (let x = 18.3; x <= 23.8; x += 0.25) {
            const share = kuzLampShare(x, FLOOR, FWD_LIFT_Z);
            assert.ok(share <= last + 1e-9, `falls outward at x ${x}`);
            assert.ok(last - share < 0.1, `no step at x ${x}: ${last} to ${share}`);
            last = share;
        }
        const mid = kuzLampShare(21.05, FLOOR, FWD_LIFT_Z);
        assert.ok(mid > 0.4 && mid < 0.6, `both lights halfway through: ${mid}`);
    });

    it('stays all lamps beside the hangar outside the lift recesses', () => {
        // The stair niche between the starboard wall and the hull, forward of the island.
        assert.strictEqual(kuzLampShare(21, FLOOR, -20), 1);
    });
});
