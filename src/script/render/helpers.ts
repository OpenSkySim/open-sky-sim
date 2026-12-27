import * as THREE from 'three';
import { Palette } from '../config/palettes/palette';
import { Model, ModelAnimation, modelHasAnim, modelMatchesPaletteTime } from '../scene/models/models';
import { assertIsDefined } from '../utils/asserts';
import { attachToRenderList } from './renderList';


export function visibleWidthAtDistance(camera: THREE.PerspectiveCamera, position: number | THREE.Vector3): number {
    const d = typeof position === 'number' ? position : camera.position.distanceTo(position);
    const fov = THREE.MathUtils.degToRad(camera.fov);
    return camera.aspect * 2 * Math.tan(fov / 2) * d;
}

export function modelScaledMaxSize(maxSize: number, scale: THREE.Vector3): number {
    const maxScale = Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    return maxSize * maxScale;
}

export const DEFAULT_LOD_BIAS = 3;

const ANIM_ROTATE_UP_SPEED = 0.4; // Revolutions per second
const REF_WIDTH = 320; // Pixels

enum PlaybackStatus {
    PLAYING,
    STOPPED
}

/**
 * The rooms inside a ship's hull (the Kuznetsov's hangar and ready room, by
 * their node names): a hundred meshes seen, if at all, through a lift opening
 * a tenth of their size. Left out once a room is this many pixels across.
 */
const INTERIOR_PART = /^(hangar|ready_room|hctl)_/;
const INTERIOR_MIN_PX = 12;

type LodAttachGroups = {
    /** The meshes that are INTERIOR_PART, with their size in the model's units. */
    interior: Array<{ mesh: THREE.Mesh; size: number }>;
    group: THREE.Object3D;
    groupAnim: THREE.Object3D;
    hasAnim: boolean;
    paletteTime: Palette['time'];
    triangles: number;
};

/** Sums mesh triangle counts (incl. InstancedMesh) under an Object3D — used for the HUD's live triangle-count readout. */
function countObjectTriangles(root: THREE.Object3D): number {
    let total = 0;
    root.traverse(child => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh) {
            const geometry = mesh.geometry;
            const vertexCount = Math.min(geometry.drawRange.count,
                geometry.index ? geometry.index.count : geometry.attributes.position.count);
            const instances = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1;
            total += (vertexCount / 3) * instances;
        }
    });
    return total;
}

export interface LODHelperOptions {
    /**
     * The model's clips are named poses (Idle, Walk...) that each move many
     * meshes, set with poseClips(), instead of one play-once clip per node
     * (gear doors) named after it.
     */
    namedClips?: boolean;
}

/** One clip's share of a pose: its time (s) and weight (0..1). */
export interface ClipPose {
    clip: string;
    time: number;
    weight: number;
}

/** The glTF node an animation clip addresses this mesh by (its own name, or its multi-material node's). */
function animTargetName(obj: THREE.Object3D): string {
    return (obj.userData.animNode as string | undefined) ?? obj.name;
}

/** `clip` with its tracks bound to `to` instead of node `from`. */
function retargetClip(clip: THREE.AnimationClip, from: string, to: string): THREE.AnimationClip {
    const out = clip.clone();
    for (const track of out.tracks) {
        if (track.name.startsWith(from + '.')) {
            track.name = to + track.name.slice(from.length);
        }
    }
    return out;
}

export class LODHelper {

    private elapsed: number = 0;

    /** Triangle count actually attached to the render lists by the last addToRenderList() call. */
    lastTriangles: number = 0;

    // Built groups cached per LOD level so several render passes with different
    // cameras (main view, weapons-target MFD, map MFD) can each pick their own
    // LOD in the same frame without clearing and re-adding all the meshes on
    // every pass. Safe because ModelManager.getModel clones per call, so LOD
    // levels within one model never share mesh objects.
    private flatsGroups: Map<number, LodAttachGroups> = new Map();
    private volumesGroups: Map<number, LodAttachGroups> = new Map();

