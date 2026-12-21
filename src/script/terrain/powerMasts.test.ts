import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { MastClass, PoleMaterial, PplFrame, PplMast, PplTile, decodePpl, encodePpl } from './ppl';
import { type MastTemplate, MastTone, WIRE_SEGMENTS, branchArmHeading, MAST_SINK_M, buildPowerGeometry, mastTemplate, mastTemplates, poleTemplates } from './powerMasts';

const FRAME: PplFrame = { a: [1, 0, 0], b: [0, 0, 1], up: [0, 1, 0] };
const mast = (u: number, cls: MastClass, h = 100): PplMast => ({ u, v: 0, h, heading: 0, cls });

describe('PPL1', () => {
    it('round-trips masts and spans, tallest class first', () => {
        const masts = [mast(0, MastClass.Pole), mast(300, MastClass.TallLattice, 102.5)];
        const spans = [{ from: masts[0], to: masts[1] }];
        const t = decodePpl(encodePpl({ z: 12, x: 4300, y: 1000 }, FRAME, masts, spans));
        assert.deepEqual(t.id, { z: 12, x: 4300, y: 1000 });
        assert.deepEqual(t.frame, FRAME);
        assert.deepEqual(t.masts.map(m => m.cls), [MastClass.TallLattice, MastClass.Pole]);
        assert.equal(t.masts[0].h, 102.5);
        assert.deepEqual(t.spans, spans);
    });

    it('refuses a truncated file', () => {
        const bytes = encodePpl({ z: 12, x: 1, y: 1 }, FRAME, [mast(0, MastClass.Tube)], []);
        assert.throws(() => decodePpl(bytes.subarray(0, bytes.length - 4)), /truncated/);
    });
});

describe('mast templates', () => {
    it('stay low-poly, with the conductors each class carries', () => {
        const t = mastTemplates();
        const tris = t.map(m => m.positions.length / 9);
        assert.ok(tris[MastClass.Pole] < 100, `pole ${tris[0]}`);
        assert.ok(tris[MastClass.TallLattice] < 1500, `tall lattice ${tris[3]}`);
        assert.deepEqual(t.map(m => m.phases.length), [3, 6, 6, 6]);
        assert.deepEqual(t.map(m => m.earths.length), [0, 2, 1, 2]);
        for (const m of t) {
            assert.equal(m.tones.length * 3, m.positions.length);
            // Phases hang below the mast top, on either side of the axis.
            assert.ok(m.phases.every(p => p[1] < m.heightM && p[1] > 0));
        }
    });

    it('stand every lattice brace on a leg, arm or strut end', () => {
        // Every vertex a brace starts or ends at lies on the tower outline at its height.
        const t = mastTemplates()[MastClass.Lattice];
        const wf = (y: number) => 3.2 + (0.8 - 3.2) * y / 40;
        let off = 0;
        for (let i = 0; i < t.positions.length; i += 3) {
            const [x, y, z] = [t.positions[i], t.positions[i + 1], t.positions[i + 2]];
            if (t.tones[i / 3] !== MastTone.Steel) {
                continue;
            }
            if (y > 0 && y < 29 && Math.abs(Math.abs(x) - wf(y)) > 0.5 && Math.abs(Math.abs(z) - wf(y)) > 0.5) {
                off++;
            }
        }
        assert.equal(off, 0);
    });
});

describe('buildPowerGeometry', () => {
    it('places masts on their ground and strings a sagging wire per conductor', () => {
        const a = mast(0, MastClass.Lattice), b = mast(350, MastClass.Lattice);
        const tile: PplTile = { id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [a, b], spans: [{ from: a, to: b }] };
        const g = buildPowerGeometry(tile);
        const tpl = mastTemplates()[MastClass.Lattice];
        assert.equal(g.positions.length, 2 * tpl.positions.length);
        let minY = Infinity;
        for (let i = 1; i < g.positions.length; i += 3) {
            minY = Math.min(minY, g.positions[i]);
        }
        // The foot of the sunken lower body, under the ground at 100.
        assert.ok(Math.abs(minY - (100 - MAST_SINK_M[MastClass.Lattice] - 1.5)) < 0.1, `foot at ${minY}`);
        const wires = tpl.phases.length + tpl.earths.length;
        assert.equal(g.wires.length, wires * WIRE_SEGMENTS * 6);
        // Mid-span sags below the clamps.
        const mid = (WIRE_SEGMENTS / 2 - 1) * 6 + 4;
        assert.ok(g.wires[mid] < 100 + tpl.phases[0][1] - 5);
    });

    it('pairs a line stepping between classes by its outer conductors', () => {
        const a = mast(0, MastClass.TallLattice), b = mast(300, MastClass.Pole);
        const tile: PplTile = { id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [], spans: [{ from: a, to: b }] };
        const g = buildPowerGeometry(tile);
        assert.equal(g.wires.length, (3 + 0) * WIRE_SEGMENTS * 6);
    });
});

