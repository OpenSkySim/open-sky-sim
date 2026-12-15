import * as THREE from 'three';
import { Palette, PaletteCategory } from '../../config/palettes/palette';
import { ClipPose, LODHelper } from '../../render/helpers';
import { CanvasPainter } from '../../render/screen/canvasPainter';
import { FrameShift } from '../../terrain/geodesy';
import { Entity } from '../entity';
import { Model, ModelManager } from '../models/models';
import { Scene, SceneLayers } from '../scene';
import { updateUniforms } from '../utils';
import { PILOT_BODY_NODE, PILOT_BONES, PilotBodySkin, clipNodeMatrix, skinnableBodyGeometry } from './pilotBody';
import { ARM_LIMITS, ClipPoseKeeper, LEG_LIMITS, LimbParts, limitLimbParts } from './pilotJoints';
import { DEFAULT_PILOT_LOOK, PilotLook, armSpreadRad, suitTint } from './pilotLook';
import { FootGround, LegParts, SizedFootPlacer, stairShare, stairSpeedScale, stairStrideScale } from './pilotStairs';
import {
    PILOT_CHAIR_CYCLE_S, PILOT_CLIP_CHAIR, PILOT_CLIP_IDLE, PILOT_CLIP_REST, PILOT_CLIP_RUN, PILOT_CLIP_WALK, PILOT_RUN_SPEED_MPS,
    PILOT_WALK_BARE_MODEL_URL,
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
/** Each figure's see-through copies (addXray), once made. */
const xrays = new WeakMap<Model, THREE.Object3D[]>();

/**
 * How far the see-through copy is brought towards the camera (m): further than
 * one limb's front can be behind another, so the figure never shows through
 * itself, only through what stands in front of it. Seen from the side, the far
 * arm is half a metre behind the near sleeve; in a running stride seen from
 * ahead, the back boot is further still behind the front shin (0.6 let both
 * through, as patches on the hip and thigh).
 */
const XRAY_PULL_M = 1.0;

/** Sitting down or getting up takes this long (s). */
const SIT_S = 0.6;
/** A turn this big in one frame (rad) is a jump (placed, taken over), not a turn. */
const TURN_JUMP_RAD = 0.6;
/** How quickly the turn rate the feet step to follows the heading (1/s): steps start and stop smoothly. */
const TURN_RATE_EASE_PER_S = 8;

/** Drawn after everything opaque in its pass (addXray). */
const XRAY_RENDER_ORDER = 1000;

const _xrayCam = new THREE.Vector3();
const _xrayAt = new THREE.Vector3();
const _xrayScale = new THREE.Matrix4();

/**
 * Gives every part of a figure a see-through copy: the same geometry (so it
 * follows the skinned suit) in `material`, which is drawn only where something
 * nearer already is. So where a wall, a deck or an aircraft hides the pilot,
 * their outline shows through it.
 *
 * Each copy is drawn scaled about the camera by the share that brings it
 * XRAY_PULL_M nearer: it covers the same pixels as the figure, but its depth
 * clears the figure's own far side.
 */
function addXray(model: Model, material: THREE.Material): THREE.Object3D[] {
    const copies: THREE.Object3D[] = [];
    for (const level of model.lod) {
        for (const part of level.volumes) {
            const mesh = part as THREE.Mesh;
            if (!mesh.isMesh) continue;
            const copy = new THREE.Mesh(mesh.geometry, material);
            copy.name = `${mesh.name}_xray`;
            // Opaque now: after everything else, so the walls in front are in the depth buffer.
            copy.renderOrder = XRAY_RENDER_ORDER;
            copy.onBeforeRender = function (this: THREE.Mesh, renderer, scene, camera, geometry, mat, group) {
                // The suit's geometry is swapped for its skinnable copy after load.
                this.geometry = mesh.geometry;
                updateUniforms.call(this, renderer, scene, camera, geometry, mat, group as THREE.Group);
                const cam = camera.getWorldPosition(_xrayCam);
                const d = _xrayAt.setFromMatrixPosition(this.matrixWorld).distanceTo(cam);
                const k = Math.max(d - XRAY_PULL_M, 0.1) / Math.max(d, 1e-6);
                // About the camera: T(cam) S(k) T(-cam), before the part's own placing.
                _xrayScale.makeScale(k, k, k).setPosition(cam.x * (1 - k), cam.y * (1 - k), cam.z * (1 - k));
                this.matrixWorld.premultiply(_xrayScale);
            };
            mesh.add(copy);
            copies.push(copy);
        }
    }
    return copies;
}

export class PilotWalkerEntity implements Entity {
    readonly tags: string[] = [];
    enabled = true;

    /** Feet, on the ground (scene frame). */
    readonly position = new THREE.Vector3();
    /** Facing (rad): 0 is +Z, as headingForward(). */
    heading = 0;
    /** Ground speed (m/s), which sets the gait. */
    speedMps = 0;
    /** The floor's rise per metre along the heading (a stair's ~0.7): the gait shortens and slows on a stair. */
    grade = 0;
    /**
     * The floor under a point (world frame), for a figure whose body is at
     * `fromY`: with it, each foot stands on the floor under it (a stair's
     * treads); without, the figure walks the flat ground at its feet.
     */
    footGround: FootGround | undefined;
    /** Each leg's parts (left, right), and what puts their feet on the floor (pilotStairs.ts). */
    private legs: LegParts[] = [];
    /** Legs and arms, held to their joints' ranges each frame (pilotJoints.ts). */
    private limbs: LimbParts[] = [];
    /** The clips' pose of the limbs' parts, put back before they are bent again (see ClipPoseKeeper). */
    private keeper: ClipPoseKeeper | undefined;
    private readonly feet = new SizedFootPlacer();
    /** The upper body's parts (torso, head, arms), leant into a stair about the waist. */
    private upper: THREE.Object3D[] = [];
    private waist: THREE.Object3D | undefined;
    /** Where the model is drawn: the feet's position, the body at its eased height. */
    private readonly drawPosition = new THREE.Vector3();

    /**
     * The height the body is drawn at (world y of its ground plane): on a
     * stair it climbs evenly, where `position` (the floor under the walker)
     * jumps a riser at a time; a view following the walker follows this.
     */
    get shownY(): number {
        return Number.isFinite(this.drawPosition.y) ? this.drawPosition.y : this.position.y;
    }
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
    private _xray = true;
    private _look: PilotLook = DEFAULT_PILOT_LOOK;
    /** Sitting in a chair (the Chair clip), or standing and walking: the figure goes from one to the other in SIT_S. */
    seated = false;
    private _seatedShare = 0;
    private chairTime = 0;
    private readonly poses: ClipPose[] = [];
    /** Last frame's heading, and how fast it turns (rad/s, eased): turning on the spot steps the feet. */
    private lastHeading: number | undefined;
    private turnRate = 0;
    /** Each arm's parts (upper arm, forearm), left then right, spread out about the shoulder for a heavier build. */
    private arms: THREE.Object3D[][] = [];
    /** The model asked for last: a model loading for an earlier choice is dropped when it comes. */
    private url = '';

    constructor(private readonly models: ModelManager, helmet = true, look: PilotLook = DEFAULT_PILOT_LOOK) {
        this._helmet = helmet;
        this._look = look;
        this.scale.setScalar(look.height);
        this.load();
    }

    /** Their size, build and suit (pilotLook.ts): the figure is reloaded for a new suit or build. */
    set look(look: PilotLook) {
        if (look === this._look) return;
        this._look = look;
        this.scale.setScalar(look.height);
        this.load();
    }

    get look(): PilotLook {
        return this._look;
    }

    /** How far down into the chair (0 standing, 1 sat), eased: whoever moves the walker moves it to the seat by as much. */
    get seatedShare(): number {
        const t = this._seatedShare;
        return t * t * (3 - 2 * t);
    }

    /** Sat (or stood) at once, without getting there: a pilot found sitting, somewhere in the Chair clip's poses. */
    settle(): void {
        this._seatedShare = this.seated ? 1 : 0;
        if (this.seated) this.chairTime = Math.random() * PILOT_CHAIR_CYCLE_S;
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

    /**
     * The outline shown through whatever hides the figure (addXray): on for
     * the pilot you walk, off for the others standing about.
     */
    set xray(on: boolean) {
        if (on === this._xray) return;
        this._xray = on;
        const copies = this.model && xrays.get(this.model);
        for (const c of copies ?? []) c.visible = on;
    }

    get xray(): boolean {
        return this._xray;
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
            // The model is this walker's own (its parts cloned): its suit and build are theirs alone.
            const look = this._look;
            if (look.suit !== DEFAULT_PILOT_LOOK.suit) models.tintModel(model, PaletteCategory.VEHICLE_PILOT_SUIT, suitTint(look.suit));
            this.body?.setBuild(look.girth);
            this.legs = legParts(model);
            this.limbs = limbParts(model);
            this.upper = upperBodyParts(model);
            this.waist = this.upper.find(o => partBone(o) === 'Torso');
            this.arms = ['L', 'R'].map(side => this.upper.filter(o => partBone(o) === 'UpperArm' + side || partBone(o) === 'Forearm' + side));
            this.keeper = new ClipPoseKeeper([...new Set([...this.limbs.flatMap(l => [...l.upper, ...l.lower, ...l.end]), ...this.upper])]);
            let copies = xrays.get(model);
            if (copies === undefined) {
                copies = addXray(model, models.xrayMaterial());
                xrays.set(model, copies);
            }
            for (const c of copies) c.visible = this._xray;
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
        this.drawPosition.copy(this.position);
        if (this.lod && this.gait) {
            const stair = stairShare(this.grade);
            // The clips are the figure's own size: a shorter pilot takes more of its steps to cover the ground.
            const size = this._look.height;
            this._seatedShare = Math.max(0, Math.min(1, this._seatedShare + (this.seated ? delta : -delta) / SIT_S));
            const sat = this.seatedShare;
            this.updateTurnRate(delta, sat > 0);
            const walking = this.gait.update(delta, sat > 0 ? 0 : this.speedMps / size,
                stairStrideScale(stair, this.feet.stairStride), stairSpeedScale(stair), this.turnRate);
            this.chairTime = sat > 0 ? this.chairTime + delta : 0;
            this.lod.poseClips(this.blendSeated(walking, sat));
            // Bent from the clips' pose each frame, never from last frame's bend.
            this.keeper?.begin();
            if (this.footGround && this.legs.length === 2 && sat === 0) {
                this.drawPosition.y = this.feet.place(delta, this.legs, this.position, this.heading, stair, this.footGround,
                    this.gait.stride, size);
            }
            for (const limb of this.limbs) limitLimbParts(limb);
            this.spreadArms(armSpreadRad(this._look.girth));
            if (sat === 0) this.lean(this.feet.lean);
            this.keeper?.end();
            if (this.body) {
                for (let i = 0; i < this.bones.length; i++) {
                    this.bones[i].updateMatrix();
                    this.boneMatrices[i].copy(this.bones[i].matrix);
                }
                this.body.update(this.boneMatrices);
            }
        }
    }

    /** How fast the heading turns (rad/s), eased; 0 seated, and after a jump (placed, taken over). */
    private updateTurnRate(delta: number, seated: boolean): void {
        const last = this.lastHeading;
        this.lastHeading = this.heading;
        if (!(delta > 0)) return;
        let rate = 0;
        if (last !== undefined && !seated) {
            const turn = Math.atan2(Math.sin(this.heading - last), Math.cos(this.heading - last));
            rate = Math.abs(turn) > TURN_JUMP_RAD ? 0 : turn / delta;
        }
        this.turnRate += (rate - this.turnRate) * Math.min(1, delta * TURN_RATE_EASE_PER_S);
    }

    /** The standing and walking clips' poses, giving way to the Chair clip's by `sat` (0..1). */
    private blendSeated(walking: readonly ClipPose[], sat: number): readonly ClipPose[] {
        if (sat === 0) return walking;
        const poses = this.poses;
        poses.length = 0;
        for (const p of walking) poses.push({ clip: p.clip, time: p.time, weight: p.weight * (1 - sat) });
        poses.push({ clip: PILOT_CLIP_CHAIR, time: this.chairTime, weight: sat });
        return poses;
    }

    /** Each arm turned out about its shoulder by `rad`, the left to +X, the right to -X. */
    private spreadArms(rad: number): void {
        if (rad < 1e-4) return;
        this.arms.forEach((parts, i) => {
            const shoulder = parts.find(o => partBone(o).startsWith('UpperArm'));
            if (!shoulder) return;
            _leanPivot.copy(shoulder.position);
            _leanQ.setFromAxisAngle(_spreadAxis, i === 0 ? rad : -rad);
            for (const o of parts) {
                o.position.sub(_leanPivot).applyQuaternion(_leanQ).add(_leanPivot);
                o.quaternion.premultiply(_leanQ);
            }
        });
    }

    /** The upper body leant forward by `rad` (back if negative) about the waist, the arms with it. */
    private lean(rad: number): void {
        if (Math.abs(rad) < 1e-4 || !this.waist) return;
        _leanPivot.copy(this.waist.position);
        _leanQ.setFromAxisAngle(_leanAxis, rad);
        for (const o of this.upper) {
            o.position.sub(_leanPivot).applyQuaternion(_leanQ).add(_leanPivot);
            o.quaternion.premultiply(_leanQ);
        }
    }

    /** Debug: each ankle (left, right), world frame, as last posed; with the body's drawn height. */
    debugFeet(): { ankles: number[][]; bodyY: number } {
        const q = new THREE.Quaternion().setFromAxisAngle(UP, this.heading);
        const ankles = this.legs.map(l => l.foot[0].position.clone().multiplyScalar(this._look.height).applyQuaternion(q).add(this.drawPosition).toArray());
        return { ankles, bodyY: this.drawPosition.y };
    }

    /** Debug: each limb's joints in the model frame (upper, middle, end), left leg, left arm, right leg, right arm. */
    debugLimbs(): number[][][] {
        return this.limbs.map(l => [l.upper[0].position, l.lower[0].position,
            l.end[0]?.position ?? l.lowerAxis.clone().applyQuaternion(l.lower[0].quaternion).multiplyScalar(0.3).add(l.lower[0].position)]
            .map(p => p.toArray().map(n => +n.toFixed(2))));
    }

    render3D(targetWidth: number, _targetHeight: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette): void {
        if (!this.lod) return;
        this.quaternion.setFromAxisAngle(UP, this.heading);
        this.lod.addToRenderList(
            this.drawPosition, this.quaternion, this.scale,
            targetWidth, camera, palette,
            SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists);
    }

    render2D(_targetWidth: number, _targetHeight: number, _camera: THREE.Camera, _lists: Set<string>, _painter: CanvasPainter, _palette: Palette): void { }

    rebase(shift: FrameShift): void {
        shift.point(this.position);
    }
}

const _leanPivot = new THREE.Vector3();
const _leanQ = new THREE.Quaternion();
/** Forward lean is about the model's +X: +Y tips towards +Z. */
const _leanAxis = new THREE.Vector3(1, 0, 0);
/** An arm spreads about the model's +Z: down (-Y) swings towards +X. */
const _spreadAxis = new THREE.Vector3(0, 0, 1);

/** The bone a part moves with. */
function partBone(o: THREE.Object3D): string {
    return (o.userData.animNode as string | undefined) ?? o.name;
}

/** The meshes of the upper body, waist up: torso, head, both arms. */
function upperBodyParts(model: Model): THREE.Object3D[] {
    const bones = new Set(['Torso', 'Head', 'UpperArmL', 'ForearmL', 'UpperArmR', 'ForearmR']);
    return (model.lod[0]?.volumes ?? []).filter(o => bones.has(partBone(o)));
}

/** The meshes each leg bone moves (the bone's part, a boot, its padding), left leg first; none if any is missing. */
function legParts(model: Model): LegParts[] {
    const volumes = model.lod[0]?.volumes ?? [];
    const moved = (bone: string) => volumes.filter(o => ((o.userData.animNode as string | undefined) ?? o.name) === bone);
    const legs = ['L', 'R'].map(s => ({ thigh: moved('Thigh' + s), shin: moved('Shin' + s), foot: moved('Foot' + s) }));
    return legs.every(l => l.thigh.length && l.shin.length && l.foot.length) ? legs : [];
}

/**
 * The legs and arms to hold to their joints' ranges: each bone's meshes, the
 * left (+X) side first; a limb missing a part is left out.
 */
function limbParts(model: Model): LimbParts[] {
    const volumes = model.lod[0]?.volumes ?? [];
    const moved = (bone: string) => volumes.filter(o => ((o.userData.animNode as string | undefined) ?? o.name) === bone);
    const limbs: LimbParts[] = [];
    for (const [s, side] of [['L', 1], ['R', -1]] as const) {
        const thigh = moved('Thigh' + s), shin = moved('Shin' + s), foot = moved('Foot' + s);
        if (thigh.length && shin.length && foot.length) {
            limbs.push({ upper: thigh, lower: shin, end: foot, lowerAxis: new THREE.Vector3(0, -1, 0), side, limits: LEG_LIMITS });
        }
        const upperArm = moved('UpperArm' + s), forearm = moved('Forearm' + s);
        const axis = forearmAxis(forearm);
        if (upperArm.length && forearm.length && axis) {
            limbs.push({ upper: upperArm, lower: forearm, end: [], lowerAxis: axis, side, limits: ARM_LIMITS });
        }
    }
    return limbs;
}

/** The forearm's own axis, elbow to hand, in its local frame: towards the middle of its mesh (the hand is part of it). */
function forearmAxis(forearm: THREE.Object3D[]): THREE.Vector3 | undefined {
    const box = new THREE.Box3();
    for (const o of forearm) {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (!g) continue;
        g.boundingBox ?? g.computeBoundingBox();
        if (g.boundingBox) box.union(g.boundingBox);
    }
    if (box.isEmpty()) return undefined;
    const axis = box.getCenter(new THREE.Vector3());
    return axis.lengthSq() > 1e-8 ? axis.normalize() : undefined;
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
