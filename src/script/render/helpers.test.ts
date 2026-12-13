import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describe, it } from 'node:test';
import { Model } from '../scene/models/models';
import { getLodLevel, LODHelper, resolveLodLevel } from './helpers';

function modelWithLodLevels(populated: boolean[]): Model {
    return {
        lod: populated.map(hasGeometry => ({
            flats: hasGeometry ? [new THREE.Mesh()] : [],
            volumes: hasGeometry ? [new THREE.Mesh()] : [],
        })),
        animations: [],
        maxSize: 16,
        center: new THREE.Vector3(),
    };
}

describe('resolveLodLevel', () => {
    it('falls back to LOD 0 when higher levels are empty placeholders', () => {
        const model = modelWithLodLevels([true, false, false, false, false, false]);
        assert.equal(resolveLodLevel(model, 3), 0);
    });

    it('uses the requested level when it has geometry', () => {
        const model = modelWithLodLevels([true, true, true]);
        assert.equal(resolveLodLevel(model, 2), 2);
    });

    it('walks down to the nearest populated level', () => {
        const model = modelWithLodLevels([true, false, true]);
        assert.equal(resolveLodLevel(model, 2), 2);
        assert.equal(resolveLodLevel(model, 1), 0);
    });

    it('culls when the request is beyond the coarsest authored LOD', () => {
        const model = modelWithLodLevels([true, true, true]);
        assert.equal(resolveLodLevel(model, 3), -1);
    });

    it('keeps single-populated imports visible beyond the placeholder LOD count', () => {
        const model = modelWithLodLevels([true, false, false, false, false, false]);
        assert.equal(resolveLodLevel(model, 6), 0);
        assert.equal(resolveLodLevel(model, 99), 0);
    });

    it('culls when every level is empty', () => {
        const model = modelWithLodLevels([false, false]);
        assert.equal(resolveLodLevel(model, 0), -1);
    });
});

describe('getLodLevel + resolveLodLevel (imported aircraft)', () => {
    it('keeps single-LOD mod aircraft visible at long range', () => {
        const model = modelWithLodLevels([true, false, false, false, false, false]);
        const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 40000);
        camera.position.set(0, 500, 0);
        const position = new THREE.Vector3(0, 500, 8000);
        const scale = new THREE.Vector3(1, 1, 1);
        const requested = getLodLevel(position, scale, 320, camera, model.maxSize);
        const lodCount = model.lod.length;
        const forced = lodCount === 0 ? 0 : Math.min(requested, lodCount - 1);
        assert.equal(resolveLodLevel(model, forced), 0);
        assert.equal(resolveLodLevel(model, requested), 0);
    });
});

describe('LODHelper.setHideStaticAtClipStart', () => {
    /** A gear-like model: one door a clip swings, one bay mesh nothing moves. */
    function gearModel(): { model: Model; door: THREE.Mesh; bay: THREE.Mesh } {
        const door = new THREE.Mesh();
        door.name = 'Door';
        const bay = new THREE.Mesh();
        bay.name = 'Bay';
        const track = new THREE.NumberKeyframeTrack('.position[x]', [0, 1], [0, 1]);
        const model: Model = {
            lod: [{ flats: [], volumes: [door, bay] }],
            animations: [new THREE.AnimationClip('DoorAction', 1, [track])],
            maxSize: 16,
            center: new THREE.Vector3(),
        };
        return { model, door, bay };
    }

    it('hides only the static meshes, and only while the clip is at its start', () => {
        const { model, door, bay } = gearModel();
        const helper = new LODHelper(model);
        helper.setPlaybackDuration(3);
        helper.setHideStaticAtClipStart(true);

        helper.setPlaybackPosition(1); // gear down
        assert.equal(bay.visible, true);

        helper.playBackwards(); // retracting
        assert.equal(bay.visible, true);
        helper.update(1);
        assert.equal(bay.visible, true, 'still moving');
        helper.update(5);
        assert.equal(bay.visible, false, 'retracted: doors closed over the bay');
        assert.equal(door.visible, true);

        helper.play(); // extending
        assert.equal(bay.visible, true);
        helper.update(5);
        assert.equal(bay.visible, true, 'extended');

        helper.setPlaybackPosition(0); // snapped up
        assert.equal(bay.visible, false);

        helper.setHideStaticAtClipStart(false);
        assert.equal(bay.visible, true);
    });
});

describe('LODHelper.poseClips (named clips)', () => {
    /** A figure: two limbs, each clip moving both (tracks named after the glTF node). */
    function figure(): { model: Model; leg: THREE.Mesh; arm: THREE.Mesh } {
        const leg = new THREE.Mesh();
        leg.name = 'Leg';
        const arm = new THREE.Mesh();
        arm.name = 'Arm_1';
        arm.userData.animNode = 'Arm'; // one primitive of a multi-material node
        const clip = (name: string, legX: number, armX: number) => new THREE.AnimationClip(name, 2, [
            new THREE.VectorKeyframeTrack('Leg.position', [0, 2], [0, 0, 0, legX, 0, 0]),
            new THREE.VectorKeyframeTrack('Arm.position', [0, 2], [0, 0, 0, armX, 0, 0]),
        ]);
        const model: Model = {
            lod: [{ flats: [], volumes: [leg, arm] }],
            animations: [clip('Walk', 2, 4), clip('Run', 20, 40)],
            maxSize: 2,
            center: new THREE.Vector3(),
        };
        return { model, leg, arm };
    }

    it('poses every mesh from the clip at the given time', () => {
        const { model, leg, arm } = figure();
        const helper = new LODHelper(model, undefined, { namedClips: true });
        assert.equal(helper.clipDuration('Run'), 2);
        helper.poseClips([{ clip: 'Walk', time: 1, weight: 1 }]);
        assert.ok(Math.abs(leg.position.x - 1) < 1e-9);
        assert.ok(Math.abs(arm.position.x - 2) < 1e-9, 'multi-material node addressed by its node name');
    });

    it('wraps the time into the clip and blends by weight', () => {
        const { model, leg } = figure();
        const helper = new LODHelper(model, undefined, { namedClips: true });
        helper.poseClips([{ clip: 'Walk', time: 5, weight: 1 }]); // 5 s = 1 s into the 2 s loop
        assert.ok(Math.abs(leg.position.x - 1) < 1e-9);
        helper.poseClips([{ clip: 'Walk', time: 1, weight: 0.5 }, { clip: 'Run', time: 1, weight: 0.5 }]);
        assert.ok(Math.abs(leg.position.x - 5.5) < 1e-9, `${leg.position.x}`);
    });

    it('switches clips cleanly', () => {
        const { model, leg } = figure();
        const helper = new LODHelper(model, undefined, { namedClips: true });
        helper.poseClips([{ clip: 'Run', time: 1, weight: 1 }]);
        helper.poseClips([{ clip: 'Walk', time: 1, weight: 1 }, { clip: 'Run', time: 1, weight: 0 }]);
        assert.ok(Math.abs(leg.position.x - 1) < 1e-9, `${leg.position.x}`);
    });
});
