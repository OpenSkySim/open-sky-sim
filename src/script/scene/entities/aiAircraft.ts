import * as THREE from 'three';
import { StoresRack } from '../../weapons/storesRack';
import { pilotSeatsForBody } from './pilotFit';
import { CockpitPilot, cockpitLook } from './pilotFigure';
import { FrameShift } from '../../terrain/geodesy';
import { Palette } from '../../config/palettes/palette';
import { CanvasPainter } from '../../render/screen/canvasPainter';
import { LODHelper, getLodLevel } from '../../render/helpers';
import { SimProxyFlightModel } from '../../physics/model/simProxyFlightModel';
import { CombatSimClient } from '../../physics/sim/combatSimClient';
import { SimAircraftSpawn, SimGunConfig } from '../../physics/sim/simTypes';
import { UP } from '../../utils/math';
import { AiPilotOptions } from '../../ai/aiPilot';
import { Combatant, Faction } from '../../weapons/combatant';
import { Entity, ENTITY_TAGS } from '../entity';
import { SceneMaterialManager } from '../materials/materials';
import { ControlAxis, ControlSurfaceConfig, FlyableAircraftDef, SwingWingsConfig } from './aircraftDef';
import { poseSurface, stepWingSweep, WingSweepMode, wingSweepTarget } from './wingSweep';
import { AircraftFx } from './aircraftFx';
import { setAircraftShadowPose } from './aircraftShadow';
import { SUN_STATE } from '../materials/shaders/sun';
import { ModelManager } from '../models/models';
import { Scene, SceneLayers, drawsEntityLayers } from '../scene';
import { WeaponsTarget } from './weaponsTarget';
import { flightConfigWithArrestorHook } from './arrestorCables';
import { WreckField, WreckPart, WreckTracker } from './wreckField';
import { AirframeDamage } from './airframeDamage';
import { attachToRenderList } from '../../render/renderList';
import { ActorState } from '../../state/worldRecorder';
import { GearStruts } from './gearStruts';
import { curvedValue, newSurfaceInputs, slatDeployment, spinAngle, SurfaceInputs, surfaceValue } from './surfaceInputs';

/** Same hit sphere as the player — shared airframe, different input only. */
const DEFAULT_HIT_RADIUS = 10;
const LANDING_GEAR_ANIM_DURATION = 3; // Seconds — match PlayerEntity

// Enemy aircraft are centred on their own origin when framed by the target camera.
const AI_TARGET_LOCAL_CENTER = new THREE.Vector3(0, 0, 0);


/** A hinge-pivoted control surface rendered and animated on top of the body. */
interface AiControlSurface {
    model: LODHelper;
    pivot: THREE.Vector3;
    axis: THREE.Vector3;
    control: ControlAxis;
    sign: number;
    range: number;
    curve?: number[];
    /** Sliding part's offset at full travel (see ControlSurfaceConfig.slide). */
    slide?: THREE.Vector3;
    /** Not drawn while undeflected (see ControlSurfaceConfig.hideAtRest). */
    hideAtRest: boolean;
    /** Index of the sweep surface this one rides on, or -1. */
    parentIndex: number;
    /** Current deflection (rad), refreshed each frame before posing. */
    deflection: number;
}

export interface AiAircraftSpawn {
    position: THREE.Vector3;
    heading: number;
    airborne?: boolean;
    velocity?: THREE.Vector3;
    throttle?: number;
}

/**
 * An AI-flown opponent aircraft. Same {@link FlyableAircraftDef} FX + FM2 as the
 * player; only the control channel differs (`control: 'ai'` vs keyboard/joystick
 * on `'external'`). Physics live in the combat sim worker; this entity is a
 * snapshot-driven render proxy plus {@link Combatant}/{@link WeaponsTarget}.
 */
export class AiAircraftEntity implements Entity, Combatant, WeaponsTarget {

    readonly tags: string[] = [ENTITY_TAGS.AIRCRAFT];
    enabled = true;

