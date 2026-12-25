/**
 * Procedural SVG billboard tree sprites.
 *
 * Each species is a small 3D model (see treeModel.ts: trunk, branch
 * skeleton, leaf clusters, palm fronds), projected orthographically at five
 * fixed elevation angles - how far down the camera is looking at it, not its
 * horizontal orbit angle: 0 degrees is eye level, 90 is straight down, with
 * 30, 60 and 75 between. This matches how a tree is actually seen in this
 * game: overwhelmingly from an aircraft changing altitude and dive angle over
 * it, not orbiting it at a fixed height (see `treeBillboardVP.ts`, which
 * picks the view from the camera's elevation above the tree). Projecting one
 * model keeps the views consistent: the branches seen through the crown at
 * eye level are the same ones fanning out under it from above.
 *
 * The model is painted back to front. Foliage is drawn in greys - its
 * shading: a sky light from above and slightly to the viewer's upper left,
 * darkened inside the crown where the leaves shade one another - and the
 * runtime tints it with the terrain's own forest palette colour times that
 * grey (see treeBillboardFP.ts), so trees read as the same green the ground
 * paints, time of day included. Bark keeps a real, saturated colour; the
 * fragment shader tells it from foliage by its saturation relative to its
 * brightness, so shaded (darker) bark stays bark.
 *
 * A sprite's foliage is normalised to a fixed mean grey per species
 * (`leafTone`), measured over the foliage actually visible in that view, and
 * the shader scales foliage back up by TREE_LEAF_GAIN: so a forest seen from
 * afar averages the palette's forest colour (a conifer a little darker),
 * whatever the shading in its sprite.
 *
 * Species are grouped into biomes - temperate and tropical forest, and the
 * shrubs, bushes, savanna acacia and mangrove the scatter places by terrain
 * class (see treeScatter.ts). They are look-alikes, not botanical models.
 *
 * Every species' five views go into one shared atlas (see treeAtlas.ts) laid
 * out by `atlasCell`, which the runtime mirrors in treeBillboardVP.ts.
 */

import { LEAF_STAGES } from '../../snow/winter';
import {
    BroadleafParams, Leaf, TreeModel, V3, add, broadleaf, clamp, dot, fir, leafless, lerp, normalize, palm, rng, scale, scotsPine, sub, umbrella,
} from './treeModel';

export enum TreeView {
    DEG_0 = 0,
    DEG_30 = 1,
    DEG_60 = 2,
    DEG_75 = 3,
    DEG_90 = 4,
}

export const TREE_VIEW_ANGLES_DEG: Readonly<Record<TreeView, number>> = {
    [TreeView.DEG_0]: 0,
    [TreeView.DEG_30]: 30,
    [TreeView.DEG_60]: 60,
    [TreeView.DEG_75]: 75,
    [TreeView.DEG_90]: 90,
};

export const TREE_VIEWS: readonly TreeView[] = [TreeView.DEG_0, TreeView.DEG_30, TreeView.DEG_60, TreeView.DEG_75, TreeView.DEG_90];
export const TREE_VIEW_COUNT = TREE_VIEWS.length;
/**
 * The camera elevations, degrees, at which treeBillboardVP.ts steps from one
 * view to the next. The eye-level view is held up to 25 degrees, longer than
 * halfway to 30: a low pass over a forest is when its trunks matter.
 */
export const TREE_VIEW_BAND_LIMITS_DEG: readonly number[] = [25, 47, 68, 83];

export enum Species {
    MAPLE = 0,
    PINE = 1,
    LINDEN = 2,
    FIR = 3,
    SHRUB = 4,
    /** A small multi-stemmed woody clump, between a shrub and a full tree - see stones.ts's greenSplit. */
    BUSH = 5,
    /** A rainforest emergent: a tall pale buttressed trunk under a wide crown of big rounded clumps. */
    RAINFOREST = 6,
    /** A tropical canopy broadleaf: a dense, broad, dark crown. */
    TROPICAL = 7,
    PALM = 8,
    /** A savanna acacia: a low fork and a flat, thin umbrella crown. */
    ACACIA = 9,
    /** Mangrove: a low dense crown on arching stilt roots. */
    MANGROVE = 10,
}

