import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPatches } from './buildingBuild';
import { BuildingTone } from './buildingTones';
import { PBH_FLAG_ROOF_RGB, PbhTile, RoofForm } from './pbh';
import { ROOF_TILES_MARK, isTiledRoof } from './roofTiles';

/** One house, 12 by 8 m, its walls 5 m and its ridge 3 m above them. */
function house(roofTone: number, form = RoofForm.Gabled, flags = 0) {
    const tile: PbhTile = {
        id: { z: 12, x: 0, y: 0 },
        frame: { a: [1, 0, 0], b: [0, 0, -1], up: [0, 1, 0] },
        buildings: [{
            firstRing: 0, ringCount: 1, firstVert: 0, baseM: 10, eaveM: 15, ridgeM: 18, form,
            ridgeAngle: 0, roofTone, wallTone: BuildingTone.WallPlaster, flags, roofRgb: 0,
        }],
        ringSizes: new Uint8Array([4]),
        verts: new Float32Array([100, 50, 112, 50, 112, 58, 100, 58]),
    };
    return buildPatches(tile)[0];
}

describe('roof tiles', () => {
    it('measures a gable roof along its eaves and up its slope, the same across its triangles', () => {
        const p = house(BuildingTone.RoofTileRed);
        const slope = Math.hypot(4, 3);
        const at = new Map<string, string>();
        let seen = 0;
        for (let v = 0; v < p.tris * 3; v++) {
            const roof = p.nrm[v * 3 + 1] > 20;
            assert.equal(p.facade[v * 4 + 2] === ROOF_TILES_MARK, roof);
            if (!roof) {
                continue;
            }
            seen++;
            const up = p.facade[v * 4 + 1] / 100;
            assert.ok(Math.abs(up - (p.pos[v * 3 + 1] - 15) / 3 * slope) < 0.02, `${up} m up`);
            const corner = `${p.nrm[v * 3 + 2]} ${p.pos.slice(v * 3, v * 3 + 3).join()}`;
            const here = `${p.facade[v * 4]} ${p.facade[v * 4 + 1]}`;
            assert.equal(at.get(corner) ?? here, here);
            at.set(corner, here);
            assert.ok(Math.abs(p.facade[v * 4]) <= 1200);
        }
        assert.equal(seen, 12);
    });

    it('takes a measured colour for no material: a pale house is tiled, a pale hall is not', () => {
        const p = house(BuildingTone.RoofMetal, RoofForm.Gabled, PBH_FLAG_ROOF_RGB);
        assert.ok(p.facade.some((f, i) => i % 4 === 2 && f === ROOF_TILES_MARK));
        assert.equal(isTiledRoof(BuildingTone.RoofGrey, true, 2000), false);
    });

    it('leaves metal and flat roofs plain', () => {
        for (const p of [house(BuildingTone.RoofMetal), house(BuildingTone.RoofTileRed, RoofForm.Flat)]) {
            for (let v = 0; v < p.tris * 3; v++) {
                assert.notEqual(p.facade[v * 4 + 2], ROOF_TILES_MARK);
            }
        }
    });
});
