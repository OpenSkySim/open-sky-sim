/** Aircraft on a carrier's lifts, in the combat sim the game flies in, on the ship's own model (its .glb). */
import * as THREE from 'three';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { defaultFm2Config, fm2GroundRestHeight } from '../../physics/fm2/fm2AircraftConfig';
import { CombatSim } from '../../physics/sim/combatSim';
import { serializeWorld } from '../../physics/sim/serializedWorld';
import { AC, AC_STRIDE } from '../../physics/sim/simSnapshotCodec';
import { SimAircraftSpawn, SimControlInputs, SimFlightModelKind } from '../../physics/sim/simTypes';
import { Faction } from '../../weapons/combatant';
import { AircraftCollisionMesh } from './aircraftDef';
import { CarrierMeshCollider, CarrierSoup } from './carrierDeck';
import { KUZ_LEVEL_QUAT } from './carrierLevel';
import { LiftWalk, glbTriangles } from './carrierLiftWalk.test-setup';
import { CarrierMachinery, KUZ_DECK_AT_LIFT_Y, KUZ_LIFT_RISE_M, hangarFloorSoup } from './carrierMachinery';
import { CarrierBlock, outlineFromAbove } from '../../physics/sim/carrierBlocks';
import { WalkObstacle } from './pilotWalkController';
import { KUZ_HANGAR_FLOOR_Y } from './carrierParkedAircraft';

type Controls = Partial<Pick<SimControlInputs, 'throttle' | 'wheelBrakesApplied'>>;
interface Jet {
    setThrottle(throttle: number): void;
    setWheelBrakes(applied: boolean): void;
    belowDeck: boolean;
    model: { setCrashed(crashed: boolean): void };
}

const DT = 1 / 60;
const REST = fm2GroundRestHeight(defaultFm2Config);
/** The ship's height in the scene: far from 0, to catch a height taken for a scene one. */
const SHIP_Y = 30;
const SHIP_VZ = -11;

function soup(triangles: number[]): CarrierSoup {
    const box = new THREE.Box3().setFromArray(triangles);
    return { triangles, aabb: { min: box.min.toArray(), max: box.max.toArray() } };
}

/** The ship as the game's collider: turned level, her lifts apart. */
function shipCollider(glb: string, lifts: readonly LiftWalk[]): CarrierMeshCollider {
    const root = new THREE.Matrix4().makeRotationFromQuaternion(KUZ_LEVEL_QUAT.clone());
    const v = new THREE.Vector3();
    const turned = (keep: (name: string) => boolean) => {
        const t = glbTriangles(glb, keep);
        for (let i = 0; i < t.length; i += 3) v.fromArray(t, i).applyMatrix4(root).toArray(t, i);
        return soup(t);
    };
    // Only what the sim can find about the lifts, for speed: no upright faces, and none under the deck.
    const near = (box: THREE.Box3) => lifts.some(l => box.max.z > l.platform[0] - 12 && box.min.z < l.platform[1] + 12
        && (l.outX > 0 ? box.max.x > -2 : box.min.x < 2));
    const box = new THREE.Box3();
    const upright = (t: number[], i: number) =>
        Math.abs((t[i + 3] - t[i]) * (t[i + 8] - t[i + 2]) - (t[i + 5] - t[i + 2]) * (t[i + 6] - t[i])) < 1e-6;
    const nearLifts = (t: number[]) => {
        const out: number[] = [];
        for (let i = 0; i < t.length; i += 9) {
            box.setFromArray(t.slice(i, i + 9));
            if (box.max.y > 9 && !upright(t, i) && near(box)) {
                out.push(...t.slice(i, i + 9));
            }
        }
        return out;
    };
    return {
        originX: 0, originY: SHIP_Y, originZ: 0,
        ...soup(nearLifts(turned(n => !n.startsWith('lift_')).triangles)),
        lifts: lifts.map(l => ({
            ...turned(n => n.startsWith(`lift_${l.lift}`)),
            up: new THREE.Vector3(0, 1, 0).transformDirection(root).toArray(), rise: 0, fullRise: KUZ_LIFT_RISE_M,
        })),
        hangarFloor: hangarFloorSoup(root),
    };
}

