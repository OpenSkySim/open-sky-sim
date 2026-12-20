/**
 * The Ulyanovsk's ready room walks (assets/ulyanovsk.glb, built by
 * tools/build_ulyanovsk.py), with the walk controller the game uses: from the
 * hangar up the stair shaft into the room, and from the ready room start up
 * the trunk into the island and out of its door onto the flight deck.
 */
import './ulyanovskSession.test-setup';
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ACTIVE_CARRIER } from '../../state/activeCarrier';
import { KUZ_READY_ROOM_START, kuzIndoors } from './carrierParkedAircraft';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { KUZ_SEATS, seatStandSpot } from './pilotSeats';
import { PilotWalkController } from './pilotWalkController';

const GLB = 'assets/ulyanovsk.glb';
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

describe('Ulyanovsk ready room walk (assets/ulyanovsk.glb)', () => {
    const surface = new CarrierWalkSurface(glbTriangles(GLB));
    const pilot = () => new PilotWalkController({
        groundAt: (x, z, fromY) => surface.floorAt(x, z, fromY ?? Infinity),
        blocked: (x0, z0, x1, z1, y) => surface.blocked(x0, z0, x1, z1, y),
    });

    it('runs as the Ulyanovsk', () => {
        assert.equal(ACTIVE_CARRIER, 'ulyanovsk');
    });

    it('stands on the hangar floor, the ready room floor and the flight deck', () => {
        assert.ok(Math.abs(surface.floorAt(0, 25, 4.6) - 4.5) < 0.01, 'hangar');
        assert.ok(Math.abs(surface.floorAt(23, 18.5, 8.1) - 8) < 0.01, 'ready room');
        assert.ok(Math.abs(surface.floorAt(0, 0, 14) - 13.5) < 0.05, 'flight deck');
    });

    // Through the personnel door in the hangar's starboard wall (z 24.4..25.6),
    // up the shaft's stair forward, onto its head landing and in through the
    // room's inboard door.
    const UP_FROM_HANGAR: [number, number][] = [
        [16, 25], [18.85, 25],               // through the door onto the landing
        [18.85, 19.2],                       // up the stair to the landing at its head
        [21.0, 19.2],                        // through the room's door
    ];

    it('walks from the hangar up the stair into the ready room', () => {
        const c = pilot();
        c.place(12, 25, Math.PI / 2, 4.5);
        assert.ok(follow(c, UP_FROM_HANGAR, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `in the ready room: y ${c.y}`);
    });

    it('walks back down to the hangar', () => {
        const c = pilot();
        c.place(21.0, 19.2, -Math.PI / 2, 8);
        const route = [...UP_FROM_HANGAR].reverse().slice(1).concat([[12, 25]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 4.5) < 0.01, `on the hangar floor: y ${c.y}`);
    });

    // From the start, through the starboard door into the trunk, up its stair
    // forward into the island, and inboard out of the island's door.
    const UP_TO_DECK: [number, number][] = [
        [27.35, 19.1],                       // through the trunk door
        [27.35, 10.7],                       // up the stair to the corridor at its head
        [21.5, 10.7],                        // out of the island's door onto the deck
    ];

    it('walks from the ready room start up through the island onto the flight deck', () => {
        const c = pilot();
        const s = KUZ_READY_ROOM_START;
        c.place(s.x, s.z, s.heading, s.y);
        assert.ok(Math.abs(c.y - 8) < 0.01, `starts on the ready room floor: y ${c.y}`);
        let outAt = '';
        let indoors = true;
        assert.ok(follow(c, UP_TO_DECK, 120, p => {
            const now = kuzIndoors(p.x, p.y, p.z);
            if (indoors && !now) outAt = `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`;
            indoors = now;
        }), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 13.5) < 0.08, `on the flight deck: y ${c.y}`);
        assert.ok(!indoors && outAt !== '', 'out under the sky');
    });

    it('walks back in from the deck and down to the ready room', () => {
        const c = pilot();
        c.place(21.5, 10.7, Math.PI / 2, 13.5);
        const route = [...UP_TO_DECK].reverse().slice(1).concat([[25.4, 19.1]]) as [number, number][];
        assert.ok(follow(c, route, 120), `stuck at ${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`);
        assert.ok(Math.abs(c.y - 8) < 0.01, `back in the ready room: y ${c.y}`);
    });

    it('has a stand spot on the floor in front of every chair', () => {
        assert.equal(KUZ_SEATS.length, 16);
        for (const seat of KUZ_SEATS) {
            const s = seatStandSpot(seat);
            assert.ok(Math.abs(surface.floorAt(s.x, s.z, 8.3) - 8) < 0.01, `in front of ${seat.x}, ${seat.z}`);
        }
    });
});
