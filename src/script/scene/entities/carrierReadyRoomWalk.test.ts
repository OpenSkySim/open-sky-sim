/**
 * The walk from the hangar to the ready room, on the real carrier
 * (assets/kuz.glb, built by tools/build_kuz_hangar.py and build_kuz_ready_room.py):
 * through the open port door, up the niche stair, along the gangway and in
 * through the ready room's door, with the walk controller the game uses.
 */
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { KUZ_PARKED_AIRCRAFT, KUZ_HANGAR_SPAWN_SLOT, KUZ_READY_ROOM_START } from './carrierParkedAircraft';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { PilotWalkController } from './pilotWalkController';

const KUZ_GLB = 'assets/kuz.glb';
const DT = 1 / 60;

interface Gltf {
    nodes: { mesh?: number; children?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[] }[];
    scenes: { nodes: number[] }[];
    meshes: { primitives: { attributes: { POSITION: number }; indices?: number }[] }[];
    accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[];
    bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
}

/** Every triangle of a .glb's default scene, node transforms applied: 9 floats each. */
function glbTriangles(path: string): number[] {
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
        if (node.mesh !== undefined) {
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
function follow(c: PilotWalkController, points: [number, number][], maxSeconds: number): boolean {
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
        stuck = Math.abs(diff) < 0.4 && Math.hypot(c.x - x0, c.z - z0) < 1e-4 ? stuck + 1 : 0;
        if (stuck > 60) return false;
    }
    return i >= points.length;
}

describe('carrier ready room walk (assets/kuz.glb)', () => {
    const surface = new CarrierWalkSurface(glbTriangles(KUZ_GLB));
    const pilot = () => new PilotWalkController({
        groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
        blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
    });

    it('stands on the hangar floor, the gangway and the ready room floor', () => {
        assert.ok(Math.abs(surface.floorAt(0, -40, 4.2) - 4.2) < 0.01, 'hangar');
        assert.ok(Math.abs(surface.floorAt(-9.5, -50, 8) - 8) < 0.01, 'gangway');
        assert.ok(Math.abs(surface.floorAt(-9.5, -60, 8) - 8) < 0.01, 'ready room');
        // The doors' coamings, stepped over: 0.25 m up.
        assert.ok(Math.abs(surface.floorAt(-7.75, -40, 4.2) - 4.45) < 0.02, 'hangar door coaming');
        assert.ok(Math.abs(surface.floorAt(-10, -56.07, 8) - 8.25) < 0.02, 'ready room door coaming');
    });

    it('walks from the hangar through the niche and up the stair into the ready room', () => {
        const c = pilot();
        c.place(-3, -40, -Math.PI / 2, 4.2);
        const route: [number, number][] = [
            [-7.0, -40], [-9.0, -40], [-10.9, -40.3],   // through the port door onto the landing
            [-10.9, -46.5],                              // up the stair, forward
            [-10.0, -54.5], [-10.0, -57.5],              // along the gangway, through the ready room door
            [-9.5, -62],                                  // into the room, by the port aisle
        ];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `in the ready room, on its floor: y ${c.y}`);
    });

    it('walks from the ready room start to the hangar spawn slot\'s aircraft', () => {
        const c = pilot();
        const s = KUZ_READY_ROOM_START;
        c.place(s.x, s.z, s.heading, s.y);
        assert.ok(Math.abs(c.y - s.y) < 0.01, `starts on the ready room floor: y ${c.y}`);
        const slot = KUZ_PARKED_AIRCRAFT[KUZ_HANGAR_SPAWN_SLOT];
        // Beside it, to port (its left; it faces the bow), level with the seat:
        // where the game has the pilot board (about there; it depends on the model).
        const board: [number, number] = [slot.x - 4.1, slot.z - 5.1];
        const route: [number, number][] = [
            [-10.0, -57.5], [-10.0, -54.5], [-10.9, -47], [-10.9, -40.3], [-9.0, -40], [-5, -40], board,
        ];
        assert.ok(follow(c, route, 150), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.2) < 0.01, `on the hangar floor: y ${c.y}`);
    });

    it('walks back down to the hangar', () => {
        const c = pilot();
        c.place(-9.5, -62, Math.PI, 8);
        const route: [number, number][] = [[-10.0, -57.5], [-10.0, -54.5], [-10.9, -47], [-10.9, -40.3], [-9.0, -40], [-5, -40]];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.2) < 0.01, `back on the hangar floor: y ${c.y}`);
    });

    it('keeps the pilot off the gangway edge and out of the chairs', () => {
        const c = pilot();
        // On the gangway beside the stair head, walking aft off its edge: the drop stops them.
        c.place(-9.0, -47, 0, 8);
        for (let t = 0; t < 3; t += DT) c.update(DT, { forward: 1, turn: 0, run: false });
        assert.ok(c.z < -45.75 && Math.abs(c.y - 8) < 0.01, `held at the edge: ${c.z}, ${c.y}`);
        // In the aisle, walking into the side of a row of chairs.
        c.place(-9.0, -63, Math.PI / 2, 8);
        for (let t = 0; t < 4; t += DT) c.update(DT, { forward: 1, turn: 0, run: false });
        assert.ok(c.x < -7.3, `stopped by the end chair: ${c.x}`);
    });
});
