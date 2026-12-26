import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { STANCHION_HEIGHT_M, stanchionGeometry } from './barricadeEntity';
import { BARRICADE_HEIGHT_M } from './barricadeSpec';

describe('barricade stanchions', () => {
    for (const inboard of [1, -1] as const) {
        it(`taper from a broad foot to a narrow head above the net (net to ${inboard > 0 ? 'starboard' : 'port'})`, () => {
            const pos = stanchionGeometry(inboard).getAttribute('position');
            const at = (y: number) => {
                const xs: number[] = [];
                for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) - y) < 1e-6) xs.push(inboard * pos.getX(i));
                return { out: Math.min(...xs), into: Math.max(...xs) };
            };
            const foot = at(0), head = at(STANCHION_HEIGHT_M);
            assert.ok(STANCHION_HEIGHT_M > BARRICADE_HEIGHT_M);
            assert.ok(foot.into - foot.out > 4 * (head.into - head.out), 'tapers');
            const zs = Array.from({ length: pos.count }, (_, i) => Math.abs(pos.getZ(i)));
            assert.ok(Math.max(...zs) - Math.min(...zs) < 1e-6 && 2 * zs[0] < 0.2, 'flat, evenly thin fore and aft');
            assert.ok(head.out - foot.out < 0.2 && foot.into - head.into > 0.5, 'upright outboard, sloping inboard');
        });

        it(`face outward all round (net to ${inboard > 0 ? 'starboard' : 'port'})`, () => {
            const g = stanchionGeometry(inboard);
            const pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
            const mid = new THREE.Vector3(0, STANCHION_HEIGHT_M / 2, 0);
            for (let i = 0; i < pos.count; i += 3) {
                const c = new THREE.Vector3();
                for (let k = 0; k < 3; k++) c.add(new THREE.Vector3().fromBufferAttribute(pos, i + k));
                c.divideScalar(3).sub(mid);
                assert.ok(c.dot(new THREE.Vector3().fromBufferAttribute(nrm, i)) > 0, `triangle ${i / 3}`);
            }
        });
    }
});