    private animActions: THREE.AnimationAction[] = [];
    private animMixers: THREE.AnimationMixer[] = [];
    private playback: PlaybackStatus = PlaybackStatus.STOPPED;
    private originalPlaybackDuration: number = 0; // seconds
    private playbackDuration: number = 0; // seconds
    /** Called before the clip moves the meshes again, for whoever has moved them since. */
    beforePlayback: (() => void) | undefined;
    /** Clip time is at its start: every action parked or run back to 0. */
    private atClipStart = false;
    /** Meshes no clip moves, hidden while atClipStart (see setHideStaticAtClipStart). */
    private staticMeshes: THREE.Object3D[] | undefined;

    /** Named-clip mode: each clip's actions (one per animated LOD 0 mesh), by clip name. */
    private namedClipActions: Map<string, THREE.AnimationAction[]> | undefined;
    private namedClipMixers: THREE.AnimationMixer[] = [];

    constructor(public model: Model, private bias: number = DEFAULT_LOD_BIAS, options: LODHelperOptions = {}) {
        if (model.animations.length !== 0) {
            if (options.namedClips) {
                this.createNamedClipActions();
            } else {
                this.createActions();
            }
        }
    }

    /**
     * Named clips (a figure's Idle / Walk / Run): every clip moves many meshes,
     * each mesh gets one mixer and in it one looping action per clip that has
     * tracks for it. Nothing plays by itself: poseClips() sets the pose.
     */
    private createNamedClipActions() {
        const byClip = new Map<string, THREE.AnimationAction[]>();
        const level = this.model.lod[0];
        for (const obj of level?.volumes ?? []) {
            const node = animTargetName(obj);
            let mixer: THREE.AnimationMixer | undefined;
            for (const clip of this.model.animations) {
                const tracks = clip.tracks.filter(t => t.name.startsWith(node + '.'));
                if (tracks.length === 0) continue;
                const own = retargetClip(new THREE.AnimationClip(clip.name, clip.duration, tracks), node, obj.name);
                mixer ??= new THREE.AnimationMixer(obj);
                const action = mixer.clipAction(own);
                action.loop = THREE.LoopRepeat;
                const list = byClip.get(clip.name);
                if (list) list.push(action); else byClip.set(clip.name, [action]);
            }
            if (mixer) this.namedClipMixers.push(mixer);
        }
        this.namedClipActions = byClip;
    }

    /** Length of named clip `name` (s), or 0 if the model has no such clip. */
    clipDuration(name: string): number {
        return this.model.animations.find(c => c.name === name)?.duration ?? 0;
    }

    /**
     * Pose the meshes from named clips (named-clip mode only): each listed
     * clip at its time (s, wrapped into the clip) and weight; weights should
     * sum to 1. Clips not listed, or listed at weight 0, are off.
     */
    poseClips(poses: readonly ClipPose[]): void {
        const actionsByClip = this.namedClipActions;
        assertIsDefined(actionsByClip, 'poseClips needs a LODHelper made with namedClips');
        for (const [name, actions] of actionsByClip) {
            const pose = poses.find(p => p.clip === name);
            for (let i = 0; i < actions.length; i++) {
                const action = actions[i];
                if (pose === undefined || !(pose.weight > 0)) {
                    if (action.isScheduled()) action.stop();
                    continue;
                }
                const duration = action.getClip().duration;
                action.enabled = true;
                action.setEffectiveWeight(pose.weight);
                action.time = duration > 0 ? ((pose.time % duration) + duration) % duration : 0;
                action.paused = true;
                action.play();
            }
        }
        for (let i = 0; i < this.namedClipMixers.length; i++) {
            this.namedClipMixers[i].update(0);
        }
    }

