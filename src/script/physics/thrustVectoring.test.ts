import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { defaultFm2Config, Fm2AircraftConfig } from './fm2/fm2AircraftConfig';
import { Fm2FlightModel } from './model/fm2FlightModel';
import { Fm3FlightModel } from './model/fm3FlightModel';
import { ThrustNozzle, vectorPitch, vectoredThrust } from './thrustVectoring';

/** The Su-27KUB's joints: 15° about hinges canted 32°. */
const nozzle = (side: 1 | -1): ThrustNozzle => ({
    pivot: [1.209 * side, -0.09, -8.55],
    axis: [0.848, -0.53 * side, 0],
    control: side > 0 ? 'nozzleLeft' : 'nozzleRight',
    sign: 1, rangeRad: 0.2618, curve: [0, 1],
});
const NOZZLES = [nozzle(1), nozzle(-1)];
const vectored: Fm2AircraftConfig = { ...defaultFm2Config, vectoring: NOZZLES };

function thrust(pitch: number, roll: number) {
    const force = new Float64Array(3), moment = new Float64Array(3);
    vectoredThrust(NOZZLES, pitch, roll, 100000, force, moment);
    return { force, moment };
}

describe('vectored thrust', () => {
    it('adds nothing with the nozzles straight', () => {
        const { force, moment } = thrust(0, 0);
        assert.ok([...force, ...moment].every(v => v === 0));
    });

    it('pushes the tail down for aft stick, without a side force', () => {
        const { force, moment } = thrust(1, 0);
        assert.ok(force[1] < -20000);
        assert.ok(Math.abs(force[0]) < 1);
        // Body x is left, so nose up is a negative moment about it.
        assert.ok(moment[0] < -150000);
    });

    it('rolls and yaws right for right stick', () => {
        const { moment } = thrust(0, 1);
        assert.ok(moment[2] > 2000, 'right roll');
        assert.ok(moment[1] < 0, 'nose right');
        assert.ok(Math.abs(moment[0]) < 100);
    });

    it('goes no further than full travel', () => {
        assert.ok(thrust(1, 1).force[1] > thrust(1, 0).force[1]);
        assert.deepEqual([...thrust(2, 0).force], [...thrust(1, 0).force]);
    });
});

describe('the angle-of-attack limiter', () => {
    const rad = (deg: number) => deg * Math.PI / 180;

    it('takes the nose-up push away near the limit, and only that', () => {
        assert.equal(vectorPitch(1, rad(10), true), 1);
        assert.equal(vectorPitch(1, rad(30), true), 0);
        assert.equal(vectorPitch(-1, rad(30), true), -1);
        assert.equal(vectorPitch(1, rad(30), false), 1);
    });

    it('lets the nose come down again after a slow pull (FM2)', () => {
        const model = new Fm2FlightModel(vectored);
        turned(model, 90, 1, 0, 3);
        model.setPitch(0);
        for (let i = 0; i < 4 * 120; i++) model.update(1 / 120);
        assert.ok(Math.abs(model.getAngleOfAttack()) < rad(10), `${model.getAngleOfAttack() / rad(1)}°`);
    });
});

/** Angle the nose has turned through after `seconds` of the given stick, slow and at full power. */
function turned(model: Fm2FlightModel | Fm3FlightModel, speed: number, pitch: number, roll: number, seconds: number): number {
    model.reset();
    model.position.set(0, 4000, 0);
    model.velocityVector = new THREE.Vector3(0, 0, speed);
    model.setLanded(false);
    model.setLandingGearDeployed(false);
    model.setThrottle(1);
    model.syncEffectiveThrottle();
    model.snapPhysicsState();
    model.setPitch(pitch);
    model.setRoll(roll);
    const start = model.quaternion.clone();
    for (let i = 0; i < seconds * 120; i++) model.update(1 / 120);
    assert.ok(!model.isCrashed() && Number.isFinite(model.position.y));
    return start.angleTo(model.quaternion);
}

describe('a vectoring aircraft', () => {
    it('raises its nose faster when slow (FM2)', () => {
        const plain = turned(new Fm2FlightModel(), 110, 1, 0, 1.5);
        const tvc = turned(new Fm2FlightModel(vectored), 110, 1, 0, 1.5);
        assert.ok(tvc > plain * 1.02, `${tvc} vs ${plain}`);
    });

    it('raises its nose faster when slow (FM3)', () => {
        const plain = turned(new Fm3FlightModel(), 110, 1, 0, 0.7);
        const tvc = turned(new Fm3FlightModel(vectored), 110, 1, 0, 0.7);
        assert.ok(tvc > plain * 1.02, `${tvc} vs ${plain}`);
    });
});
