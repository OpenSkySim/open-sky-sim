import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    BAKE_ZOOM, bakeTiles, blockedReason, crossesAntimeridian, latToWorld, lonToWorld, TILE_PX, worldToLat,
    worldToLon, wrapLon, threadLine, waitingShare, rate, leafBox, fitZoom, gameMapUrl,
} from './importMath';

describe('Web Mercator', () => {
    it('puts the antimeridian and the equator at the edges and centre of zoom 0', () => {
        assert.equal(lonToWorld(-180, 0), 0);
        assert.equal(lonToWorld(180, 0), TILE_PX);
        assert.ok(Math.abs(latToWorld(0, 0) - TILE_PX / 2) < 1e-9);
    });

    it('round-trips a point through world pixels', () => {
        const z = 9;
        const lon = 13.405;
        const lat = 52.52;
        assert.ok(Math.abs(worldToLon(lonToWorld(lon, z), z) - lon) < 1e-9);
        assert.ok(Math.abs(worldToLat(latToWorld(lat, z), z) - lat) < 1e-9);
    });
});

describe('bakeTiles', () => {
    const span = 180 / (1 << BAKE_ZOOM);

    it('counts a box inside one tile as one tile', () => {
        assert.equal(bakeTiles({ west: 0.001, south: 0.001, east: 0.002, north: 0.002 }), 1);
    });

    it('counts a box crossing one tile boundary east-west as two tiles', () => {
        assert.equal(bakeTiles({ west: 0.001, south: 0.001, east: span + 0.001, north: 0.002 }), 2);
    });
});

describe('blockedReason', () => {
    const box = { west: 10, south: 45, east: 11, north: 46 };

    it('blocks while a job runs, before anything else', () => {
        assert.equal(blockedReason(true, undefined, ''), 'import running');
    });

    it('asks for a box, then a name', () => {
        assert.match(blockedReason(false, undefined, 'alps') ?? '', /shift-drag/);
        assert.match(blockedReason(false, box, '   ') ?? '', /name/);
    });

    it('is ready with a box and a name, however large', () => {
        assert.equal(blockedReason(false, box, 'alps'), undefined);
        assert.equal(blockedReason(false, { west: -10, south: 35, east: 30, north: 60 }, 'europe'), undefined);
    });

    it('refuses a box that straddles the antimeridian', () => {
        const chatham = { west: 179, south: -45, east: 181, north: -43 };
        assert.ok(crossesAntimeridian(chatham));
        assert.match(blockedReason(false, chatham, 'chatham') ?? '', /antimeridian/);
    });
});

describe('wrapLon', () => {
    it('brings a longitude panned past New Zealand back onto the sheet', () => {
        assert.equal(wrapLon(182.0215), 182.0215 - 360);
        assert.equal(wrapLon(-183), 177);
        assert.equal(wrapLon(180), -180);
        assert.equal(wrapLon(-180), -180);
        assert.equal(wrapLon(10), 10);
    });
});

it('a thread reads like a row of the satellite status block', () => {
    assert.equal(threadLine({ what: '', key: '', phase: 'idle', ms: 0 }), 'idle');
    assert.equal(threadLine({ what: 'bridges', key: '9/467/176', phase: 'computing', ms: 83_400 }), 'bridges   9/467/176      computing 1m 23s');
    assert.equal(threadLine({ what: 'mesh', key: '12/1/2', phase: 'fetching', ms: 4_000 }), 'mesh      12/1/2         fetching  4s');
    assert.equal(threadLine({ what: 'chunk', key: '6/33/30', phase: 'computing', ms: 3_725_000 }), 'chunk     6/33/30        computing 1h 02m');
});

it('the I/O wait is the share of the busy threads not keeping a core busy', () => {
    const t = (phase: 'idle' | 'computing') => ({ what: 'roof shapes', key: '12/1/2', phase, ms: 0 });
    // 6 busy threads on 22 cores at 5 %: 1.1 cores in use, the threads wait 82 % of the time.
    assert.ok(Math.abs(waitingShare({ cpu: 0.05, cores: 22, slots: [...Array(6)].map(() => t('computing')) })! - (1 - 1.1 / 6)) < 1e-9);
    assert.equal(waitingShare({ cpu: 1, cores: 8, slots: [t('computing'), t('computing')] }), 0, 'all computing, or more');
    assert.equal(waitingShare({ cpu: 0.5, cores: 8, slots: [t('idle')] }), undefined, 'no busy thread');
    assert.equal(waitingShare({ cpu: 0.5, cores: 8 }), undefined);
});

it('a network rate reads in kB/s or MB/s', () => {
    assert.equal(rate(0), '0 kB/s');
    assert.equal(rate(45_600), '46 kB/s');
    assert.equal(rate(12_340_000), '12.3 MB/s');
});

describe('the import progress views', () => {
    it('a leaf is a plate carree square of 180 / 2^z degrees', () => {
        const b = leafBox(4400, 852, 12);
        const span = 180 / 4096;
        assert.ok(Math.abs(b.west - (4400 * span - 180)) < 1e-9 && Math.abs(b.east - b.west - span) < 1e-12);
        assert.ok(Math.abs(b.north - (90 - 852 * span)) < 1e-9 && Math.abs(b.north - b.south - span) < 1e-12);
    });
    it('fits a box into the view at the deepest zoom that holds it', () => {
        const berlin = { west: 12.2168, south: 51.1963, east: 14.7217, north: 52.6905 };
        const z = fitZoom(berlin, 800, 600);
        const w = (zz: number) => lonToWorld(berlin.east, zz) - lonToWorld(berlin.west, zz);
        assert.ok(w(z) <= 720 && w(z + 1) > 720 || latToWorld(berlin.south, z + 1) - latToWorld(berlin.north, z + 1) > 540);
        assert.equal(fitZoom({ west: -170, south: -80, east: 170, north: 80 }, 100, 100), 2, 'never out past MIN_ZOOM');
    });
    it('opens the game map on the box, its width filling the frame', () => {
        const url = gameMapUrl('http://localhost:8020', { west: 13, south: 52, east: 14, north: 53 }, 1000);
        assert.ok(url.startsWith('http://localhost:8020/index.html?map=1&mpp='));
        assert.ok(url.includes('&split=0&@52.500000,13.500000,10000a,0h,0t'));
        const mpp = Number(/mpp=([\d.e+]+)/.exec(url)![1]);
        assert.ok(Math.abs(mpp - 111_320 * Math.cos(52.5 * Math.PI / 180) / 1000) < 0.5);
    });
});
