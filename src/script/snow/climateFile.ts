import { setClimate } from './climate';

/** Wait after a failed load, seconds: twice as long each time, up to the second. */
const RETRY_S = 2, RETRY_MOST_S = 60;

/** Loads the climate file, for the workers, once each. Tries again until it is there: all the snow waits for it. */
export async function loadClimate(load = fetchClimate, wait = pause): Promise<void> {
    for (let seconds = RETRY_S; ; seconds = Math.min(RETRY_MOST_S, seconds * 2)) {
        try {
            return await load();
        } catch (err) {
            console.warn(`climate file not loaded, no snow yet; trying again in ${seconds} s`, err);
            await wait(seconds);
        }
    }
}

const pause = (seconds: number) => new Promise<void>(done => { setTimeout(done, seconds * 1000); });

async function fetchClimate(): Promise<void> {
    const response = await fetch(new URL('../../../assets/climate/cru.bin', import.meta.url));
    if (!response.ok || !response.body) {
        throw new Error(`climate file: HTTP ${response.status}`);
    }
    const unzipped = response.body.pipeThrough(new DecompressionStream('gzip'));
    setClimate(new Uint8Array(await new Response(unzipped).arrayBuffer()));
}