    private createActions() {
        //! Just volumes at LOD 0
        // A multi-material node is several meshes (models.ts tags them with userData.animNode);
        // each gets its own mixer, with the clip's tracks renamed to that mesh.
        const targets = new Map<string, THREE.Object3D[]>();
        for (const obj of this.model.lod[0].volumes) {
            const key = animTargetName(obj);
            const list = targets.get(key);
            if (list) list.push(obj); else targets.set(key, [obj]);
        }
        this.model.animations.forEach(clip => {
            this.originalPlaybackDuration = Math.max(this.originalPlaybackDuration, clip.duration);
            const node = clip.name.replace('Action', '');
            const roots = targets.get(node);
            assertIsDefined(roots, clip.name);
            for (const root of roots) {
                const rootClip = root.name === node ? clip : retargetClip(clip, node, root.name);
                const mixer = new THREE.AnimationMixer(root);
                this.animMixers.push(mixer);
                const action = mixer.clipAction(rootClip);
                action.loop = THREE.LoopOnce;
                action.clampWhenFinished = true;
                this.animActions.push(action);
            }
        });
    }

    /**
     * Hide the meshes no clip moves while the clip sits at its start. For an
     * animated landing gear that start is gear up: the closed doors seal the
     * bay, and the static bay interior has faces in the doors' very plane
     * (the open bay's dark opening), which z-fight with the doors when both
     * are drawn.
     */
    setHideStaticAtClipStart(hide: boolean): void {
        if (!hide) {
            this.staticMeshes?.forEach(m => { m.visible = true; });
            this.staticMeshes = undefined;
            return;
        }
        const animated = new Set(this.model.animations.map(clip => clip.name.replace('Action', '')));
        const level = this.model.lod[0];
        this.staticMeshes = level === undefined ? [] : [...level.flats, ...level.volumes].filter(m => !animated.has(animTargetName(m)));
        this.applyStaticVisibility();
    }

    private applyStaticVisibility(): void {
        if (this.staticMeshes === undefined) return;
        const visible = !this.atClipStart;
        for (let i = 0; i < this.staticMeshes.length; i++) {
            this.staticMeshes[i].visible = visible;
        }
    }

    /** The LOD 0 meshes of node `name`. */
    nodeMeshes(name: string): THREE.Object3D[] {
        return (this.model.lod[0]?.volumes ?? []).filter(m => animTargetName(m) === name);
    }

    /** The clip has run to its end (gear down) and stands still there. */
    get isAtClipEnd(): boolean {
        return this.playback === PlaybackStatus.STOPPED && !this.atClipStart;
    }

    update(delta: number): void {
        this.elapsed += delta;
        if (this.playback === PlaybackStatus.PLAYING) {
            this.playback = PlaybackStatus.STOPPED;
            for (let i = 0; i < this.animMixers.length; i++) {
                this.animMixers[i].update(delta);
                if (this.animActions[i].isRunning()) {
                    this.playback = PlaybackStatus.PLAYING;
                }
            }
            if (this.playback === PlaybackStatus.STOPPED) {
                this.atClipStart = this.animActions.every(a => a.time <= 0);
                this.applyStaticVisibility();
            }
        }
    }

    play() {
        this.beforePlayback?.();
        this.playback = PlaybackStatus.PLAYING;
        const timeScale = this.originalPlaybackDuration / this.playbackDuration
        for (let i = 0; i < this.animActions.length; i++) {
            this.animActions[i].timeScale = timeScale;
            this.animActions[i].play();
            this.animActions[i].paused = false;
        }
        this.atClipStart = false;
        this.applyStaticVisibility();
    }

    playBackwards() {
        this.beforePlayback?.();
        this.playback = PlaybackStatus.PLAYING;
        const timeScale = this.originalPlaybackDuration / this.playbackDuration
        for (let i = 0; i < this.animActions.length; i++) {
            this.animActions[i].timeScale = -timeScale;
            this.animActions[i].play();
            this.animActions[i].paused = false;
        }
    }

    // [0,1]
    setPlaybackPosition(p: number) {
        this.beforePlayback?.();
        this.playback = PlaybackStatus.STOPPED;
        const timeScale = this.originalPlaybackDuration / this.playbackDuration;
        for (let i = 0; i < this.animMixers.length; i++) {
            this.animActions[i].timeScale = timeScale;
            this.animActions[i].paused = false;
            this.animActions[i].play();
            this.animMixers[i].setTime(this.animActions[i].getClip().duration * p / timeScale);
            this.animActions[i].paused = true;
        }
        this.atClipStart = p <= 0;
        this.applyStaticVisibility();
    }

