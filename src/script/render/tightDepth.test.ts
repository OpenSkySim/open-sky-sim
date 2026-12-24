import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT, LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX, TIGHT_DEPTH_VERTEX } from '../scene/materials/shaders/logDepth';
import { WANTS_TIGHT_DEPTH, enableTightDepth, withTightDepth } from './tightDepth';

const HEAD = '#version 300 es\n';

describe('withTightDepth', () => {
    it('is not asked for by the shared depth code, whose users have no bound to give', () => {
        for (const chunk of [LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX, LOG_DEPTH_PARS_FRAGMENT, LOG_DEPTH_FRAGMENT, TIGHT_DEPTH_VERTEX]) {
            assert.equal(withTightDepth(HEAD + chunk), HEAD + chunk);
        }
    });

    it('puts the extension straight after the version, for a program that asks', () => {
        const out = withTightDepth(`${HEAD}precision highp float;\n${WANTS_TIGHT_DEPTH}\n`);
        assert.ok(out.startsWith(`${HEAD}#extension GL_EXT_conservative_depth : enable\n#define TIGHT_DEPTH\nprecision`));
    });

    it('leaves every other program alone', () => {
        for (const source of [`${HEAD}void main() {}`, `${WANTS_TIGHT_DEPTH}\nvoid main() {}`]) {
            assert.equal(withTightDepth(source), source);
        }
    });

    it('changes nothing without the extension', () => {
        const shaderSource = () => { };
        const gl = { getExtension: () => null, shaderSource } as unknown as WebGL2RenderingContext;
        assert.equal(enableTightDepth(gl), false);
        assert.equal(gl.shaderSource, shaderSource);
    });
});

describe('the bound tightDepth (logDepth.ts) works out', () => {
    // The GLSL's sums, in the same order.
    const FC = 2 / Math.log2(1 + 20_000_000), NEAR = 0.5;
    const written = (w: number, push: number) => Math.log2(1 + push + w) * FC * 0.5;
    const rasterised = (w: number, push: number, from: number) => {
        const w0 = Math.max(from, NEAR), k = 0.5 * FC;
        const slope = k * 1.4426950 * w0 / (1 + push + w0);
        const at0 = k * Math.log2(1 + push + w0) + slope - 2e-6;
        return at0 - slope * w0 / w;
    };

    it('is never past the depth written, and close to it about its own distance', () => {
        for (const push of [0, 5, 400]) {
            for (const from of [0, 25, 1_000, 60_000, 500_000]) {
                for (let w = 1; w < 2e7; w *= 1.07) {
                    assert.ok(rasterised(w, push, from) < written(w, push), `push ${push} from ${from} at ${w}`);
                }
                if (from > 0) {
                    assert.ok(written(from, push) - rasterised(from, push, from) < 3e-6);
                }
            }
        }
    });

    it('stays inside the depth range from a fifth of its distance on', () => {
        for (const near of [20, 200, 5_000, 100_000]) {
            assert.ok(rasterised(near, 0, 5 * near) > 0, `near ${near}`);
        }
    });
});
