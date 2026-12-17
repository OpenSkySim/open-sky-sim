import * as THREE from 'three';
import assert from 'node:assert';
import { describe, it } from 'node:test';
import { HANGAR_LAMPS, LAMP_PARS_FRAGMENT, LAMP_PARS_VERTEX, LAMP_UNIFORMS, hangarLampReach, hangarLampShade, setLampCarrier, setLampOrigin } from './lamps';

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const STARBOARD = new THREE.Vector3(1, 0, 0);
/** Mid-hangar, 1.5 m above the floor: a parked jet's back. */
const MID = new THREE.Vector3(HANGAR_LAMPS.x0 + 2 * HANGAR_LAMPS.dx, 5.7, HANGAR_LAMPS.z0 + 17.25 * HANGAR_LAMPS.dz);

describe('hangar lamps', () => {
    it('gives full light to a face turned up mid-hangar', () => {
        // All but the little skylight a face loses for the panels off to its sides.
        assert.ok(Math.abs(hangarLampShade(MID, UP) - 1) < 0.02, `${hangarLampShade(MID, UP)}`);
    });

    it('lights faces turned up more than sides, and sides more than undersides', () => {
        const up = hangarLampShade(MID, UP);
        const side = hangarLampShade(MID, STARBOARD);
        const under = hangarLampShade(MID, DOWN);
        assert.ok(up > side && side > under, `${up} > ${side} > ${under}`);
        // An underside has only the light bounced about the hangar.
        assert.ok(under > 0.3, `${under}`);
    });

    it('is nearly even under the grid of panels, and dimmer by the walls', () => {
        const at = (x: number, z: number) => hangarLampShade(new THREE.Vector3(x, 5.7, z), UP);
        const under = at(HANGAR_LAMPS.x0 + 2 * HANGAR_LAMPS.dx, MID.z);
        const between = at(HANGAR_LAMPS.x0 + 2.5 * HANGAR_LAMPS.dx, MID.z + HANGAR_LAMPS.dz / 2);
        assert.ok(Math.abs(under - between) < 0.15, `${under} against ${between}`);
        assert.ok(at(-7.5, MID.z) < 0.85 * under, 'by the port wall');
        assert.ok(at(MID.x, -54.5) < 0.85 * under, 'at the forward end');
    });

    it('grows brighter nearer the panels', () => {
        const low = hangarLampShade(new THREE.Vector3(MID.x, 4.3, MID.z), UP);
        const high = hangarLampShade(new THREE.Vector3(MID.x, 9.5, MID.z), UP);
        assert.ok(high > low, `${high} > ${low}`);
    });

    it('fades out through the forward lift door onto the lift', () => {
        let last = Infinity;
        for (let x = 14; x <= 34; x += 2) {
            const shade = hangarLampShade(new THREE.Vector3(x, 5.7, -43), UP);
            assert.ok(shade < last, `x ${x}: ${shade} after ${last}`);
            last = shade;
        }
        assert.ok(last < 0.3, `out on the lift: ${last}`);
    });

    it('reaches the hangar and its lift doorways, not the ready room or the deck', () => {
        assert.strictEqual(hangarLampReach(MID), 1);
        assert.strictEqual(hangarLampReach(new THREE.Vector3(21, 5.7, -43)), 1, 'the forward doorway');
        assert.strictEqual(hangarLampReach(new THREE.Vector3(30, 5.7, 54)), 1, 'the aft lift, lowered');
        assert.strictEqual(hangarLampReach(new THREE.Vector3(25.4, 8.0, 16.6)), 0, 'the ready room');
        assert.strictEqual(hangarLampReach(new THREE.Vector3(5, 14.5, 0)), 0, 'the flight deck');
        const edge = hangarLampReach(new THREE.Vector3(18.55, 5.7, -20));
        assert.ok(edge > 0 && edge < 1, `the personnel door: ${edge}`);
    });

    it('takes a camera-relative position back to the carrier', () => {
        const carrier = new THREE.Vector3(1000, -4, -2500);
        const turned = new THREE.Quaternion().setFromAxisAngle(UP, 0.7);
        const camera = new THREE.Vector3(1010, 3, -2520);
        const local = new THREE.Vector3(5, 5.7, -43);
        const world = local.clone().applyQuaternion(turned).add(carrier);

        setLampCarrier(carrier, turned);
        setLampOrigin(camera);
        const back = world.clone().sub(camera).applyMatrix4(LAMP_UNIFORMS.uLampFrame.value);
        assert.ok(back.distanceTo(local) < 1e-6, `${back.toArray()}`);
        setLampOrigin(new THREE.Vector3());
        setLampCarrier(new THREE.Vector3(), undefined);
    });

    it('writes plain GLSL numbers', () => {
        for (const glsl of [LAMP_PARS_VERTEX, LAMP_PARS_FRAGMENT]) {
            assert.ok(!/NaN|undefined|Infinity|- -|e[-+]\d/.test(glsl), glsl);
        }
    });
});
