import * as THREE from 'three';
import { Palette } from '../../config/palettes/palette';
import { LODHelper } from '../../render/helpers';
import { CanvasPainter } from '../../render/screen/canvasPainter';
import { FrameShift } from '../../terrain/geodesy';
import { Entity } from '../entity';
import { Model, ModelManager } from '../models/models';
import { Scene, SceneLayers } from '../scene';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import {
    PILOT_CLIP_IDLE, PILOT_CLIP_REST, PILOT_CLIP_RUN, PILOT_CLIP_WALK, PILOT_RUN_SPEED_MPS, PILOT_WALK_BARE_MODEL_URL,
    PILOT_WALK_MODEL_URL,
    PILOT_WALK_SPEED_MPS, PilotGait,
} from './pilotWalk';

const UP = new THREE.Vector3(0, 1, 0);

/** A loaded figure's suit, skinnable, and the parts that are its bones. */
interface FigureSkin {
    body: PilotBodySkin;
    bones: THREE.Object3D[];
}
/**
 * Per model, made once: the suit's geometry is bent in place, so a figure
 * shown again (the helmet back on) must not be made skinnable from a bent copy.
 */
const skins = new WeakMap<Model, FigureSkin | null>();

function skinFigure(url: string, meshes: THREE.Object3D[], clips: THREE.AnimationClip[]): FigureSkin | null {
    const node = (o: THREE.Object3D) => (o.userData.animNode as string | undefined) ?? o.name;
    const body = meshes.find(o => node(o) === PILOT_BODY_NODE) as THREE.Mesh | undefined;
    const rest = clips.find(c => c.name === PILOT_CLIP_REST);
    const bones = PILOT_BONES.map(name => meshes.find(o => node(o) === name));
    const bind = rest ? PILOT_BONES.map(name => clipNodeMatrix(rest, name)) : [];
    if (!body || bones.some(b => !b) || bind.length !== PILOT_BONES.length || bind.some(m => !m)) {
        console.error('pilot walker: no skinnable Body in', url);
        return null;
    }
    body.geometry = skinnableBodyGeometry(body.geometry);
    return { body: new PilotBodySkin(body.geometry, bind as THREE.Matrix4[]), bones: bones as THREE.Object3D[] };
}

/**
 * The pilot on foot, drawn: the walking figure (pilotWalk.ts) at a ground
 * position, facing a heading, posed for its ground speed. Whoever moves it
 * sets position, heading and speedMps before the scene updates.
 */
export class PilotWalkerEntity implements Entity {
    readonly tags: string[] = [];
    enabled = true;

    /** Feet, on the ground (scene frame). */
    readonly position = new THREE.Vector3();
    /** Facing (rad): 0 is +Z, as headingForward(). */
    heading = 0;
    /** Ground speed (m/s), which sets the gait. */
    speedMps = 0;
    /** Not drawn (still walking): the camera is inside the figure, up against a wall. */
    hidden = false;
    /** Under the ship's artificial light, not the sun's (see set indoors). */
    private _indoors = false;
    private model: Model | undefined;

    /** Made once the model is in: its clips come with it, and the helper makes its actions from them. */
    private lod: LODHelper | undefined;
    private gait: PilotGait | undefined;
    /** The suit, bent to the parts' pose (pilotBody.ts), and the parts that are its bones. */
    private body: PilotBodySkin | undefined;
    private bones: THREE.Object3D[] = [];
    private readonly boneMatrices = PILOT_BONES.map(() => new THREE.Matrix4());
    private readonly quaternion = new THREE.Quaternion();
    private readonly scale = new THREE.Vector3(1, 1, 1);
    private _helmet: boolean;
    /** The model asked for last: a model loading for an earlier choice is dropped when it comes. */
    private url = '';

    constructor(private readonly models: ModelManager, helmet = true) {
        this._helmet = helmet;
        this.load();
    }

    /** Helmet and mask on, or the bare-headed figure: the same parts and clips, so the gait carries on. */
    set helmet(helmet: boolean) {
        if (helmet === this._helmet) return;
        this._helmet = helmet;
        this.load();
    }

    get helmet(): boolean {
        return this._helmet;
    }

