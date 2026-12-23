/**
 * Walking about a carrier's own model (its .glb), with the walk controller the
 * game uses and her lifts and doors where the machinery has them: shared by
 * the carriers' walk tests.
 */
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { CarrierMachinery, KUZ_DECK_AT_LIFT_Y, isCarrierMovingNode } from './carrierMachinery';
import { KUZ_HANGAR_FLOOR_Y } from './carrierParkedAircraft';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { PilotWalkController } from './pilotWalkController';

const DT = 1 / 60;

interface Gltf {
    nodes: { name?: string; mesh?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[] }[];
    scenes: { nodes: number[] }[];
    meshes: { primitives: { attributes: { POSITION: number }; indices?: number }[] }[];
    accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[];
    bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
}

/** Every triangle of a .glb's default scene (of the nodes `keep` takes), node transforms applied: 9 floats each. */
export function glbTriangles(path: string, keep: (name: string) => boolean = () => true): number[] {
    const buf = readFileSync(path);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as Gltf;
    const binStart = 20 + jsonLen + 8;
    const read = (index: number): number[] => {
        const acc = gltf.accessors[index];
        const view = gltf.bufferViews[acc.bufferView];
        const width = acc.type === 'VEC3' ? 3 : 1;
        const size = acc.componentType === 5126 || acc.componentType === 5125 ? 4 : acc.componentType === 5123 ? 2 : 1;
        const stride = view.byteStride ?? width * size;
        const base = binStart + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
        const out: number[] = [];
        for (let i = 0; i < acc.count; i++) {
            for (let c = 0; c < width; c++) {
                const at = base + i * stride + c * size;
                out.push(acc.componentType === 5126 ? buf.readFloatLE(at)
                    : acc.componentType === 5125 ? buf.readUInt32LE(at)
                        : acc.componentType === 5123 ? buf.readUInt16LE(at) : buf.readUInt8(at));
            }
        }
        return out;
    };
    const soup: number[] = [];
    const v = new THREE.Vector3();
    const walk = (n: number, parent: THREE.Matrix4) => {
        const node = gltf.nodes[n];
        const local = node.matrix
            ? new THREE.Matrix4().fromArray(node.matrix)
            : new THREE.Matrix4().compose(
                new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
                new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
                new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]));
        const world = parent.clone().multiply(local);
        if (node.mesh !== undefined && keep(node.name ?? '')) {
            for (const prim of gltf.meshes[node.mesh].primitives) {
                const pos = read(prim.attributes.POSITION);
                const idx = prim.indices !== undefined ? read(prim.indices) : [...Array(pos.length / 3).keys()];
                for (const i of idx) {
                    v.fromArray(pos, i * 3).applyMatrix4(world);
                    soup.push(v.x, v.y, v.z);
                }
            }
        }
        for (const c of node.children ?? []) walk(c, world);
    };
    for (const n of gltf.scenes[0].nodes) walk(n, new THREE.Matrix4());
    return soup;
}

/** Steer the controller through `points` (x, z), as a player would on the keys; false if it gets stuck. */
export function follow(c: PilotWalkController, points: [number, number][], maxSeconds: number,
    onStep?: (c: PilotWalkController) => void): boolean {
    let i = 0;
    let stuck = 0;
    for (let t = 0; t < maxSeconds && i < points.length; t += DT) {
        const [tx, tz] = points[i];
        const dx = tx - c.x;
        const dz = tz - c.z;
        if (Math.hypot(dx, dz) < 0.25) {
            i++;
            continue;
        }
        let diff = Math.atan2(dx, dz) - c.heading;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        const x0 = c.x, z0 = c.z;
        c.update(DT, { forward: Math.abs(diff) < 0.4 ? 1 : 0, turn: Math.max(-1, Math.min(1, diff * 4)), run: false });
        onStep?.(c);
        stuck = Math.abs(diff) < 0.4 && Math.hypot(c.x - x0, c.z - z0) < 1e-4 ? stuck + 1 : 0;
        if (stuck > 60) return false;
    }
    return i >= points.length;
}

/** The ship's walk surface with its lifts and doors as moving parts, and the machinery that moves them. */
export function shipWithMachinery(glb: string) {
    const buf = readFileSync(glb);
    const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8')) as Gltf;
    const machinery = new CarrierMachinery(gltf.nodes.map(n => {
        const o = new THREE.Object3D();
        o.name = n.name ?? '';
        return o;
    }));
    const surface = new CarrierWalkSurface(glbTriangles(glb, n => !isCarrierMovingNode(n)));
    for (const { prefix, offset } of machinery.walkParts()) {
        const tris = glbTriangles(glb, n => n.startsWith(prefix));
        assert.ok(tris.length > 0, `${prefix} is in the model`);
        surface.addMovingPart(tris, offset);
    }
    /** Long enough for a lift or a door to arrive. */
    const settle = () => { for (let i = 0; i < 15 * 60; i++) machinery.update(DT); };
    return { machinery, surface, settle };
}

