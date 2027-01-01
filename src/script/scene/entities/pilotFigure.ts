/**
 * The game's one pilot: assets/pilot.glb (blender/pilot/build_walker.py,
 * exported by export_pilot_walk.py). The same figure walks and stands (the
 * on-foot pilot and the crew aboard, pilotWalker.ts), sits in a chair, and
 * sits in a cockpit (the Sit clip, its origin the cockpit eye point, over the
 * ejection seat, a model of its own); it wears the helmet or goes bare-headed,
 * and takes a pilot's size, build and suit (pilotLook.ts).
 *
 * The figure is jointed: one part per bone, posed by the clips, and the suit
 * (Body) bent to the parts' pose on the CPU (pilotBody.ts).
 */
import * as THREE from 'three';
import { Palette, PaletteCategory } from '../../config/palettes/palette';
import { ClipPose, LODHelper } from '../../render/helpers';
import { Model, ModelManager } from '../models/models';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { CROPPED_HAIR_COLOUR, CrewDress, croppedHair, croppedHead } from './crewDress';
import { updateUniforms } from '../utils';
import { DEFAULT_PILOT_LOOK, PILOT_LOOKS, PilotLook, suitTint } from './pilotLook';
import { PILOT_CLIP_REST, PILOT_CLIP_SIT } from './pilotWalk';
import { RECLINE_LIMBS, counterLean, reclineQuaternion } from './pilotRecline';

/** The pilot model. */
export const PILOT_MODEL_URL = 'assets/pilot.glb';
/** The ejection seat a pilot sits in, in the Sit clip's frame: the cockpit eye point at its origin (blender/pilot/export_seat.py). */
export const PILOT_SEAT_MODEL_URL = 'assets/ejection_seat.glb';

/**
 * Parts that move as the Head does, shown as the pilot wears the helmet or
 * not (build_walker.py HEAD_FOLLOWERS): the helmet, its lining, the mask and
 * hose; or the scalp the helmet covers, and the hair.
 */
export const PILOT_HELMET_NODES: readonly string[] = ['HeadGear'];
export const PILOT_BARE_HEAD_NODES: readonly string[] = ['Scalp', 'Hair'];

/** The bone (animated node) a part of the figure moves with. */
export function partBone(o: THREE.Object3D): string {
    return (o.userData.animNode as string | undefined) ?? o.name;
}

/**
 * One pilot figure, its own: the model cloned, its suit's material tinted to
 * the pilot's look and its suit's geometry bent for this figure alone.
 * `onLoad` runs once the model is in (at once when it is cached).
 */
export class PilotFigure {
    model: Model | undefined;
    /** Made once the model is in: its clips come with it, and the helper makes its actions from them. */
    lod: LODHelper | undefined;
    /** The suit, bent to the parts' pose, and the parts that are its bones (PILOT_BONES' order). */
    body: PilotBodySkin | undefined;
    bones: THREE.Object3D[] = [];
    /** The ship's company's dress over the suit, bent with it (look.dress). */
    private dress: CrewDress | undefined;
    private readonly boneMatrices = PILOT_BONES.map(() => new THREE.Matrix4());
    private helmetParts: THREE.Object3D[] = [];
    private bareParts: THREE.Object3D[] = [];
    private _helmet: boolean;
    private _lampShare = 0;

