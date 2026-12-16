import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { DEFAULT_PILOT_LOOK, PILOT_LOOKS, SUIT_COLOURS, armSpreadRad, pilotLook, suitTint } from './pilotLook';
import { PILOT_MODEL_URL } from './pilotFigure';
import { PILOT_CLIP_REST } from './pilotWalk';

describe('pilotLook', () => {
    it('gives the pilots aboard green or beige suits, and heights from short to tall', () => {
        const looks = [1, 2, 3, 4, 5].map(pilotLook);
        // Every suit worn: three greens and a beige, the first four pilots each in another.
        assert.equal(new Set(looks.slice(0, 4).map(l => l.suit)).size, 4);
        assert.equal(SUIT_COLOURS.length, 4);
        const greens = SUIT_COLOURS.filter(suit => {
            const c = new THREE.Color(suit);
            return c.g > c.r && c.g > c.b;
        });
        assert.equal(greens.length, 3, `greens: ${greens}`);
        const heights = looks.map(l => l.height);
        assert.ok(Math.max(...heights) - Math.min(...heights) >= 0.1, `${heights}`);
        const girths = looks.map(l => l.girth);
        assert.ok(Math.max(...girths) - Math.min(...girths) >= 0.2, `${girths}`);
        assert.equal(pilotLook(1), pilotLook(1 + PILOT_LOOKS.length));
    });

    it('tints the palette suit to each colour, and not the palette own', () => {
        assert.deepEqual(suitTint(DEFAULT_PILOT_LOOK.suit).map(v => +v.toFixed(9)), [1, 1, 1]);
        for (const suit of SUIT_COLOURS) {
            const t = suitTint(suit);
            const got = new THREE.Color(SUIT_COLOURS[0]).multiply(new THREE.Color(...t));
            assert.equal(`#${got.getHexString()}`, suit);
        }
    });

    it('spreads a heavier pilot arms, not a slimmer one', () => {
        assert.equal(armSpreadRad(1), 0);
        assert.equal(armSpreadRad(0.9), 0);
        const rad = armSpreadRad(1.16);
        assert.ok(rad > 0.05 && rad < 0.15, `${rad}`);
    });
});

describe('PilotBodySkin.setBuild', () => {
    async function skin() {
        const buf = readFileSync(PILOT_MODEL_URL);
        const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
        const body = gltf.scene.getObjectByName(PILOT_BODY_NODE) as THREE.Mesh;
        body.geometry = skinnableBodyGeometry(body.geometry);
        const rest = gltf.animations.find(c => c.name === PILOT_CLIP_REST)!;
        const bind = PILOT_BONES.map(b => clipNodeMatrix(rest, b)!);
        return { skin: new PilotBodySkin(body.geometry, bind), bind, geometry: body.geometry };
    }

    /** The trunk's vertices at the waist (y 1.0 to 1.2, inside the arms), as built. */
    function waist(geometry: THREE.BufferGeometry): number[] {
        const p = geometry.getAttribute('position');
        const out: number[] = [];
        for (let i = 0; i < p.count; i++) {
            if (p.getY(i) >= 1.0 && p.getY(i) <= 1.2 && Math.abs(p.getX(i)) < 0.15) out.push(i);
        }
        return out;
    }

    /** Those vertices' half width and front, and the suit's lowest point. */
    function measure(geometry: THREE.BufferGeometry, at: number[]) {
        const p = geometry.getAttribute('position');
        let width = 0, front = 0, low = Infinity;
        for (let i = 0; i < p.count; i++) low = Math.min(low, p.getY(i));
        for (const i of at) {
            width = Math.max(width, Math.abs(p.getX(i)));
            front = Math.max(front, p.getZ(i));
        }
        return { width, front, low };
    }

    it('fills the trunk out for a heavy pilot, the belly most, and takes it in for a slim one', async () => {
        const { skin: s, bind, geometry } = await skin();
        s.update(bind);
        const at = waist(geometry);
        assert.ok(at.length > 10, `${at.length}`);
        const built = measure(geometry, at);
        s.setBuild(1.15);
        s.update(bind);
        const heavy = measure(geometry, at);
        assert.ok(heavy.front > built.front * 1.15, `front ${built.front} -> ${heavy.front}`);
        assert.ok(heavy.width > built.width * 1.05, `width ${built.width} -> ${heavy.width}`);
        // The trouser hems stay over the boots.
        assert.ok(Math.abs(heavy.low - built.low) < 0.002, `low ${built.low} -> ${heavy.low}`);
        s.setBuild(0.9);
        s.update(bind);
        const slim = measure(geometry, at);
        assert.ok(slim.front < built.front && slim.width <= built.width, `${JSON.stringify(slim)}`);
        s.setBuild(1);
        s.update(bind);
        const back = measure(geometry, at);
        assert.ok(Math.abs(back.front - built.front) < 1e-6 && Math.abs(back.width - built.width) < 1e-6);
    });
});