export const SPECIES_COUNT = 11;
/**
 * The species that drop their leaves. Each has LEAF_STAGES sprites in the
 * atlas, after all the species: the stage of SEASONAL_SPECIES[i] is
 * SPECIES_COUNT + i * LEAF_STAGES + stage (see seasonalKind). Stage 0 is bare,
 * 1-4 the spring leafing out, 5-9 the autumn turning and falling; the vertex
 * program picks the stage by the season and climate where the tree stands.
 */
export const SEASONAL_SPECIES: readonly Species[] = [Species.MAPLE, Species.LINDEN, Species.SHRUB, Species.BUSH];
/** Kinds of sprite in the tree atlas. */
export const TREE_KIND_COUNT = SPECIES_COUNT + SEASONAL_SPECIES.length * LEAF_STAGES;

/** The atlas kind of a seasonal species' leaf stage. */
export function seasonalKind(species: number, stage: number): number {
    return SPECIES_COUNT + SEASONAL_SPECIES.indexOf(species as Species) * LEAF_STAGES + stage;
}

/**
 * Leaf colour of each stage, as an absolute colour in the shader's leaf units.
 * The shader scales it by the leaf's brightness relative to SEASON_REF_LUMA,
 * so the colour is not a multiplier on the palette green: that green has no
 * red to tint, and red and blue clamp to zero. Stage 0 is bare and unused.
 * Spring: fresh intense green, then dark green. Fall: green-brown, brown, a
 * lighter yellow-brown at the end.
 */
export const SEASON_LEAF_RGB: readonly (readonly [number, number, number])[] = [
    [0.117, 0.389, 0.197],
    [0.35, 1.0, 0.1],
    [0.22, 0.85, 0.08],
    [0.14, 0.62, 0.1],
    [0.12, 0.34, 0.08],
    [0.36, 0.33, 0.08],
    [0.5, 0.3, 0.08],
    [0.55, 0.27, 0.08],
    [0.5, 0.2, 0.07],
    [0.75, 0.55, 0.14],
];
/** Luma of the palette forest green the leaves are lit from (Rec. 601 weights). */
export const SEASON_REF_LUMA = 0.285;
/**
 * Share of the full crown's leaf clusters each stage keeps: the spring fills
 * in, and the autumn thins from October to the end of November.
 */
const SEASON_LEAF_KEEP: readonly number[] = [0, 0.6, 0.8, 1, 1, 1, 0.8, 0.6, 0.4, 0.2];
/** Size of each stage's leaf clusters, share of full size: small new leaves in spring that grow to summer. */
const SEASON_LEAF_SIZE: readonly number[] = [1, 0.3, 0.55, 0.8, 1, 1, 0.8, 0.6, 0.45, 0.3];
/** Temperate forest, picked from uniformly. */
export const TEMPERATE_FOREST: readonly Species[] = [Species.MAPLE, Species.PINE, Species.LINDEN, Species.FIR];
/** Tropical forest, picked from uniformly: the canopy broadleaf is listed twice, the commonest. */
export const TROPICAL_FOREST: readonly Species[] = [Species.RAINFOREST, Species.TROPICAL, Species.TROPICAL, Species.PALM];

/** The fragment shader multiplies foliage by this: a sprite's foliage averages LEAF_TONE (0.8), so a forest averages its palette colour. */
export const TREE_LEAF_GAIN = 1.25;
const LEAF_TONE = 1 / TREE_LEAF_GAIN;

interface SpeciesSpec {
    name: string;
    model: () => TreeModel;
    /** Mean grey of the sprite's visible foliage: LEAF_TONE averages the palette's forest colour, less is darker. */
    leafTone: number;
}

function broad(p: BroadleafParams): () => TreeModel {
    return () => broadleaf(p);
}