    /** Set through {@link setFaction}, which tells the sim too. */
    faction: Faction;
    readonly simId: string;

    private readonly models: ModelManager;
    private readonly combatSim: CombatSimClient;
    private readonly flightModel: SimProxyFlightModel;
    private readonly fx: AircraftFx;

    private modelBody!: LODHelper;
    private modelShadow!: LODHelper;
    private modelLandingGear: LODHelper | undefined;
    /** Rigid seated pilots (origin at the eye point), one per crew seat: a model instance is drawn at one place per frame. */
    private modelPilots: CockpitPilot[] = [];
    /** Where the pilots sit under this airframe's canopy (body frame); none without a canopy to sit under. */
    private pilotSeats: THREE.Vector3[] = [];
    private pilotRecline = 0;
    private readonly _pilotPos = new THREE.Vector3();
    private gearAnimated = false;
    private gearAnimReady = false;
    private gearStruts: GearStruts | undefined;
    private controlSurfaces: AiControlSurface[] = [];
    private swingWings: SwingWingsConfig | undefined;

    private readonly obj = new THREE.Object3D();

    rebase(shift: FrameShift): void {
        this.flightModel.rebase(shift);
        shift.object(this.obj);
        shift.point(this.displayPosition);
        shift.orientation(this.displayQuaternion);
        shift.vector(this.displayVelocity);
        shift.point(this.shadowPosition);
        shift.orientation(this.shadowQuaternion);
        this.fx.rebase(shift);
    }
    private readonly displayPosition = new THREE.Vector3();
    private readonly displayQuaternion = new THREE.Quaternion();
    private readonly displayVelocity = new THREE.Vector3();
    private readonly shadowPosition = new THREE.Vector3();
    private readonly shadowQuaternion = new THREE.Quaternion();
    private readonly shadowScale = new THREE.Vector3(1, 1, 1);
    private readonly scale = new THREE.Vector3(1, 1, 1);
    private readonly _v = new THREE.Vector3();
    private readonly _q = new THREE.Quaternion();
    private readonly wreck = new WreckTracker();
    /** What hard but survivable ground impacts have done to the airframe: bent, torn. */
    readonly damage = new AirframeDamage();
    private damageLowestHealth = Infinity;
    private readonly _dmgPos = new THREE.Vector3();
    private readonly _dmgQuat = new THREE.Quaternion();
    private readonly _wreckVel = new THREE.Vector3();
    /** Solid-ground Y under the aircraft (flat datum, hills, decks). Defaults to water/flat Y=0. */
    private groundHeightAt: (x: number, z: number) => number = () => 0;

    // Mirrored render/animation state (authoritative values live in the worker).
    private gearDeployed = true;
    private flapsExtended = true;
    private airbrakesExtended = false;
    private health = 100;
    private readonly maxHealth = 100;

    constructor(
        models: ModelManager,
        def: FlyableAircraftDef,
        combatSim: CombatSimClient,
        simId: string,
        faction: Faction,
        spawn: AiAircraftSpawn,
        materials: SceneMaterialManager,
        gun: SimGunConfig,
        pilotOptions: AiPilotOptions = {},
    ) {
        this.models = models;
        this.faction = faction;
        this.simId = simId;
        this.combatSim = combatSim;
        this.flightModel = new SimProxyFlightModel(combatSim, simId, 'fm2');
        this.fx = new AircraftFx(materials);

        this.buildFromDef(def);

        // Register this aircraft with the worker before pushing its spawn state.
        this.combatSim.addAircraft({
            id: simId,
            faction,
            control: 'ai',
            kinematic: false,
            aircraftConfig: flightConfigWithArrestorHook(def),
            pilotOptions,
            hitRadius: DEFAULT_HIT_RADIUS,
            maxHealth: this.maxHealth,
            gun,
            collision: def.collisionMesh,
            spawn: this.toSimSpawn(spawn),
            enabled: true,
        });
        this.applyRenderSpawn(spawn);
        this.fx.ensureBound(this.modelBody.model);
    }