describe('wires between masts facing opposite ways', () => {
    it('do not cross', () => {
        // Two type-B masts on a line along a; the second turned half a turn.
        const a: PplMast = { u: 0, v: 0, h: 0, heading: 0, cls: MastClass.Tube };
        const b: PplMast = { u: 300, v: 0, h: 0, heading: Math.PI, cls: MastClass.Tube };
        const tile: PplTile = { id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [], spans: [{ from: a, to: b }] };
        const g = buildPowerGeometry(tile);
        const per = WIRE_SEGMENTS * 6;
        const wires = g.wires.length / per;
        // Each wire's lateral offset (along b, the frame's second axis) is the same at both ends.
        for (let w = 0; w < wires; w++) {
            const o = w * per;
            const start = [g.wires[o], g.wires[o + 1], g.wires[o + 2]];
            const end = [g.wires[o + per - 3], g.wires[o + per - 2], g.wires[o + per - 1]];
            const lateral = (p: number[]) => p[0] * FRAME.b[0] + p[1] * FRAME.b[1] + p[2] * FRAME.b[2];
            assert.ok(Math.abs(lateral(start) - lateral(end)) < 0.01, `wire ${w} crosses`);
        }
    });
});

describe('junction masts', () => {
    it('keep a branch heading and arm through the file', () => {
        const m: PplMast = { u: 1, v: 2, h: 3, heading: 0.5, cls: MastClass.Tube, branch: 2, arm: 1 };
        const back = decodePpl(encodePpl({ z: 12, x: 0, y: 0 }, FRAME, [m], [{ from: m, to: { ...m, u: 300, arm: 0, branch: undefined } }]));
        assert.ok(Math.abs(back.masts[0].branch! - 2) < 1e-4);
        assert.equal(back.spans[0].from.arm, 1);
        assert.equal(back.spans[0].to.arm, undefined);
        assert.equal(back.spans[0].to.branch, undefined);
    });

    it('draw a second arm and hang a branch span from it', () => {
        const j: PplMast = { u: 0, v: 0, h: 0, heading: 0, cls: MastClass.Tube, branch: Math.PI / 2 };
        const plain = buildPowerGeometry({ id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [{ ...j, branch: undefined }], spans: [] });
        const withBranch = buildPowerGeometry({ id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [j], spans: [] });
        assert.ok(withBranch.positions.length > plain.positions.length);
        // A span leaving along b (the branch) starts under the branch arm: lower than the main arm's strings.
        const far: PplMast = { u: 0, v: 300, h: 0, heading: Math.PI / 2, cls: MastClass.Tube };
        const g = buildPowerGeometry({ id: { z: 12, x: 0, y: 0 }, frame: FRAME, masts: [], spans: [{ from: { ...j, arm: 1 }, to: far }] });
        assert.ok(g.wires[1] < 20, `starts at ${g.wires[1]} m`);
    });
});

describe('branchArmHeading', () => {
    it('turns the branch arm square to the mast or in line with it, whichever is nearer', () => {
        const m = (branch: number): PplMast => ({ u: 0, v: 0, h: 0, heading: 0.2, cls: MastClass.Tube, branch });
        assert.ok(Math.abs(branchArmHeading(m(0.2 + 0.6)) - 0.2) < 1e-9);
        assert.ok(Math.abs(branchArmHeading(m(0.2 + 1.0)) - (0.2 + Math.PI / 2)) < 1e-9);
        assert.ok(Math.abs(branchArmHeading(m(0.2 - 2.0)) - (0.2 - Math.PI / 2)) < 1e-9);
    });
});

describe('pole materials', () => {
    const pole = (material?: PoleMaterial): PplMast => ({ ...mast(0, MastClass.Pole), material });

    it('stand as their own shape, untagged as wood', () => {
        assert.equal(mastTemplate(pole()), mastTemplates()[MastClass.Pole]);
        assert.equal(mastTemplate(pole(PoleMaterial.Wood)), mastTemplates()[MastClass.Pole]);
        const shapes = new Set([PoleMaterial.Concrete, PoleMaterial.Steel, PoleMaterial.Lattice].map(m => mastTemplate(pole(m))));
        assert.equal(shapes.size, 3);
        for (const t of shapes) {
            assert.equal(t.phases.length, 3);
            assert.ok(t.heightM > 11 && t.heightM < 14);
        }
        assert.equal(mastTemplate({ ...mast(0, MastClass.Tube), material: PoleMaterial.Steel }), mastTemplates()[MastClass.Tube]);
    });

    it('keep through the file', () => {
        const masts = [pole(PoleMaterial.Lattice), mast(300, MastClass.Lattice)];
        const t = decodePpl(encodePpl({ z: 12, x: 1, y: 1 }, FRAME, masts, []));
        assert.equal(t.masts.find(m => m.cls === MastClass.Pole)?.material, PoleMaterial.Lattice);
        assert.equal(t.masts.find(m => m.cls === MastClass.Lattice)?.material, undefined);
    });
});

test('the far level of detail keeps every conductor at about a quarter of the triangles', () => {
    const sets: Array<[readonly MastTemplate[], readonly MastTemplate[]]> = [
        [mastTemplates(), mastTemplates(true)],
        [poleTemplates().slice(2), poleTemplates(true).slice(2)],
    ];
    for (const [near, far] of sets) {
        near.forEach((n, i) => {
            const f = far[i];
            assert.ok(f.positions.length <= n.positions.length * 0.26, `${i}: ${f.positions.length / 9} of ${n.positions.length / 9}`);
            assert.deepEqual(f.phases, n.phases);
            assert.deepEqual(f.earths, n.earths);
            assert.equal(f.heightM, n.heightM);
            assert.equal(f.radiusM, n.radiusM);
        });
    }
});