export const SPECIES_SPECS: Readonly<Record<Species, SpeciesSpec>> = {
    [Species.MAPLE]: {
        name: 'maple', leafTone: LEAF_TONE,
        model: broad({ seed: 101, bark: '#6b5a45', trunkR: 0.3, crownBase: 3.6, crownY: 8.2, rh: 4.3, rv: 4.4, limbs: 7, limbAngle: [60, 30], leafR: [0.6, 0.95], leafCount: 150, holes: 3 }),
    },
    [Species.PINE]: { name: 'pine', leafTone: LEAF_TONE * 0.9, model: () => scotsPine(11) },
    [Species.LINDEN]: {
        name: 'linden', leafTone: LEAF_TONE,
        model: broad({ seed: 113, bark: '#5c5040', trunkR: 0.36, crownBase: 3.0, crownY: 8.4, rh: 4.6, rv: 5.0, limbs: 8, limbAngle: [55, 25], leafR: [0.6, 0.9], leafCount: 190, holes: 2 }),
    },
    [Species.FIR]: { name: 'fir', leafTone: LEAF_TONE * 0.82, model: () => fir(115) },
    // The shrub and bush are modelled at full frame size; the scatter scales
    // their instances down (SHRUB_SCALE, BUSH_SCALE in treeBillboards.ts).
    [Species.SHRUB]: {
        name: 'shrub', leafTone: LEAF_TONE,
        model: broad({ seed: 117, bark: '#5c4a36', trunkR: 0.25, crownBase: 0.3, crownY: 3.2, rh: 4.6, rv: 3.3, limbs: 9, limbAngle: [70, 40], leafR: [0.65, 1.0], leafCount: 140, holes: 3, stems: 6 }),
    },
    [Species.BUSH]: {
        name: 'bush', leafTone: LEAF_TONE,
        model: broad({ seed: 119, bark: '#5c4a36', trunkR: 0.34, crownBase: 2.5, crownY: 6.4, rh: 4.4, rv: 3.9, limbs: 10, limbAngle: [55, 30], leafR: [0.6, 0.95], leafCount: 130, holes: 3, stems: 4 }),
    },
    [Species.RAINFOREST]: {
        name: 'rainforest', leafTone: LEAF_TONE * 0.92,
        model: () => umbrella({
            seed: 131, bark: '#8f7d63', trunkR: 0.34, forkY: 7.8, crownY: 9.8, crownR: 3.0, limbs: 8,
            clump: [1.5, 1.7], clumpLeaves: 16, leafR: [0.6, 0.9], leafFlat: 1, buttresses: 5,
        }),
    },
    [Species.TROPICAL]: {
        name: 'tropical', leafTone: LEAF_TONE * 0.9,
        model: broad({ seed: 137, bark: '#7d6a52', trunkR: 0.32, crownBase: 3.4, crownY: 8.8, rh: 4.7, rv: 3.9, limbs: 8, limbAngle: [68, 38], leafR: [0.6, 0.9], leafCount: 200, holes: 2 }),
    },
    [Species.PALM]: { name: 'palm', leafTone: LEAF_TONE, model: () => palm(139) },
    [Species.ACACIA]: {
        name: 'acacia', leafTone: LEAF_TONE * 0.95,
        model: () => umbrella({
            seed: 149, bark: '#6b5440', trunkR: 0.26, forkY: 2.8, crownY: 6.6, crownR: 3.9, limbs: 7,
            clump: [1.6, 0.6], clumpLeaves: 12, leafR: [0.55, 0.8], leafFlat: 0.55,
        }),
    },
    [Species.MANGROVE]: {
        name: 'mangrove', leafTone: LEAF_TONE * 0.88,
        model: broad({ seed: 151, bark: '#5e4a38', trunkR: 0.3, crownBase: 3.2, crownY: 6.4, rh: 4.6, rv: 3.2, limbs: 8, limbAngle: [68, 40], leafR: [0.6, 0.9], leafCount: 150, holes: 2, stiltRoots: 8 }),
    },
};