    /** A mission flight's stores (missionEditor loadout), hung on `def`'s pylons. */
    private stores: StoresRack | undefined;

    /** Hang a loadout (store id by pylon id) on `def`, the airframe it is flying; undefined takes it off. */
    setLoadout(def: FlyableAircraftDef, loadout: Readonly<Record<string, string>> | undefined): void {
        (this.stores ??= new StoresRack(this.models)).set(def, loadout);
    }

    /** Swap visual + FM to match the player's aircraft (same def, AI input). */
    loadAircraft(def: FlyableAircraftDef): void {
        this.stores?.set(def, undefined);
        this.buildFromDef(def);
        this.flightModel.setAircraft(flightConfigWithArrestorHook(def));
        this.fx.ensureBound(this.modelBody.model);
        this.syncGearVisual(this.gearDeployed, false);
    }

    /**
     * Solid-ground sampler used to place the planform shadow (carrier/hills/flat).
     * Reads the terrain mesh on screen, not the DEM: the shadow has to land on
     * the triangles the depth test compares it against. See drawnGroundHeightAt.
     */
    setGroundHeightAt(fn: (x: number, z: number) => number): void {
        this.groundHeightAt = fn;
    }

    /** Change sides: a pooled mission aircraft reused by a flight of the other side. */
    setFaction(faction: Faction): void {
        this.faction = faction;
        this.combatSim.setFaction(this.simId, faction);
    }

    respawn(spawn: AiAircraftSpawn): void {
        this.health = this.maxHealth;
        this.flapsExtended = !(spawn.airborne ?? false);
        this.combatSim.respawn(this.simId, this.toSimSpawn(spawn));
        this.applyRenderSpawn(spawn);
        this.fx.resetTrails();
        this.enabled = true;
    }

    /** A pilot for the next seat: each aircraft's crew of their own looks, picked by its id. */
    private newPilotModel(): CockpitPilot {
        let n = this.modelPilots.length;
        for (let i = 0; i < this.simId.length; i++) n = (n * 31 + this.simId.charCodeAt(i)) | 0;
        return new CockpitPilot(this.models, cockpitLook(n));
    }

    private buildFromDef(def: FlyableAircraftDef): void {
        this.fx.configureFromDef(def);

        this.pilotSeats = []; // until the new airframe has loaded
        this.modelBody = new LODHelper(this.models.getModel(def.body, (_, model) => {
            this.fx.onBodyModelLoaded(model);
            this.pilotSeats = pilotSeatsForBody(model, def, def.body).map(s => new THREE.Vector3(...s));
            this.pilotRecline = def.pilotRecline ?? 0;
        }));
        this.modelShadow = new LODHelper(this.models.getModel(def.shadow), 5);

        if (def.collision) {
            // Prefetch invisible collider glTF; combat uses baked collisionMesh.
            this.models.getModel(def.collision);
        }

        this.modelPilots = [this.newPilotModel()];

        this.modelLandingGear = undefined;
        this.gearAnimated = false;
        this.gearAnimReady = false;
        this.gearStruts = undefined;
        if (def.gear) {
            const animated = def.gearAnimated ?? true;
            this.gearAnimated = animated;
            this.models.getModel(def.gear, (_, model) => {
                this.modelLandingGear = new LODHelper(model);
                this.gearStruts = def.gearStruts && new GearStruts(this.modelLandingGear, def.gearStruts);
                if (animated) {
                    this.modelLandingGear.setPlaybackDuration(LANDING_GEAR_ANIM_DURATION);
                    this.modelLandingGear.setHideStaticAtClipStart(true);
                    this.gearAnimReady = true;
                    this.syncGearVisual(this.gearDeployed, false);
                }
            });
        }

        this.controlSurfaces = def.surfaces.map((s: ControlSurfaceConfig): AiControlSurface => ({
            model: new LODHelper(this.models.getModel(s.model)),
            pivot: new THREE.Vector3().fromArray(s.pivot),
            axis: new THREE.Vector3().fromArray(s.axis),
            control: s.control,
            sign: s.sign,
            range: s.rangeRad,
            curve: s.curve,
            slide: s.slide ? new THREE.Vector3().fromArray(s.slide) : undefined,
            hideAtRest: s.hideAtRest ?? false,
            parentIndex: s.sweepParent ? def.surfaces.findIndex(o => o.role === s.sweepParent) : -1,
            deflection: 0,
        }));
        this.swingWings = def.swingWings;
        this.fx.setWingSweepSource(() => this.replayState?.surfaces.sweep ?? this.wingSweepUnit);
    }