    private load(): void {
        const url = this._helmet ? PILOT_WALK_MODEL_URL : PILOT_WALK_BARE_MODEL_URL;
        this.url = url;
        // The listener runs at once when the model is already cached.
        this.models.getModel(url, (_url, model) => {
            if (url !== this.url) return;
            const models = this.models;
            // The figure shown until now goes back to the sun's light, as it was loaded.
            if (this.model && this.model !== model && this._indoors) models.setInterior(this.model, false);
            const lod = new LODHelper(model, undefined, { namedClips: true });
            this.lod = lod;
            this.model = model;
            if (this._indoors) models.setInterior(model, true);
            // Both figures have the same clips: the gait (its phase) carries on across a change.
            this.gait ??= new PilotGait({
                idle: lod.clipDuration(PILOT_CLIP_IDLE),
                walk: lod.clipDuration(PILOT_CLIP_WALK),
                run: lod.clipDuration(PILOT_CLIP_RUN),
            });
            let skin = skins.get(model);
            if (skin === undefined) {
                skin = skinFigure(url, model.lod[0]?.volumes ?? [], model.animations);
                skins.set(model, skin);
            }
            this.body = skin?.body;
            this.bones = skin?.bones ?? [];
        });
    }

    /**
     * Indoors the figure is lit by the lamps, as the rooms are, day or night;
     * out on the deck by the sun again. Its materials are the model's own,
     * shared by nothing else, so they are switched in place.
     */
    set indoors(indoors: boolean) {
        if (indoors === this._indoors) return;
        this._indoors = indoors;
        if (this.model) this.models.setInterior(this.model, indoors);
    }

    get indoors(): boolean {
        return this._indoors;
    }

    init(_scene: Scene): void { }

    update(delta: number): void {
        if (this.lod && this.gait) {
            this.lod.poseClips(this.gait.update(delta, this.speedMps));
            if (this.body) {
                for (let i = 0; i < this.bones.length; i++) {
                    this.bones[i].updateMatrix();
                    this.boneMatrices[i].copy(this.bones[i].matrix);
                }
                this.body.update(this.boneMatrices);
            }
        }
    }

    render3D(targetWidth: number, _targetHeight: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette): void {
        if (!this.lod || this.hidden) return;
        this.quaternion.setFromAxisAngle(UP, this.heading);
        this.lod.addToRenderList(
            this.position, this.quaternion, this.scale,
            targetWidth, camera, palette,
            SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists);
    }

    render2D(_targetWidth: number, _targetHeight: number, _camera: THREE.Camera, _lists: Set<string>, _painter: CanvasPainter, _palette: Palette): void { }

    rebase(shift: FrameShift): void {
        shift.point(this.position);
    }
}

/**
 * Debug demo (?walker in the URL): the pilot laps a circle on the ground,
 * standing, walking, running and slowing again, so the figure and its gait
 * can be looked at in the game before there is any on-foot control.
 */
export class PilotWalkerDemo {
    private readonly center = new THREE.Vector3();
    private placed = false;
    private angle = 0;
    private time = 0;

    constructor(
        readonly walker: PilotWalkerEntity,
        private readonly groundAt: (x: number, z: number) => number,
        private readonly radiusM = 6,
    ) { }

    /** Centre the lap here (scene frame) on the first call; later calls are ignored until reset(). */
    placeOnce(x: number, z: number): void {
        if (this.placed) return;
        this.center.set(x, 0, z);
        this.placed = true;
    }

    reset(): void {
        this.placed = false;
    }

    update(delta: number): void {
        if (!this.placed) return;
        this.time += delta;
        const target = demoSpeedAt(this.time);
        // Ease toward the scheduled speed, as feet would (about 2 m/s²).
        const w = this.walker;
        const step = 2 * delta;
        w.speedMps += Math.max(-step, Math.min(step, target - w.speedMps));
        this.angle += w.speedMps * delta / this.radiusM;
        const x = this.center.x + this.radiusM * Math.cos(this.angle);
        const z = this.center.z + this.radiusM * Math.sin(this.angle);
        w.position.set(x, this.groundAt(x, z), z);
        // Counter-clockwise lap seen from above: the tangent is (-sin, cos) in (x, z).
        w.heading = Math.atan2(-Math.sin(this.angle), Math.cos(this.angle));
    }

    rebase(shift: FrameShift): void {
        shift.point(this.center);
    }
}

/** The demo's speed schedule (m/s), a 24 s loop: stand, walk, run, walk, stand. */
export function demoSpeedAt(t: number): number {
    const s = t % 24;
    if (s < 4) return 0;
    if (s < 11) return PILOT_WALK_SPEED_MPS;
    if (s < 17) return PILOT_RUN_SPEED_MPS;
    if (s < 21) return PILOT_WALK_SPEED_MPS;
    return 0;
}