// --- atlas layout ---------------------------------------------------------------

/** Atlas cells a row: every view of every kind, row-major, kind by kind - see atlasCell. */
export const ATLAS_COLS = 8;
/** Atlas cell size, pixels. */
export const ATLAS_CELL_PX = 128;

/** (cols, rows) of the atlas for `kinds` kinds of five views: rows rounded up to a power of two, for mipmaps. */
export function atlasGrid(kinds: number): [number, number] {
    const rows = Math.ceil((kinds * TREE_VIEW_COUNT) / ATLAS_COLS);
    return [ATLAS_COLS, 1 << Math.ceil(Math.log2(Math.max(rows, 1)))];
}

/** (col, row) of a kind's view in the atlas - treeBillboardVP.ts computes the same. */
export function atlasCell(kind: number, view: TreeView): [number, number] {
    const index = kind * TREE_VIEW_COUNT + view;
    return [index % ATLAS_COLS, Math.floor(index / ATLAS_COLS)];
}

// --- projection and painting ---------------------------------------------------

/** The sprite frame, in SVG units: the 10 m x 14 m runtime quad. */
const FRAME = { w: 100, h: 150 };
const QUAD_W_M = 10, QUAD_H_M = 14;
const SX = FRAME.w / QUAD_W_M, SY = FRAME.h / QUAD_H_M;
/** Sky light: mostly from above, a little from the viewer's upper left. */
const LIGHT = normalize([-0.35, 1.0, -0.35]);
/** Thinner than this (SVG units) a bark segment is drawn this thick: about a pixel of the 128 px atlas cell. */
const MIN_BARK_W = 0.75;
/** The same for a bare tree, whose crown is all twigs: at a full pixel each they closed it into a blob. */
const MIN_TWIG_W = 0.2;
/** A bare tree is one colour from trunk to twig: its bark, this much darker, as wet winter wood is. */
const BARE_SHADE = 0.75;

interface Poly {
    pts: number[];
    /** Foliage grey (0..1), or undefined for bark. */
    grey?: number;
    /** Bark colour, as [r, g, b]. */
    rgb?: V3;
}
interface Item { depth: number; polys: Poly[] }

