import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { unzipSync } from 'fflate';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ControlAxis } from '../scene/entities/aircraftDef';
import { newSurfaceInputs, SurfaceInputs, surfaceValue } from '../scene/entities/surfaceInputs';
import { poseSurface, SurfaceHinge } from '../scene/entities/wingSweep';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from '../scene/entities/pilotBody';
import { PILOT_MODEL_URL, PILOT_SEAT_MODEL_URL } from '../scene/entities/pilotFigure';
import { PILOT_CLIP_REST, PILOT_CLIP_SIT } from '../scene/entities/pilotWalk';
import { BUILTIN_PACKS } from './builtinPacks';

type V3 = [number, number, number];
interface Surface {
    role: string; path: string; pivot: V3; axis: V3; control: ControlAxis; sign: number; rangeRad: number;
    sweepParent?: string; hideAtRest?: boolean;
}

const ROOT = path.resolve(import.meta.dirname, '../../..');
const packs = BUILTIN_PACKS.filter(p => p.id.startsWith('fl_')).map(p => {
    const files = unzipSync(fs.readFileSync(path.join(ROOT, p.packUrl)));
    return { id: p.id, files, manifest: JSON.parse(new TextDecoder().decode(files['manifest.json'])) };
});

/** A point on the trailing edge of a surface model, about its pivot. */
function trailingEdge(glb: Uint8Array): THREE.Vector3 {
    const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const g = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
    const box = new THREE.Box3();
    for (const mesh of g.meshes) {
        const { min, max } = g.accessors[mesh.primitives[0].attributes.POSITION];
        box.expandByPoint(new THREE.Vector3(...min)).expandByPoint(new THREE.Vector3(...max));
    }
    return box.getCenter(new THREE.Vector3()).setZ(box.min.z);
}

function moved(pack: typeof packs[number], s: Surface, inputs: Partial<SurfaceInputs>): THREE.Vector3 {
    const hinge: SurfaceHinge = {
        pivot: new THREE.Vector3(...s.pivot), axis: new THREE.Vector3(...s.axis),
        deflection: surfaceValue({ ...newSurfaceInputs(), ...inputs }, s.control, s.sign) * s.rangeRad,
    };
    const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
    poseSurface(hinge, undefined, new THREE.Vector3(), new THREE.Quaternion(), position, quaternion);
    const edge = trailingEdge(pack.files[s.path]);
    return edge.clone().applyQuaternion(quaternion).sub(edge);
}

function parse(glb: Uint8Array) {
    return new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, '');
}

/** Points on the pilot as they sit in a cockpit and on the seat, about their eye point. */
async function seatedPilot(): Promise<THREE.Vector3[]> {
    const gltf = await parse(fs.readFileSync(path.join(ROOT, PILOT_MODEL_URL)));
    const body = gltf.scene.getObjectByName(PILOT_BODY_NODE) as THREE.Mesh;
    body.geometry = skinnableBodyGeometry(body.geometry);
    const clip = (name: string) => gltf.animations.find(a => a.name === name)!;
    new PilotBodySkin(body.geometry, PILOT_BONES.map(b => clipNodeMatrix(clip(PILOT_CLIP_REST), b)!))
        .update(PILOT_BONES.map(b => clipNodeMatrix(clip(PILOT_CLIP_SIT), b)!));
    const seat = (await parse(fs.readFileSync(path.join(ROOT, PILOT_SEAT_MODEL_URL)))).scene;
    const out: THREE.Vector3[] = [];
    for (const root of [body, seat]) {
        root.updateMatrixWorld(true);
        root.traverse(o => {
            const at = (o as THREE.Mesh).geometry?.getAttribute('position');
            for (let i = 0; at && i < at.count; i += 7) out.push(new THREE.Vector3().fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld));
        });
    }
    return out;
}

describe('Flanker aircraft packs', () => {
    it('hold every file their manifest names', () => {
        assert.ok(packs.length > 0);
        for (const { id, files, manifest: m } of packs) {
            const named = [m.body, m.shadow, m.gear, ...m.surfaces.map((s: Surface) => s.path),
                ...(m.liveries ?? []).slice(1).flatMap((l: { body: string; gear?: string; surfaces?: Record<string, string> }) =>
                    [l.body, ...(l.gear ? [l.gear] : []), ...Object.values(l.surfaces ?? {})])];
            for (const f of named) assert.ok(files[f], `${id}: ${f}`);
        }
    });

    it('move their controls the way the sim means them', () => {
        for (const pack of packs) {
            for (const s of pack.manifest.surfaces as Surface[]) {
                const at = `${pack.id} ${s.role}`;
                const left = s.pivot[0] > 0;
                if (s.control === 'pitch' || s.control.startsWith('stabilator')) assert.ok(moved(pack, s, { pitch: 1 }).y > 0, at);
                if (s.control === 'yaw') assert.ok(moved(pack, s, { yaw: 1 }).x < 0, at);
                if (s.control === 'roll' || s.control.startsWith('flaperon')) assert.equal(moved(pack, s, { roll: 1 }).y < 0, left, at);
                if (s.control === 'flaps' || s.control.startsWith('flaperon')) assert.ok(moved(pack, s, { flaps: 1 }).y < 0, at);
            }
        }
    });

    it("leave the cockpits to the sim's pilot and seat", async () => {
        const seated = await seatedPilot();
        const side = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
        for (const { id, files, manifest: m } of packs) {
            // No one is to be seen in the Tu-22M3.
            const crew = id === 'fl_tu22' ? 0 : ['fl_a50', 'fl_il76', 'fl_mig31', 'fl_su24', 'fl_tu142', 'fl_tu95'].includes(id) ? 2 : 1;
            assert.equal(m.pilotSeats?.length ?? 0, crew, id);
            const body = (await parse(files[m.body])).scene;
            const hull: THREE.Mesh[] = [];
            body.traverse(o => { if ((o as THREE.Mesh).isMesh) hull.push(o as THREE.Mesh); });
            for (const h of hull) h.material = side;
            body.updateMatrixWorld(true);
            const ray = new THREE.Raycaster();
            for (const eye of (m.pilotSeats ?? []).map((p: V3) => new THREE.Vector3(...p))) {
                // The helmet's place is free: the game's own pilot had theirs there.
                const face = eye.clone().add(new THREE.Vector3(0.05, -0.02, -0.1));
                ray.far = 0.1;
                for (const d of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]] as V3[]) {
                    ray.set(face, new THREE.Vector3(...d));
                    assert.equal(ray.intersectObjects(hull).length, 0, `${id}: something at the pilot's head`);
                }
                // Their legs and the seat stay inside the hull.
                ray.far = Infinity;
                for (const v of seated) {
                    if (v.y > -0.4) continue;
                    ray.set(v.clone().add(eye), new THREE.Vector3(0.007, -1, 0.003).normalize()); // not along a seam
                    assert.ok(ray.intersectObjects(hull).length > 0, `${id}: out through the hull at ${v.toArray().map(n => n.toFixed(2))}`);
                }
            }
        }
    });

    it('hang swept surfaces on a wing that sweeps', () => {
        for (const { id, manifest } of packs) {
            for (const s of manifest.surfaces as Surface[]) {
                if (!s.sweepParent) continue;
                const wing = (manifest.surfaces as Surface[]).find(o => o.role === s.sweepParent);
                assert.equal(wing?.control, 'sweep', `${id} ${s.role}`);
            }
        }
    });
});
