import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RoadClass } from './ptr';
import { buildRoadExclusion } from './roadExclusion';

/** One stroke 2 m wide along x, 100 m long. */
const strip = (cls: number) => ({
    quantScale: 1, positions: Int16Array.from([0, 0, 0, 0, 0, 0, 100, 0, 0, 100, 0, 0]),
    directions: Int8Array.from([0, 0, 127, cls, 0, 0, -127, cls, 0, 0, 127, cls, 0, 0, -127, cls]),
    halfWidths: Uint16Array.from([10, 10, 10, 10]), indices: Uint16Array.from([0, 1, 3, 0, 3, 2]),
});

describe('road exclusion', () => {
    it('lets trees stand nearer a paved path than a road', () => {
        const road = buildRoadExclusion(strip(RoadClass.Residential))!, path = buildRoadExclusion(strip(RoadClass.Path))!;
        assert.deepEqual([road(50, 1.5), road(50, 4), road(50, 7)], [true, true, false]);
        assert.deepEqual([path(50, 1.2), path(50, 1.8)], [true, false]);
        assert.equal(buildRoadExclusion(strip(RoadClass.Path), 0.1)!(50, 1.2), false, 'a smaller margin asked for holds');
    });
});
