import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    BAKE_ZOOM, bakeTiles, blockedReason, crossesAntimeridian, latToWorld, lonToWorld, TILE_PX, worldToLat,
    worldToLon, wrapLon, threadLine,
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
