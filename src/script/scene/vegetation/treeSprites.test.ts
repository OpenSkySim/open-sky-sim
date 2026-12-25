import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { LEAF_STAGES } from '../../snow/winter';
import {
    ATLAS_COLS, SEASONAL_SPECIES, SPECIES_COUNT, TREE_KIND_COUNT, generateTreeKindSprite, SPECIES_SPECS, Species, TREE_VIEWS, TREE_VIEW_BAND_LIMITS_DEG, TREE_VIEW_COUNT, TreeView,
    atlasCell, atlasGrid, generateTreeSprite, seasonalKind,
} from './treeSprites';

const ALL_SPECIES = Array.from({ length: SPECIES_COUNT }, (_, s) => s as Species);

/** Every fill colour in an SVG sprite, as [r, g, b]. */
function fills(svg: string): number[][] {
    return [...svg.matchAll(/fill="rgb\((\d+),(\d+),(\d+)\)"/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3])]);
}

/** treeBillboardFP.ts's foliage test: saturation relative to brightness under 0.15. */
function isFoliage([r, g, b]: number[]): boolean {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return (mx - mn) / Math.max(mx, 1) < 0.15;
}

describe('tree sprites', () => {
    it('are the same on every generation', () => {
        for (const species of [Species.MAPLE, Species.PALM, Species.FIR]) {
            assert.equal(generateTreeSprite(species, TreeView.DEG_30), generateTreeSprite(species, TreeView.DEG_30));
        }
    });

    it('draw foliage in pure greys and bark clearly saturated, for the shader to tell apart', () => {
        for (const species of ALL_SPECIES) {
            for (const view of TREE_VIEWS) {
                const colours = fills(generateTreeSprite(species, view));
                assert.ok(colours.length > 20, `${SPECIES_SPECS[species].name} ${view}: ${colours.length} shapes`);
                for (const c of colours) {
                    const grey = c[0] === c[1] && c[1] === c[2];
                    // Bark keeps a margin over the test's 0.15: antialiasing only lowers it.
                    const mx = Math.max(...c), mn = Math.min(...c);
                    assert.ok(grey || (mx - mn) / Math.max(mx, 1) >= 0.2, `${SPECIES_SPECS[species].name}: bark rgb(${c}) too grey`);
                }
            }
        }
    });

    it('show bark at eye level and foliage in every view', () => {
        for (const species of ALL_SPECIES) {
            assert.ok(fills(generateTreeSprite(species, TreeView.DEG_0)).some(c => !isFoliage(c)), SPECIES_SPECS[species].name);
            for (const view of TREE_VIEWS) {
                assert.ok(fills(generateTreeSprite(species, view)).some(isFoliage), `${SPECIES_SPECS[species].name} ${view}`);
            }
        }
    });

    it("average each species' leaf tone over the foliage left visible", async () => {
        for (const species of [Species.MAPLE, Species.FIR, Species.PALM, Species.ACACIA]) {
            for (const view of [TreeView.DEG_0, TreeView.DEG_75]) {
                const raw = await sharp(Buffer.from(generateTreeSprite(species, view))).resize(128, 128, { fit: 'fill' })
                    .ensureAlpha().raw().toBuffer();
                let sum = 0, n = 0;
                for (let i = 0; i < raw.length; i += 4) {
                    if (raw[i + 3] >= 128 && isFoliage([raw[i], raw[i + 1], raw[i + 2]])) {
                        sum += raw[i] / 255;
                        n++;
                    }
                }
                const mean = sum / n;
                const tone = SPECIES_SPECS[species].leafTone;
                assert.ok(Math.abs(mean - tone) < 0.08, `${SPECIES_SPECS[species].name} ${view}: mean ${mean.toFixed(2)}, tone ${tone.toFixed(2)}`);
            }
        }
    });
});

describe('seasonal leaf stages', () => {
    it('give every deciduous species LEAF_STAGES kinds, after the species', () => {
        assert.equal(TREE_KIND_COUNT, SPECIES_COUNT + SEASONAL_SPECIES.length * LEAF_STAGES);
        assert.equal(LEAF_STAGES, 10);
    });

    it('are bark alone, in one colour, at stage 0 (bare) of every deciduous species', () => {
        for (const species of SEASONAL_SPECIES) {
            for (const view of TREE_VIEWS) {
                const colours = fills(generateTreeKindSprite(seasonalKind(species, 0), view));
                assert.ok(colours.length > 60, `${species} ${view}: ${colours.length} shapes`);
                assert.equal(new Set(colours.map(String)).size, 1, `${species} ${view}`);
                assert.ok(!colours.some(isFoliage), `${species} ${view}`);
            }
        }
    });

    it('have foliage at every leaf stage, sparser in the bud and the fall', () => {
        const species = SEASONAL_SPECIES[0];
        const foliage = (stage: number) => fills(generateTreeKindSprite(seasonalKind(species, stage), TreeView.DEG_0)).filter(isFoliage).length;
        for (let stage = 1; stage < LEAF_STAGES; stage++) {
            assert.ok(foliage(stage) > 0, `stage ${stage}`);
        }
        assert.ok(foliage(1) < foliage(4), 'bud sparser than full leaf');
        assert.ok(foliage(9) < foliage(4), 'fall sparser than full leaf');
    });

    it('leave the full-leaf base kinds as they were', () => {
        assert.equal(generateTreeKindSprite(Species.MAPLE, TreeView.DEG_0), generateTreeSprite(Species.MAPLE, TreeView.DEG_0));
    });
});

describe('sprite atlas layout', () => {
    it('gives every kind and view its own cell, inside a power-of-two grid', () => {
        for (const kinds of [6, SPECIES_COUNT, TREE_KIND_COUNT]) {
            const [cols, rows] = atlasGrid(kinds);
            assert.equal(cols, ATLAS_COLS);
            assert.equal(rows & (rows - 1), 0, `${rows} rows`);
            const seen = new Set<string>();
            for (let kind = 0; kind < kinds; kind++) {
                for (const view of TREE_VIEWS) {
                    const [col, row] = atlasCell(kind, view);
                    assert.ok(col >= 0 && col < cols && row >= 0 && row < rows);
                    seen.add(`${col},${row}`);
                }
            }
            assert.equal(seen.size, kinds * TREE_VIEW_COUNT);
        }
    });

    it('has one band limit between each pair of views, rising', () => {
        assert.equal(TREE_VIEW_BAND_LIMITS_DEG.length, TREE_VIEW_COUNT - 1);
        TREE_VIEW_BAND_LIMITS_DEG.forEach((d, i) => assert.ok(d > (TREE_VIEW_BAND_LIMITS_DEG[i - 1] ?? 0) && d < 90));
    });
});
