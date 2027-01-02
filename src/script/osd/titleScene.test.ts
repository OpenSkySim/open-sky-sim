import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { OvercastImpostorModelLibBuilder } from '../scene/models/lib/overcastImpostorModelBuilder';
import type { SceneMaterialManager } from '../scene/materials/materials';
import { onTitlePlanet, titleAir } from './titleScene';

describe('the title scene', () => {
    it('still finds the earth\'s curvature and the air in the cloud shaders, to change them', () => {
        const model = new OvercastImpostorModelLibBuilder('test').build({} as SceneMaterialManager);
        for (const mesh of model.lod[0].volumes) {
            const { vertexShader, fragmentShader } = (mesh as THREE.Mesh).material as THREE.ShaderMaterial;
            assert.notEqual(onTitlePlanet(vertexShader), vertexShader);
            assert.notEqual(onTitlePlanet(fragmentShader), fragmentShader);
            assert.notEqual(titleAir(fragmentShader, 1000), fragmentShader);
        }
    });
});
