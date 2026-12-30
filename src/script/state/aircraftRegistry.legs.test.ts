import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { defaultFm2Config, fm2GroundRestHeight, gearStance, legSprings } from '../physics/fm2/fm2AircraftConfig';
import { fitGearPoints, gearForLegs } from '../physics/fm2/gearFit';
import { Fm2FlightModel } from '../physics/model/fm2FlightModel';
import { Fm3FlightModel } from '../physics/model/fm3FlightModel';
import { flightConfig, ownLegs } from './aircraftRegistry';

describe('a pack that says how high it stands', () => {
    it('flies the default aircraft on legs of that length', () => {
        const config = ownLegs(2.225)!;
        assert.equal(fm2GroundRestHeight(config), 2.225);
        assert.equal(config.geometry, defaultFm2Config.geometry);
        // The legs fitted to its drawn wheels keep the length.
        const wheel = (x: number, z: number) => [x, -2.2, z, x + 0.1, -2.2, z, x, -2.2, z + 0.1];
        const fitted = fitGearPoints([...wheel(0, 3), ...wheel(-2, -3), ...wheel(2, -3)], config.gear)!;
        assert.ok(fitted.every(p => p[1] === -2.225));
    });

    it('stays on the default config at the default height or without one', () => {
        assert.equal(ownLegs(2), undefined);
        assert.equal(ownLegs(undefined), undefined);
    });

    it('keeps the stiff legs of every other aircraft', () => {
        const g = defaultFm2Config.gear;
        assert.deepEqual(legSprings(g, 13608), { stiffness: g.points.map(() => g.stiffness), damping: g.points.map(() => g.damping) });
    });
});

const strut = { strutNose: 0, strutLeft: 0, strutRight: 0 };
const SU33_LEGS: [number, number, number][] = [[0, -2.225, 2.31], [-2.24, -2.225, -3.66], [2.24, -2.225, -3.66]];

function su33Config() {
    const config = ownLegs(2.225, 0.15, [{ leg: 'nose', stroke: 0.4, parts: [] }])!;
    return { ...config, gear: gearForLegs(config.gear, SU33_LEGS, config.inertia) };
}

for (const [name, make] of [['FM2', () => new Fm2FlightModel(su33Config())], ['FM3', () => new Fm3FlightModel(su33Config())]] as const) {
    describe(`sprung legs, ${name}`, () => {
        it('sink level under the parked aircraft by the sag', () => {
            const model = make();
            model.reset();
            model.position.set(0, 2.225, 0);
            model.setThrottle(0);
            for (let i = 0; i < 10 * 120; i++) model.update(1 / 120);
            const s = model.getStrutCompression({ ...strut });
            for (const v of Object.values(s)) assert.ok(Math.abs(v - 0.15) < 0.02, JSON.stringify(s));
            assert.ok(Math.abs(model.position.y - 2.075) < 0.02, `stands at ${model.position.y.toFixed(3)} m`);
        });

        it('can be let down onto its struts at once, and stays there', () => {
            const model = make();
            model.reset();
            model.position.set(0, 2.225, 0);
            model.setThrottle(0);
            model.settleOnStruts();
            model.settleOnStruts();
            model.snapPhysicsState();
            assert.ok(Math.abs(model.position.y - 2.075) < 1e-6);
            for (let i = 0; i < 120; i++) model.update(1 / 120);
            assert.ok(Math.abs(model.position.y - 2.075) < 0.02, `stands at ${model.position.y.toFixed(3)} m`);
        });

        for (const sink of [1, 3, 5, 7]) {
            it(`give more at a ${sink} m/s touchdown and settle again`, t => {
                const model = make();
                model.reset();
                model.position.set(0, 2.3, 0);
                model.velocityVector = new THREE.Vector3(0, -sink, 65);
                model.setLandingGearDeployed(true);
                model.setThrottle(0);
                const s = { ...strut };
                let most = 0;
                for (let i = 0; i < 40 * 120; i++) {
                    if (i === 240) model.setWheelBrakes(true);
                    model.update(1 / 120);
                    most = Math.max(most, model.getStrutCompression(s).strutLeft);
                }
                t.diagnostic(`main strut gave ${most.toFixed(3)} m, settled at ${s.strutLeft.toFixed(3)} m, y ${model.position.y.toFixed(3)}`);
                assert.equal(model.isCrashed(), false);
                assert.ok(most > s.strutLeft + (sink > 1 ? 0.05 : 0) && most <= 0.4);
                assert.ok(Math.abs(s.strutLeft - 0.15) < 0.02);
            });
        }
    });
}