    /** Snap or play the gear clip to match deployed/retracted (F-22: t=1 extended). */
    private syncGearVisual(deployed: boolean, animate: boolean): void {
        if (!this.modelLandingGear || !this.gearAnimated || !this.gearAnimReady) {
            return;
        }
        if (!animate) {
            this.modelLandingGear.setPlaybackPosition(deployed ? 1 : 0);
            return;
        }
        if (deployed) {
            this.modelLandingGear.setPlaybackPosition(0);
            this.modelLandingGear.play();
        } else {
            this.modelLandingGear.setPlaybackPosition(1);
            this.modelLandingGear.playBackwards();
        }
    }

    private toSimSpawn(spawn: AiAircraftSpawn): SimAircraftSpawn {
        const airborne = spawn.airborne ?? false;
        this._q.setFromAxisAngle(UP, spawn.heading);
        return {
            position: spawn.position.toArray() as [number, number, number],
            quaternion: this._q.toArray() as [number, number, number, number],
            velocity: spawn.velocity ? (spawn.velocity.toArray() as [number, number, number]) : undefined,
            landed: !airborne,
            throttle: spawn.throttle ?? 0,
            airborne,
        };
    }

    /** Prime the render proxy so cameras don't jump before the first snapshot. */
    private applyRenderSpawn(spawn: AiAircraftSpawn): void {
        const airborne = spawn.airborne ?? false;
        this._q.setFromAxisAngle(UP, spawn.heading);
        this.flightModel.position = spawn.position;
        this.flightModel.quaternion = this._q;
        this.obj.position.copy(spawn.position);
        this.obj.quaternion.copy(this._q);
        if (spawn.velocity) {
            this.flightModel.velocityVector = spawn.velocity;
        }
        this.flightModel.setLanded(!airborne);
        this.flightModel.invalidateSimDeviceState();
        this.gearDeployed = !airborne;
        this.flapsExtended = !airborne;
        this.syncGearVisual(this.gearDeployed, false);
    }

    init(_scene: Scene): void {
        // Nothing
    }

    update(delta: number): void {
        // Physics + AI run in the worker; mirror authoritative state for rendering.
        const gear = this.flightModel.getSimGearDeployed();
        if (gear !== null && gear !== this.gearDeployed) {
            this.gearDeployed = gear;
            this.syncGearVisual(gear, true);
        }
        const flaps = this.flightModel.getSimFlapsExtended();
        if (flaps !== null) {
            this.flapsExtended = flaps;
        }
        const airbrakes = this.flightModel.getSimAirbrakesExtended();
        if (airbrakes !== null) {
            this.airbrakesExtended = airbrakes;
        }
        this.wingSweepUnit = stepWingSweep(
            this.wingSweepUnit,
            wingSweepTarget(WingSweepMode.AUTO, this.flightModel.velocityVector.length(), this.swingWings),
            delta, this.swingWings);
        const health = this.flightModel.getSimHealth();
        if (health >= 0) {
            this.health = health;
        }
        this.repairDamageIfRestored();
        if (this.gearAnimated) {
            this.modelLandingGear?.update(delta);
        }
        this.obj.position.copy(this.flightModel.position);
        this.obj.quaternion.copy(this.flightModel.quaternion);

        this.fx.ensureBound(this.modelBody.model);
        this.flightModel.getRenderPosition(this.displayPosition);
        this.flightModel.getRenderQuaternion(this.displayQuaternion);
        this.flightModel.getRenderVelocity(this.displayVelocity);
        this.fx.update(
            this.flightModel.getSimThrottleLever(),
            this.flightModel.useAfterburnerThrottleDetents(),
            this.displayPosition,
            this.displayQuaternion,
            this.displayVelocity,
        );
    }