export interface LiftWalk {
    lift: 'fwd' | 'aft' | 'port';
    /** Where the pilot stands inboard of the lift (in the hangar, or on the deck) and out on it. */
    inX: number;
    outX: number;
    /** The hangar doorway and the platform's inboard edge, z from and to. */
    door: readonly [number, number];
    platform: readonly [number, number];
}

/** The doorway's rounded ends take this much of its width at a pilot's shoulders. */
const DOOR_END_M = 2;

/** On and off every lift: from the hangar when lowered, from the deck when raised, all along the way through; and riding it. */
export function itWalksOnAndOffLifts(glb: string, lifts: readonly LiftWalk[]): void {
    const pilotOn = (surface: CarrierWalkSurface) => new PilotWalkController({
        groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
        blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
    });
    const onAndOff = (surface: CarrierWalkSurface, l: LiftWalk, level: number, z: number, what: string) => {
        const c = pilotOn(surface);
        c.place(l.inX, z, Math.sign(l.outX - l.inX) * Math.PI / 2, level);
        assert.ok(follow(c, [[l.outX, z]], 30), `${l.lift} ${what}, z ${z}: on, stuck at ${c.x}, ${c.y}, ${c.z}`);
        assert.ok(Math.abs(c.y - level) < 0.1, `${l.lift} ${what}, z ${z}: on the lift, y ${c.y}`);
        assert.ok(follow(c, [[l.inX, z]], 30), `${l.lift} ${what}, z ${z}: off, stuck at ${c.x}, ${c.y}, ${c.z}`);
        // The Kuznetsov's deck falls away some 0.4 m inboard of her aft lift.
        assert.ok(Math.abs(c.y - level) < 0.6, `${l.lift} ${what}, z ${z}: off it, y ${c.y}`);
    };

    it('walks on and off every lift, lowered and raised', () => {
        const { machinery, surface, settle } = shipWithMachinery(glb);
        for (const l of lifts) {
            for (let z = l.door[0] + DOOR_END_M; z <= l.door[1] - DOOR_END_M; z++) onAndOff(surface, l, KUZ_HANGAR_FLOOR_Y, z, 'lowered');
            machinery.toggle(`lift_${l.lift}`);
        }
        settle();
        for (const l of lifts) {
            for (let z = l.platform[0] + 1; z <= l.platform[1] - 1; z++) onAndOff(surface, l, KUZ_DECK_AT_LIFT_Y, z, 'raised');
        }
    });

    it('takes a pilot from the hangar up to the deck on every lift, and back down', () => {
        const { machinery, surface } = shipWithMachinery(glb);
        const ride = (c: PilotWalkController, l: LiftWalk) => {
            machinery.toggle(`lift_${l.lift}`);
            for (let i = 0; i < 15 * 60; i++) {
                machinery.update(DT);
                c.update(DT, { forward: 0, turn: 0, run: false });
            }
        };
        for (const l of lifts) {
            const z = (l.door[0] + l.door[1]) / 2;
            const c = pilotOn(surface);
            c.place(l.inX, z, 0, KUZ_HANGAR_FLOOR_Y);
            assert.ok(follow(c, [[l.outX, z]], 40), `${l.lift}: on in the hangar`);
            ride(c, l);
            assert.ok(Math.abs(c.y - KUZ_DECK_AT_LIFT_Y) < 0.1, `${l.lift}: up, y ${c.y}`);
            assert.ok(follow(c, [[l.inX, z], [l.outX, z]], 60), `${l.lift}: off onto the deck and on again`);
            ride(c, l);
            assert.ok(Math.abs(c.y - KUZ_HANGAR_FLOOR_Y) < 0.1, `${l.lift}: down, y ${c.y}`);
            assert.ok(follow(c, [[l.inX, z]], 40), `${l.lift}: off into the hangar`);
        }
    });

    it('stops a pilot on the deck at the edge of a lowered lift', () => {
        const { surface } = shipWithMachinery(glb);
        for (const l of lifts) {
            const z = (l.door[0] + l.door[1]) / 2;
            const c = pilotOn(surface);
            c.place(l.inX, z, 0, KUZ_DECK_AT_LIFT_Y);
            assert.ok(!follow(c, [[l.outX, z]], 30) && c.y > KUZ_DECK_AT_LIFT_Y - 1, `${l.lift}: y ${c.y}`);
        }
    });
}