function hexRgb(hex: string): V3 {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Renders `model` seen from `elevationDeg` above the horizon as an SVG
 * document, its foliage normalised to a mean grey of `leafTone`. `seed`
 * fixes the leaf clusters' ragged outlines.
 */
export function renderTreeModel(model: TreeModel, elevationDeg: number, leafTone: number, seed: number): string {
    const e = elevationDeg * Math.PI / 180;
    // Screen up, and the direction toward the camera (in front, -Z, and above).
    const up: V3 = [0, Math.cos(e), Math.sin(e)];
    const toCam: V3 = [0, Math.sin(e), -Math.cos(e)];
    const su = (p: V3) => dot(p, up);
    const depthOf = (p: V3) => dot(p, toCam);

    // Fit: the lowest projected point on the frame's bottom edge, the whole
    // tree inside the frame (shrunk if it would not be).
    let minU = 0, maxU = 0, maxX = 0;
    const extend = (p: V3, r: number) => {
        minU = Math.min(minU, su(p) - r);
        maxU = Math.max(maxU, su(p) + r);
        maxX = Math.max(maxX, Math.abs(p[0]) + r);
    };
    model.segs.forEach(s => { extend(s.a, s.ra); extend(s.b, s.rb); });
    model.leaves.forEach(l => extend(l.p, l.r));
    model.fronds.forEach(f => f.spine.forEach((p, i) => extend(p, f.halfWidths[i])));
    const k = Math.min(1, (QUAD_H_M - 0.1) / (maxU - minU), (QUAD_W_M / 2 - 0.05) / Math.max(maxX, 1e-3));
    const X = (p: V3) => FRAME.w / 2 + p[0] * SX * k;
    const Y = (p: V3) => FRAME.h - (su(p) - minU) * SY * k;

    const [crh, crv] = model.crownRadii;
    const C = model.crownCentre;
    const inCrown = (p: V3) => Math.hypot((p[0] - C[0]) / crh, (p[1] - C[1]) / crv, (p[2] - C[2]) / crh);
    const items: Item[] = [];

    const bark = hexRgb(model.bark);
    // A bare crown shades nothing, and its twigs are drawn finer.
    const bare = model.leaves.length === 0 && model.fronds.length === 0;
    const minW = bare ? MIN_TWIG_W : MIN_BARK_W;
    for (const s of model.segs) {
        const ax = X(s.a), ay = Y(s.a), bx = X(s.b), by = Y(s.b);
        const L = Math.hypot(bx - ax, by - ay);
        // A segment seen end-on is just its cross-section: a short square stub.
        const nx = L > 0.05 ? -(by - ay) / L : 1, ny = L > 0.05 ? (bx - ax) / L : 0;
        const wa = Math.max(s.ra * SX * k, minW), wb = Math.max(s.rb * SX * k, minW);
        // A bare tree's flat colour shows the hairline between two segments: they overlap a little.
        const over = bare ? 0.3 : 0;
        const tx = L > 0.05 ? ny * over : wa, ty = L > 0.05 ? -nx * over : 0;
        // Shaded where it runs inside the crown, under the leaves; the runtime
        // lights it further with the sun and sky (treeBillboardVP.ts's vTrunk).
        const shade = bare ? BARE_SHADE : inCrown(s.a) < 1 ? 0.7 : 0.95;
        const quad = (outA: number, inA: number, rgb: V3): Poly => ({
            pts: [
                ax + nx * wa * outA - tx, ay + ny * wa * outA - ty, bx + nx * wb * outA + tx, by + ny * wb * outA + ty,
                bx - nx * wb * inA + tx, by - ny * wb * inA + ty, ax - nx * wa * inA - tx, ay - ny * wa * inA - ty,
            ],
            rgb,
        });
        const polys = [quad(1.05, 1.05, [bark[0] * shade, bark[1] * shade, bark[2] * shade])];
        if (wa > 1.6 && !bare) {
            // The lit side of a trunk or a heavy limb.
            const lit = shade * 1.35;
            polys.push(quad(1.05, -0.2, [bark[0] * lit, bark[1] * lit, bark[2] * lit]));
        }
        items.push({ depth: (depthOf(s.a) + depthOf(s.b)) / 2, polys });
    }

    const r = rng(seed);
    const lightScreen = normalize([LIGHT[0], dot(LIGHT, up), 0]);
    for (const l of model.leaves) {
        const cx = X(l.p), cy = Y(l.p);
        const rx = l.r * SX * k;
        const ry = Math.hypot(l.r * l.flat * Math.cos(e), l.r * Math.sin(e)) * SY * k;
        // Lit by the crown-scale surface normal (leaning up), shadowed by how deep inside the crown it sits.
        const n = normalize(add(scale(normalize(sub(l.p, C)), 0.75), [0, 0.45, 0]));
        const lit = (0.38 + 0.62 * Math.max(dot(n, LIGHT), 0)) * lerp(0.5, 1.0, clamp(inCrown(l.p), 0, 1));
        const blob = (ox: number, oy: number, size: number, grey: number): Poly => {
            const pts: number[] = [];
            const phase = r() * Math.PI * 2;
            for (let i = 0; i < 13; i++) {
                const a = phase + (i / 13) * Math.PI * 2;
                const j = 0.82 + r() * 0.3;
                pts.push(cx + ox + Math.cos(a) * rx * size * j, cy + oy + Math.sin(a) * ry * size * j);
            }
            return { pts, grey };
        };
        // A shadowed body, a lit cap offset toward the light, and a bright fleck on it.
        items.push({
            depth: depthOf(l.p) + l.r * 0.3,
            polys: [
                blob(0, 0, 1.0, lit * 0.72 + 0.1),
                blob(lightScreen[0] * rx * 0.22, -lightScreen[1] * ry * 0.22, 0.72, lit * 0.95 + 0.12),
                blob(lightScreen[0] * rx * 0.38, -lightScreen[1] * ry * 0.4, 0.38, lit * 1.08 + 0.15),
            ],
        });
    }

    const top = model.crownCentre;
    for (const f of model.fronds) {
        for (let i = 0; i < f.spine.length - 1; i++) {
            const p0 = f.spine[i], p1 = f.spine[i + 1];
            const along = normalize(sub(p1, p0));
            const side = normalize([along[2], 0, -along[0]]);
            // Leaflets rise from the midrib in a shallow V.
            const fold = 0.35;
            for (const sgn of [1, -1]) {
                const out: V3 = [side[0] * sgn * Math.cos(fold), Math.sin(fold), side[2] * sgn * Math.cos(fold)];
                const e0: V3 = [p0[0] + out[0] * f.halfWidths[i], p0[1] + out[1] * f.halfWidths[i], p0[2] + out[2] * f.halfWidths[i]];
                const e1: V3 = [p1[0] + out[0] * f.halfWidths[i + 1], p1[1] + out[1] * f.halfWidths[i + 1], p1[2] + out[2] * f.halfWidths[i + 1]];
                let n: V3 = normalize([along[1] * out[2] - along[2] * out[1], along[2] * out[0] - along[0] * out[2], along[0] * out[1] - along[1] * out[0]]);
                if (n[1] < 0) {
                    n = [-n[0], -n[1], -n[2]];
                }
                // Hanging fronds, below the crown, sit in its shade.
                const shadow = lerp(0.55, 1, clamp(1 + (p0[1] - top[1]) / 3, 0, 1));
                const grey = (0.38 + 0.62 * Math.max(dot(n, LIGHT), 0)) * shadow * 0.95 + 0.08;
                items.push({
                    depth: (depthOf(p0) + depthOf(p1)) / 2 + 0.01,
                    polys: [{ pts: [X(p0), Y(p0), X(p1), Y(p1), X(e1), Y(e1), X(e0), Y(e0)], grey }],
                });
            }
        }
    }

    items.sort((a, b) => a.depth - b.depth);
    const gain = leafTone / Math.max(visibleLeafMean(items), 0.05);
    let body = '';
    for (const item of items) {
        for (const p of item.polys) {
            let fill: string;
            if (p.grey !== undefined) {
                const g = Math.round(clamp(p.grey * gain, 0, 1) * 255);
                fill = `rgb(${g},${g},${g})`;
            } else {
                const c = p.rgb!.map(v => Math.round(clamp(v, 0, 255)));
                fill = `rgb(${c[0]},${c[1]},${c[2]})`;
            }
            let pts = '';
            for (let i = 0; i < p.pts.length; i += 2) {
                pts += `${i ? ' ' : ''}${p.pts[i].toFixed(1)},${p.pts[i + 1].toFixed(1)}`;
            }
            body += `<polygon points="${pts}" fill="${fill}"/>`;
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FRAME.w} ${FRAME.h}">${body}</svg>`;
}

/** Coarse raster for visibleLeafMean, SVG units a cell. */
const MEAN_CELL = 2;

/**
 * The mean grey of the foliage left visible once `items` (sorted back to
 * front) are painted: a coarse point-sampled raster, enough to normalise a
 * sprite's brightness.
 */
function visibleLeafMean(items: Item[]): number {
    const gw = Math.ceil(FRAME.w / MEAN_CELL), gh = Math.ceil(FRAME.h / MEAN_CELL);
    const grid = new Float32Array(gw * gh).fill(-2); // -2 empty, -1 bark, else foliage grey
    for (const item of items) {
        for (const p of item.polys) {
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (let i = 0; i < p.pts.length; i += 2) {
                x0 = Math.min(x0, p.pts[i]); x1 = Math.max(x1, p.pts[i]);
                y0 = Math.min(y0, p.pts[i + 1]); y1 = Math.max(y1, p.pts[i + 1]);
            }
            const value = p.grey ?? -1;
            for (let gy = Math.max(0, Math.floor(y0 / MEAN_CELL)); gy <= Math.min(gh - 1, Math.floor(y1 / MEAN_CELL)); gy++) {
                for (let gx = Math.max(0, Math.floor(x0 / MEAN_CELL)); gx <= Math.min(gw - 1, Math.floor(x1 / MEAN_CELL)); gx++) {
                    if (inPolygon(p.pts, (gx + 0.5) * MEAN_CELL, (gy + 0.5) * MEAN_CELL)) {
                        grid[gy * gw + gx] = value;
                    }
                }
            }
        }
    }
    let sum = 0, n = 0;
    for (const v of grid) {
        if (v >= 0) {
            sum += Math.min(v, 1);
            n++;
        }
    }
    return n > 0 ? sum / n : 1;
}

function inPolygon(pts: number[], x: number, y: number): boolean {
    let inside = false;
    for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
        const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}

const modelCache = new Map<Species, TreeModel>();

/** Generates one species' tree sprite at the given view's elevation angle, as an SVG document string. */
export function generateTreeSprite(species: Species, view: TreeView): string {
    const spec = SPECIES_SPECS[species];
    let model = modelCache.get(species);
    if (!model) {
        model = spec.model();
        modelCache.set(species, model);
    }
    return renderTreeModel(model, TREE_VIEW_ANGLES_DEG[view], spec.leafTone, 1000 + species * 17 + view);
}

/**
 * The share `keep` of a crown's leaf clusters, taken from the top and the
 * outside first: a thinning crown keeps its upper clumps, not scattered single
 * clusters. A small hash of each cluster's position breaks up the cut line.
 */
function thinLeaves(leaves: readonly Leaf[], keep: number): Leaf[] {
    if (keep >= 1 || leaves.length === 0) return [...leaves];
    const ys = leaves.map(l => l.p[1]);
    const minY = Math.min(...ys), maxY = Math.max(...ys), span = Math.max(maxY - minY, 1e-6);
    const crown = leaves.map(l => {
        const outer = Math.hypot(l.p[0], l.p[2]);
        const hash = ((Math.sin(l.p[0] * 12.9898 + l.p[1] * 78.233 + l.p[2] * 37.719) * 43758.5453) % 1 + 1) % 1;
        return { l, score: (l.p[1] - minY) / span + 0.35 * outer + 0.25 * hash };
    });
    crown.sort((a, b) => b.score - a.score);
    const count = Math.round(leaves.length * keep);
    return crown.slice(0, count).map(c => c.l);
}

/**
 * The sprite of one of the atlas's TREE_KIND_COUNT kinds: a species, or one
 * of its leaf stages. Stage 0 is bare; the others keep a share of the
 * species' leaf clusters (SEASON_LEAF_KEEP), the upper clumps first (thinLeaves), each at the
 * stage's size (SEASON_LEAF_SIZE).
 */
export function generateTreeKindSprite(kind: number, view: TreeView): string {
    if (kind < SPECIES_COUNT) {
        return generateTreeSprite(kind as Species, view);
    }
    const index = kind - SPECIES_COUNT;
    const species = SEASONAL_SPECIES[Math.floor(index / LEAF_STAGES)];
    const stage = index % LEAF_STAGES;
    const base = SPECIES_SPECS[species].model();
    const model = stage === 0 ? leafless(base, 2000 + kind) : {
        ...base,
        leaves: thinLeaves(base.leaves, SEASON_LEAF_KEEP[stage])
            .map(l => ({ ...l, r: l.r * SEASON_LEAF_SIZE[stage] })),
    };
    return renderTreeModel(model, TREE_VIEW_ANGLES_DEG[view], LEAF_TONE, 1000 + kind * 17 + view);
}

export function speciesSpriteFileName(species: Species, view: TreeView): string {
    return `${SPECIES_SPECS[species].name}-${TREE_VIEW_ANGLES_DEG[view]}deg.svg`;
}