    // --- Combatant -----------------------------------------------------------

    readPosition(target: THREE.Vector3): THREE.Vector3 { return target.copy(this.flightModel.position); }
    readVelocity(target: THREE.Vector3): THREE.Vector3 { return target.copy(this.flightModel.velocityVector); }
    getHitRadius(): number { return DEFAULT_HIT_RADIUS; }

    isCrashed(): boolean {
        return this.flightModel.isCrashed();
    }

    isAlive(): boolean {
        return this.enabled && this.health > 0 && !this.isCrashed();
    }

    /** Damage is applied inside the worker; this is a no-op for the render proxy. */
    applyDamage(_amount: number): void {
        // No-op: authoritative health lives in the combat sim worker.
    }

    /** Visual wing sweep [0,1], scheduled against airspeed. */
    private wingSweepUnit = 0;
    /** Scratch for this frame's live surface inputs. */
    private readonly surfaceInputs = newSurfaceInputs();

    private get flapsProgressUnit(): number {
        return this.flapsExtended ? 1 : 0;
    }

    private get airbrakesProgressUnit(): number {
        return this.airbrakesExtended ? 1 : 0;
    }

    /** What the moving surfaces are posed from right now (see PlayerEntity.captureSurfaceInputs). */
    captureSurfaceInputs(out: SurfaceInputs): SurfaceInputs {
        out.pitch = this.flightModel.getCommandedElevator();
        out.roll = this.flightModel.getCommandedAileron();
        out.yaw = this.flightModel.getCommandedRudder();
        out.flaps = this.flapsProgressUnit;
        out.slats = slatDeployment(this.flapsProgressUnit, this.flightModel.getAngleOfAttack());
        out.airbrake = this.airbrakesProgressUnit;
        out.sweep = this.wingSweepUnit;
        out.fold = 0;
        out.doors = 0;
        this.flightModel.getStrutCompression(out);
        return out;
    }

    // --- WeaponsTarget: designation from the player's target MFD --------------

    /** Render-space position, so the target camera tracks what is actually drawn. */
    get position(): THREE.Vector3 {
        return this.getDisplayPosition();
    }

    get localCenter(): THREE.Vector3 {
        return AI_TARGET_LOCAL_CENTER;
    }

    get maxSize(): number {
        return this.modelBody.model.maxSize;
    }

    get targetType(): string {
        return 'Enemy plane';
    }

    get targetLocation(): string {
        return this.targetManeuver ?? 'Airborne';
    }

    get targetManeuver(): string | undefined {
        return this.combatSim.getManeuverLabel(this.simId);
    }

    get airborne(): boolean {
        return true;
    }

    get targetSpeedMps(): number {
        return this.flightModel.velocityVector.length();
    }

    get targetLoadFactorG(): number {
        return this.flightModel.getLoadFactorG();
    }

    get targetHealthFraction(): number {
        return this.health / this.maxHealth;
    }

    get targetStickPitch(): number {
        return this.flightModel.getSimStickPitch();
    }

    get targetStickRoll(): number {
        return this.flightModel.getSimStickRoll();
    }

    get targetThrottle(): number {
        return this.flightModel.getSimThrottleLever();
    }

    // --- Render transform (for chase cameras) --------------------------------

    /** Interpolated render-space position, freshly sampled from the flight model (or the replay's). */
    getDisplayPosition(): THREE.Vector3 {
        if (this.replayState) {
            return this.displayPosition.copy(this.replayState.position);
        }
        return this.flightModel.getRenderPosition(this.displayPosition);
    }