    constructor(
        private readonly models: ModelManager,
        readonly look: PilotLook = DEFAULT_PILOT_LOOK,
        helmet = true,
        onLoad?: (figure: PilotFigure) => void,
    ) {
        this._helmet = helmet;
        models.getModel(PILOT_MODEL_URL, (_url, model) => {
            this.model = model;
            this.lod = new LODHelper(model, undefined, { namedClips: true });
            const volumes = model.lod[0]?.volumes ?? [];
            const skin = skinFigure(volumes, model.animations);
            this.body = skin?.body;
            this.bones = skin?.bones ?? [];
            if (look.suit !== DEFAULT_PILOT_LOOK.suit) models.tintModel(model, PaletteCategory.VEHICLE_PILOT_SUIT, suitTint(look.suit));
            this.body?.setBuild(look.girth);
            if (skin && look.dress) {
                this.dress = new CrewDress(look.dress, skin.mesh.geometry, skin.bind, c => models.clothMaterial(c, !look.outdoors), !look.capOff);
                for (const m of this.dress.meshes) {
                    m.onBeforeRender = updateUniforms;
                    skin.mesh.add(m);
                }
            }
            if (croppedHead(look.dress)) {
                for (const o of volumes) {
                    if (partBone(o) !== 'Hair') continue;
                    const hair = o as THREE.Mesh;
                    hair.geometry = croppedHair(hair.geometry);
                    hair.material = models.clothMaterial(CROPPED_HAIR_COLOUR, !look.outdoors);
                }
            }
            this.helmetParts = volumes.filter(o => PILOT_HELMET_NODES.includes(partBone(o)));
            this.bareParts = volumes.filter(o => PILOT_BARE_HEAD_NODES.includes(partBone(o)));
            this.showHead();
            if (this._lampShare > 0) models.setLampShare(model, this._lampShare);
            onLoad?.(this);
        });
    }

    /** Helmet, lining, mask and hose on, or the bare head: the same figure, its head's parts shown or hidden. */
    set helmet(helmet: boolean) {
        if (helmet === this._helmet) return;
        this._helmet = helmet;
        this.showHead();
    }

    get helmet(): boolean {
        return this._helmet;
    }

    /**
     * How much of its light is the ship's lamps' (lit as the rooms are, day or
     * night) rather than the sun's: 0 out on deck, 1 inside, in between in a
     * doorway to the open air (kuzLampShare). The materials it is lit with are
     * this figure's own copies (ModelManager.setLampShare).
     */
    set lampShare(share: number) {
        if (share === this._lampShare) return;
        this._lampShare = share;
        if (this.model) this.models.setLampShare(this.model, share);
    }

    get lampShare(): number {
        return this._lampShare;
    }

    /** The suit bent to the parts as they are posed now. */
    skin(): void {
        if (!this.body) return;
        for (let i = 0; i < this.bones.length; i++) {
            this.bones[i].updateMatrix();
            this.boneMatrices[i].copy(this.bones[i].matrix);
        }
        this.body.update(this.boneMatrices);
        this.dress?.update(this.boneMatrices);
    }

    /** Posed still in one clip (the Sit clip in a cockpit), the suit bent to it. */
    poseStill(clip: string, time = 0): void {
        if (!this.lod) return;
        const pose: ClipPose[] = [{ clip, time, weight: 1 }];
        this.lod.poseClips(pose);
        this.skin();
    }

    /** The Sit pose's own limb positions, kept so a new lean starts from them. */
    private sitLimbs: { part: THREE.Object3D; joint: string; position: THREE.Vector3; quaternion: THREE.Quaternion }[] | undefined;

    /** Sitting in a cockpit, the limbs set for a seat leaning back by `radians` (the caller leans the whole figure). */
    poseSeated(radians: number): void {
        if (!this.lod || !this.model) return;
        if (!this.sitLimbs) {
            this.poseStill(PILOT_CLIP_SIT);
            this.sitLimbs = (this.model.lod[0]?.volumes ?? [])
                .filter(part => RECLINE_LIMBS[partBone(part)] !== undefined)
                .map(part => ({
                    part, joint: RECLINE_LIMBS[partBone(part)],
                    position: part.position.clone(), quaternion: part.quaternion.clone(),
                }));
        }
        const joints = new Map(this.sitLimbs.map(l => [partBone(l.part), l.position]));
        for (const { part, joint, position, quaternion } of this.sitLimbs) {
            part.position.copy(position);
            part.quaternion.copy(quaternion);
            counterLean(part.position, part.quaternion, joints.get(joint)!, radians);
            part.updateMatrix();
        }
        this.skin();
    }

