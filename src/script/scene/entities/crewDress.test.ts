import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, describe, it } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CrewDress, CrewDressKind, crewDressCut } from './crewDress';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { PILOT_MODEL_URL } from './pilotFigure';
import { PILOT_CLIP_CHAIR, PILOT_CLIP_REST } from './pilotWalk';

const KINDS: CrewDressKind[] = ['sailor', 'jumper', 'officer', 'cook', 'overalls', 'overalls_dark', 'overalls_helmet', 'jacket', 'jacket_camo'];
/** How far off the suit each lies at most (m): the jacket is thick. */
const THICK = (k: CrewDressKind) => (k.startsWith('jacket') ? 0.055 : 0.025);

describe('the ship\'s company\'s dress', () => {
    let body: THREE.BufferGeometry, bind: THREE.Matrix4[], chair: THREE.Matrix4[], hair: THREE.Box3;
    before(async () => {
        const buf = readFileSync(PILOT_MODEL_URL);
        const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
        body = skinnableBodyGeometry((gltf.scene.getObjectByName(PILOT_BODY_NODE) as THREE.Mesh).geometry);
        const of = (clip: string) => PILOT_BONES.map(b => clipNodeMatrix(gltf.animations.find(c => c.name === clip)!, b)!);
        bind = of(PILOT_CLIP_REST);
        chair = of(PILOT_CLIP_CHAIR);
        hair = new THREE.Box3().setFromObject(gltf.scene.getObjectByName('Hair')!);
    });

    /** How far each of the dress's corners below the neck is outside the suit (m; negative inside), both bent to `poses`. */
    function clearances(kind: CrewDressKind, poses: THREE.Matrix4[], girth: number): number[] {
        const suit = new PilotBodySkin(body.clone(), bind);
        const dress = new CrewDress(kind, suit.geometry, bind, () => new THREE.MeshBasicMaterial());
        suit.setBuild(girth);
        suit.update(poses);
        dress.update(poses);
        const p = suit.geometry.getAttribute('position');
        const tris: THREE.Triangle[] = [];
        for (let i = 0; i < p.count; i += 3) {
            tris.push(new THREE.Triangle(...[0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(p, i + k)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]));
        }
        const out: number[] = [], v = new THREE.Vector3(), q = new THREE.Vector3(), best = new THREE.Vector3(), n = new THREE.Vector3();
        const pieces = crewDressCut(kind, body);
        dress.meshes.forEach((m, piece) => {
            const at = m.geometry.getAttribute('position');
            for (let i = 0; i < at.count; i += 5) {
                if (pieces[piece].corners[i].face < 0) continue; // the cap
                v.fromBufferAttribute(at, i);
                let d = Infinity, sign = 1;
                for (const t of tris) {
                    t.closestPointToPoint(v, q);
                    const e = q.distanceTo(v);
                    if (e < d - 1e-6) { d = e; best.copy(q); sign = Math.sign(t.getNormal(n).dot(v.clone().sub(best))) || 1; }
                }
                out.push(d * sign);
            }
        });
        return out;
    }

    it('lies close on the suit, standing or seated, on a slim one and a heavy one', () => {
        for (const kind of KINDS) {
            for (const poses of [bind, chair]) {
                for (const girth of [0.9, 1.18]) {
                    const c = clearances(kind, poses, girth);
                    assert.ok(c.length > 30, `${kind}: ${c.length}`);
                    assert.ok(Math.max(...c) < THICK(kind), `${kind}: ${Math.max(...c).toFixed(3)} m off`);
                    // The jacket's padded sides press into its sleeves, out of sight.
                    const under = c.filter(d => d < 0).length;
                    assert.ok(under < c.length * (kind.startsWith('jacket') ? 0.08 : 0.05), `${kind}: ${under} of ${c.length} under the suit`);
                }
            }
        }
    });

    it('puts a cap over the hair, that follows the head (the deck ear protectors leave the head bare)', () => {
        for (const kind of KINDS) {
            if (kind === 'overalls_helmet') continue;
            const box = new THREE.Box3();
            for (const { corners } of crewDressCut(kind, body)) for (const c of corners) if (c.face < 0) box.expandByPoint(c.p);
            assert.ok(box.max.y > hair.max.y && box.min.x < hair.min.x && box.max.x > hair.max.x && box.min.z < hair.min.z && box.max.z > hair.max.z, kind);
        }
    });

    it('covers the trunk and arms with the jacket, down over the hips, and the trousers alone with camouflage under it', () => {
        const box = (k: CrewDressKind, colour: string) => {
            const b = new THREE.Box3();
            for (const g of crewDressCut(k, body)) if (g.colour === colour) for (const c of g.corners) if (c.face >= 0) b.expandByPoint(c.p);
            return b;
        };
        const suit = new THREE.Box3().setFromBufferAttribute(body.getAttribute('position') as THREE.BufferAttribute);
        const coat = box('jacket', '#20242d');
        assert.ok(coat.max.x > suit.max.x && coat.min.x < suit.min.x && coat.max.y > 1.45 && coat.min.y < 0.9 && coat.min.y > 0.75, JSON.stringify([coat, suit]));
        assert.ok(box('jacket_camo', '#262e1d').max.y < 1.05);
    });

    it('leaves the cap off a bare-headed sailor, the uniform on', () => {
        const make = (cap: boolean) => new CrewDress('sailor', body.clone(), bind, () => new THREE.MeshBasicMaterial(), cap);
        const top = (d: CrewDress) => Math.max(...d.meshes.map(m => new THREE.Box3().setFromObject(m).max.y));
        assert.ok(top(make(true)) > hair.max.y);
        assert.ok(top(make(false)) < 1.6 && make(false).meshes.length > 5);
    });

    it('has the sailor\'s striped shirt, yellow name tapes and gold badge, the officer\'s gold, the cook\'s white', () => {
        const colours = (k: CrewDressKind) => new Set(crewDressCut(k, body).map(g => g.colour));
        for (const c of ['#dcdcd6', '#2b4a80', '#d8c02a', '#c19a3c']) assert.ok(colours('sailor').has(c), c);
        for (const c of ['#dcdcd6', '#2b4a80', '#192644', '#14161a', '#c19a3c']) assert.ok(colours('jumper').has(c), c);
        assert.ok(colours('officer').has('#c19a3c') && !colours('officer').has('#d8c02a'));
        assert.deepEqual([...colours('cook')].sort(), ['#2b4a80', '#dcdcd6']);
    });
});