    /** Interpolated render-space orientation, freshly sampled from the flight model (or the replay's). */
    getDisplayQuaternion(): THREE.Quaternion {
        if (this.replayState) {
            return this.displayQuaternion.copy(this.replayState.quaternion);
        }
        return this.flightModel.getRenderQuaternion(this.displayQuaternion);
    }

    // --- Flight replay ---------------------------------------------------------

    /**
     * While a replay shows this aircraft: the recorded state it is drawn at,
     * or null when it was not in the air at that moment (drawn not at all).
     * Undefined: live, from the sim.
     */
    private replayState: ActorState | null | undefined;

    /** This aircraft's state now, for the flight recorder; false when it is not in the world. */
    captureReplayState(out: ActorState): boolean {
        if (!this.enabled) {
            return false;
        }
        // The sim's own state, not the render-interpolated one: the player is
        // recorded the same way, so a formation stays a formation.
        out.position.copy(this.flightModel.position);
        out.quaternion.copy(this.flightModel.quaternion);
        out.velocity.copy(this.flightModel.velocityVector);
        out.throttle = this.flightModel.getSimThrottleLever();
        out.gear = this.gearDeployed;
        out.crashed = this.isCrashed() || this.wreck.shown;
        out.alive = this.isAlive();
        this.captureSurfaceInputs(out.surfaces);
        return true;
    }

    /** The recorded state it is drawn at in a replay (null: absent then); undefined when live. */
    get replay(): ActorState | null | undefined {
        return this.replayState;
    }

    /** Draw at a recorded state (see {@link replayState}); undefined goes back to the live sim. */
    setReplayState(state: ActorState | null | undefined): void {
        const gear = state ? state.gear : state === undefined ? this.flightModel.getSimGearDeployed() : null;
        if (gear !== null && gear !== this.gearDeployed) {
            this.gearDeployed = gear;
            this.syncGearVisual(gear, false);
        }
        this.replayState = state;
    }

    // --- Rendering -----------------------------------------------------------

