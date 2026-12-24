import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { setClimate } from './climate';

/** The game's own climate file, read from the repo: import this first in a test of the snow. */
setClimate(gunzipSync(readFileSync('assets/climate/cru.bin')));