    setPlaybackDuration(seconds: number) {
        this.playbackDuration = seconds;
        const timeScale = this.originalPlaybackDuration / this.playbackDuration
        for (let i = 0; i < this.animMixers.length; i++) {
            this.animActions[i].timeScale = timeScale;
        }
    }

    addToRenderList(
        position: THREE.Vector3, quaternion: THREE.Quaternion, scale: THREE.Vector3,
        targetWidth: number, camera: THREE.Camera, palette: Palette,
        flatsId: string, volumesId: string, lists: Map<string, THREE.Scene>,
        forceLodLevel?: number) {

        const hasFlats = lists.has(flatsId);
        const hasVolumes = lists.has(volumesId);
        if (!hasFlats && !hasVolumes) return;

        const requestedLod = forceLodLevel !== undefined ? forceLodLevel : getLodLevel(position, scale, targetWidth, camera, this.model.maxSize, this.bias);
        const lodLevel = resolveLodLevel(this.model, requestedLod);
        this.lastTriangles = 0;
        if (lodLevel < 0) return;
        const pxPerM = pixelsPerMetre(position, scale, targetWidth, camera, this.model.maxSize);
        // A figure posed from many meshes, smaller than a pixel.
        if (this.namedClipActions && modelScaledMaxSize(this.model.maxSize, scale) * pxPerM < 1) return;

        if (hasFlats && this.model.lod[lodLevel].flats.length > 0) {
            this.subRender(
                position, quaternion, scale,
                this.flatsGroups, this.model.lod[lodLevel].flats,
                flatsId, lists, palette, lodLevel, pxPerM,
            );
        }
        if (hasVolumes && this.model.lod[lodLevel].volumes.length > 0) {
            this.subRender(
                position, quaternion, scale,
                this.volumesGroups, this.model.lod[lodLevel].volumes,
                volumesId, lists, palette, lodLevel, pxPerM,
            );
        }
    }

    private subRender(
        position: THREE.Vector3, quaternion: THREE.Quaternion, scale: THREE.Vector3,
        groups: Map<number, LodAttachGroups>, collection: THREE.Object3D[], listId: string, lists: Map<string, THREE.Scene>,
        palette: Palette, lodLevel: number, pxPerM: number) {

        const list = lists.get(listId);
        assertIsDefined(list);

        let entry = groups.get(lodLevel);
        if (entry === undefined) {
            entry = {
                group: new THREE.Object3D(),
                groupAnim: new THREE.Object3D(),
                hasAnim: false,
                paletteTime: palette.time,
                triangles: 0,
                interior: [],
            };
            groups.set(lodLevel, entry);
            this.populateGroups(entry, collection, palette.time);
        } else if (entry.paletteTime !== palette.time) {
            // Day/night flip: meshes tagged with a palette time appear or
            // disappear, so this LOD level's groups must be rebuilt.
            entry.paletteTime = palette.time;
            this.populateGroups(entry, collection, palette.time);
        }

        this.lastTriangles += entry.triangles;
        for (const { mesh, size } of entry.interior) {
            // By layer: `visible` belongs to whoever moves the part.
            mesh.layers.mask = modelScaledMaxSize(size, scale) * pxPerM < INTERIOR_MIN_PX ? 0 : 1;
        }
        const { group, groupAnim, hasAnim } = entry;
        group.position.copy(position);
        group.quaternion.copy(quaternion);
        group.scale.copy(scale);
        attachToRenderList(list, group);

        if (hasAnim) {
            groupAnim.position.copy(position);
            groupAnim.quaternion.copy(quaternion);
            groupAnim.rotateY(2 * Math.PI * this.elapsed * ANIM_ROTATE_UP_SPEED);
            groupAnim.scale.copy(scale);
            attachToRenderList(list, groupAnim);
        }
    }