/** The ship's lift doors, all shut or all open, as the sim is given them. */
function doorBlocks(glb: string, lifts: readonly LiftWalk[], shut: boolean): CarrierBlock[] {
    const machinery = new CarrierMachinery(lifts.map(l => {
        const name = `hdoor_${l.lift}_bay`;
        const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position',
            new THREE.Float32BufferAttribute(glbTriangles(glb, n => n.startsWith(name)), 3)));
        mesh.name = name;
        return mesh;
    }));
    if (shut) for (const l of lifts) machinery.toggle(`door_${l.lift}`);
    for (let i = 0; i < 11 * 60; i++) machinery.update(DT);
    const doors: WalkObstacle[] = [];
    machinery.doorObstacles(doors);
    assert.equal(doors.length, lifts.length);
    return doors.map(block);
}

function block(o: WalkObstacle): CarrierBlock {
    const at = new THREE.Vector3(o.x, o.level, o.z).applyQuaternion(KUZ_LEVEL_QUAT.clone());
    return { ...o, x: at.x, y: at.y, z: at.z, height: o.height ?? 0 };
}

/** The scene height, over the ship's, of what is at carrier-local (x, y, z): she is turned level. */
const levelAt = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(KUZ_LEVEL_QUAT.clone()).y;

/** A hull's underside, `long` ahead and behind the centre and `wide` to each side. */
function hull(long: number, wide: number): AircraftCollisionMesh {
    const y = -0.6;
    const triangles: number[] = [];
    for (let z = -long; z < long; z += 2) {
        triangles.push(-wide, y, z, wide, y, z, wide, y, z + 2, -wide, y, z, wide, y, z + 2, -wide, y, z + 2);
    }
    return { triangles, aabb: { min: [-wide, y, -long], max: [wide, y, long] } };
}