    render3D(targetWidth: number, targetHeight: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette): void {
        if (!drawsEntityLayers(lists)) {
            return;
        }
        const replay = this.replayState;
        if (replay === null || replay?.crashed) {
            // Not there yet, or already in pieces (the wreck field shows those).
            return;
        }
        if (replay) {
            this.displayPosition.copy(replay.position);
            this.displayQuaternion.copy(replay.quaternion);
            this.displayVelocity.copy(replay.velocity);
        } else {
            this.flightModel.getRenderPosition(this.displayPosition);
            this.flightModel.getRenderQuaternion(this.displayQuaternion);
            this.flightModel.getRenderVelocity(this.displayVelocity);
        }
        this.fx.update(
            replay ? replay.throttle : this.flightModel.getSimThrottleLever(),
            this.flightModel.useAfterburnerThrottleDetents(),
            this.displayPosition,
            this.displayQuaternion,
            this.displayVelocity,
        );

        if (!replay) {
            this.updateWreck();
            if (this.wreck.shown) {
                return;
            }
        }
        const crashed = !replay && this.isCrashed();

        // No planform silhouette once the sun is too low to cast one.
        if (!crashed && SUN_STATE.shadowStrength > 0) {
            setAircraftShadowPose(
                this.displayPosition, this.displayQuaternion, this.groundHeightAt,
                0.5 * this.modelShadow.model.maxSize,
                this.shadowPosition, this.shadowQuaternion, this.shadowScale, this._v);
            this.modelShadow.addToRenderList(
                this.shadowPosition, this.shadowQuaternion, this.shadowScale,
                targetWidth, camera, palette,
                // After EntityVolumes so deck/hull meshes do not overwrite the silhouette.
                SceneLayers.EntityFX, SceneLayers.EntityFX, lists);
        }

        const lodCount = this.modelBody.model.lod.length;
        const lod = lodCount === 0 ? 0 : Math.min(
            getLodLevel(this.displayPosition, this.scale, targetWidth, camera, this.modelBody.model.maxSize),
            lodCount - 1,
        );
        if (this.damage.root) {
            // Bent and torn by an impact it survived: the damaged airframe, in place of the whole one.
            const list = lists.get(SceneLayers.EntityVolumes);
            if (list) {
                this.damage.root.position.copy(this.displayPosition);
                this.damage.root.quaternion.copy(this.displayQuaternion);
                attachToRenderList(list, this.damage.root);
            }
        } else {
            this.modelBody.addToRenderList(
                this.displayPosition, this.displayQuaternion, this.scale,
                targetWidth, camera, palette,
                SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists, lod);
            if (lod === 0) {
                this.stores?.render(this.displayPosition, this.displayQuaternion, this.scale,
                    targetWidth, camera, lists, palette);
            }
        }

        this.fx.addAfterburnerToRenderList(lists);

        // Close up, add the articulated parts (gear + hinge-pivoted surfaces).
        if (lod === 0) {
            // Animated gear stays drawn when up so bay doors remain in the closed
            // clip pose; static gear is simply omitted when retracted. Wait for
            // the clip to bind before drawing retracted gear (avoids open-door rest).
            const showLandingGear = this.gearDeployed
                || (this.gearAnimated && this.gearAnimReady);
            const inputs = replay ? replay.surfaces : this.captureSurfaceInputs(this.surfaceInputs);
            this.gearStruts?.apply(inputs);
            if (showLandingGear && !this.damage.gearInRoot && !this.damage.isPartRipped(0)) {
                this._dmgPos.copy(this.displayPosition);
                this._dmgQuat.copy(this.displayQuaternion);
                this.damage.transformPart(
                    0, this._dmgPos, this._dmgQuat, this.displayPosition, this.displayQuaternion, this.scale);
                this.modelLandingGear?.addToRenderList(
                    this._dmgPos, this._dmgQuat, this.scale,
                    targetWidth, camera, palette,
                    SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists, 0);
            }

            for (const d of this.controlSurfaces) {
                d.deflection = crashed ? 0
                    : d.control === 'spin' ? spinAngle(d.sign * d.range)
                    : curvedValue(surfaceValue(inputs, d.control, d.sign), d.curve) * d.range;
            }
            for (let i = 0; i < this.controlSurfaces.length; i++) {
                const d = this.controlSurfaces[i];
                if (this.damage.isPartRipped(1 + i) || this.damage.rootParts.has(1 + i)) {
                    continue; // torn off by an earlier impact
                }
                if (d.hideAtRest && d.deflection === 0) continue;
                poseSurface(
                    d, d.parentIndex >= 0 ? this.controlSurfaces[d.parentIndex] : undefined,
                    this.displayPosition, this.displayQuaternion, this._v, this._q);
                this.damage.transformPart(
                    1 + i, this._v, this._q, this.displayPosition, this.displayQuaternion, this.scale);
                d.model.addToRenderList(
                    this._v, this._q, this.scale,
                    targetWidth, camera, palette,
                    SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists, 0);
            }

            // The pilots, under the canopy glass.
            if (!crashed) {
                this.pilotSeats.forEach((seat, i) => {
                    this.modelPilots[i] ??= this.newPilotModel();
                    this.modelPilots[i].recline = this.pilotRecline;
                    this._pilotPos.copy(seat)
                        .multiply(this.scale)
                        .applyQuaternion(this.displayQuaternion).add(this.displayPosition);
                    this.modelPilots[i].addToRenderList(
                        this._pilotPos, this.displayQuaternion, this.scale,
                        targetWidth, camera, palette,
                        SceneLayers.EntityFlats, SceneLayers.EntityVolumes, lists);
                });
            }
        }

        this.fx.addTrailsToRenderList(lists, camera);
    }

    render2D(_targetWidth: number, _targetHeight: number, _camera: THREE.Camera, _lists: Set<string>, _painter: CanvasPainter, _palette: Palette): void {
        // Nothing
    }