    private populateGroups(entry: LodAttachGroups, collection: THREE.Object3D[], time: Palette['time']) {
        entry.group.clear();
        entry.groupAnim.clear();
        entry.hasAnim = false;
        entry.interior = [];
        for (let i = 0; i < collection.length; i++) {
            const m = collection[i];
            if (modelMatchesPaletteTime(m, time)) {
                const mesh = m as THREE.Mesh;
                if (mesh.isMesh && INTERIOR_PART.test(m.name)) {
                    if (mesh.geometry.boundingSphere === null) {
                        mesh.geometry.computeBoundingSphere();
                    }
                    entry.interior.push({ mesh, size: 2 * mesh.geometry.boundingSphere!.radius });
                }
                if (modelHasAnim(m, ModelAnimation.ROTATE_UP)) {
                    entry.hasAnim = true;
                    entry.groupAnim.add(m);
                } else {
                    entry.group.add(m);
                }
            }
        }
        entry.triangles = countObjectTriangles(entry.group) + countObjectTriangles(entry.groupAnim);
    }
}


/** Pixels a metre at the near side of a model takes up; Infinity inside it, or without perspective. */
function pixelsPerMetre(position: THREE.Vector3, scale: THREE.Vector3, targetWidth: number, camera: THREE.Camera, maxSize: number): number {
    if (!('isPerspectiveCamera' in camera)) {
        return Infinity;
    }
    const nearM = camera.position.distanceTo(position) - modelScaledMaxSize(maxSize, scale);
    return nearM > 0 ? targetWidth / visibleWidthAtDistance(camera as THREE.PerspectiveCamera, nearM) : Infinity;
}

export function getLodLevel(position: THREE.Vector3, scale: THREE.Vector3, targetWidth: number, camera: THREE.Camera, modelMaxSize: number, bias: number = DEFAULT_LOD_BIAS): number {
    if ('isPerspectiveCamera' in camera === false || modelMaxSize === 0) {
        return 0;
    }
    const visibleWidthAtD = visibleWidthAtDistance(camera as THREE.PerspectiveCamera, position);
    if (visibleWidthAtD === 0) {
        return 0; // Camera and model at the same spot, can't get closer than that
    }
    const relativeSize = modelScaledMaxSize(modelMaxSize, scale) / visibleWidthAtD;
    const referenceSize = relativeSize * REF_WIDTH;
    const realSize = relativeSize * targetWidth;
    const ratio = realSize / referenceSize;
    const scaledRelativeSize = relativeSize * ratio;
    return scaledRelativeSize >= 1 ? 0 : Math.max(0, Math.floor(-Math.log2(scaledRelativeSize)) - bias);
}

/** True when a LOD level carries at least one drawable mesh. */
function lodLevelHasGeometry(model: Model, lodLevel: number): boolean {
    const level = model.lod[lodLevel];
    return level !== undefined && (level.flats.length > 0 || level.volumes.length > 0);
}

/** Indices of LOD levels that contain at least one mesh, ascending. */
function populatedLodLevels(model: Model): number[] {
    const levels: number[] = [];
    for (let i = 0; i < model.lod.length; i++) {
        if (lodLevelHasGeometry(model, i)) {
            levels.push(i);
        }
    }
    return levels;
}

/**
 * Map a requested screen-size LOD to a level that actually has geometry.
 * Imported aircraft often ship placeholder empty LOD scenes (1..5); without
 * this fallback they vanish once {@link getLodLevel} steps above 0.
 * Returns -1 when the model should be culled (no levels, or beyond the
 * coarsest authored LOD on assets with a real multi-LOD chain).
 */
export function resolveLodLevel(model: Model, requestedLod: number): number {
    const populated = populatedLodLevels(model);
    if (populated.length === 0) {
        return -1;
    }
    if (requestedLod >= model.lod.length) {
        // Scenery with several populated LODs is culled once past the end.
        // Single-populated imports keep their mesh visible at any distance.
        return populated.length > 1 ? -1 : populated[0];
    }
    for (let lod = requestedLod; lod >= 0; lod--) {
        if (lodLevelHasGeometry(model, lod)) {
            return lod;
        }
    }
    return populated[0];
}
