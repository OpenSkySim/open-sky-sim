import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import type { LODHelper } from '../../render/helpers';
import { GearStruts } from './gearStruts';
import { newSurfaceInputs } from './surfaceInputs';

function setup() {
    const wheel = new THREE.Object3D(), link = new THREE.Object3D();
    wheel.position.set(0, -2, 0);
    link.position.set(0, 0, 0);
    const gear = {
        isAtClipEnd: true, beforePlayback: undefined as (() => void) | undefined,
        nodeMeshes: (n: string) => n === 'Wheel' ? [wheel] : n === 'Link' ? [link] : [],
    };
    const struts = new GearStruts(gear as unknown as LODHelper, [{
        leg: 'left', stroke: 0.4, parts: [
            { node: 'Wheel', travel: [0, 0.4, 0] },
            { node: 'Link', travel: [0, 0, 0], pin: [0, -1, 0], axis: [1, 0, 0], angles: [0, Math.PI / 4, Math.PI / 2] },
        ],
    }]);
    return { wheel, link, gear, struts };
}

describe('GearStruts', () => {
    it('raises the wheel by the leg\'s compression, up to its stroke, and lets it down again', () => {
        const { wheel, struts } = setup();
        const inp = newSurfaceInputs();
        inp.strutLeft = 0.1;
        struts.apply(inp);
        struts.apply(inp);
        assert.ok(Math.abs(wheel.position.y + 1.9) < 1e-9);
        inp.strutLeft = 1;
        struts.apply(inp);
        assert.ok(Math.abs(wheel.position.y + 1.6) < 1e-9);
        inp.strutLeft = 0;
        struts.apply(inp);
        assert.equal(wheel.position.y, -2);
    });

    it('moves only the leg that is loaded', () => {
        const { wheel, struts } = setup();
        const inp = newSurfaceInputs();
        inp.strutRight = 0.3;
        struts.apply(inp);
        assert.equal(wheel.position.y, -2);
    });

    it('turns a link about its pin', () => {
        const { link, struts } = setup();
        const inp = newSurfaceInputs();
        inp.strutLeft = 0.4;
        struts.apply(inp);
        assert.ok(link.position.distanceTo(new THREE.Vector3(0, -1, 1)) < 1e-6);
    });

    it('gives the meshes back to the gear clip before it plays, and stays off them while it does', () => {
        const { wheel, gear, struts } = setup();
        const inp = newSurfaceInputs();
        inp.strutLeft = 0.2;
        struts.apply(inp);
        gear.beforePlayback!();
        assert.equal(wheel.position.y, -2);
        gear.isAtClipEnd = false;
        struts.apply(inp);
        assert.equal(wheel.position.y, -2);
    });
});