    /** Where the airframe goes to pieces when it crashes. */
    setWreckField(field: WreckField): void {
        this.wreck.field = field;
    }

    /** Break the airframe up on the frame it first reads as crashed. */
    private updateWreck(): void {
        const field = this.wreck.field;
        if (!field) {
            return;
        }
        const vel = this.wreck.sample(this.isCrashed(), this.displayVelocity, this._wreckVel);
        if (vel === undefined) {
            return;
        }
        this.wreck.shown = field.spawn({
            id: this.simId,
            body: this.modelBody.model,
            position: this.displayPosition.clone(),
            quaternion: this.displayQuaternion.clone(),
            scale: this.scale.clone(),
            velocity: vel.clone(),
            parts: this.collectWreckParts(),
            damage: this.damage.active ? this.damage : undefined,
        });
    }

    /** The gear and control surfaces as pieces, at their undamaged poses (gear id 0, surface i id 1 + i). */
    private collectWreckParts(): WreckPart[] {
        const parts: WreckPart[] = [];
        if (this.modelLandingGear && (this.gearDeployed || this.gearAnimated)) {
            parts.push({
                id: 0,
                model: this.modelLandingGear.model,
                position: this.displayPosition.clone(),
                quaternion: this.displayQuaternion.clone(),
                kind: 'gear',
            });
        }
        for (let i = 0; i < this.controlSurfaces.length; i++) {
            const d = this.controlSurfaces[i];
            if (d.hideAtRest && d.deflection === 0) continue;
            poseSurface(
                d, d.parentIndex >= 0 ? this.controlSurfaces[d.parentIndex] : undefined,
                this.displayPosition, this.displayQuaternion, this._v, this._q);
            parts.push({
                id: 1 + i,
                model: d.model.model,
                position: this._v.clone(),
                quaternion: this._q.clone(),
                kind: 'surface',
            });
        }
        return parts;
    }

    /**
     * The aircraft has hit the ground hard but not hard enough to be destroyed:
     * bend its airframe and tear off what the blow is hard enough to take
     * (see WreckField.applyDamage). `severity` is on the crash scale, `hit` the
     * impact point in the scene.
     */
    noteGroundImpact(severity: number, hit: THREE.Vector3): void {
        const field = this.wreck.field;
        if (!field || this.isCrashed() || this.wreck.shown) {
            return;
        }
        this.flightModel.getRenderPosition(this.displayPosition);
        this.flightModel.getRenderQuaternion(this.displayQuaternion);
        this.flightModel.getRenderVelocity(this.displayVelocity);
        field.applyDamage({
            id: this.simId,
            body: this.modelBody.model,
            position: this.displayPosition.clone(),
            quaternion: this.displayQuaternion.clone(),
            scale: this.scale.clone(),
            velocity: this.displayVelocity.clone(),
            parts: this.collectWreckParts(),
        }, this.damage, severity, hit);
        this.damageLowestHealth = Math.min(this.damageLowestHealth, this.health);
    }

    /**
     * A point of the airframe (body frame, metres) in the scene, for fires that
     * start on it when it is damaged. False once the aircraft has crashed: its
     * wreck carries its own fires then.
     */
    damagePointWorld(local: THREE.Vector3, out: THREE.Vector3): boolean {
        if (this.isCrashed() || this.wreck.shown) {
            return false;
        }
        out.copy(local).applyQuaternion(this.displayQuaternion).add(this.displayPosition);
        return true;
    }

    /** A new aircraft (health back to full after it was lower) is not damaged. */
    private repairDamageIfRestored(): void {
        if (!this.damage.active) {
            this.damageLowestHealth = Infinity;
            return;
        }
        this.damageLowestHealth = Math.min(this.damageLowestHealth, this.health);
        if (this.health >= this.maxHealth && this.damageLowestHealth < this.maxHealth - 0.1) {
            this.damage.reset();
            this.damageLowestHealth = Infinity;
        }
    }
}