describe('a pack whose nose leg is drawn shorter', () => {
    const wheel = (x: number, y: number, z: number) => [x, y, z, x + 0.1, y, z, x, y, z + 0.1];
    const drawn = [...wheel(0, -2.115, 2.3), ...wheel(-2.24, -2.235, -3.66), ...wheel(2.24, -2.235, -3.66)];
    const config = ownLegs(2.225, 0.15, [{ leg: 'nose', stroke: 0.4, parts: [] }], true)!;
    const points = fitGearPoints(drawn, config.gear)!;

    it('keeps the drawn difference and the mains rest height', () => {
        assert.ok(Math.abs(points[0][1] - -2.105) < 1e-9, `nose at ${points[0][1]}`);
        assert.equal(points[1][1], -2.225);
        assert.equal(points[2][1], -2.225);
        const { pitch } = gearStance(points);
        assert.ok(Math.abs(pitch - -Math.atan(0.12 / 5.96)) < 1e-3, `pitch ${pitch}`);
    });

    it('leaves a level aircraft level', () => {
        assert.deepEqual(gearStance(SU33_LEGS), { height: 2.225, pitch: 0 });
    });

    const legs = () => ({ ...config, gear: gearForLegs(config.gear, points, config.inertia) });
    for (const [name, make] of [['FM2', () => new Fm2FlightModel(legs())], ['FM3', () => new Fm3FlightModel(legs())]] as const) {
        for (const settle of [false, true]) {
            it(`stands nose down on all three wheels, ${name}${settle ? ', set down at once' : ''}`, () => {
                const model = make();
                model.reset();
                model.position.set(0, 2.225, 0);
                model.setThrottle(0);
                if (settle) {
                    model.settleOnStruts();
                    model.settleOnStruts();
                    model.snapPhysicsState();
                }
                for (let i = 0; i < 10 * 120; i++) model.update(1 / 120);
                const s = model.getStrutCompression({ ...strut });
                for (const v of Object.values(s)) assert.ok(Math.abs(v - 0.15) < 0.03, JSON.stringify(s));
                const up = new THREE.Vector3(0, 0, 1).applyQuaternion(model.quaternion).y;
                assert.ok(Math.abs(Math.asin(up) - gearStance(points).pitch) < 0.006, `pitched ${Math.asin(up)}`);
            });
        }
    }
});

describe('a pack that vectors its thrust', () => {
    it('flies with its nozzle surfaces as the nozzles', () => {
        const nozzle = {
            role: 'nozzleLeft', path: 'n.glb', pivot: [1.2, 0, -8.5], axis: [1, 0, 0],
            control: 'nozzleLeft', sign: 1, rangeRad: 0.26,
        };
        const manifest = { thrustVectoring: true, surfaces: [nozzle, { ...nozzle, role: 'rudderLeft' }] };
        const config = flightConfig(manifest as unknown as Parameters<typeof flightConfig>[0])!;
        assert.equal(config.vectoring?.length, 1);
        assert.equal(config.geometry, defaultFm2Config.geometry);
        assert.equal(flightConfig({ surfaces: [nozzle] } as unknown as Parameters<typeof flightConfig>[0]), undefined);
    });
});
