import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Frame, compareFrames, differenceFrame, failures } from './compare';

const W = 640, H = 352;

/** A textured frame: a gradient with a repeatable speckle, like ground. */
function ground(): Frame {
    const data = new Uint8Array(W * H * 3);
    for (let i = 0; i < W * H; i++) {
        const v = 70 + (i % W) / 12 + ((i * 7919) % 23);
        data.set([v, v + 10, v - 20], i * 3);
    }
    return { width: W, height: H, data };
}

function edited(f: Frame, edit: (x: number, y: number, rgb: Uint8Array) => void): Frame {
    const data = f.data.slice();
    for (let y = 0; y < f.height; y++) {
        for (let x = 0; x < f.width; x++) {
            const i = (y * f.width + x) * 3;
            edit(x, y, data.subarray(i, i + 3));
        }
    }
    return { ...f, data };
}

describe('compareFrames', () => {
    it('scores a frame against itself as 1 and passes it', () => {
        const c = compareFrames(ground(), ground());
        assert.ok(Math.abs(c.ssim - 1) < 1e-9);
        assert.equal(c.changedCells, 0);
        assert.deepEqual(failures(c), []);
    });

    it('passes a change of one step in every pixel', () => {
        const c = compareFrames(ground(), edited(ground(), (_x, _y, p) => { p[0] += 1; p[1] += 1; p[2] += 1; }));
        assert.deepEqual(failures(c), []);
    });

    it('fails a thin road going missing although the whole frame is over 98 % alike', () => {
        const road = edited(ground(), (x, y, p) => { if (Math.abs(y - x / 4 - 100) < 2 && x < 200) p.set([230, 230, 230]); });
        const c = compareFrames(road, ground());
        assert.ok(c.ssim > 0.98, `ssim ${c.ssim}`);
        assert.equal(failures(c).length, 1);
        assert.match(failures(c)[0], /cells changed/);
    });

    it('fails a change of colour at the same brightness', () => {
        const c = compareFrames(ground(), edited(ground(), (_x, _y, p) => { p[0] += 60; p[2] -= Math.min(p[2], 60); }));
        assert.ok(failures(c).length > 0);
    });

    it('fails a blank frame', () => {
        assert.equal(failures(compareFrames(ground(), edited(ground(), (_x, _y, p) => p.fill(0)))).length, 2);
    });

    it('refuses frames of different sizes', () => {
        assert.throws(() => compareFrames(ground(), { width: W, height: 8, data: new Uint8Array(W * 8 * 3) }), /size/);
    });
});

describe('failures', () => {
    it('fails a score that is not a number', () => {
        assert.equal(failures({ ssim: NaN, changedCells: 0, cells: 10, worst: { ssim: 1, x: 0, y: 0 } }).length, 1);
    });
});

describe('differenceFrame', () => {
    it('is black where nothing changed', () => {
        assert.ok(differenceFrame(ground(), ground()).data.every(v => v === 0));
    });
});
