import * as THREE from 'three';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CarrierWalkSurface } from './carrierWalkSurface';
import { KUZ_CREW_SPOTS, pickPoint, pickStandingPilot } from './pilotCrew';
import { KUZ_SEATS, nearestSeat, sameSeat, seatStandSpot } from './pilotSeats';

// As in carrierReadyRoomWalk.test.ts.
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

const ray = (from: THREE.Vector3, to: THREE.Vector3) => ({ origin: from, direction: to.clone().sub(from).normalize() });

describe('the pilots aboard', () => {
    it('picks the pilot the pointer is on: head, chest or boots, the nearer of two in line', () => {
        const feet = [new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, 20), new THREE.Vector3(3, 0, 10)];
        const eye = new THREE.Vector3(0, 1.6, 0);
        for (const y of [0.05, 1, 1.75]) {
            const r = ray(eye, new THREE.Vector3(0, y, 10));
            assert.equal(pickStandingPilot(r.origin, r.direction, feet), 0, `at ${y} m`);
        }
        const side = ray(eye, new THREE.Vector3(3.2, 1.2, 10));
        assert.equal(pickStandingPilot(side.origin, side.direction, feet), 2);
        // Above a head, beside a shoulder, behind the camera: none.
        for (const at of [new THREE.Vector3(0, 2.2, 10), new THREE.Vector3(1.5, 1.2, 10)]) {
            const r = ray(eye, at);
            assert.equal(pickStandingPilot(r.origin, r.direction, feet.slice(0, 2)), -1, at.toArray().join());
        }
        const back = ray(new THREE.Vector3(0, 1, 15), new THREE.Vector3(0, 1, 30));
        assert.equal(pickStandingPilot(back.origin, back.direction, [feet[0]]), -1);
        // From above, looking down on a head.
        const down = ray(new THREE.Vector3(0, 6, 10), new THREE.Vector3(0, 0, 10));
        assert.equal(pickStandingPilot(down.origin, down.direction, feet), 0);
    });

    it('picks a point (a seated pilot) within its radius, ahead only', () => {
        const pts = [new THREE.Vector3(0, 2, 10)];
        assert.equal(pickPoint(new THREE.Vector3(), new THREE.Vector3(0, 2, 10).normalize(), pts, 0.5), 0);
        assert.equal(pickPoint(new THREE.Vector3(), new THREE.Vector3(1, 2, 10).normalize(), pts, 0.5), -1);
        assert.equal(pickPoint(new THREE.Vector3(), new THREE.Vector3(0, -2, -10).normalize(), pts, 0.5), -1);
    });

    it('stands every pilot on an open floor of the real carrier (assets/kuz.glb), clear of each other, or seats them', () => {
        const surface = new CarrierWalkSurface(glbTriangles('assets/kuz.glb'));
        for (const spot of KUZ_CREW_SPOTS) {
            // A seated pilot gets up in front of the seat, which must be one of the chairs.
            if (spot.seated) assert.ok(KUZ_SEATS.some(seat => sameSeat(spot, seat)), `${spot.x}, ${spot.z}: a seat`);
            const s = spot.seated ? seatStandSpot(spot) : spot;
            const at = `${s.x}, ${s.y}, ${s.z}`;
            assert.ok(Math.abs(surface.floorAt(s.x, s.z, s.y + 0.3) - s.y) < 0.05, `${at}: on the floor`);
            // Between the rows of chairs: room only along the row, out to an aisle.
            if (spot.seated) continue;
            for (let k = 0; k < 8; k++) {
                const a = k * Math.PI / 4;
                assert.ok(!surface.blocked(s.x, s.z, s.x + 0.4 * Math.sin(a), s.z + 0.4 * Math.cos(a), s.y), `${at}: room to stand`);
            }
        }
        for (let i = 0; i < KUZ_CREW_SPOTS.length; i++) {
            for (let j = i + 1; j < KUZ_CREW_SPOTS.length; j++) {
                const a = KUZ_CREW_SPOTS[i], b = KUZ_CREW_SPOTS[j];
                assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > 2, `${i} and ${j} apart`);
            }
        }
    });

    it('puts every seat on a ready room chair, with room to stand up in front of it and step out along the row', () => {
        const surface = new CarrierWalkSurface(glbTriangles('assets/kuz.glb'));
        assert.equal(KUZ_SEATS.length, 20);
        for (const seat of KUZ_SEATS) {
            const at = `${seat.x}, ${seat.z}`;
            // The chair's cushion, 0.52 m up, under the thighs just in front of the hips.
            const cushion = surface.floorAt(seat.x, seat.z - 0.15, seat.y + 1);
            assert.ok(Math.abs(cushion - (seat.y + 0.52)) < 0.03, `${at}: a cushion at ${cushion}`);
            const stand = seatStandSpot(seat);
            assert.ok(Math.abs(surface.floorAt(stand.x, stand.z, stand.y + 0.3) - stand.y) < 0.05, `${at}: the floor in front`);
            // Between it and the row ahead: room to step along the row, out to an aisle.
            for (const side of [-1, 1]) {
                assert.ok(!surface.blocked(stand.x, stand.z, stand.x + side * 0.4, stand.z, stand.y), `${at}: room along the row`);
            }
        }
    });

    it('offers the seat whose front the pilot stands at, and not a taken one', () => {
        const seat = KUZ_SEATS[5];
        const stand = seatStandSpot(seat);
        assert.equal(nearestSeat(KUZ_SEATS, stand.x, stand.y, stand.z, 0.5), seat);
        assert.notEqual(nearestSeat(KUZ_SEATS, stand.x, stand.y, stand.z, 1.2, s => s === seat), seat);
        assert.equal(nearestSeat(KUZ_SEATS, stand.x, stand.y + 4, stand.z, 1.2), undefined, 'not from the deck below');
    });
});