export function itCarriesAircraftOnLifts(glb: string, lifts: readonly LiftWalk[]): void {
    const collider = shipCollider(glb, lifts);
    const rises = lifts.map(() => 0);

    /** A sim with one aircraft, heading `heading`, its wheels at local height `y` (undefined: flying, as `spawn`). */
    const start = (model: SimFlightModelKind, rise: number, at: [number, number, number], heading: number,
        body = hull(6, 5), spawn: Partial<SimAircraftSpawn> = {}) => {
        const sim = new CombatSim();
        const set = (r: number) => sim.setCarrierLiftRises([rises.map(() => r)]);
        let shipZ = 0;
        sim.setWorld(serializeWorld([], [], [{
            center: new THREE.Vector3(0, 0, 60000), heading: 0, halfLength: 1500, halfWidth: 30,
        }], [], [{ ...collider, lifts: collider.lifts?.map(lift => ({ ...lift, rise })) }]));
        sim.setCarrierVelocity(0, 0, SHIP_VZ);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading);
        sim.addAircraft({
            // An AI's aircraft with no pilot: a player's flies on its own key presses.
            id: 'jet', faction: Faction.PLAYER, control: 'ai', model, aircraftConfig: defaultFm2Config,
            hitRadius: 10, maxHealth: 100, collision: body, enabled: true,
            spawn: {
                position: [at[0], SHIP_Y + levelAt(...at) + REST, at[2]], quaternion: [q.x, q.y, q.z, q.w],
                velocity: [0, 0, SHIP_VZ], landed: true, throttle: 0, airborne: false, ...spawn,
            },
        });
        const jet = (sim as unknown as { aircraft: Map<string, Jet> }).aircraft.get('jet')!;
        const state = () => {
            const s = sim.encodeSnapshotInto(undefined, undefined);
            const r = s.aircraft.subarray(0, AC_STRIDE);
            return {
                x: r[AC.posX], wheels: r[AC.posY] - SHIP_Y - REST, z: r[AC.posZ] - shipZ,
                crashed: r[AC.crashed] !== 0, landed: r[AC.landed] !== 0,
            };
        };
        const step = (controls: Controls = {}) => {
            shipZ += SHIP_VZ * DT;
            sim.setCarrierMeshOrigins([{ originX: 0, originY: SHIP_Y, originZ: shipZ }]);
            jet.setThrottle(controls.throttle ?? 0);
            jet.setWheelBrakes(controls.wheelBrakesApplied ?? false);
            sim.step(DT, {});
            return state();
        };
        /** Every lift from `from` up to `to` up in 12 s, eased as the machinery eases it. */
        const travel = (from: number, to: number, controls: Controls, each?: (rise: number, s: ReturnType<typeof state>) => void, stepsPerFrame = 1) => {
            for (let i = 1; i <= 720; i++) {
                const u = i / 720;
                const r = from + (to - from) * u * u * (3 - 2 * u);
                // The game says where the lift is once a frame.
                if (i % stepsPerFrame === 0 || i === 720) set(r);
                const s = step(controls);
                each?.(r, s);
            }
        };
        return { sim, jet, step, state, travel };
    };
    const centre = (l: LiftWalk): [number, number] => [l.outX, (l.door[0] + l.door[1]) / 2];
    const inboard = (l: LiftWalk) => Math.sign(l.inX - l.outX) * Math.PI / 2;
    const near = (a: number, b: number, tolerance: number, what: string) =>
        assert.ok(Math.abs(a - b) < tolerance, `${what}: ${a.toFixed(2)}, not ${b.toFixed(2)}`);

    for (const model of ['fm2', 'fm3'] as const) {
        it(`carries an aircraft down to the hangar and back up on every lift, engine idle or not (${model})`, () => {
            for (const l of lifts) {
                for (const controls of [{}, { throttle: 0.06, wheelBrakesApplied: true }]) {
                    const what = `${l.lift}, throttle ${'throttle' in controls ? 0.06 : 0}`;
                    const [x, z] = centre(l);
                    const t = start(model, KUZ_LIFT_RISE_M, [x, KUZ_DECK_AT_LIFT_Y, z], inboard(l));
                    for (let i = 0; i < 60; i++) t.step(controls);
                    const top = t.state();
                    near(top.wheels, levelAt(x, KUZ_DECK_AT_LIFT_Y, z), 0.4, `${what}: on the raised lift`);
                    const check = (rise: number, s: ReturnType<typeof t.state>) => {
                        assert.ok(!s.crashed, `${what}: wrecked at ${rise.toFixed(1)} m`);
                        assert.ok(s.landed, `${what}: off its wheels at ${rise.toFixed(1)} m`);
                        near(s.wheels, levelAt(s.x, KUZ_HANGAR_FLOOR_Y + rise, z), 0.4, `${what}: wheels at rise ${rise.toFixed(1)}`);
                    };
                    t.travel(KUZ_LIFT_RISE_M, 0, controls, check);
                    t.travel(0, KUZ_LIFT_RISE_M, controls, check);
                    near(t.state().wheels, top.wheels, 0.1, `${what}: back up`);
                    near(t.state().z, z, 1, `${what}: along the ship`);
                }
            }
        });

        it(`lets an aircraft taxi between the deck and a raised lift, and the hangar and a lowered one (${model})`, () => {
            for (const l of lifts) {
                for (const [rise, level] of [[KUZ_LIFT_RISE_M, KUZ_DECK_AT_LIFT_Y], [0, KUZ_HANGAR_FLOOR_Y]]) {
                    const [x, z] = centre(l);
                    const t = start(model, rise, [x, level, z], inboard(l));
                    let s = t.state();
                    const inX = (l.inX + l.outX) / 2 + (l.inX - l.outX) * 0.45;
                    for (let i = 0; i < 40 * 60 && Math.abs(s.x - x) < Math.abs(inX - x); i++) {
                        s = t.step({ throttle: 0.6 });
                        assert.ok(!s.crashed, `${l.lift} at ${level}: wrecked at x ${s.x.toFixed(1)}`);
                        // Her deck falls away some 0.4 m inboard of the Kuznetsov's aft lift.
                        near(s.wheels, levelAt(s.x, level, z), level === KUZ_DECK_AT_LIFT_Y ? 0.7 : 0.4, `${l.lift}: wheels at x ${s.x.toFixed(1)}`);
                    }
                    near(s.x, inX, 1, `${l.lift} at ${level}: taxied inboard`);
                }
            }
        });

        it(`leaves an aircraft that overhangs the deck on the deck when the lift goes down (${model})`, () => {
            const l = lifts[0];
            const [x, z] = centre(l);
            // Along the ship, longer than the lift: nose and tail over the deck and its edge.
            const t = start(model, KUZ_LIFT_RISE_M, [Math.sign(x) * 26, KUZ_DECK_AT_LIFT_Y, z], 0, hull(16, 3));
            t.travel(KUZ_LIFT_RISE_M, 0, {}, (rise, s) => {
                assert.ok(!s.crashed, `wrecked at ${rise.toFixed(1)} m`);
                // Its belly settles onto the deck's edge, its wheels hanging below.
                near(s.wheels, levelAt(s.x, KUZ_DECK_AT_LIFT_Y, z), 2.8, `held by the deck at rise ${rise.toFixed(1)}`);
            });
        });

        it(`carries an aircraft at 3 frames a second, the lift moving in jumps (${model})`, () => {
            const l = lifts[0];
            const [x, z] = centre(l);
            for (const throttle of [0, 0.06]) {
                const t = start(model, KUZ_LIFT_RISE_M, [x, KUZ_DECK_AT_LIFT_Y, z], inboard(l));
                const alive = (rise: number, s: ReturnType<typeof t.state>) =>
                    assert.ok(!s.crashed, `throttle ${throttle}: wrecked at ${rise.toFixed(1)} m`);
                t.travel(KUZ_LIFT_RISE_M, 0, { throttle, wheelBrakesApplied: true }, alive, 20);
                for (let i = 0; i < 60; i++) t.step({ throttle, wheelBrakesApplied: true });
                near(t.state().wheels, levelAt(x, KUZ_HANGAR_FLOOR_Y, z), 0.4, `throttle ${throttle}: down`);
                t.travel(0, KUZ_LIFT_RISE_M, { throttle, wheelBrakesApplied: true }, alive, 20);
                for (let i = 0; i < 60; i++) t.step({ throttle, wheelBrakesApplied: true });
                near(t.state().wheels, levelAt(x, KUZ_DECK_AT_LIFT_Y, z), 0.4, `throttle ${throttle}: up`);
            }
        });

        it(`takes a wreck down with the lift (${model})`, () => {
            const l = lifts[0];
            const [x, z] = centre(l);
            const t = start(model, KUZ_LIFT_RISE_M, [x, KUZ_DECK_AT_LIFT_Y, z], inboard(l));
            for (let i = 0; i < 60; i++) t.step();
            t.jet.model.setCrashed(true);
            t.travel(KUZ_LIFT_RISE_M, 0, {});
            near(t.state().wheels, levelAt(x, KUZ_HANGAR_FLOOR_Y, z), 0.4, 'wreck');
        });
    }

    for (const model of ['fm2', 'fm3'] as const) {
        it(`stops a taxiing aircraft at a shut door, from the hangar and from the lift (${model})`, () => {
            const shut = doorBlocks(glb, lifts, true), open = doorBlocks(glb, lifts, false);
            for (const l of lifts) {
                const z = centre(l)[1];
                for (const [fromX, toX] of [[l.inX, l.outX], [l.outX, l.inX]]) {
                    const out = Math.sign(toX - fromX);
                    const what = `${l.lift} from x ${fromX}`;
                    const taxi = (doors: CarrierBlock[]) => {
                        const t = start(model, 0, [fromX, KUZ_HANGAR_FLOOR_Y, z], out * Math.PI / 2);
                        t.sim.setCarrierBlocks(doors);
                        // Down there already: it came in by a lift.
                        t.jet.belowDeck = true;
                        let s = t.state();
                        for (let i = 0; i < 25 * 60 && (toX - s.x) * out > 6; i++) {
                            s = t.step({ throttle: 0.6 });
                            assert.ok(!s.crashed, `${what}: wrecked at x ${s.x.toFixed(1)}`);
                        }
                        return s;
                    };
                    const door = shut[lifts.indexOf(l)];
                    // Its nose, 6 m ahead, at the door's face, or a corner of it if it has turned a little.
                    const gap = (door.x - taxi(shut).x) * out - door.halfWidth - 6;
                    assert.ok(gap > -0.2 && gap < 1.2, `${what}: ${gap.toFixed(2)} m from the shut door`);
                    assert.ok((toX - taxi(open).x) * out <= 6, `${what}: not through the open door`);
                }
            }
        });

        it(`stops a taxiing aircraft at a parked one, and wrecks a fast one (${model})`, () => {
            const l = lifts[0];
            const z = centre(l)[1];
            const out = Math.sign(l.outX - l.inX);
            const parked = block({ x: l.inX - out * 11, z, heading: 0.1, halfWidth: 2, halfLength: 9, level: KUZ_HANGAR_FLOOR_Y, height: 5 });
            const run = (speed: number) => {
                const t = start(model, 0, [l.inX, KUZ_HANGAR_FLOOR_Y, z], inboard(l), hull(6, 5), { velocity: [-out * speed, 0, SHIP_VZ] });
                t.sim.setCarrierBlocks([parked]);
                t.jet.belowDeck = true;
                let s = t.state();
                for (let i = 0; i < 25 * 60 && !s.crashed; i++) s = t.step({ throttle: 0.6 });
                return s;
            };
            const s = run(0);
            assert.ok(!s.crashed, 'wrecked at a taxi');
            const gap = (s.x - parked.x) * out - 2 - 6;
            assert.ok(gap > -0.5 && gap < 2, `stopped ${gap.toFixed(2)} m from it`);
            assert.ok(run(25).crashed, 'not wrecked at speed');
        });
    }

    it('wrecks an aircraft that taxies into a hangar wall, down there', () => {
        const l = lifts[0];
        const z = centre(l)[1] + 25;
        const out = Math.sign(l.outX - l.inX);
        // Beside the doorway, no collision mesh of its own: known by its outline alone.
        const t = start('fm2', 0, [l.inX, KUZ_HANGAR_FLOOR_Y, z], out * Math.PI / 2);
        t.sim.setCollision('jet', undefined);
        t.sim.setAircraftOutline('jet', outlineFromAbove(hull(6, 5)));
        t.jet.belowDeck = true;
        let s = t.state();
        for (let i = 0; i < 25 * 60 && !s.crashed; i++) s = t.step({ throttle: 0.6 });
        assert.ok(s.crashed, `through the wall, now at x ${s.x.toFixed(1)}`);
        near(s.wheels, levelAt(s.x, KUZ_HANGAR_FLOOR_Y, z), 0.6, 'still on the hangar floor');
    });

    it('still wrecks an aircraft flown into the ship\'s side at a lowered lift', () => {
        const l = lifts[0];
        const [x, z] = centre(l);
        const away = Math.sign(x);
        const t = start('fm2', 0, [x + away * 60, KUZ_HANGAR_FLOOR_Y + 1.5, z], inboard(l), hull(6, 5),
            { velocity: [-away * 90, 0, SHIP_VZ], landed: false, airborne: true, throttle: 0.5 });
        let crashed = false;
        for (let i = 0; i < 90 && !crashed; i++) crashed = t.step({ throttle: 0.5 }).crashed;
        assert.ok(crashed, `through the ship, now at x ${t.state().x}`);
    });
}
