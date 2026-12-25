/**
 * The walk from the hangar to the ready room, on the real carrier
 * (assets/kuz.glb, built by tools/build_kuz_hangar.py and build_kuz_ready_room.py):
 * through the open starboard door, up the niche stair, along the gangway and in
 * through the ready room's door, with the walk controller the game uses.
 */
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { itHasAircraftCrew } from './aircraftCrew.test-setup';
import { itHasWalkingCrew } from './crewRound.test-setup';
import { KUZ_PARKED_AIRCRAFT, KUZ_HANGAR_SPAWN_SLOT, KUZ_READY_ROOM_START, kuzIndoors } from './carrierParkedAircraft';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { KUZ_LEVEL_QUAT } from './carrierLevel';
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
function follow(c: PilotWalkController, points: [number, number][], maxSeconds: number,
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

describe('the crew who walk on the Kuznetsov', () => itHasWalkingCrew('assets/kuz.glb', 4, ['4.5-8'], [2, 3]));
describe('the crew for the aircraft on the Kuznetsov', () => itHasAircraftCrew('assets/kuz.glb'));

describe('carrier ready room walk (assets/kuz.glb)', () => {
    const surface = new CarrierWalkSurface(glbTriangles(KUZ_GLB));
    const pilot = () => new PilotWalkController({
        groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
        blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
    });

    it('has a flight deck the carrier\'s rest rotation turns level', () => {
        // Deck points clear of the lifts and the island, turned as the ship floats.
        const at = (x: number, z: number) => new THREE.Vector3(x, surface.floorAt(x, z, 20), z).applyQuaternion(KUZ_LEVEL_QUAT);
        const port = at(-20, 0), stbd = at(20, 0), bow = at(0, -80), stern = at(0, 100);
        const roll = Math.atan2(stbd.y - port.y, stbd.x - port.x) * 180 / Math.PI;
        const pitch = Math.atan2(bow.y - stern.y, stern.z - bow.z) * 180 / Math.PI;
        assert.ok(Math.abs(roll) < 0.02, `level across: ${roll.toFixed(3)} deg`);
        assert.ok(Math.abs(pitch) < 0.02, `level along: ${pitch.toFixed(3)} deg`);
        // As modelled, it is not.
        assert.ok(surface.floorAt(20, 0, 20) - surface.floorAt(-20, 0, 20) > 0.3, 'the model lists to port');
    });

    it('stands on the hangar floor, the corridor and the ready room floor', () => {
        assert.ok(Math.abs(surface.floorAt(10, 2, 4.2) - 4.2) < 0.01, 'hangar');
        assert.ok(Math.abs(surface.floorAt(19.1, 9, 8) - 8) < 0.01, 'corridor at the stair head');
        assert.ok(Math.abs(surface.floorAt(21.5, 11, 8) - 8) < 0.01, 'corridor to the ready room');
        assert.ok(Math.abs(surface.floorAt(30.6, 15, 8) - 8) < 0.01, 'ready room, the outboard aisle');
        // The doors' coamings, stepped over: 0.25 m up.
        assert.ok(Math.abs(surface.floorAt(18.35, 2, 4.2) - 4.45) < 0.02, 'hangar door coaming');
        assert.ok(Math.abs(surface.floorAt(23.8, 11, 8) - 8.25) < 0.02, 'ready room door coaming');
        assert.ok(Math.abs(surface.floorAt(30.4, 22, 10.5) - (8 + 12 * (13.94 - 8) / 30)) < 0.01, 'trunk stair, the 12th step');
        assert.ok(Math.abs(surface.floorAt(28, 28.5, 14) - 13.94) < 0.05, 'island corridor, on the deck');
        assert.ok(Math.abs(surface.floorAt(26.0, 28.5, 14) - 14.15) < 0.03, 'island door coaming');
    });

    // Through the starboard door at z 2, up the stair in the shaft along the
    // hangar's wall, along the corridor and through the hull side into the room
    // in the sponson.
    const UP_FROM_HANGAR: [number, number][] = [
        [16, 2], [19.1, 2],                  // through the door onto the landing, at the stair foot
        [19.1, 8.6], [19.1, 11],             // up the stair, aft, on to the corridor's turn
        [24.5, 11], [25.4, 11.3],            // along the corridor, through the ready room door
        [25.4, 15],                          // into the room, by the door aisle
    ];

    it('walks from the hangar through the niche and up the stair into the ready room', () => {
        const c = pilot();
        c.place(12, 2, Math.PI / 2, 4.2);
        assert.ok(follow(c, UP_FROM_HANGAR, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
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
            [25.4, 11.3], [24.5, 11], [19.1, 11], [19.1, 8.6], [19.1, 2], [16, 2], board,
        ];
        assert.ok(follow(c, route, 150), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.2) < 0.01, `on the hangar floor: y ${c.y}`);
    });

    it('walks back down to the hangar', () => {
        const c = pilot();
        c.place(25.4, 15, Math.PI, 8);
        const route = [...UP_FROM_HANGAR].reverse().slice(1).concat([[12, 2]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.2) < 0.01, `back on the hangar floor: y ${c.y}`);
    });

    // Out of the ready room's aft door, up the trunk through the deck into the
    // island's base, across its corridor and out of its door onto the flight deck.
    const UP_TO_DECK: [number, number][] = [
        [30.4, 16.8], [30.4, 18.8],          // to the aft door, through it onto the trunk's landing
        [30.4, 26.9],                        // up the stair, aft, to the deck
        [30.4, 28.5], [27.0, 28.5],          // across the corridor to the island's door
        [22.0, 28.5],                        // through it, out onto the flight deck
    ];

    it('walks from the ready room up through the island onto the flight deck', () => {
        const c = pilot();
        const s = KUZ_READY_ROOM_START;
        c.place(s.x, s.z, s.heading, s.y);
        assert.ok(follow(c, [[30.4, 16.4], ...UP_TO_DECK], 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 13.86) < 0.08, `on the flight deck: y ${c.y}`);
    });

    it('is under the lamps all the way up, and under the sky once out of the island door', () => {
        const c = pilot();
        const s = KUZ_READY_ROOM_START;
        c.place(s.x, s.z, s.heading, s.y);
        assert.ok(kuzIndoors(c.x, c.y, c.z), 'the ready room is indoors');
        const changes: string[] = [];
        let indoors = true;
        let outAtX = NaN;
        assert.ok(follow(c, [[30.4, 16.4], ...UP_TO_DECK], 120, p => {
            const now = kuzIndoors(p.x, p.y, p.z);
            if (now !== indoors) {
                changes.push(`${now ? 'in' : 'out'} at ${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`);
                outAtX = p.x;
            }
            indoors = now;
        }));
        assert.strictEqual(changes.length, 1, changes.join('; '));
        assert.ok(!indoors && outAtX <= 25.95 && outAtX > 25.5 && Math.abs(c.z - 28.5) < 0.3,
            `out through the island door: ${changes[0]}`);
        // The hangar, and the deck beside the island under its flare (7 m up, like the hangar's ceiling).
        assert.ok(kuzIndoors(5, 4.2, 40));
        assert.ok(!kuzIndoors(24.0, 13.9, -20) && !kuzIndoors(0, 13.73, 0) && !kuzIndoors(-5, 14.48, -120));
    });

    it('walks back in from the flight deck and down to the ready room', () => {
        const c = pilot();
        c.place(22.0, 28.5, Math.PI / 2, 13.9);
        const route = [...UP_TO_DECK].reverse().slice(1).concat([[30.4, 16.4]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `back in the ready room: y ${c.y}`);
    });

    it('keeps the pilot in the island\'s corridor', () => {
        const c = pilot();
        // In the corridor, walking forward into its wall (the island's base past it is closed).
        c.place(28.0, 28.5, Math.PI, 13.94);
        for (let t = 0; t < 3; t += DT) c.update(DT, { forward: 1, turn: 0, run: false });
        assert.ok(c.z > 27.5 && Math.abs(c.y - 13.95) < 0.1, `held by the wall: ${c.z}, ${c.y}`);
    });

    it('goes through a round door a little off its middle, as a player steers', () => {
        for (const off of [-0.3, 0.3]) {
            const c = pilot();
            c.place(19.4, 2 + off, -Math.PI / 2, 4.2);
            assert.ok(follow(c, [[16, 2 + off]], 20), `off ${off}: stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        }
    });

    it('keeps the pilot in the niche\'s corridor and out of the chairs', () => {
        const c = pilot();
        // In the corridor to the ready room, walking forward into its wall.
        c.place(21.5, 11, Math.PI, 8);
        for (let t = 0; t < 3; t += DT) c.update(DT, { forward: 1, turn: 0, run: false });
        assert.ok(c.z > 10.2 && Math.abs(c.y - 8) < 0.01, `held by the wall: ${c.z}, ${c.y}`);
        // In the door aisle, walking into the side of a row of chairs.
        c.place(25.2, 12.8, Math.PI / 2, 8);
        for (let t = 0; t < 4; t += DT) c.update(DT, { forward: 1, turn: 0, run: false });
        assert.ok(c.x < 26.0, `stopped by the end chair: ${c.x}`);
    });

});
