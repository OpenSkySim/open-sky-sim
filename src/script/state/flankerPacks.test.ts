import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { unzipSync } from 'fflate';
import * as THREE from 'three';
import type { ControlAxis } from '../scene/entities/aircraftDef';
import { newSurfaceInputs, SurfaceInputs, surfaceValue } from '../scene/entities/surfaceInputs';
import { poseSurface, SurfaceHinge } from '../scene/entities/wingSweep';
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