    private showHead(): void {
        for (const o of this.helmetParts) o.visible = this._helmet;
        for (const o of this.bareParts) o.visible = !this._helmet;
    }
}

/**
 * A pilot in a cockpit: the figure, helmet on, still in the Sit clip, and the
 * ejection seat under them, both drawn at the seat's eye point. `onModel` runs
 * for each model once it is in (a player's aircraft tracks its meshes).
 */
export class CockpitPilot {
    readonly figure: PilotFigure;
    private readonly seat: LODHelper;
    private lean = 0;
    private readonly leaned = new THREE.Quaternion();
    private readonly leanTurn = new THREE.Quaternion();

    constructor(models: ModelManager, look: PilotLook = DEFAULT_PILOT_LOOK, onModel?: (model: Model) => void) {
        this.figure = new PilotFigure(models, look, true, f => {
            f.poseSeated(this.lean);
            if (f.model) onModel?.(f.model);
        });
        this.seat = new LODHelper(models.getModel(PILOT_SEAT_MODEL_URL, (_url, model) => onModel?.(model)));
    }

    /** How far the seat leans back (degrees, AircraftDef.pilotRecline). */
    set recline(degrees: number) {
        const radians = THREE.MathUtils.degToRad(degrees);
        if (radians === this.lean) return;
        this.lean = radians;
        reclineQuaternion(radians, this.leanTurn);
        this.figure.poseSeated(radians);
    }

    addToRenderList(
        position: THREE.Vector3, quaternion: THREE.Quaternion, scale: THREE.Vector3,
        targetWidth: number, camera: THREE.Camera, palette: Palette,
        flatsId: string, volumesId: string, lists: Map<string, THREE.Scene>,
    ): void {
        quaternion = this.leaned.copy(quaternion).multiply(this.leanTurn);
        this.figure.lod?.addToRenderList(position, quaternion, scale, targetWidth, camera, palette, flatsId, volumesId, lists);
        this.seat.addToRenderList(position, quaternion, scale, targetWidth, camera, palette, flatsId, volumesId, lists);
    }
}

/**
 * A look for a cockpit pilot, the n-th of the pilots' looks: their build and
 * suit, at the figure's own size (the Sit clip puts their eyes at the
 * cockpit's eye point, and the helmet's fit under the canopy is the figure's).
 */
export function cockpitLook(n: number): PilotLook {
    const look = PILOT_LOOKS[((n % PILOT_LOOKS.length) + PILOT_LOOKS.length) % PILOT_LOOKS.length];
    return { ...look, height: 1 };
}

/** A loaded figure's suit, skinnable, and the parts that are its bones; null if the model has none. */
function skinFigure(meshes: THREE.Object3D[], clips: THREE.AnimationClip[]): { body: PilotBodySkin; bones: THREE.Object3D[]; mesh: THREE.Mesh; bind: THREE.Matrix4[] } | null {
    const body = meshes.find(o => partBone(o) === PILOT_BODY_NODE) as THREE.Mesh | undefined;
    const rest = clips.find(c => c.name === PILOT_CLIP_REST);
    const bones = PILOT_BONES.map(name => meshes.find(o => partBone(o) === name));
    const bind = rest ? PILOT_BONES.map(name => clipNodeMatrix(rest, name)) : [];
    if (!body || bones.some(b => !b) || bind.length !== PILOT_BONES.length || bind.some(m => !m)) {
        console.error('pilot: no skinnable Body in', PILOT_MODEL_URL);
        return null;
    }
    // The clone shares the cached model's geometry: this figure bends a copy of its own.
    body.geometry = skinnableBodyGeometry(body.geometry);
    return { body: new PilotBodySkin(body.geometry, bind as THREE.Matrix4[]), bones: bones as THREE.Object3D[], mesh: body, bind: bind as THREE.Matrix4[] };
}
