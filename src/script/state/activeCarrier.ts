/**
 * Which carrier this page load sails: the Admiral Kuznetsov (assets/kuz.glb)
 * or the Ulyanovsk (project 1143.7, assets/ulyanovsk.glb, built by
 * tools/build_ulyanovsk.py).
 *
 * The choice is read once, when this module loads, and holds for the whole
 * session: the deck layout, the hull's extent, the lifts and every constant
 * derived from them are computed at import time. Changing it in the settings
 * reloads the page.
 *
 * Both hulls share one carrier-local frame: y up, +x starboard, bow toward -z,
 * the flight deck at y ≈ 13.5 and the waterline at y 0.
 *
 * The main thread reads the choice from the saved settings. A worker has no
 * localStorage: it is started with the name `carrier=<id>` (see
 * {@link carrierWorkerName}) and reads that.
 */

export type CarrierId = 'kuznetsov' | 'ulyanovsk';

export const CARRIER_IDS: readonly CarrierId[] = ['kuznetsov', 'ulyanovsk'];

export const CARRIER_LABELS: Readonly<Record<CarrierId, string>> = {
    kuznetsov: 'Admiral Kuznetsov',
    ulyanovsk: 'Ulyanovsk (1143.7)',
};

const SETTINGS_KEY = 'retroflightsim.settings';

export function isCarrierId(value: unknown): value is CarrierId {
    return value === 'kuznetsov' || value === 'ulyanovsk';
}

function readActiveCarrier(): CarrierId {
    try {
        const name = (globalThis as { name?: unknown }).name;
        if (typeof name === 'string') {
            const m = /(?:^|;)carrier=([a-z]+)/.exec(name);
            if (m && isCarrierId(m[1])) return m[1];
        }
        const storage = (globalThis as { localStorage?: Storage }).localStorage;
        const raw = storage?.getItem(SETTINGS_KEY);
        if (raw) {
            const carrier = (JSON.parse(raw) as { carrier?: unknown }).carrier;
            if (isCarrierId(carrier)) return carrier;
        }
    } catch {
        // No storage (tests, a worker started without a name): the default ship.
    }
    return 'kuznetsov';
}

/** The carrier of this session. */
export const ACTIVE_CARRIER: CarrierId = readActiveCarrier();

/** True when the session sails the Ulyanovsk. */
export const IS_ULYANOVSK = ACTIVE_CARRIER === 'ulyanovsk';

/** The worker name that carries the active carrier into a worker. */
export function carrierWorkerName(): string {
    return `carrier=${ACTIVE_CARRIER}`;
}

/** The active carrier's hull model. */
export const CARRIER_MODEL_URL = IS_ULYANOVSK ? 'assets/ulyanovsk.glb' : 'assets/kuz.glb';

/** Picks the active carrier's value. */
export function perCarrier<T>(values: Readonly<Record<CarrierId, T>>): T {
    return values[ACTIVE_CARRIER];
}

/**
 * Does the active carrier have the Kuznetsov's hangar run (the Su-33 taxied
 * off its slot, turned and lifted to the deck) and her deck crew? On the
 * Ulyanovsk the ready room start walks you up to your aircraft on deck.
 */
export const CARRIER_HAS_HANGAR_RUN = !IS_ULYANOVSK;
