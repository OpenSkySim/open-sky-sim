import { CARRIER_HAS_HANGAR_RUN, CARRIER_MODEL_URL, carrierWorkerName, perCarrier } from './activeCarrier';
import * as THREE from 'three';
import { AudioSystem } from '../audio/audioSystem';
import { ConfigService, Foveation } from '../config/configService';
import { isOverlayKeyEvent } from '../input/overlayKeys';
import { daytimePalette } from '../config/palettes/daytimePalette';
import { SnowField } from '../snow/snowField';
import { LAPSE_C_PER_M } from '../snow/climate';
import { snowShare } from '../snow/snowModel';
import { cloudSnow } from '../snow/snowfall';
import { SNOWFALL_UNIFORMS, SnowSide, placeFlakes, snowTopM } from '../scene/models/lib/snowfallModelBuilder';
import { Palette, PaletteCategory, PaletteColor } from '../config/palettes/palette';
import { ShowcasePalette } from '../config/palettes/showcase';
import { HDMidnightPalette } from '../config/palettes/hd-midnight';
import { HDNoonPalette } from '../config/palettes/hd-noon';
import { loadSettings, SpawnMode, updateSettings } from '../config/settingsStorage';
import { Kernel, KernelRenderTask, KernelUpdateTask } from '../core/kernel';
import { fm2GroundRestHeight } from '../physics/fm2/fm2AircraftConfig';
import { AIRBASE_RUNWAY as AIRBASE_RUNWAY_RAW, APPROACH_ALTITUDE_M, APPROACH_SPEED_MPS, COCKPIT_FAR, COCKPIT_FOV, HIGH_ALTITUDE_M, H_RES, PLANE_DISTANCE_TO_GROUND, RUNWAY_HALF_LENGTH_M, SPACE_ALTITUDE_M, V_RES } from '../defs';
import {
    DEFAULT_SUN_HOURS, setSunPlace, setSunTime, SUN_DIRECTION, SUN_STATE, SUN_VISIBILITY, sunVisibilityFor,
} from '../scene/materials/shaders/sun';
import {
    DISC_DIAMETER_DEG as SUN_DISC_DIAMETER_DEG, placeSun, SUN_SET_ELEVATION_DEG,
} from '../scene/models/lib/sunModelBuilder';

/** How far out along the sun's bearing terrain is searched for a skyline. */
const SUN_SKYLINE_RANGE_M = 100_000;
/**
 * Frames between skyline searches. It is ~200 ground reads and only sets the
 * clouds' light, which a few frames' lag cannot show.
 */
const SUN_SKYLINE_EVERY_FRAMES = 4;
import { fitToGamut, GLARE_CLOUD_T, makeSkyPainter, paintSkyDome, SkyDome, skyDomeOf } from '../scene/models/lib/skyDomeModelBuilder';
import { paintSunBloom } from '../scene/models/lib/sunModelBuilder';
import { CloudSettings } from '../config/cloudSettings';
import { Season } from '../config/season';
import { setCloudsSoft } from '../scene/models/lib/softClouds';
import { CLOUD_BLUR, CLOUD_DISTANCE } from '../scene/models/lib/cloudBlur';
import { IMPOSTOR_UNIFORMS, impostorStats, setImpostorBlur, updateImpostorLayout } from '../scene/models/lib/overcastImpostorModelBuilder';
import { GLOBE_CLOUD_UNIFORMS, cloudHandover, cloudShape, cloudWeather, ecefOfScene, setOvercastFrame, OVERCAST_SCALE, OVERCAST_TEMPORAL, OVERCAST_UNIFORMS, overcastDebug, overcastSunTransmittance } from '../scene/models/lib/overcastModelBuilder';
import { ATMOSPHERE_SHELL_UNIFORMS, SHELL_MAX_AREAS, bakedInsideRadiusM } from '../scene/models/lib/atmosphereShellModelBuilder';
import { earthMap } from '../scene/earthMap';
import { GlobeSnowMap } from '../scene/globeSnowMap';
import { adjustColourInPlace } from '../scene/materials/shaders/colourAdjust';
import { SPACE_FOG } from '../scene/materials/shaders/spaceFog';
import { HAZE_UNIFORMS, setScatterSun } from '../scene/materials/shaders/haze';
import { Model } from '../scene/models/models';
import { setTerrainRangeCapM, terrainMaxZoomForAltitudeM } from '../terrain/lod';
import { viewBandsM, viewLayerM } from '../config/viewRanges';
import { EDGE_LIFT_FADE_M } from '../terrain/terrainEntity';
import { Renderer, RenderLayer, RenderTargetType } from "../render/renderer";
import { SceneCamera } from '../scene/cameras/camera';
import { DebrisField } from '../scene/entities/debrisField';
import { WreckField } from '../scene/entities/wreckField';
import { ImpactMarks } from '../scene/entities/impactMarks';
import { MovingSurface } from '../scene/entities/movingSurface';
import { DamageSmokeField } from '../scene/entities/damageSmokeField';
import { GroundTargetEntity } from '../scene/entities/groundTarget';
import { ActivePlayArea, areaContains, homeArea, resolvePlayArea, terrainAreas } from '../terrain/playArea';
import { carrierSurfaceY, chooseCarrierSite } from './carrierSite';
import { Airfield, AirfieldBuilding, airfieldsInArea } from '../terrain/airfields';
import {
    SceneRunway, airfieldChoices, headingForward, pickStartRunway, regionalHomeBase, runwayKey, sceneRunwaysOf,
} from './activeAirfield';
import {
    AIRFIELD_SURFACE_EPS_M, GroundStrip, buildAirfieldModel, buildingHeightM, combineCover, repaintGroundStrip,
    sampleGroundStrip,
} from '../scene/airfield/airfieldModel';
import { WGS84_A, WGS84_B, cloneEnuBasis, ecefToEnu, enuFrameRotation, geodeticOnSurfaceAtEnu, geodeticToEcef, geodeticToWorld, makeEnuBasis, sceneFromEnu, seaLevelSceneY, worldToGeodetic } from '../terrain/geodesy';
import { openSettingsDialog } from '../ui/settings/settingsLauncher';
import { FogQuality } from '../config/profiles/profile';
import { MAP_FOV_DEG, MAP_TRIANGLE_BUDGET, MapView, isMapViewPage, mapViewUrl } from './mapView';
import { setMapDetailScale, setMapLod } from '../terrain/quadtree';
import { setCoverUnderlay, setLeafCoverFromM } from '../terrain/coverTextures';
import { setBuildingsAtOnce } from '../terrain/buildingMeshes';
import { ArrestorCablesEntity } from '../scene/entities/arrestorCablesEntity';
import { BarricadeEntity } from '../scene/entities/barricadeEntity';
import { CarrierDeckEntity } from '../scene/entities/carrierDeckEntity';
import { IS_ULYANOVSK } from './activeCarrier';
import { imageInGlass } from '../scene/entities/commandRoomGlass';
import { CarrierSight, carrierSight, inHangarPlan } from '../scene/entities/carrierSight';
import { CarrierChaseTarget, CarrierParkedAircraftEntity, KUZ_HANGAR_FLOOR_Y, KUZ_HANGAR_SPAWN_SLOT, KUZ_READY_ROOM_START, kuzIndoors, kuzLampShare } from '../scene/entities/carrierParkedAircraft';
import { CarrierHangarSpawnEntity } from '../scene/entities/carrierHangarSpawn';
import { CarrierDeckSurface } from '../scene/entities/carrierDeckSurface';
import type { AirframeCollider } from '../physics/barricade/webBarricade';
import { WebDeck } from '../physics/barricade/webDeck';
import { BarricadeEngagement, BARRICADE_DECK_Y, barricadeFrameWorld } from '../scene/entities/barricadeSpec';
import {
    ANGLED_DECK_AXIS, CARRIER_GLIDESLOPE_TAN, HOOK_TOUCHDOWN_STATION_M, KUZ_DECK_Y, TAKEOFF_POSITIONS, angledDeckPoint, headingAlong,
} from '../scene/entities/carrierDeckLayout';
import { ARRESTOR_CARRIER_ORIGIN, ArrestorCarrierPose } from '../scene/entities/arrestorCables';
import { ShipWakeEntity } from '../scene/entities/shipWake';
import {
    CockpitEntity, CockpitMFD2X, CockpitMFD2Y, CockpitMFDSize,
} from '../scene/entities/overlay/cockpit';
import { CockpitInteriorEntity } from '../scene/entities/overlay/cockpitInterior';
import { CARRIER_CG_ABOVE_HOOK_M, ILS_GLIDESLOPE_TAN } from '../scene/entities/overlay/approachAids';
import { ExteriorDataEntity } from '../scene/entities/overlay/exteriorData';
import { HUDEntity } from '../scene/entities/overlay/hud';
import { PerfHudEntity } from '../scene/entities/overlay/perfHud';
import { AircraftDeviceState, PlayerEntity, PlayerSpawnState } from '../scene/entities/player';
import { CrewGesture, SoloAct, attend, fade, newGesture } from '../scene/entities/crewAct';
import { CREW_PACE_FLOATS, CrewPace, CrewWalk, crewWalks } from '../scene/entities/crewRound';
import { ALL_CREW_POSTS, CrewPost, crewGesture, crewPostInView } from '../scene/entities/shipCrew';
import { CREW_HALF_DEPTH_M, CREW_HALF_WIDTH_M, CREW_PICK_HEIGHT_M, CrewSpot, KUZ_CREW_SPOTS, pickPoint, pickStandingPilot } from '../scene/entities/pilotCrew';
import { pilotLook } from '../scene/entities/pilotLook';
import { KUZ_SEATS, SEAT_PICK_HEIGHT_M, nearestSeat, sameSeat, seatStandSpot } from '../scene/entities/pilotSeats';
import { PilotWalkerDemo, PilotWalkerEntity } from '../scene/entities/pilotWalker';
import { PilotWalkController, WalkIntent, WalkObstacle, WalkWorld, obstacleOnLevel } from '../scene/entities/pilotWalkController';
import { CarrierWalkSurface } from '../scene/entities/carrierWalkSurface';
import { CarrierMachinery, bakeLiftColliders, hangarFloorSoup, isCarrierMovingNode } from '../scene/entities/carrierMachinery';
import { ON_FOOT_AIM_HEIGHT_M, ON_FOOT_LOOK_HEIGHT_M, ON_FOOT_MIN_BEHIND_M, ON_FOOT_NEAR_M, OnFootCameraUpdater } from './cameraUpdaters/onFootCameraUpdater';
import { CutawayShape, clearCutaway, setCutaway } from '../scene/materials/shaders/cutaway';
import { setLampCarrier } from '../scene/materials/shaders/lamps';
import {
    bakeCollisionMeshFromModel,
    createCarrierMeshCollider,
    MeshColliderIndex, carrierBelowDeck, sampleCarrierBelowDeckY, sampleCarrierLiftY, sampleCarrierMeshSurfaceYMax,
    CarrierMeshCollider,
} from '../scene/entities/carrierDeck';
import { KUZ_LEVEL_QUAT, carrierRestRotation } from '../scene/entities/carrierLevel';
import {
    sampleSkiJumpSurfaceYMax, SkiJumpCollider,
} from '../scene/entities/skiJump';
import { SurfacePadCollider, SurfacePadIndex, sampleSurfacePadY } from '../scene/entities/surfacePad';
import { buildSurfaceExclusion } from '../terrain/surfaceExclusion';
import { SceneryField, SceneryFieldSettings } from '../scene/entities/sceneryField';
import { CLOUD_SCALE } from '../scene/models/lib/cloudModelBuilder';
import { SimpleEntity } from '../scene/entities/simpleEntity';
import { nearestSegment } from '../scene/entities/roadSnap';
import { PLAYER_CAR_MODEL_URL, PlayerCarEntity } from '../scene/entities/playerCar';
import { StaticSceneryEntity } from '../scene/entities/staticScenery';
import { ENTITY_TAGS, Entity } from '../scene/entity';
import { SceneMaterialManager } from "../scene/materials/materials";
import { ModelManager } from "../scene/models/models";
import { Scene, SceneLayers } from '../scene/scene';
import { updateTargetCamera } from '../scene/utils';
import { assertIsDefined } from '../utils/asserts';
import { clamp, FORWARD, RIGHT, UP } from '../utils/math';
import { CameraUpdater } from './cameraUpdaters/cameraUpdater';
import { CockpitFrontCameraUpdater } from './cameraUpdaters/cockpitFrontCameraUpdater';
import { CrashedCameraUpdater } from './cameraUpdaters/crashedCameraUpdater';
import { ExteriorFrontBehindCameraUpdater, ExteriorViewHeading } from './cameraUpdaters/exteriorFrontBehindCameraUpdater';
import { AiExteriorCameraUpdater, AI_SPAWN_DISTANCE_M } from './cameraUpdaters/aiExteriorCameraUpdater';
import { ExteriorSideCameraUpdater, ExteriorViewSide } from './cameraUpdaters/exteriorSideCameraUpdater';
import { CarrierOverSternCameraUpdater } from './cameraUpdaters/carrierOverSternCameraUpdater';
import { TargetFromCameraUpdater } from './cameraUpdaters/targetFromCameraUpdater';
import { TargetToCameraUpdater } from './cameraUpdaters/targetToCameraUpdater';
import { ShowcaseCameraUpdater } from './cameraUpdaters/showcaseCameraUpdater';
import { FixedCameraUpdater } from './cameraUpdaters/fixedCameraUpdater';
import { ChaseCameraUpdater } from './cameraUpdaters/chaseCameraUpdater';
import { FlyByCameraUpdater } from './cameraUpdaters/flyByCameraUpdater';
import { TowerCameraUpdater } from './cameraUpdaters/towerCameraUpdater';
import {
    FixedCameraRates, FixedCameraTuning, fixedCameraInput, stepFixedCameraRates, zeroFixedCameraRates,
} from './cameraUpdaters/fixedCameraControl';
import { CameraRoute, cameraRouteFromLocation, clearCameraRouteFromLocation, onFootFromLocation, parseCameraRoute, writeCameraRouteToLocation } from './cameraRoute';
import { clearMissionFromLocation, missionUrl, parseAppRoute, splitAppUrl } from './appRoute';
import { AppNavigator, startAppRouter } from '../ui/appRouter';
import { SpawnDestination, airfieldEntryOf, savePendingDestination, takePendingDestination } from './spawnSearch';
import type { TerrainArea } from '../terrain/manifest';
import { restoreMainCameraParameters } from './stateUtils';
import { LoadoutPreview } from './loadoutPreview';
import { pylonsOf } from '../weapons/pylons';
import { SpawnMenuEntity } from '../scene/entities/overlay/spawnMenu';
import {
    fadeOutBootProgress, setBootProgress, setBootStreaming, startStreamHoldBar,
} from '../osd/bootProgress';
import { SpawnPanel } from '../osd/spawnPanel';
import { AircraftRegistry, DEFAULT_AIRCRAFT_ID, buildF22Def, groupAircraftByModel, isOffered } from './aircraftRegistry';
import { mergePackLists, PackEntry } from './builtinPacks';
import { FlyableAircraftDef } from '../scene/entities/aircraftDef';
import { flightConfigWithArrestorHook } from '../scene/entities/arrestorCables';
import { defaultFm2Config } from '../physics/fm2/fm2AircraftConfig';
import { fitTypeGear } from '../physics/fm2/gearFit';
import { LODHelper } from '../render/helpers';
import { Obstacle, Runway } from '../ai/worldQuery';
import { AiFlightPhase, AiPilotOptions, AiRoute, AiSkillLevel, FORMATION_SLOT } from '../ai/aiPilot';
import { AiAircraftEntity, AiAircraftSpawn } from '../scene/entities/aiAircraft';
import { AltitudeRef, Flight, FlightEndpoint, MAX_FLIGHTS, Mission } from '../mission/flightPlan';
import { MissionEditor, RunwayEnd } from '../mission/missionEditor';
import { loadMission } from '../mission/missionStore';
import { MissionOverlay } from './missionOverlay';
import { mountMissionPanel } from '../ui/mission/missionLauncher';
import { WeaponsField } from '../scene/entities/weaponsField';
import { advanceFxClock } from '../scene/fxClock';
import { Faction } from '../weapons/combatant';
import { AircraftOutline, blockContact, CarrierBlock, outlineFromAbove } from '../physics/sim/carrierBlocks';
import { CombatSimClient, simStepFor } from '../physics/sim/combatSimClient';
import { SimProxyFlightModel } from '../physics/model/simProxyFlightModel';
import { SerializedWorld, serializeStaticColliders, serializeWorld, defaultArrestorCableField, serializeArrestorCables } from '../physics/sim/serializedWorld';
import { LandArrestorWire, landArrestorFields, landArrestorWiresOf, landWireById } from '../scene/entities/landArrestorWires';
import { LandArrestorWiresEntity } from '../scene/entities/landArrestorWiresEntity';
import { osmSkiJumpsOf } from '../scene/entities/osmSkiJumps';
import { pavementColliders } from '../scene/airfield/pavementColliders';
import { SkiJumpModelLibBuilder } from '../scene/models/lib/skiJumpModelBuilder';
import { HeightFieldSender, MirrorFocus, SerializedHeightField } from '../terrain/heightMirror';
import { rebaseMeshCollider, rebaseRunway, rebaseSkiJump, rebaseSurfacePad } from './worldRebase';
import { FlightRecorder, ReplayCamera, ReplayPlayer, newReplayCamera, newReplayPose } from './flightRecorder';
import { downloadBlob, Mp4VideoWriter, videoExportSupported } from './videoWriter';
import { ActorState, CrewState, newActorState, WorldRecorder } from './worldRecorder';
import { copyEffectEvent, EffectEvent, EffectEventLog } from './effectEventLog';
import { SimAircraftSpawn, SimFlightModelKind, SimGunConfig, SimHitEvent } from '../physics/sim/simTypes';
import { PLAYER_SIM_ID, WINGMAN_SIM_ID, aiSimId } from '../physics/sim/simIds';
import { AiPilotModels, TerrainShading } from './gameDefs';
import {
    DEFAULT_TERRAIN_URL, SPACE_SKY_ALTITUDE_M, TerrainEntity, cameraFarForAltitudeM,
    isTerrainWireframe, loadTerrainManifest, setTerrainWireframe, terrainManifestUrl,
} from '../terrain';
import {
    isAircraftWireframe, setAircraftWireframe, isVisibleMeshesOnly, setVisibleMeshesOnly,
} from '../scene/entities/aircraftDebug';
import {
    PLAY_ORIGIN, SCENERY_SURFACE_EPS_M,
} from './worldLayout';

/**
 * The crash severity from which a ground impact that does not destroy the aircraft
 * already bends its airframe and starts to tear parts off. (A touchdown, however
 * firm, sits below it; the crash scale is speed into the ground plus a third of
 * the speed along it, over 110 m/s.)
 */
const LIVE_DAMAGE_MIN_SEVERITY = 0.3;

/** The fuselage fire burns this long, thinning to smoke and gaps, before it goes out. */
const FUSELAGE_FIRE_LIFE_S = 200;
/** ...and a faint smoke trickle carries on this long after the flames end. */
const FUSELAGE_SMOULDER_S = 240;
const WING_ROOT_FIRE_LIFE_S = 60;
const WING_ROOT_SMOULDER_S = 80;

/** How many AI opponents the combat sim spawns. */
/** Loose cloud deck: base altitude and per-puff undulation, well under HIGH_ALTITUDE_M. */
/** Altitude at which the atmosphere shell starts to fade in over the sky dome. */
const ATMOSPHERE_SHELL_FADE_IN_M = 15_000;
/**
 * The map's detail fit (Game.fitMapDetail): how often it looks, how far one
 * step moves the cut, and the share of the budget under which it refines.
 * A step changes the tile count by about its square (1.56x), so after a
 * finer step from under half the budget the view is still inside it.
 */
const MAP_DETAIL_CHECK_MS = 1000;
const MAP_DETAIL_STEP = 1.25;
const MAP_DETAIL_FINER_BELOW = 0.5;
const MAP_DETAIL_SCALE_MAX = 8;
/** The map's time of day, hours; see Game.enterMapView. */
const MAP_SUN_HOURS = 12;
/** Altitude by which the shell's sky has wholly replaced the dome. */
const SHELL_SKY_FULL_M = 30_000;
/**
 * Exposure boost for the shell's open sky while the camera is still in the
 * stratosphere, falling to none by SHELL_SKY_GAIN_END_M. The shell's exposure
 * is set for the planet seen from orbit, which leaves the sky above 25 km
 * near black where it should still be a deep blue over a bright horizon band.
 */
const SHELL_SKY_GAIN = 16;
const SHELL_SKY_GAIN_START_M = 25_000;
const SHELL_SKY_GAIN_END_M = 80_000;
/**
 * The globe map takes over from the baked tiles between these heights (m):
 * from that far out the coarse tiles are flat facets, and the map is better.
 */
const GLOBE_MAP_FADE_START_M = 35_000;
const GLOBE_MAP_FADE_END_M = 60_000;
/** Height the grey sky and stratus styles hand over to the globe's cloud layer. */
const OVERCAST_HANDOVER_M = 35_000;
/** A replay's effects start over this far before where it jumps to (see Game.resimulateReplayEffects). */
const REPLAY_EFFECT_LOOKBACK_S = 90;
/** Step a replay's effects catch up in after a jump. */
const REPLAY_EFFECT_RESIM_STEP_S = 1 / 15;
/** A replay moving on further than this in one frame is a jump: its effects start over. */
const REPLAY_EFFECT_MAX_STEP_S = 1;
/** A hangar door stops this far short of the player's aircraft (m). */
const DOOR_CLEARANCE_M = 0.3;

/** One wired set of effect fields; see Game.buildEffectFields. */
interface EffectFields {
    debris: DebrisField;
    marks: ImpactMarks;
    wrecks: WreckField;
    smoke: DamageSmokeField;
}

/** In the order the scene adds and updates them. */
function effectFieldList(fx: EffectFields): Entity[] {
    return [fx.debris, fx.marks, fx.wrecks, fx.smoke];
}

function clearEffectFields(fx: EffectFields): void {
    fx.debris.clear();
    fx.marks.clear();
    fx.wrecks.clear();
    fx.smoke.reset();
}

/** Frame rates an exported replay video can have; always real time, no slow motion. */
const VIDEO_EXPORT_FPS_CHOICES = [30, 60] as const;
/** Longest one exported frame waits for terrain to stream in before it is taken anyway. */
const VIDEO_FRAME_STREAM_WAIT_MS = 4000;
/** The first frame may wait longer: a fresh camera position can need a whole view of tiles. */
const VIDEO_FIRST_FRAME_STREAM_WAIT_MS = 20000;
/** Seconds of flight the camera takes to glide from one view to the next. */
const CAMERA_BLEND_S = 2;
/**
 * Closer than this to what it watches, a gliding camera stops aiming at it
 * and just turns from the old view's heading to the new one: aiming at the
 * centre of gravity from the pilot's seat a few metres ahead means looking
 * backwards through the seat. Ramps over to aiming by AIM_FAR_M.
 */
const CAMERA_BLEND_AIM_NEAR_M = 8;
const CAMERA_BLEND_AIM_FAR_M = 20;
/**
 * A glide into or out of the cockpit crosses the space where the airframe
 * would overfill the screen in this share of the glide, drawn as the
 * cockpit (no airframe) while it is in there.
 */
const CAMERA_BLEND_COCKPIT_SHARE = 0.1;
/** Margin on the distance at which the whole airframe just fits the screen. */
const CAMERA_CLEARANCE_MARGIN = 1.15;
const _blendDirA = new THREE.Vector3();
const _blendDirB = new THREE.Vector3();
const _blendAxis = new THREE.Vector3();
const _blendUp = new THREE.Vector3();
/** How far past the nose a glide into or out of the cockpit aims. */
const CAMERA_BLEND_COCKPIT_LOOK_M = 60;
const _blendFocus = new THREE.Vector3();
const _blendFrom = new THREE.Vector3();
const _blendTo = new THREE.Vector3();
const _blendPlainQ = new THREE.Quaternion();
const _blendFromQ = new THREE.Quaternion();
const _blendInvQ = new THREE.Quaternion();
const _blendToQ = new THREE.Quaternion();
const _blendLook = new THREE.Matrix4();
/** How a camera at `eye` is turned to look straight at `focus` (world up kept up). */
function lookRotation(eye: THREE.Vector3, focus: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
    return out.setFromRotationMatrix(_blendLook.lookAt(eye, focus, UP));
}

/**
 * Frames in a real-time export of `span` recorder seconds at `fps`. The last
 * one stays inside the span: a frame exactly at its end would read as the
 * replay looping back to the start.
 */
function videoExportFrames(span: number, fps: number): number {
    return Math.max(1, Math.floor(span * fps - 1e-6) + 1);
}

/** How long the terrain backlog must stay empty before the boot blur lifts; see Game.holdUntilStreamed. */
const STREAM_SETTLE_MS = 600;
/**
 * The boot blur lifts after this even if streaming never goes quiet (a
 * failing tile). Throttled to Pages speed the whole scenery, houses built,
 * settled in 13 s; this leaves room for a slower link.
 */
const STREAM_HOLD_MAX_MS = 45_000;
/**
 * Share of a respawn's blurred bar for its pin preload; the streaming hold
 * that follows fills the rest (see bootProgress.startStreamHoldBar).
 */
const RESPAWN_PRELOAD_SHARE = 40;
/** Time constant of the streaming hold's bar (see Game.waitForStreamBacklog). */
const STREAM_BAR_TAU_MS = 8000;
/** Scratch for {@link Game.updateOvercast}. */
const OVERCAST_FOG = new THREE.Color();
/** Scratch for {@link Game.updateAtmosphereShell}. */
const SHELL_CENTRE = new THREE.Vector3();
const SHELL_AXIS = new THREE.Vector3();
const SHELL_REL = new THREE.Vector3();
const SHELL_STRETCHED = new THREE.Vector3();

/** Scratch for {@link Game.updateSunEntity}. */
const SUN_FACING = new THREE.Quaternion();

/** Snowflakes' velocity, scene axes, m/s: down, and along with a light wind from the west. */
const FLAKE_VELOCITY = new THREE.Vector3(3.5, -1.5, 0.8);
const FLAKE_PAST = new THREE.Vector3();
const CLOUD_SNOW_FIELD = new Float64Array(3);
/** A cloud's flat base sits this far above the highest ground under it (sea level over water). */
const CLOUD_BASE_ABOVE_GROUND_M = 2000;
/** Per-puff undulation of the base around {@link CLOUD_BASE_ABOVE_GROUND_M}. */
const CLOUD_ALTITUDE_VARIATION_M = 200;
/**
 * Rings sampled for the ground under a cloud: the scaled clouds reach ~3 km
 * out from their centre, so a centre-only probe let ridges pierce them.
 */
const CLOUD_GROUND_PROBE_RADII_M = [0, 0.5, 1.0].map(f => f * 600 * CLOUD_SCALE);
const CLOUD_GROUND_PROBE_DIRECTIONS = 8;
/** Terrain streams in finer over time; re-probe a cell's ground this often. */
const CLOUD_GROUND_REFRESH_MS = 5000;
/** High-altitude cirrus streak layer, just under HIGH_ALTITUDE_M — a separate, higher band above the cumulus deck. */
const CIRRUS_BASE_ALTITUDE_M = 9200;
const CIRRUS_ALTITUDE_VARIATION_M = 400;

const AI_OPPONENT_COUNT = 1;
/** Spawn distance ahead of the player when a same-heading merge begins (m). */
const AI_ENGAGE_SPAWN_DISTANCE_M = 300;
/** Spawn distance ahead of the player for a head-on merge (m). */
const AI_HEADON_SPAWN_DISTANCE_M = 3000;

/**
 * Height above the terrain (m) the wingman is spawned at while the player is
 * still on the ground: there is no wing slot to fly on a parked lead, so it
 * starts airborne and holds overhead until the player is rolling (see
 * {@link AiFlightPhase.FORMATION}).
 */
const WINGMAN_HOLD_ALTITUDE_AGL_M = 900;
/** The wingtip start: height above the ground (m), throttle, and where the wingman sits (m) off the player. */
const CLOSE_WING_ALTITUDE_AGL_M = 1500;
const CLOSE_WING_SPAWN_THROTTLE = 0.75;
const CLOSE_WING_SIDE_M = 4;
const CLOSE_WING_ABOVE_M = 2;
/** Airspeed (m/s) the wingman is spawned with when holding overhead. */
const WINGMAN_HOLD_SPEED_MPS = 180;
/** The scrambling wingman parks this far (m) behind the player on the runway ... */
const WINGMAN_SCRAMBLE_TRAIL_M = 100;
/** ... and up to this far (m) to its right, inside the runway edge. */
const WINGMAN_SCRAMBLE_SIDE_MAX_M = 15;
/** Opponents that take off do so from another airfield this far (m) from the player, at least ... */
const OPPONENT_FIELD_MIN_M = 8000;
/** ... and at most: further out the field may not be streamed in yet. */
const OPPONENT_FIELD_MAX_M = 40000;
/** An angle wrapped to [-pi, pi]. */
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Player/AI hit-sphere radius (m) — shared airframe. */
const PLAYER_HIT_RADIUS_M = 10;
/** Shared boresight gun for player and AI (same FM/FX airframe). */
const PLAYER_GUN: SimGunConfig = {
    muzzleVelocity: 1000,
    roundsPerSecond: 20,
    damage: 8,
    ammo: 2400,
    muzzleOffset: [0, 0, 9],
    spread: 0.003,
};

/** Legacy shipped packs kept out of the spawn menu when present in dist/. */
const EXCLUDED_PACK_IDS = new Set(['a4e', 'f16']);


const MAIN_RENDER_TARGET_HD = 'MAIN_RENDER_TARGET_HD';
const CANVAS_RENDER_TARGET_HD = 'CANVAS_RENDER_TARGET_HD';
const WEAPONSTARGET_RENDER_TARGET_HD = 'WEAPONSTARGET_RENDER_TARGET_HD';
/**
 * The target MFD is drawn at this fraction of the main view's pixel density
 * per axis and stretched onto its square. It is a full second scene pass, and
 * a small, low-detail display that reads fine at half resolution.
 */
const MFD_RENDER_SCALE = 0.5;

/**
 * Supersampling factor for the HD profile's 3D render targets, resolved for
 * free by the compose pass's existing linear upscale filter (mipmap-based -
 * see setUpscaleFilter()). 2x blends a full output pixel's width and reads
 * clearly as anti-aliasing; that is the quality bar this tapers down from,
 * never up.
 *
 * Fill-rate cost is quadratic in the supersample factor (2x is 4x the
 * fragments), so a flat factor gets worse exactly where native resolution is
 * already highest - measured at 17fps (~59ms/frame) at native 4K with a flat
 * 2x, ~3.5x over the 60fps budget, with draw calls and triangle counts far
 * too low to explain it (fill rate, not geometry). Tapering to native by 4K
 * removes that same ~4x, and native pixel density there already suppresses
 * most of what the supersample exists to fix - the tuned 2x look is kept
 * intact through 1440p, where the fill-rate budget still affords it.
 */
function hdSupersampleScale(width: number, height: number): number {
    const megapixels = (width * height) / 1e6;
    if (megapixels <= 2.3) return 2;   // up to ~1440p: full tuned quality
    if (megapixels <= 4.5) return 1.5; // ~1440p-1800p transition band
    return 1;                          // 4K and above: native, no supersample
}

const AIRBASE_RUNWAY = new THREE.Vector3(AIRBASE_RUNWAY_RAW.x, AIRBASE_RUNWAY_RAW.y, AIRBASE_RUNWAY_RAW.z);
const RUNWAY_SPAWN_INSET_M = 120;
/** Paved runway strip only — biome patches fill the shoulders beside it. */
const RUNWAY_STRIP_HALF_WIDTH = 75;
/** Half-width of the physical pavement, matching assets/runway01.gltf (±40 m). */
const RUNWAY_PAVEMENT_HALF_WIDTH = 40;
/** Skirt around pad edges blending down to the surrounding ground — no hard vertical lip. */
const SURFACE_PAD_FEATHER_M = 15;
/**
 * How far around an airfield its height tiles are pinned before its taxiways
 * are draped. Wide enough for the taxiway network of a large field, which
 * reaches well past the runway strips the bake flattened.
 */
const AIRFIELD_GROUND_RADIUS_M = 4000;
/**
 * Airfields are built - pavement, buildings, target - only within this of the
 * aircraft (or of the spawn airfield, at boot), and streamed in as it flies.
 * An area can hold hundreds of them: building all 518 of DACH at boot took
 * five minutes and 2 GB.
 */
const AIRFIELD_STREAM_RADIUS_M = 50_000;
/**
 * How far the aircraft may fly from the scene origin before the origin moves
 * under it (see Game.maybeRebase). The frame's vertical leans a degree per
 * 111 km, so this keeps the horizon within 0.18 degrees of level.
 */
const REBASE_DISTANCE_M = 20_000;
/** Longest a respawn waits for a quiet moment to re-base in (see Game.quietForRebase). */
const REBASE_QUIET_WAIT_MS = 2000;
/** How often the aircraft's position is checked for airfields to stream in. */
const AIRFIELD_STREAM_INTERVAL_MS = 1000;
/** Edge softening on a building's roof pad. A wall is a step, not a ramp. */
const BUILDING_PAD_FEATHER_M = 0.5;
/**
 * A building streamed in mid-flight gets no collider while an aircraft is
 * over its footprint lower than this above its roof (see aircraftUnder).
 */
const BUILDING_STREAM_CLEARANCE_M = 50;
/** Kuznetsov carrier origin — open water (matches {@link ARRESTOR_CARRIER_ORIGIN}). */
const KUZ_POSITION = new THREE.Vector3(
    ARRESTOR_CARRIER_ORIGIN.x,
    ARRESTOR_CARRIER_ORIGIN.y,
    ARRESTOR_CARRIER_ORIGIN.z,
);
/** The carrier's rotation before she is placed: the model's tilted hull turned level (see carrierLevel.ts). */
const KUZ_REST_QUAT = KUZ_LEVEL_QUAT;
/** How far the carrier model is lifted so its draft reads ~10 m, not the mesh's 15 m. */
const KUZ_HULL_RAISE_M = 4;
/**
 * Carrier hull AABB from `assets/kuz.glb` (approx).
 * Used for approach spawn alignment along the deck axis.
 */
const KUZ_HULL = perCarrier({
    kuznetsov: { minX: -34.33, maxX: 43.83, minZ: -177.88, maxZ: 124.28 },
    ulyanovsk: { minX: -47.4, maxX: 42.4, minZ: -162.6, maxZ: 162.0 },
});
/** Lateral centreline of the carrier deck relative to {@link KUZ_POSITION}. */
const KUZ_DECK_MID_X = (KUZ_HULL.minX + KUZ_HULL.maxX) * 0.5;
/** Approximate flat-deck height for approach altitude planning (m). */
const CARRIER_DECK_Y = 14;
/** Shift+F7: how far from the view point a street may be to take the car (m). */
const SPAWN_CAR_ROAD_REACH_M = 300;
/** At the wheel: how far round the car its road pieces reach, and how far it goes before they are taken again (m). */
const DRIVE_ROADS_RADIUS_M = 2000;
const DRIVE_ROADS_REFRESH_M = 800;
/** Building walls the driven car collides with: this far round it (m), fetched again after this far (m) or this long (ms). */
const DRIVE_WALLS_RADIUS_M = 150;
const DRIVE_WALLS_REFRESH_M = 60;
const DRIVE_WALLS_REFRESH_MS = 2000;
/** The chase camera: behind the car, above it (m), and how quickly it follows (1/s). */
const DRIVE_CAM_BEHIND_M = 9;
const DRIVE_CAM_ABOVE_M = 3.2;
const DRIVE_CAM_FOLLOW_PER_S = 5;

/** F7 tower: how far beside the runway edge it stands, and how high (m). */
const TOWER_RUNWAY_OFFSET_M = 250;
const TOWER_HEIGHT_M = 25;
/** F7 at sea: off the carrier's starboard side, above the island top (m). */
const TOWER_CARRIER_OFFSET_M = 80;
const TOWER_CARRIER_HEIGHT_M = CARRIER_DECK_Y + 30;
/** Final approach distance to the carrier stern threshold (m). */
const CARRIER_APPROACH_FINAL_DISTANCE_M = 3500;
const PLAYER_STARTING_HEADING = 0;
/** Land approach final distance — keep the airport in view at spawn. */
const LAND_APPROACH_FINAL_M = 4500;
/** Boot / respawn DEM + mesh preload radius around the plane (m). */
const TERRAIN_PRELOAD_RADIUS_M = 30000;
/** Radius of the fine DEM the sim worker is given around each aircraft (m). */
const SIM_TERRAIN_MIRROR_RADIUS_M = 12000;
/** Mirror this far ahead of the player, so a fast run-in cannot outpace it (s). */
const SIM_TERRAIN_MIRROR_LEAD_S = 30;
/** Seconds between mirror refreshes. */
const SIM_TERRAIN_MIRROR_INTERVAL_S = 0.25;
/** High-alt seed: fine DEM zoom over a wider disk than approach (m). */
const HIGH_ALT_PRELOAD_RADIUS_M = 50000;
/** Outer coarse ring so the forward horizon is not an empty void (m). */
const HIGH_ALT_OUTER_RADIUS_M = 120000;
const HIGH_ALT_OUTER_ZOOM = 8;
/** Nominal approach spawn (Y updated at flight start from DEM). */
const PLAYER_STARTING_POSITION = new THREE.Vector3(
    AIRBASE_RUNWAY.x,
    APPROACH_ALTITUDE_M,
    AIRBASE_RUNWAY.z - LAND_APPROACH_FINAL_M,
);
/**
 * Mission AI flights fly their routes, and leave them to fight flights of the
 * other side (see startMission); the fight numbers are the free-flight
 * opponent's (opponentPilotOptions).
 */
const MISSION_PILOT: AiPilotOptions = {
    cruiseAltitude: 3000, cruiseSpeed: 200, hardDeck: 150, combatSpeed: 180, gunRange: 900, skill: AiSkillLevel.ACE,
};
/** An AI flight's pilot: its model and, for TUNABLE, its personality; the classic pilot when it names none. */
function missionPilotOptions(f: Flight): AiPilotOptions {
    const model = (f.pilot?.model as AiPilotModels | undefined) ?? AiPilotModels.CLASSIC;
    return {
        ...MISSION_PILOT,
        model,
        alwaysEngage: model === AiPilotModels.CLASSIC,
        personality: f.pilot?.personality,
    };
}
/** Line-up spot past a runway's threshold, and the gap between aircraft queued behind it (m). */
const MISSION_LINEUP_M = 150;
const MISSION_RUNWAY_SPACING_M = 120;
/** Seconds between AI take-offs from one runway end. */
const MISSION_TAKEOFF_GAP_S = 20;
const PLAYER_LAND_SPAWN: PlayerSpawnState = {
    throttle: 0,
    airborne: false,
};
const PLAYER_APPROACH_SPAWN: PlayerSpawnState = {
    velocity: FORWARD.clone().applyAxisAngle(UP, PLAYER_STARTING_HEADING).multiplyScalar(APPROACH_SPEED_MPS),
    throttle: 0.38,
    airborne: true,
};
const PLAYER_SPACE_SPAWN: PlayerSpawnState = {
    velocity: FORWARD.clone().applyAxisAngle(UP, PLAYER_STARTING_HEADING).multiplyScalar(APPROACH_SPEED_MPS),
    throttle: 1,
    airborne: true,
};

/** Height above the ground of a start over a searched place (m). */
const LOCATION_SPAWN_AGL_M = 600;
/** North: scene headings face +Z at 0, and north is scene -Z. */
const LOCATION_SPAWN_HEADING = Math.PI;

/** Kuznetsov cruise speed (40 km/h → m/s), bow heading world −Z at identity. */
const CARRIER_SPEED_KMH = 40;
const CARRIER_SPEED_MPS = CARRIER_SPEED_KMH / 3.6;

/** Carrier landing: final down the angled deck, 7° to port of the bow (the ship standing still; see carrierFinalVelocity). */
const PLAYER_CARRIER_HEADING = headingAlong(ANGLED_DECK_AXIS.x, ANGLED_DECK_AXIS.z);
/** Within this of the ship (m), with the barricade going up or standing, the player's drawn airframe goes to the sim for the webbing. */
const BARRICADE_AIRFRAME_BAKE_M = 3000;

/**
 * Barricade spawn: a short final, {@link CARRIER_GROOVE_DISTANCE_M} astern of
 * the ramp on the angled-deck line and the glide path, hook stowed and the
 * net already across the deck: a few seconds to line up and fly the ball
 * into the webbing. Trimmed (below), so hands off it still gets there.
 */
const CARRIER_GROOVE_DISTANCE_M = 300;
/** The barricade arrival starts this far nose up (deg). */
const CARRIER_GROOVE_PITCH_DEG = 5;
/** How a flight model's barricade arrival is set up, so that hands off it flies the 4° path into the net. */
interface CarrierGrooveSetup {
    /** Airspeed (km/h) on the final. */
    speedKmh: number;
    throttle: number;
    /** Stick held until the wheels touch (FlightModel.setPitchTrim). */
    pitchTrim: number;
    flaps: boolean;
}
/**
 * Per flight model: the same airframe flies differently on each, and the net
 * (the rigid-body webbing) stops a jet within the deck only up to about
 * 290 km/h relative to it. Found hands-off in the sim against that webbing,
 * a still and a steaming ship and three airframes (combatSim.carrier.test.ts).
 *
 * FM2: its FCS holds a neutral stick at ~0 AoA and needs 0.72 of aft stick;
 * at 250 km/h even full aft stick could not hold the path, so 290 km/h.
 * FM3: on FM2's set-up it zoomed to 370 m; clean it reached ~350 km/h and ran
 * through the net off the end of the deck. Slower, flaps down and a little
 * forward stick it holds the path and the net stops it short of the edge.
 * The window is narrow - ~0.05 of trim either side and it floats or sinks.
 */
const CARRIER_GROOVE_SETUP: Partial<Record<SimFlightModelKind, CarrierGrooveSetup>> & { fm2: CarrierGrooveSetup } = {
    fm2: { speedKmh: 290, throttle: 0.5, pitchTrim: 0.72, flaps: true },
    fm3: { speedKmh: 260, throttle: 0.4, pitchTrim: -0.125, flaps: true },
};

/** On-deck takeoff: take-off position 1 (port, ~116 m from the lip), facing up its lane. */
const CARRIER_TAKEOFF_POSITION = TAKEOFF_POSITIONS[0];
/** Whom the F2 view can follow besides the player: a flying aircraft or one on the carrier. */
type ExteriorSubject = AiAircraftEntity | CarrierChaseTarget;
/** The aircraft the hangar spawn brings up from the hangar: the parked Su-33 (carrierParkedAircraft.ts). */
const HANGAR_SPAWN_AIRCRAFT_ID = 'su33d';
/** The jet starts this far (m) up its lane from the painted start position. */
const CARRIER_TAKEOFF_AHEAD_OF_START_M = 5.3;
const CARRIER_TAKEOFF_LANE_DX = CARRIER_TAKEOFF_POSITION.lane[1].x - CARRIER_TAKEOFF_POSITION.start.x;
const CARRIER_TAKEOFF_LANE_DZ = CARRIER_TAKEOFF_POSITION.lane[1].z - CARRIER_TAKEOFF_POSITION.start.z;
const CARRIER_TAKEOFF_LANE_LEN = Math.hypot(CARRIER_TAKEOFF_LANE_DX, CARRIER_TAKEOFF_LANE_DZ);
const PLAYER_CARRIER_TAKEOFF_HEADING = headingAlong(CARRIER_TAKEOFF_LANE_DX, CARRIER_TAKEOFF_LANE_DZ);
const PLAYER_CARRIER_TAKEOFF_LOCAL_X = CARRIER_TAKEOFF_POSITION.start.x
    + CARRIER_TAKEOFF_LANE_DX / CARRIER_TAKEOFF_LANE_LEN * CARRIER_TAKEOFF_AHEAD_OF_START_M;
const PLAYER_CARRIER_TAKEOFF_LOCAL_Z = CARRIER_TAKEOFF_POSITION.start.z
    + CARRIER_TAKEOFF_LANE_DZ / CARRIER_TAKEOFF_LANE_LEN * CARRIER_TAKEOFF_AHEAD_OF_START_M;

/** ?walker demo: lap centre this far to the aircraft's left at the start of the flight (m). */
const WALKER_DEMO_SIDE_M = 16;
const WALKER_DEMO_OFFSET = new THREE.Vector3();

enum PlayerViewState {
    CRASHED,
    COCKPIT_FRONT,
    EXTERIOR_BEHIND,
    EXTERIOR_FRONT,
    EXTERIOR_LEFT,
    EXTERIOR_RIGHT,
    TARGET_TO,
    TARGET_FROM,
    AI_CHASE,
    CARRIER_OVER_STERN,
    SHOWCASE,
    /** Nailed to a place from the URL, see cameraRoute.ts. */
    FIXED,
    /** F4: close behind, rolling with the aircraft. */
    CHASE,
    /** F3: hung ahead of the aircraft, watching it pass. */
    FLY_BY,
    /** F7: from the nearest airfield's tower or the carrier. */
    TOWER,
    /** C: the pilot climbed out and walks; the camera follows them. */
    ON_FOOT,
}

/** Climbing out (C) only from an aircraft standing still on the ground (m/s). */
const ON_FOOT_EXIT_MAX_SPEED_MPS = 0.5;
/** On foot, the canopy and doors answer Shift+C this close to the cockpit ladder (m). */
const ON_FOOT_DOORS_RADIUS_M = 12;
/** Boarding (C) from this close to the ladder point (m). */
const ON_FOOT_BOARD_RADIUS_M = 3;
/** A seat is taken (E, or a click on it) from at most this far from the spot in front of it (m). */
const SIT_REACH_M = 1.2;
/** A seat clicked on is sat in from at most this far from the spot in front of it (m). */
const SIT_CLICK_REACH_M = 1.8;
/** A seat, for the pointer: this near the middle of its cushion (m). */
const SEAT_PICK_RADIUS_M = 0.35;
/** A press and release this close (page px) is a click on a pilot, not a drag. */
const PILOT_CLICK_SLOP_PX = 5;
/** A replay that goes on by more than this (s) between two frames has jumped: the crew are there at once. */
const REPLAY_CREW_MAX_STEP_S = 0.5;
/** A click on a lift or door counts if nothing of the ship stands in the way up to this short of the face hit (m). */
const MACHINE_PICK_CLEAR_M = 0.15;
/** Your own pilot in the cockpit, for the pointer: a ball this big round their eye (m). */
const SEATED_PILOT_PICK_RADIUS_M = 0.6;
/** The pilots aboard are drawn (and posed) only this near the camera (m). */
const CREW_SHOWN_WITHIN_M = 250;
/** The ship's company farther from the camera than this (m) hold still. */
const CREW_STILL_BEYOND_M = 40;
/** A figure's sphere about its middle, with room for the view to turn in a frame (m). */
const CREW_SPHERE_M = 2;
const NO_TURN = new THREE.Quaternion();
const UNIT_SCALE = new THREE.Vector3(1, 1, 1);
/** They look at a pilot on foot who comes this near (m), turning to them in this long (s). */
/** One of the ship's company: their figure, once shown, and their own copy of the post, which for one who walks is where they are now. */
interface ShipCrewMember {
    walker?: PilotWalkerEntity;
    post: CrewPost;
    gesture: CrewGesture;
    noticed: number;
    walk?: CrewWalk;
    /** What they do at their post, and its room. */
    solo?: SoloAct;
    room: string;
}

function aboard(posts: readonly CrewPost[]): ShipCrewMember[] {
    const walks = crewWalks(posts), own = posts.map(p => ({ ...p }));
    for (const p of own) p.party = p.party?.map(m => own[posts.indexOf(m)]);
    return own.map((post, i) => ({ post, gesture: newGesture(), noticed: 0, walk: walks[i], solo: post.solo, room: post.room }));
}

const CREW_NOTICE_WITHIN_M = 2.2;
const CREW_NOTICE_S = 0.9;
/** The fuselage's half-width as a share of the airframe's length, and its bounds (m): the box the pilot walks round. */
const ON_FOOT_FUSELAGE_HALF_WIDTH_SHARE = 0.075;
const ON_FOOT_FUSELAGE_HALF_WIDTH_MIN_M = 0.8;
const ON_FOOT_FUSELAGE_HALF_WIDTH_MAX_M = 2.5;
/** The ladder point: this far out from the fuselage's left side, level with the seat (m). */
const ON_FOOT_LADDER_OUT_M = 0.8;
/** From the ready room, the aircraft to board: off its left side by this much, out of its box. */
const READY_ROOM_BOARD_OUT_M = 0.6;
/** Keys that walk the pilot (KeyboardEvent.code). */
const ON_FOOT_FORWARD_KEYS = new Set(['KeyW', 'ArrowUp']);
const ON_FOOT_BACK_KEYS = new Set(['KeyS', 'ArrowDown']);
const ON_FOOT_LEFT_KEYS = new Set(['KeyA', 'ArrowLeft']);
const ON_FOOT_RIGHT_KEYS = new Set(['KeyD', 'ArrowRight']);
const ON_FOOT_RUN_KEYS = new Set(['ShiftLeft', 'ShiftRight']);
const ON_FOOT_KEYS = new Set([
    ...ON_FOOT_FORWARD_KEYS, ...ON_FOOT_BACK_KEYS, ...ON_FOOT_LEFT_KEYS, ...ON_FOOT_RIGHT_KEYS, ...ON_FOOT_RUN_KEYS,
]);
/** Gamepad stick dead zone for walking. */
const ON_FOOT_STICK_DEADZONE = 0.2;
/**
 * The cutaway on foot (syncOnFootCutaway), m: wide enough to clear the walls
 * round the camera, wider there, and a good stretch of the pilot's own wall;
 * not so high that the deck under the camera opens.
 */
const ON_FOOT_CUT_SHAPE: CutawayShape = { halfWidthAtCamera: 3.2, halfWidthAtEnd: 2.0, halfHeight: 1.1 };
/** How far into the pilot's room, past the nearest thing in the way, the cut reaches (m). */
const ON_FOOT_CUT_INTO_ROOM_M = 0.3;
/**
 * Points across the pilot the view to them is tested from (m, level, across
 * the view): their middle and either side, so they count as hidden only when
 * none of their head is in sight.
 */
const ON_FOOT_CUT_PILOT_PROBES_M = [0, -0.6, 0.6] as const;
/**
 * A parked aircraft to the on-foot camera (parkedAircraftShare): how high its
 * footprint reaches over the floor, folded tails and all, and how far round
 * it the camera keeps (m).
 */
const ON_FOOT_PARKED_TOP_M = 6;
const ON_FOOT_PARKED_MARGIN_M = 0.3;
/** Step the on-foot camera's line is walked in, looking for the hull's outside (m). */
const ON_FOOT_HULL_STEP_M = 0.25;
/**
 * The hull rule never brings the on-foot camera nearer the pilot's head than
 * this (m): a wall that close is cut away instead, and the pilot stays in view.
 */
const ON_FOOT_HULL_MIN_M = 2.5;
/**
 * Indoors the on-foot camera stops at walls, but never nearer the pilot's
 * head than this (m), so it stays a third-person view: a wall nearer than
 * this is cut away.
 */
const ON_FOOT_WALL_MIN_M = ON_FOOT_MIN_BEHIND_M;
/**
 * Heights above the pilot's feet the view to them is tested at (m): ankles,
 * waist, head. They count as in sight when their head is.
 */
const ON_FOOT_CUT_HEAD_M = 1.75;
const ON_FOOT_CUT_PROBE_HEIGHTS_M = [0.2, 1.0, ON_FOOT_CUT_HEAD_M] as const;
/** The cutaway opens this fast when the view is blocked and closes this fast once it is clear (per second). */
const ON_FOOT_CUT_OPEN_PER_S = 12;
const ON_FOOT_CUT_CLOSE_PER_S = 3;

/**
 * The frame the pilot on foot walks in: the scene's own, or the carrier's
 * (carrier-local, kuz.glb frame), carried by the ship's pose.
 */
interface WalkFrame {
    readonly onCarrier: boolean;
    toLocal(world: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
    toWorld(local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
    /** The frame's heading in the scene (rad, 0 = +Z): a heading in it plus this is the scene heading. */
    yaw(): number;
}

/**
 * Fixed-camera handling: a held arrow / page key starts at walking pace (fine
 * placement on a tap) and grows 2.5x every second, reaching the cap after
 * ~8 s; numpad turns ease to a fixed rate.
 */
const FIXED_CAMERA_TUNING: FixedCameraTuning = {
    startMps: 2,
    maxMps: 3000,
    growthPerS: 2.5,
    turnDegPerS: 45,
    easeS: 0.3,
};
/** How often the page URL follows a moving fixed camera. */
const FIXED_CAMERA_URL_INTERVAL_S = 0.5;
/** How often the page URL follows the camera in flight. */
const FLIGHT_CAMERA_URL_INTERVAL_S = 1;
const FIXED_CAMERA_MOVE_KEYS = new Set([
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown',
    'Numpad4', 'Numpad6', 'Numpad8', 'Numpad2',
]);

enum GameState {
    SPAWN_MENU,
    PLAYER,
    /** Looking from the URL's fixed camera; sim paused, Escape opens the menu over it. */
    FIXED_CAMERA,
}

interface ShowcaseHighlightState {
    object: THREE.Object3D;
    originalMaterial: THREE.Material | THREE.Material[];
}

// Numpad orbit: while held, the numpad grid moves the camera around the aircraft.
// 4/6 orbit left/right (yaw), 8/2 raise/lower the camera (elevation), the corners
// combine both, and 5 recenters. Each entry is a direction that gets integrated
// over time at ORBIT_RATE.
const NUMPAD_ORBIT_DIR: Record<string, { yaw: number, pitch: number }> = {
    Numpad4: { yaw: -1, pitch: 0 },
    Numpad6: { yaw: 1, pitch: 0 },
    Numpad8: { yaw: 0, pitch: -1 },
    Numpad2: { yaw: 0, pitch: 1 },
    Numpad7: { yaw: -1, pitch: -1 },
    Numpad9: { yaw: 1, pitch: -1 },
    Numpad1: { yaw: -1, pitch: 1 },
    Numpad3: { yaw: 1, pitch: 1 },
};

// Numpad zoom: while held, / zooms out and * zooms in by scaling the orbit radius.
const NUMPAD_ZOOM_DIR: Record<string, number> = {
    NumpadDivide: 1,
    NumpadMultiply: -1,
};

// Orbit speed in radians per second while a numpad key is held.
const ORBIT_RATE = Math.PI;

// Keep the elevation short of straight up/down so the orbit never gimbal-flips.
const ORBIT_PITCH_LIMIT = Math.PI / 2 - 0.05;

// Zoom speed (fraction of radius per second) and radius multiplier bounds.
const ZOOM_RATE = 1.5;
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 5.0;

const COVER_CLASS_NAMES: Record<number, string> = {
    0: 'Unknown', 1: 'Forest', 2: 'Shrub', 3: 'Grass', 4: 'Cropland', 5: 'Built-up',
    6: 'Bare ground', 7: 'Snow / ice', 8: 'Water', 9: 'Wetland', 10: 'Mangrove',
    11: 'Moss / tundra', 12: 'Sand', 13: 'Open ground', 14: 'Heath',
};

export class GameUpdateTask implements KernelUpdateTask {

    constructor(private game: Game) { }

    update(delta: number) {
        this.game.update(delta);
    }
}

export class GameRenderTask implements KernelRenderTask {

    constructor(private game: Game) { }

    render() {
        this.game.render();
    }
}

export class Game {

    private state: GameState = GameState.SPAWN_MENU;

    private scene: Scene = new Scene();
    private readonly skiJumps: SkiJumpCollider[] = [];
    private readonly carrierMeshes: CarrierMeshCollider[] = [];
    /** Flat solid surfaces (runway strip, pavement pads); gear rests on them, not the terrain below. */
    private readonly surfacePads = new SurfacePadIndex();
    /** Every runway of this play area, longest first. Empty on an old pyramid. */
    private sceneRunways: SceneRunway[] = [];
    /** Arresting wires of this area's airfields, in scene coordinates (re-based with the scene). */
    private landWires: LandArrestorWire[] = [];
    /**
     * This area's OSM ski-jump ramps (Saki's T2). Kept apart from skiJumps,
     * which addAirBase empties for its own ramp, and put back there after it.
     */
    private osmSkiJumps: SkiJumpCollider[] = [];
    /** Every airfield of this play area with its scene position; built or not. */
    private areaAirfields: Array<{ airfield: Airfield; x: number; z: number }> = [];
    /** Every airfield of every area, for the F12 map's chart symbols. */
    private chartAirfields: Array<{ airfield: Airfield }> = [];
    /** Airfields already built into the scene, or being built right now. */
    private readonly builtAirfields = new Set<Airfield>();
    private airfieldStreamBusy = false;
    /** Set once setupCombat has handed the static world to the sim worker. */
    private worldSent = false;
    private lastAirfieldStreamMs = 0;
    /**
     * Unpaved runways whose colour is not final: the finest terrain tile
     * under them has not been drawn yet, so they carry a stand-in or a coarse
     * tile's idea of the ground.
     */
    private pendingGroundStrips: GroundStrip[] = [];
    /**
     * ICAO the player picked in the spawn menu, honoured on the next flight.
     * Ignored when that airfield is not in the area being flown.
     */
    private preferredIcao: string | undefined;
    /** A search result picked in another area, carried over the reload into it. */
    private readonly pendingDestination: SpawnDestination | undefined = takePendingDestination();
    /**
     * The area's main airfield, chosen once at boot.
     *
     * The authored furniture — apron, hangars, tower, ramp, ski jump — is laid
     * out around this one and stays there, because it is placed into the scene
     * during setup and there is no path to pick it up again.
     *
     * Undefined only on a pyramid baked before airfields existed, and then the
     * authored airbase at the ENU origin stands in for it.
     */
    private homeRunway: SceneRunway | undefined;
    /**
     * The runway the player launches from: their spawn, their heading, and
     * where the ILS points by default. Follows the spawn menu's airfield
     * picker, so it can be somewhere other than {@link homeRunway} — a real
     * secondary field, with its own drawn pavement and no hangars.
     */
    private activeRunway: SceneRunway | undefined;
    /** Static scenery collision soups (hangars, tower, depots...); solid like the carrier deck. */
    private readonly sceneryMeshes: CarrierMeshCollider[] = [];
    /**
     * {@link sceneryMeshes} bucketed for ground queries, rebuilt when the
     * list changes or the frame re-bases. Scanning the whole list - every
     * airfield's pavement - per query showed in profiles far from any field
     * (2026-10-29).
     */
    private sceneryIndex: MeshColliderIndex | undefined;
    private sceneryIndexCount = -1;
    /** Geographic DEM / ocean terrain when `terrain=planet` (default). */
    private planetTerrain!: TerrainEntity;
    /** Atmospheric sky dome; disabled above {@link SPACE_SKY_ALTITUDE_M}. */
    private skyEntity: SimpleEntity | undefined;
    /** Its vertex colours, repainted from the atmosphere when the sun moves. */
    private skyDome: SkyDome | undefined;
    /** The atmosphere seen from outside, a full-screen pass that fades in with altitude. */
    private atmosphereShell: SimpleEntity | undefined;
    /**
     * Volumetric overcast deck, a full-screen ray-marched pass. Its cover comes
     * from the Overcast setting (percent, 0 off). `?overcast` in the URL
     * (`?overcast=0.85`) only sets its starting value, unsaved, so the slider
     * still moves it; while on, the puffy cumulus deck is hidden.
     */
    private overcast: SimpleEntity | undefined;
    private cloudBlur: SimpleEntity | undefined;
    /** Impostor clouds (style D) and the fluff round them or round the volumetric clouds. */
    private overcastImpostors: SimpleEntity | undefined;
    /** When the overcast's wind drift was last advanced (performance.now). */
    private overcastWindAt: number | undefined;
    /** Cover, 0 to 1; 0 is off. */
    private get overcastCover(): number {
        return this.configService.overcast.getActive() / 100;
    }
    private get overcastOn(): boolean {
        return this.overcastCover > 0;
    }
    /** The sun's model; its bloom is repainted from the same sky painter. */
    private sunModel: Model | undefined;
    /** The sun disc; parked in the sun's direction by {@link updateSunEntity}. */
    private sunEntity: SimpleEntity | undefined;
    /** Puffy low-poly cloud deck; disabled above {@link SPACE_SKY_ALTITUDE_M} alongside the sky. */
    private cloudField: SceneryField | undefined;
    /** High-altitude cirrus streak layer; disabled above {@link SPACE_SKY_ALTITUDE_M} alongside the sky. */
    private cirrusField: SceneryField | undefined;
    /**
     * Excludes the cloud/cirrus decks from the weapons-target MFD's camera
     * pass — that pass already rebuilds the whole render list a second time
     * for a tiny picture-in-picture view, and paying full cloud-field LOD
     * cost again there is pure waste. Declared once (not inline per RenderLayer)
     * so it stays a stable function reference; reads cloudField/cirrusField
     * live via `this`, so field init order relative to setupScene() doesn't matter.
     */
    private readonly excludeSkyFieldsFilter = (entity: Entity): boolean =>
        entity !== this.cloudField && entity !== this.cirrusField && entity !== this.atmosphereShell
        && entity !== this.overcast && entity !== this.cloudBlur;
    /** What the camera can see from where it is on the carrier (syncCarrierSight); all of it anywhere else. */
    private readonly carrierView: CarrierSight = { outside: true, hangar: true };
    /** The camera's frustum in the carrier's frame, last frame drawn; undefined away from the ship. */
    private carrierFrustum: THREE.Frustum | undefined;
    /** Seen only from outside the ship, or from the hangar (and outside). */
    private readonly outdoorEntities = new Set<Entity>();
    private readonly hangarEntities = new Set<Entity>();
    private readonly unseenBelowDeckFilter = (entity: Entity): boolean =>
        entity === this.walkedFigure
        || !(!this.carrierView.outside && this.outdoorEntities.has(entity))
        && !(!this.carrierView.hangar && this.hangarEntities.has(entity));
    /** F9-toggled live FPS / draw-call / terrain-LOD readout. */
    private perfHud: PerfHudEntity | undefined;

    /** Baked area this session flies in; decides the ENU origin and the scenery. */
    private playArea!: ActivePlayArea;
    /** Every baked area, for the spawn search to place what it finds. */
    private areaList: TerrainArea[] = [];
    /** Edge-detect for {@link captureCrashProbe}. */
    private wasCrashed = false;
    private wasLanded = true;

    /** Live Kuznetsov entity; cables / trap physics / ILS follow its pose. */
    private kuz: GroundTargetEntity | undefined;
    /** The ship's emergency barricade (K rigs and strikes it). */
    private barricade: BarricadeEntity | undefined;
    /**
     * Set by a spawn: the snapshot still carries the last flight's catch
     * until the sim steps again, which is seconds while the spawn waits for
     * terrain. Believing it would spend the fresh webbing.
     */
    private barricadeStaleAfterSpawn = false;
    /** Rig state last told to the sim, so it is only re-sent on a change. */
    private barricadeSentArmed = false;
    private barricadeSentGeneration = -1;
    private barricadeSentWebbing = false;
    /** Which aircraft and rig generation the sim has the drawn airframe of, for the webbing. */
    private barricadeAirframeKey = '';
    private readonly syncedCarrierPos = new THREE.Vector3(Number.NaN, Number.NaN, Number.NaN);
    private readonly syncedCarrierQuat = new THREE.Quaternion(Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    /** World bow direction and velocity for the steaming carrier. */
    private readonly carrierBowDir = new THREE.Vector3(0, 0, -1);
    /** The carrier's rotation as placed: level on the sea at her site (see addAirBase). */
    private readonly carrierRestQuat = KUZ_LEVEL_QUAT.clone();
    private readonly carrierVelocity = new THREE.Vector3();
    /** Cruise speed of the ship: zero when it is moored on land. */
    private carrierSpeedMps = CARRIER_SPEED_MPS;
    /**
     * The carrier's deck as ground that moves: wreckage, a lake of burning fuel
     * and scorch marks that come to rest on it go along with the ship.
     */
    private readonly carrierSurface: MovingSurface = {
        velocity: this.carrierVelocity,
        contains: (x, y, z) => {
            if (this.carrierMeshes.length === 0) {
                return false;
            }
            if (this.carrierMeshes.some(c => carrierBelowDeck(x, y, z, c, true))) {
                return true;
            }
            const deckY = sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes);
            // Over the ship, and on it rather than high above it or below it.
            return Number.isFinite(deckY) && y - deckY < 5 && (y - deckY > -3 || this.wreckedBelowDeck());
        },
    };
    private readonly obstacles: Obstacle[] = [];
    private weaponsField: WeaponsField | undefined;
    private debrisField: DebrisField | undefined;
    private wreckField: WreckField | undefined;
    private impactMarks: ImpactMarks | undefined;
    private damageSmoke: DamageSmokeField | undefined;
    /** Countdown before AI opponents leave STRAIGHT and enter ENGAGE. */
    private aiStraightTimer = 0;
    /** Ships DEM tiles to the sim worker so it collides against the drawn terrain. */
    private heightSender: HeightFieldSender | undefined;
    private heightMirrorTimer = 0;
    private readonly heightMirrorFocus: MirrorFocus[] = [];
    /** All AI opponents; `aiOpponent` is the first, used by chase cam / targeting. */
    private readonly aiOpponents: AiAircraftEntity[] = [];
    private aiOpponent: AiAircraftEntity | undefined;
    /** The player's AI wingman: same airframe, Faction.PLAYER, flies our wing. */
    private wingman: AiAircraftEntity | undefined;

    private playerCamera: SceneCamera;
    private targetCamera: SceneCamera;
    private cameraUpdaters: Map<PlayerViewState, CameraUpdater> = new Map();
    private cameraUpdater: CameraUpdater;
    private player: PlayerEntity;
    /** ?walker: the pilot on foot lapping a circle beside the aircraft (pilotWalker.ts), made on first use. */
    private walkerDemo: PilotWalkerDemo | undefined;
    /**
     * The pilot out of the aircraft (C), walking; undefined while seated. The
     * controller, the aircraft's box and the ladder are all in `frame`: the
     * scene's, or the carrier's own so the pilot rides along with the ship.
     */
    private onFoot: {
        controller: PilotWalkController;
        frame: WalkFrame;
        /** The parked aircraft, as a box the pilot walks round. */
        obstacle: WalkObstacle;
        /** Every box the pilot walks round: the aircraft's, then the carrier's parked ones. */
        obstacles: WalkObstacle[];
        /**
         * The ready room start: the pilot has not flown yet. The aircraft to
         * board is the Su-33 in the hangar's spawn slot, and boarding it runs
         * the hangar spawn; the player's own, held unseen on the deck, is no box.
         */
        toHangarRun?: boolean;
        /** Started in the ready room: a reload starts there again (cameraRoute.ts). */
        fromReadyRoom?: boolean;
        /** A hint to show once the game is running (not under the loading screen). */
        hint?: string;
        /**
         * The seat the pilot sits in (carrier-local), or is getting up from
         * (`seated` false): the walker goes between it and the controller,
         * which stands in front of it, by how far down they are.
         */
        seat?: CrewSpot;
    } | undefined;
    /** Every level of the carrier to walk on (deck, hangar), once kuz.glb is in. */
    private carrierWalk: CarrierWalkSurface | undefined;
    /** The carrier's lifts and lift doors, moved by a click; and every kuz.glb mesh, which can hide them from one. */
    private carrierMachinery: CarrierMachinery | undefined;
    private carrierNodes: THREE.Object3D[] = [];
    private machineClickDown: { x: number; y: number } | undefined;
    private readonly machinePickRaycaster = new THREE.Raycaster();
    private readonly _machineNdc = new THREE.Vector2();
    private readonly _machineEye = new THREE.Vector3();
    private readonly _machineAhead = new THREE.Vector3();
    private readonly _machineDir = new THREE.Vector3();
    private readonly sceneWalkFrame: WalkFrame = {
        onCarrier: false,
        toLocal: (v, out) => out.copy(v),
        toWorld: (v, out) => out.copy(v),
        yaw: () => 0,
    };
    private readonly carrierWalkFrame: WalkFrame = {
        onCarrier: true,
        toLocal: (v, out) => {
            const pose = this.carrierPose();
            out.copy(v).sub(pose.position as THREE.Vector3);
            if (pose.quaternion) out.applyQuaternion(this._carrierQuatInv.copy(pose.quaternion).invert());
            return out;
        },
        toWorld: (v, out) => {
            const pose = this.carrierPose();
            out.copy(v);
            if (pose.quaternion) out.applyQuaternion(pose.quaternion);
            return out.add(pose.position as THREE.Vector3);
        },
        yaw: () => {
            const q = this.carrierPose().quaternion;
            if (!q) return 0;
            const f = this._carrierFwd.set(0, 0, 1).applyQuaternion(q);
            return Math.atan2(f.x, f.z);
        },
    };
    private readonly _carrierQuatInv = new THREE.Quaternion();
    private readonly _carrierFwd = new THREE.Vector3();
    private readonly _frameV = new THREE.Vector3();
    private readonly _frameW = new THREE.Vector3();
    /** Drawn while on foot; made on the first climb-out and kept. */
    private onFootWalker: PilotWalkerEntity | undefined;
    /**
     * The other pilots aboard the carrier, standing about below decks
     * (KUZ_CREW_SPOTS, carrier-local): a click on one takes it over.
     */
    private crew: { walker: PilotWalkerEntity; spot: CrewSpot }[] = [];
    /** The ship's company at their posts (ALL_CREW_POSTS), each figure made when first in view; no click takes them over. */
    private readonly shipCrew = aboard(ALL_CREW_POSTS);
    /** The clock the ship's company go by (s): every group's members on the same one. */
    private crewClock = 0;
    /** Where the left button went down on the view (page px), for a click that is not a drag. */
    private pilotClickDown: { x: number; y: number } | undefined;
    private readonly pilotPickRaycaster = new THREE.Raycaster();
    private readonly _pickNdc = new THREE.Vector2();
    private readonly _pickSeat = new THREE.Vector3();
    private readonly heldWalkKeys = new Set<string>();
    private onFootHint: HTMLDivElement | undefined;
    private readonly _ladder = new THREE.Vector3();
    private readonly _seat = new THREE.Vector3();
    private readonly _aircraftFwd = new THREE.Vector3();
    private readonly _bodyBox = new THREE.Box3();

    /** Endpoints the active palette is interpolated between, from the tech profile. */
    private noonPalette: Palette = HDNoonPalette;
    private midnightPalette: Palette = HDMidnightPalette;
    /** The two blended for the current time of day; see {@link daytimePalette}. */
    private palette: Palette = HDNoonPalette;

    private cockpitRenderLayersHd: RenderLayer[];
    private cockpitTargetRenderLayersHd: RenderLayer[];
    private exteriorRenderLayersHd: RenderLayer[];
    private showcaseRenderLayersHd: RenderLayer[];
    /** Weapons-target MFD is refreshed every Nth frame to cut dual-scene cost. */
    private targetMfdFrame = 0;
    private sunSkylineFrame = 0;

    private hdResolutionWidth = 0;
    private hdResolutionHeight = 0;
    /** Render scale the HD targets were last sized with (see updateHdResolution). */
    private hdRenderScale = 0;
    private hdSupersampling = false;
    private hdFoveation?: Foveation;
    /** Real pixels per viewport pixel of the main view, as last sized. */
    private hdMainScale = 1;

    private view: PlayerViewState = PlayerViewState.COCKPIT_FRONT;
    private viewBeforeShowcase: PlayerViewState | null = null;
    private fixedCameraUpdater: FixedCameraUpdater;
    private flyByCameraUpdater: FlyByCameraUpdater;
    /** The fixed camera asked for in the page URL, if any. */
    private cameraRoute: CameraRoute | undefined = cameraRouteFromLocation();
    /** The URL was written on foot aboard the carrier: start there, not at its camera. */
    private readonly urlOnFoot = onFootFromLocation();
    /** Booting as the map (?map): the boot skips what only a flight needs. Cleared once it is up. */
    private mapMode = isMapViewPage();
    /** The map while it is open (F12): the fixed camera, looking straight down (mapView.ts). */
    private mapView: MapView | undefined;
    /** Built on the first open and kept, with the editor, for the next one. */
    private mapViewKept: MapView | undefined;
    private missionEditor: MissionEditor | undefined;
    private missionPanelHost: HTMLElement | undefined;
    /** The editor's loadout view (loadoutPreview.ts), built with the editor. */
    private loadoutPreview: LoadoutPreview | undefined;
    /** The flight it was last asked to show; a new value (any edit) shows it again. */
    private loadoutPreviewOf: Flight | undefined;
    /** What the map was opened over, put back when it closes; undefined for a page loaded as the map. */
    private mapReturn: { state: GameState; view: PlayerViewState; route?: CameraRoute } | undefined;
    /** Settings the map overrides without saving, as they were before it opened. */
    private mapSaved: { shading: TerrainShading; budget: number; perfHud: boolean } | undefined;
    /** The Angular Router (ui/appRouter.ts), from the end of the boot on. */
    private nav: AppNavigator | undefined;
    /** Router navigations one at a time: each may await a flight's start. */
    private routeChange: Promise<void> = Promise.resolve();
    /** Fly this mission on its next navigation even if it is the one in the air: the editor's Fly after an edit. */
    private missionToFly: string | undefined;
    /** The map's detail scale and when it was last checked; see fitMapDetail. */
    private mapDetailScale = 1;
    private mapDetailCheckMs = 0;
    /** Finest scale allowed for the current view: one that overflowed it stays its floor. */
    private mapDetailFloor = 1;
    private mapDetailView = -1;
    /** The map's centre on the ground; see placeMapCamera. */
    private mapCentre = { lat: 0, lon: 0 };
    /** The waypoint editor's routes over the map; see enterMapView. */
    private missionOverlay: MissionOverlay | undefined;
    /** The mission being flown (startMission), and its saved id. */
    private mission: Mission | undefined;
    private missionId: string | undefined;
    /** Missions loaded or flown this session, by id: going back to one does not fetch it again. */
    private readonly missionCache = new Map<string, Mission>();
    /** Its AI flights, sim ids mf0.., built on first use and kept for the session (the sim never frees a row). */
    private readonly missionAircraft: AiAircraftEntity[] = [];
    /** The player's flight, and the waypoint its HUD cue points at. */
    private missionPlayer: { flight: Flight; next: number } | undefined;
    /** AI flights parked on a runway, and when each rolls, on {@link missionClock}. */
    private missionTakeoffs: Array<{ simId: string; at: number }> = [];
    private missionClock = 0;
    private readonly _missionPoint = new THREE.Vector3();
    /** Its ground point and local up, in scene space, as last placed. */
    private readonly mapGround = new THREE.Vector3();
    private readonly mapUp = new THREE.Vector3(0, 1, 0);
    private readonly _mapOffset = new THREE.Vector3();
    private readonly _mapRay = new THREE.Ray();
    private readonly _mapPlane = new THREE.Plane();
    /** Set while the boot spawns on its way to the URL's fixed camera; see boot. */
    private urlCameraPending = false;
    /** Arrow / page keys held while looking from the fixed camera. */
    private heldFixedCameraKeys: Set<string> = new Set();
    /** Eased fixed-camera rates: forward/right/up in m/s, yaw/pitch in deg/s. */
    private fixedCameraRates: FixedCameraRates = zeroFixedCameraRates();
    /** Seconds since the URL last followed the fixed camera; NaN when it is current. */
    private fixedCameraUrlAge = NaN;
    private _fixedCameraPos = new THREE.Vector3();
    /** Seconds since the URL last followed the camera in flight. */
    private flightCameraUrlAge = 0;
    private _flightCameraDir = new THREE.Vector3();

    // Numpad orbit: how far the camera is currently orbited around the aircraft,
    // relative to the active view's default position (yaw about world UP, pitch
    // about the horizontal axis). Both zero leaves the active camera untouched.
    private viewYaw: number = 0;
    private viewPitch: number = 0;
    private viewZoom: number = 1;
    /** The on-foot camera, told the orbit each frame (it places the orbit itself). */
    private onFootCameraUpdater: OnFootCameraUpdater | undefined;
    /** F2 exterior view: the aircraft Num Enter locked the camera on, behind the player. */
    private exteriorLockAircraft: AiAircraftEntity | undefined;
    /** Aircraft already locked in this Num Enter cycle; the cycle ends (unlocks) once all are. */
    private readonly exteriorLockVisited = new Set<AiAircraftEntity>();
    /** The aircraft the F2 view follows; undefined is the player (see cycleExteriorSubject). */
    private exteriorSubject: ExteriorSubject | undefined;
    /**
     * A view change in progress: where the camera was, in the aircraft's own
     * frame (so the glide travels with it), and how far into the glide.
     */
    private cameraBlend: {
        relPos: THREE.Vector3; relQuat: THREE.Quaternion; elapsed: number;
        /** The old view's turn away from looking straight at the focus, fixed on the first blended frame. */
        offFrom: THREE.Quaternion | undefined;
        /** The start is kept in world axes, not the aircraft's: a tumbling wreck would swing it around. */
        world: boolean;
        /** Which end of the glide is the cockpit, if either: the cockpit is drawn only near the pilot's eye. */
        cockpit: 'from' | 'to' | undefined;
    } | undefined;
    /** A clean video export is running: views must not switch the SPD / ALT overlay back on. */
    private exportHidesOverlays = false;
    /** Where the aircraft was shown when the next glide starts, if not where it is shown now (leaving the showcase). */
    private blendReference: { position: THREE.Vector3; quaternion: THREE.Quaternion } | undefined;
    /** F3 presses so far: a recording replays each fresh fly-by drop, not only the change into it. */
    private flyByDrops = 0;
    /** The fly-by drop the replay last put on (see flyByDrops). */
    private followedFlyBy = -1;
    private cockpitPadlock = false;
    /** The left/right MFD overlay, for the keys that flip its pages. */
    private cockpit: CockpitEntity | undefined;
    private aiChaseHeading = ExteriorViewHeading.BACK;
    private heldOrbitKeys = new Set<string>();
    /** A flight held by the settings dialog: it is open over it and nothing moves until it closes. */
    private menuPaused = false;
    /** The carrier's parked aircraft and the hangar spawn's run up to the deck. */
    private parkedAircraft: CarrierParkedAircraftEntity | undefined;
    private hangarSpawn: CarrierHangarSpawnEntity | undefined;

    /** Flight replay: the recorder runs for the whole flight, Shift+F4 plays it back. */
    private readonly recorder = new FlightRecorder();
    private readonly replayPlayer = new ReplayPlayer(this.recorder);
    private readonly replayPose = newReplayPose();
    private replaying = false;
    /** The replay watches through the recorded camera until the user picks a view. */
    private replayFollowCamera = true;
    /** Rec camera: the views picked while the replay plays are written into the recording. */
    private replayRecordCamera = false;
    /** Replay time the camera was last written up to (NaN: start at the next frame). */
    private recordCameraFrom = NaN;
    private readonly recordCameraScratch = newReplayCamera();
    /** Replay time the recorded camera was last applied at (NaN: not yet). */
    private followedAt = NaN;
    /** The orbit last set from the recording: any other value means the user turned it. */
    private followedOrbit: { yaw: number; pitch: number; zoom: number } | undefined;
    /** The view the flight had when the replay began, put back when it ends. */
    private replayLiveView: { view: PlayerViewState; subject: ExteriorSubject | undefined; yaw: number; pitch: number; zoom: number; eye: THREE.Vector3; look: THREE.Vector3 } | undefined;
    /** The rest of the world for the replay: other aircraft, gun rounds, the carrier. */
    private readonly worldRecorder = new WorldRecorder();
    /** Recording id per AI aircraft, stable for the entity's life. */
    private readonly replayActorIds = new Map<AiAircraftEntity, number>();
    /** Per-AI scratch for recording, and the state each one is drawn at in a replay. */
    private readonly replayActorScratch: ActorState[] = [];
    private readonly replayActorStates = new Map<AiAircraftEntity, ActorState>();
    private replayRounds = { buffer: new Float32Array(0), count: 0 };
    /** What set off the fight's effects, and when; a replay sets them off again. */
    private readonly effectLog = new EffectEventLog();
    /** The replay's own effect fields (the live ones keep their state for after it). */
    private replayEffects: EffectFields | undefined;
    /** Replay time the replay's effects have been run up to; undefined to start them over. */
    private replayEffectsAt: number | undefined;
    /** The crew as the replay shows them now, and the replay time they were last moved to. */
    private replayCrew: CrewState | undefined;
    private replayCrewAt: number | undefined;
    /** What the replay moved or hid, as it was live, to put back on exit. */
    private replayLive: {
        carrier?: { position: THREE.Vector3; quaternion: THREE.Quaternion };
        effects: { entity: Entity; enabled: boolean }[];
    } | undefined;

    /** The whole game holds still under the blurred overlay while terrain streams in; see holdUntilStreamed. */
    private streamHeld = false;
    /** Bumped per hold, so a spawn during an older hold's wait takes it over. */
    private streamHoldToken = 0;
    /** False during setup(), before the kernel draws frames: a spawn then cannot hold, index.ts does it after start. */
    private kernelRunning = false;
    private _orbitPivot = new THREE.Vector3();
    private _orbitOffset = new THREE.Vector3();
    private _orbitAxis = new THREE.Vector3();
    private _debugDebrisVel = new THREE.Vector3();
    private _debugDebrisPos = new THREE.Vector3();
    private _damageSmokeVel = new THREE.Vector3();

    private cockpitEntities: Entity[] = [];
    private exteriorEntities: Entity[] = [];

    private spawnMenu: SpawnMenuEntity;
    private spawnPanel: SpawnPanel;

    private aircraftRegistry = new AircraftRegistry();
    private currentDef: FlyableAircraftDef;
    private selectedAircraftId = 'f22';
    private modUploadInput?: HTMLInputElement;
    private modImportInFlight = false;
    private modStatusToken?: symbol;
    private showcaseRaycaster = new THREE.Raycaster();
    private showcasePointerNdc = new THREE.Vector2();
    private showcasePointerInside = false;
    private showcasePointerDown = false;
    private showcaseHighlight: ShowcaseHighlightState | undefined;

    constructor(private configService: ConfigService, private models: ModelManager, private materials: SceneMaterialManager, private renderer: Renderer,
        private audio: AudioSystem, private combatSim: CombatSimClient) {

        // ?overcast seeds the cover for this visit only; the setting is not
        // saved from it, and the slider takes over from there.
        const urlOvercast = overcastFromUrl();
        if (urlOvercast !== undefined) {
            configService.overcast.setActive(urlOvercast * 100);
        }
        this.playerCamera = new SceneCamera(new THREE.PerspectiveCamera(COCKPIT_FOV, H_RES / V_RES, PLANE_DISTANCE_TO_GROUND, COCKPIT_FAR));
        this.targetCamera = new SceneCamera(new THREE.PerspectiveCamera(COCKPIT_FOV, 1, PLANE_DISTANCE_TO_GROUND, COCKPIT_FAR));

        this.currentDef = buildF22Def();
        this.player = new PlayerEntity(this.models,
            this.currentDef,
            configService.flightModels.getActive(),
            this.materials,
            this.audio.getGlobal('assets/engine-loop-02.ogg', true),
            this.audio.getGlobal('assets/engine-loop-01.ogg', true),
            PLAYER_STARTING_POSITION, PLAYER_STARTING_HEADING);

        this.spawnMenu = new SpawnMenuEntity();
        this.spawnPanel = new SpawnPanel(
            (modelIndex) => this.selectAircraftModel(modelIndex),
            (liveryIndex) => this.selectAircraftLivery(liveryIndex),
            (icao) => this.selectAirfield(icao),
            (mode) => {
                // The Flight tab is reachable mid-flight too; go through the
                // menu first so the restart is the same as Esc then spawn.
                if (this.state !== GameState.SPAWN_MENU) {
                    this.enterSpawnMenu();
                }
                void this.beginFlight(mode);
            },
            (destination) => this.goToDestination(destination),
            () => this.pauseForMenu(),
            () => this.resumeFromMenu(),
        );

        this.cameraUpdaters.set(PlayerViewState.CRASHED, new CrashedCameraUpdater(this.player, this.playerCamera.main));
        this.cameraUpdaters.set(PlayerViewState.COCKPIT_FRONT, new CockpitFrontCameraUpdater(this.player, this.playerCamera.main));
        const groundAt = (x: number, z: number) => this.groundHeightAt(x, z);
        this.cameraUpdaters.set(PlayerViewState.EXTERIOR_BEHIND, new ExteriorFrontBehindCameraUpdater(this.player, this.playerCamera.main, ExteriorViewHeading.FRONT, groundAt));
        this.cameraUpdaters.set(PlayerViewState.EXTERIOR_FRONT, new ExteriorFrontBehindCameraUpdater(this.player, this.playerCamera.main, ExteriorViewHeading.BACK, groundAt));
        this.cameraUpdaters.set(PlayerViewState.EXTERIOR_LEFT, new ExteriorSideCameraUpdater(this.player, this.playerCamera.main, ExteriorViewSide.LEFT));
        this.cameraUpdaters.set(PlayerViewState.EXTERIOR_RIGHT, new ExteriorSideCameraUpdater(this.player, this.playerCamera.main, ExteriorViewSide.RIGHT));
        this.cameraUpdaters.set(PlayerViewState.TARGET_TO, new TargetToCameraUpdater(this.player, this.playerCamera.main));
        this.cameraUpdaters.set(PlayerViewState.TARGET_FROM, new TargetFromCameraUpdater(this.player, this.playerCamera.main));
        this.cameraUpdaters.set(PlayerViewState.CARRIER_OVER_STERN, new CarrierOverSternCameraUpdater(this.player, this.playerCamera.main));
        this.cameraUpdaters.set(PlayerViewState.SHOWCASE, new ShowcaseCameraUpdater(this.player, this.playerCamera.main));
        this.fixedCameraUpdater = new FixedCameraUpdater(this.player, this.playerCamera.main);
        this.cameraUpdaters.set(PlayerViewState.FIXED, this.fixedCameraUpdater);
        this.cameraUpdaters.set(PlayerViewState.CHASE, new ChaseCameraUpdater(this.player, this.playerCamera.main));
        this.cameraUpdaters.set(PlayerViewState.ON_FOOT, this.onFootCameraUpdater = new OnFootCameraUpdater(this.player, this.playerCamera.main,
            () => {
                const walker = this.walkedFigure;
                return walker && { position: this.onFootShown(walker), heading: walker.heading };
            },
            (x, z) => this.onFootCameraGroundAt(x, z),
            (x, z) => this.aircraftTopOver(x, z),
            (from, to) => this.onFootCameraClear(from, to)));
        this.flyByCameraUpdater = new FlyByCameraUpdater(
            this.player, this.playerCamera.main, (x, z) => this.groundHeightAt(x, z));
        this.cameraUpdaters.set(PlayerViewState.FLY_BY, this.flyByCameraUpdater);
        this.cameraUpdaters.set(PlayerViewState.TOWER, new TowerCameraUpdater(
            this.player, this.playerCamera.main, (from, out) => this.towerFor(from, out)));
        this.cameraUpdater = this.getCameraUpdater(this.view);
        this.configService.techProfiles.addChangeListener(profile => {
            this.updateHdResolution();
            this.renderer.setUpscaleFilter(true);
            this.noonPalette = profile.noonPalette;
            this.midnightPalette = profile.midnightPalette;
            this.materials.setFog(profile.fogQuality);
            this.materials.setShadingType(profile.shading);
            this.refreshDaytimePalette();
            this.renderer.setTextEffect(profile.textEffect);
        });
        this.configService.renderScale.addChangeListener(() => this.updateHdResolution());
        this.configService.supersampling.addChangeListener(() => this.updateHdResolution());
        this.configService.foveation.addChangeListener(() => this.updateHdResolution());
        this.configService.daytime.addChangeListener(hours => {
            // Moves the sun for the shaded ramp and the planform silhouettes, then
            // rebuilds the sky/terrain palette that goes with it.
            setSunTime(hours);
            this.refreshDaytimePalette();
            this.updateSunEntity();
        });
        this.configService.flightModels.addChangeListener(flightModel => {
            flightModel.activate();
            this.player.setFlightModel(flightModel);
            flightModel.setAircraft(flightConfigWithArrestorHook(this.currentDef));
            // The worker rebuilds the model from the aircraft config alone, which
            // drops the collision mesh; send it again.
            this.pushAircraftMeshes(PLAYER_SIM_ID, this.currentDef);
            // FM2, FM3 and DEBUG are simulated in the combat worker. A model that is not
            // sim-owned has the sim's player aircraft disabled and its state
            // injected as an external combatant (see update) for AI targeting.
            const simOwned = flightModel instanceof SimProxyFlightModel;
            this.combatSim.setEnabled(PLAYER_SIM_ID, simOwned);
            if (simOwned) {
                this.combatSim.clearExternalState(PLAYER_SIM_ID);
            }
        })

        const playerLayersHd: RenderLayer[] = [
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.bgSky,
                lists: [SceneLayers.BackgroundSky]
            },
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.bgGround,
                lists: [SceneLayers.BackgroundGround]
            },
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.main,
                lists: [SceneLayers.Terrain, SceneLayers.EntityFlats, SceneLayers.EntityVolumes, SceneLayers.EntityFX],
                entityFilter: this.unseenBelowDeckFilter
            },
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.bgSky,
                lists: [SceneLayers.ForegroundSky],
                // The glare veils the scene rather than replacing it, so it needs
                // the depth the main pass just wrote - read back through that
                // camera's far plane, not the background one's.
                sceneDepthFrom: this.playerCamera.main,
                entityFilter: this.unseenBelowDeckFilter
            }
        ];
        this.playerMainLayer = playerLayersHd[2];
        const targetLayersHd: RenderLayer[] = [
            {
                target: WEAPONSTARGET_RENDER_TARGET_HD,
                camera: this.targetCamera.bgSky,
                lists: [SceneLayers.BackgroundSky]
            },
            {
                target: WEAPONSTARGET_RENDER_TARGET_HD,
                camera: this.targetCamera.bgGround,
                lists: [SceneLayers.BackgroundGround]
            },
            {
                target: WEAPONSTARGET_RENDER_TARGET_HD,
                camera: this.targetCamera.main,
                lists: [SceneLayers.Terrain, SceneLayers.EntityFlats, SceneLayers.EntityVolumes, SceneLayers.EntityFX],
                entityFilter: this.excludeSkyFieldsFilter
            },
            {
                target: WEAPONSTARGET_RENDER_TARGET_HD,
                camera: this.targetCamera.bgSky,
                lists: [SceneLayers.ForegroundSky],
                // The glare veils the scene rather than replacing it, so it needs
                // the depth the main pass just wrote - read back through that
                // camera's far plane, not the background one's.
                sceneDepthFrom: this.targetCamera.main
            }
        ];
        const canvasLayersHd: RenderLayer[] = [
            {
                target: CANVAS_RENDER_TARGET_HD,
                camera: this.playerCamera.main,
                lists: [SceneLayers.Overlay]
            }
        ];
        // The cockpit's own panel and consoles, last of the main target's
        // passes and in front of all of it.
        const interiorLayersHd: RenderLayer[] = [
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.interior,
                lists: [SceneLayers.CockpitInterior],
                clearDepth: true
            }
        ];
        this.cockpitRenderLayersHd = [...playerLayersHd, ...interiorLayersHd, ...canvasLayersHd];
        this.cockpitTargetRenderLayersHd = [...playerLayersHd, ...interiorLayersHd, ...targetLayersHd, ...canvasLayersHd];
        this.exteriorRenderLayersHd = [...playerLayersHd, ...canvasLayersHd];
        const showcaseLayersHd: RenderLayer[] = [
            {
                target: MAIN_RENDER_TARGET_HD,
                camera: this.playerCamera.main,
                lists: [SceneLayers.EntityFlats, SceneLayers.EntityVolumes, SceneLayers.EntityFX],
                palette: ShowcasePalette,
            }
        ];
        this.showcaseRenderLayersHd = showcaseLayersHd;
    }

    async setup() {
        setBootProgress(1, 'Initializing renderer...');
        if (this.mapMode) {
            // Before any tile binds its texture: see setCoverUnderlay.
            setCoverUnderlay(true);
        }

        this.renderer.setPalette(this.getPalette());
        this.materials.setPalette(this.getPalette());
        this.setupControls();
        setBootProgress(2, 'Loading aircraft packs...');
        await this.loadPersistedPacks();
        const missionId = this.mapMode ? undefined : parseAppRoute().mission;
        const bootMission = missionId ? await this.missionById(missionId) : undefined;
        // Made in another area: that area's terrain, then the mission.
        if (bootMission?.area && bootMission.area !== loadSettings().terrainArea) {
            updateSettings({ terrainArea: bootMission.area });
            window.location.reload();
            return;
        }
        const settings = loadSettings();
        setBootProgress(5, 'Building scene...');
        await this.setupScene(settings.spawnMode);
        this.selectAircraftById(isOffered(settings.aircraftId) ? settings.aircraftId : DEFAULT_AIRCRAFT_ID, 'f22');
        setBootProgress(74, 'Loading aircraft...');
        // beginFlight's spawn overwrites this.cameraRoute with the spawn's
        // own pose (see syncSpawnCameraUrl), so the URL's route has to be
        // captured before that call to still know whether to boot into it.
        const urlCameraRoute = this.cameraRoute;
        const urlOnFoot = this.urlOnFoot && !bootMission && !this.mapMode;
        const pending = this.pendingDestination;
        // The boot's spawn must not write its own pose over a URL camera it
        // is about to hand over to: the address bar showed the base airfield
        // for the rest of the session.
        this.urlCameraPending = urlCameraRoute !== undefined;
        // A mission's player starts where its flight does: stream the terrain there.
        const missionPlayer = bootMission?.flights.find(f => f.control === 'player');
        if (missionPlayer) {
            this.selectAircraftById(missionPlayer.aircraftId, settings.aircraftId);
        }
        await this.beginFlight(settings.spawnMode, missionPlayer
            ? { lat: missionPlayer.start.lat, lon: missionPlayer.start.lon }
            : pending !== undefined && pending.kind !== 'airfield' ? pending : undefined);
        this.urlCameraPending = false;
        if (urlOnFoot) {
            // Already there when it is the saved start too.
            if (!this.onFoot) {
                this.leaveAircraftAboard();
            }
        } else if (urlCameraRoute) {
            // The boot spawn's few frames are not part of the camera's recording.
            this.clearRecording();
            this.enterFixedCamera(urlCameraRoute);
            if (this.mapMode) {
                this.enterMapView();
            }
        }
        // The map fills in as its tiles arrive; there is no flight to hold for.
        if (!this.mapView) {
            // Level the frame under the start before the first frame is drawn:
            // update() only gets to it once the loading hold is over, and the
            // horizon tipped just as the view was revealed.
            this.maybeRebase();
            await this.waitForRequiredTerrain(97, 99);
        }
        if (bootMission && missionId) {
            await this.startMission(bootMission, missionId);
        }
        setBootProgress(100, 'Ready');
        this.mapMode = false;
        try {
            this.nav = await startAppRouter(url => {
                this.routeChange = this.routeChange.then(() => this.applyRoute(url))
                    .catch(err => console.error(`Route ${url} failed`, err));
            });
        } catch (err) {
            // Without the router, F12 and Fly load the page instead (navigateApp).
            console.error('The router did not start', err);
        }
        window.addEventListener('resize', () => this.onViewportResize());
    }

    private aircraftModelGroups() {
        return groupAircraftByModel(this.aircraftRegistry.offered());
    }

    private selectedAircraftDef(): FlyableAircraftDef | undefined {
        return this.aircraftRegistry.get(this.selectedAircraftId)
            ?? this.aircraftModelGroups()[0]?.variants[0];
    }

    private findSelectionIndices(id: string): { modelIndex: number; liveryIndex: number } {
        const groups = this.aircraftModelGroups();
        for (let modelIndex = 0; modelIndex < groups.length; modelIndex++) {
            const liveryIndex = groups[modelIndex].variants.findIndex(def => def.id === id);
            if (liveryIndex >= 0) {
                return { modelIndex, liveryIndex };
            }
        }
        return { modelIndex: 0, liveryIndex: 0 };
    }

    private refreshAircraftMenu() {
        const groups = this.aircraftModelGroups();
        const def = this.selectedAircraftDef();
        if (def) {
            this.selectedAircraftId = def.id;
        }
        const { modelIndex, liveryIndex } = this.findSelectionIndices(this.selectedAircraftId);
        this.spawnPanel.setSelection(groups, modelIndex, liveryIndex);
    }

    /**
     * Load the packs that ship with the game and those produced by prior F10
     * imports (survives page reload / rebuild); a served pack replaces a
     * built-in one of the same id.
     */
    private async loadPersistedPacks(): Promise<void> {
        let served: PackEntry[] = [];
        try {
            const res = await fetch('/api/aircraft-packs');
            if (res.ok) {
                served = await res.json();
            }
        } catch {
            // No modserver (static hosting) — built-in packs only.
        }
        await Promise.all(
            mergePackLists(served)
                .filter(p => !EXCLUDED_PACK_IDS.has(p.id))
                .map(async p => {
                    this.models.invalidatePack(p.id);
                    return this.aircraftRegistry.loadPack(p.id, p.packUrl);
                }),
        );
    }

    /** Wait for an aircraft's glTF parts to finish loading before first render. */
    private async preloadAircraftModels(def: FlyableAircraftDef): Promise<void> {
        const urls = [
            def.body,
            def.shadow,
            ...(def.gear ? [def.gear] : []),
            ...(def.tailhook?.model ? [def.tailhook.model] : []),
            ...(def.collision ? [def.collision] : []),
            ...def.surfaces.map(s => s.model),
        ];
        await Promise.all(urls.map(url => this.models.waitForModel(url)));
        this.fitAircraftGear(def);
    }

    /**
     * Fit the type's legs to its drawn wheels (once per type, its gear model
     * loaded), and hand them to the aircraft that already fly it: the player
     * and its AI start out on the start-up def, before any gear is in.
     */
    private fitAircraftGear(def: FlyableAircraftDef): void {
        const gear = def.gear;
        if (!gear) return;
        const changed = fitTypeGear(def.id, () => {
            const model = this.models.getModel(gear);
            // An animated gear's model rests in whatever pose it was saved in (the
            // F-22's half up); pose a copy gear down, as the aircraft draw it.
            if ((def.gearAnimated ?? true) && model.animations.length > 0) {
                const pose = new LODHelper(model);
                pose.setPlaybackDuration(1);
                pose.setPlaybackPosition(1);
            }
            return bakeCollisionMeshFromModel(model, undefined, 1)?.triangles;
        }, (def.flight ?? defaultFm2Config).gear);
        if (!changed || def.id !== this.currentDef.id) return;
        this.configService.flightModels.getActive().setAircraft(flightConfigWithArrestorHook(this.currentDef));
        this.pushAircraftMeshes(PLAYER_SIM_ID, this.currentDef);
        for (const ai of [...this.aiOpponents, ...(this.wingman ? [this.wingman] : [])]) {
            ai.loadAircraft(this.currentDef);
            this.pushAircraftMeshes(ai.simId, this.currentDef);
        }
    }

    private selectAircraftModel(modelIndex: number, liveryIndex = 0): void {
        const groups = this.aircraftModelGroups();
        const group = groups[modelIndex];
        if (!group) {
            return;
        }
        const variant = group.variants[Math.min(liveryIndex, group.variants.length - 1)];
        this.selectedAircraftId = variant.id;
        this.refreshAircraftMenu();
        this.persistSpawnSelection();
    }

    private selectAircraftLivery(liveryIndex: number): void {
        const { modelIndex } = this.findSelectionIndices(this.selectedAircraftId);
        this.selectAircraftModel(modelIndex, liveryIndex);
    }

    private selectAircraftById(id: string, fallbackId?: string): void {
        if (this.aircraftRegistry.get(id)) {
            this.selectedAircraftId = id;
        } else if (fallbackId && this.aircraftRegistry.get(fallbackId)) {
            this.selectedAircraftId = fallbackId;
        }
        this.refreshAircraftMenu();
        this.persistSpawnSelection();
    }

    private persistSpawnSelection(spawnMode?: SpawnMode): void {
        updateSettings({
            aircraftId: this.selectedAircraftId,
            ...(spawnMode !== undefined ? { spawnMode } : {}),
        });
    }

    /** Hand the sim the hitbox for a given airframe. */
    private pushAircraftMeshes(simId: string, def: FlyableAircraftDef): void {
        this.combatSim.setCollision(simId, def.collisionMesh);
        // And the barricade webbing's hull for it (see pushBarricadeHull).
        this.pushBarricadeHull(simId, def);
    }

    /** The physics the combat sim should run for the player: the active sim-owned model's. */
    private playerSimModelKind(): SimFlightModelKind {
        const active = this.configService.flightModels.getActive();
        return active instanceof SimProxyFlightModel ? active.modelKind : 'fm2';
    }

    /** Swap the player (and AI opponents) to the aircraft chosen in the spawn menu. */
    private applySelectedAircraft() {
        const def = this.selectedAircraftDef();
        if (!def || def.id === this.currentDef.id) {
            return;
        }
        this.currentDef = def;
        this.player.loadAircraft(def);
        this.configService.flightModels.getActive().setAircraft(flightConfigWithArrestorHook(def));
        this.pushAircraftMeshes(PLAYER_SIM_ID, def);
        // Same airframe for AI — only the control channel differs.
        for (let i = 0; i < this.aiOpponents.length; i++) {
            this.aiOpponents[i].loadAircraft(def);
            this.pushAircraftMeshes(this.aiOpponents[i].simId, def);
        }
        if (this.wingman) {
            this.wingman.loadAircraft(def);
            this.pushAircraftMeshes(this.wingman.simId, def);
        }
    }

    /** F10: open a file picker to upload a Unity mod .zip for import. */
    private triggerModImport(): void {
        if (this.modImportInFlight) {
            return;
        }
        if (!this.modUploadInput) {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.zip';
            input.style.display = 'none';
            input.addEventListener('change', () => {
                const file = input.files && input.files[0];
                input.value = '';
                if (file) {
                    void this.importModFromFile(file);
                }
            });
            document.body.appendChild(input);
            this.modUploadInput = input;
        }
        this.modUploadInput.click();
    }

    /** Upload the mod to the dev server, register the imported plane(s), and open the menu. */
    private async importModFromFile(file: File): Promise<void> {
        this.modImportInFlight = true;
        this.setModStatus(
            file.size > 20_000_000
                ? `Importing all liveries from ${file.name} (may take several minutes)...`
                : `Importing all liveries from ${file.name}...`,
            0,
        );
        try {
            const healthRes = await fetch('/api/health').catch(() => null);
            if (!healthRes?.ok) {
                this.setModStatus(
                    'Import unavailable: run npm run serve (or npm start) and open http://localhost:8020.',
                );
                return;
            }

            const form = new FormData();
            form.append('mod', file);
            const res = await fetch('/api/import-mod', { method: 'POST', body: form });
            await this.finishModImportResponse(res);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.setModStatus(`Import failed: ${msg}`);
        } finally {
            this.modImportInFlight = false;
        }
    }

    private async finishModImportResponse(res: Response): Promise<void> {
        let data: { ok?: boolean; error?: string; log?: string; imported?: { id: string; name: string; packUrl: string }[] };
        try {
            data = await res.json();
        } catch {
            this.setModStatus(`Import failed: unexpected response (HTTP ${res.status}).`);
            return;
        }

        if (!res.ok || !data.ok) {
            const msg = data.error || `HTTP ${res.status}`;
            this.setModStatus(`Import failed: ${msg}`);
            if (data.log) {
                console.warn('[mod import]\n' + data.log);
            }
            return;
        }

        const imported: { id: string; name: string; packUrl: string }[] = data.imported ?? [];
        this.setModStatus(`Loading ${imported.length} aircraft pack(s)...`, 0);
        const registered: string[] = [];
        await Promise.all(imported.map(async (entry) => {
            this.models.invalidatePack(entry.id);
            const id = await this.aircraftRegistry.loadPack(entry.id, entry.packUrl);
            if (id) {
                registered.push(entry.name);
            }
        }));

        if (registered.length === 0) {
            this.setModStatus('Import failed: no aircraft could be loaded.');
            return;
        }

        this.refreshAircraftMenu();
        this.selectAircraftById(imported[0].id);
        const firstDef = this.aircraftRegistry.get(imported[0].id);
        if (firstDef) {
            this.setModStatus(`Loading models for ${firstDef.name}...`, 0);
            await this.preloadAircraftModels(firstDef);
        }
        this.setModStatus(`Imported: ${registered.join(', ')}. Select and fly from the menu.`, 20000);
        this.enterSpawnMenu();
    }

    /** Show a transient status message in the #mod-status overlay. */
    private setModStatus(text: string, autoHideMs = 8000): void {
        const el = document.getElementById('mod-status');
        if (!el) {
            return;
        }
        el.textContent = text;
        el.classList.remove('hidden');
        const token = Symbol();
        this.modStatusToken = token;
        if (autoHideMs > 0) {
            window.setTimeout(() => {
                if (this.modStatusToken === token) {
                    el.classList.add('hidden');
                }
            }, autoHideMs);
        }
    }

    private coverTooltipEl?: HTMLDivElement;
    private coverTooltipMoveAt = 0;
    private coverTooltipShown = false;
    private coverTooltipClient = { x: 0, y: 0 };
    private coverTooltipNdc = new THREE.Vector2();
    private coverTooltipRaycaster = new THREE.Raycaster();
    private readonly spawnCarRaycaster = new THREE.Raycaster();
    /** The car the player is driving (Shift+F7), undefined when not at a wheel. */
    private drivenCar: PlayerCarEntity | undefined;
    private readonly heldDriveKeys = new Set<string>();
    /** Where the car's road pieces were last taken round. */
    private readonly driveRoadsAt = new THREE.Vector3();
    /** Where and when the driven car last took the building walls round it. */
    private readonly driveWallsAt = new THREE.Vector3();
    private driveWallsTime = 0;
    /** Airfield buildings' boxes (their collider pads): walls for the car too. */
    private buildingPads: SurfacePadCollider[] = [];
    /** The chase camera's place, eased after the car. */
    private readonly driveCam = new THREE.Vector3();
    private readonly _driveCamWant = new THREE.Vector3();
    private driveCamReady = false;
    private driveCamAt = 0;

    private onCoverTooltipMove(event: MouseEvent): void {
        this.coverTooltipMoveAt = performance.now();
        this.coverTooltipClient.x = event.clientX;
        this.coverTooltipClient.y = event.clientY;
        this.hideCoverTooltip();
    }

    private hideCoverTooltip(): void {
        if (this.coverTooltipShown && this.coverTooltipEl) {
            this.coverTooltipEl.classList.add('hidden');
        }
        this.coverTooltipShown = false;
    }

    /** After 2 s without mouse movement, names the land cover under the cursor. */
    private updateCoverTooltip(): void {
        if (this.coverTooltipShown || this.coverTooltipMoveAt === 0
            || performance.now() - this.coverTooltipMoveAt < (isTerrainWireframe() ? 300 : 2000)) {
            return;
        }
        // One attempt per rest; a new mouse move re-arms it.
        this.coverTooltipMoveAt = 0;
        const container = document.getElementById('container');
        if (!container || this.view === PlayerViewState.SHOWCASE) {
            return;
        }
        const rect = container.getBoundingClientRect();
        const px = this.coverTooltipClient.x - rect.left;
        const py = this.coverTooltipClient.y - rect.top;
        if (px < 0 || py < 0 || px > rect.width || py > rect.height
            || rect.width <= 0 || rect.height <= 0) {
            return;
        }
        this.coverTooltipNdc.set((px / rect.width) * 2 - 1, -(py / rect.height) * 2 + 1);
        const camera = this.playerCamera.main;
        this.coverTooltipRaycaster.setFromCamera(this.coverTooltipNdc, camera);
        const { origin, direction } = this.coverTooltipRaycaster.ray;
        const terrain = this.planetTerrain;
        // First t at which the ray is below a surface; height() returns
        // undefined where the surface has no answer (holes, undrawn tiles).
        const march = (height: (x: number, z: number) => number | undefined): number => {
            let lo = 0;
            let hi = -1;
            const below = (t: number) => {
                const h = height(origin.x + direction.x * t, origin.z + direction.z * t);
                return h !== undefined && origin.y + direction.y * t < h;
            };
            for (let t = 10; t <= 100_000; t += Math.max(10, t * 0.02)) {
                if (below(t)) {
                    hi = t;
                    break;
                }
                lo = t;
            }
            if (hi < 0) {
                return -1;
            }
            for (let i = 0; i < 20; i++) {
                const mid = (lo + hi) / 2;
                if (below(mid)) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            return hi;
        };
        const tDem = march((x, z) => terrain.heightAtWorld(x, z));
        if (tDem < 0) {
            return;
        }
        // The drawn land mesh has holes where water is, so a ray that reaches
        // the DEM well before it reaches drawn land is looking at water.
        const tLand = march((x, z) => terrain.drawnHeightAtWorld(x, z));
        const isWater = tLand < 0 || tLand > tDem * 1.05 + 20;
        const cover = isWater ? { cls: 8 } : terrain.drawnCoverAtWorld(
            origin.x + direction.x * tLand, origin.z + direction.z * tLand);
        if (cover === undefined) {
            return;
        }
        let el = this.coverTooltipEl;
        if (!el) {
            el = document.createElement('div');
            el.className = 'hidden';
            Object.assign(el.style, {
                position: 'fixed', zIndex: '5', pointerEvents: 'none', color: 'white',
                background: 'rgba(0,0,0,0.8)', border: '1px solid #8a8a8a',
                borderRadius: '0.25rem', padding: '0.25rem 0.6rem', fontSize: '0.85rem',
            });
            document.body.appendChild(el);
            this.coverTooltipEl = el;
        }
        el.textContent = COVER_CLASS_NAMES[cover.cls] ?? 'Unknown';
        if (!isWater && this.snow) {
            const x = origin.x + direction.x * tLand, z = origin.z + direction.z * tLand;
            const depth = this.snow.depthAt(x, z);
            if (depth >= 0.01) {
                el.textContent += `, ${Math.round(depth * 100)} cm snow`;
            }
        }
        if (isTerrainWireframe()) {
            // Shift+F8: the drawn level and the cover texture's mip under the cursor.
            const t = isWater ? tDem : tLand;
            const info = terrain.drawnTileInfoAtWorld(origin.x + direction.x * t, origin.z + direction.z * t);
            if (info) {
                const lines = [`z${info.id.z} ${info.id.x}/${info.id.y}`];
                const tex = info.texture;
                if (!tex) {
                    lines.push('texture: none');
                } else if (tex.fromM > 0 && t < tex.fromM) {
                    lines.push(`texture: ${tex.size}px, not read under ${Math.round(tex.fromM)} m`);
                } else {
                    // The ground a render pixel covers, stretched by the grazing
                    // angle, against the level-0 texel; nearest-mip rounds.
                    const renderH = (this.hdResolutionWidth || H_RES) * rect.height / rect.width;
                    const pixelM = t * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / renderH
                        / Math.max(0.05, Math.abs(direction.y));
                    const level = Math.min(tex.levels - 1,
                        Math.max(0, Math.round(Math.log2(pixelM / tex.texelM))));
                    lines.push(`texture: ${tex.size}px, mip ${level} (${tex.size >> level}px, `
                        + `${(tex.texelM * 2 ** level).toFixed(1)} m/texel)`);
                }
                el.textContent += `\n${lines.join('\n')}`;
            }
        }
        el.style.whiteSpace = 'pre';
        el.style.left = `${this.coverTooltipClient.x + 14}px`;
        el.style.top = `${this.coverTooltipClient.y + 18}px`;
        el.classList.remove('hidden');
        this.coverTooltipShown = true;
    }

    private setShowcasePickLabel(text: string | null): void {
        const el = document.getElementById('showcase-pick');
        if (!el) {
            return;
        }
        if (!text || this.view !== PlayerViewState.SHOWCASE) {
            el.textContent = '';
            el.classList.add('hidden');
            return;
        }
        el.textContent = `Mesh: ${text}`;
        el.classList.remove('hidden');
    }

    private updateShowcasePointerFromEvent(event: MouseEvent): boolean {
        const container = document.getElementById('container');
        if (!container) {
            this.showcasePointerInside = false;
            return false;
        }
        const rect = container.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
        this.showcasePointerInside = inside;
        if (!inside || rect.width <= 0 || rect.height <= 0) {
            return false;
        }
        this.showcasePointerNdc.set(
            (x / rect.width) * 2 - 1,
            -(y / rect.height) * 2 + 1,
        );
        return true;
    }

    private applyShowcaseHighlight(object: THREE.Object3D | null): void {
        if (!object || !('material' in object)) {
            this.clearShowcaseHighlight();
            return;
        }
        if (this.showcaseHighlight?.object === object) {
            return;
        }
        this.clearShowcaseHighlight();
        const drawable = object as THREE.Mesh | THREE.LineSegments | THREE.Points;
        const originalMaterial = drawable.material;
        const clones = Array.isArray(originalMaterial)
            ? originalMaterial.map(m => m.clone())
            : originalMaterial.clone();

        const tint = (m: THREE.Material) => {
            if ('uniforms' in m) {
                const shader = m as THREE.ShaderMaterial;
                const uniforms = shader.uniforms as Record<string, { value: unknown }>;
                if (uniforms.color?.value instanceof THREE.Color) {
                    uniforms.color.value = new THREE.Color('#ffff66');
                }
                if (uniforms.colorSecondary?.value instanceof THREE.Color) {
                    uniforms.colorSecondary.value = new THREE.Color('#ffe066');
                }
            }
            if ('color' in m) {
                const mat = m as THREE.MeshBasicMaterial;
                if (mat.color) {
                    mat.color.set('#ffff66');
                }
            }
        };

        if (Array.isArray(clones)) {
            clones.forEach(tint);
            drawable.material = clones;
        } else {
            tint(clones);
            drawable.material = clones;
        }

        this.showcaseHighlight = { object, originalMaterial };
    }

    private clearShowcaseHighlight(): void {
        if (!this.showcaseHighlight) {
            return;
        }
        if ('material' in this.showcaseHighlight.object) {
            const drawable = this.showcaseHighlight.object as THREE.Mesh | THREE.LineSegments | THREE.Points;
            drawable.material = this.showcaseHighlight.originalMaterial;
        }
        this.showcaseHighlight = undefined;
    }

    private updateShowcasePicking(targetWidth: number): void {
        if (this.view !== PlayerViewState.SHOWCASE) {
            return;
        }
        if (!this.showcasePointerInside) {
            this.setShowcasePickLabel(null);
            if (!this.showcasePointerDown) {
                this.clearShowcaseHighlight();
            }
            return;
        }

        this.showcaseRaycaster.setFromCamera(this.showcasePointerNdc, this.playerCamera.main);
        const intersections = this.player.raycastShowcase(
            this.showcaseRaycaster,
            targetWidth,
            this.playerCamera.main,
            ShowcasePalette,
        );
        const hit = intersections.length > 0 ? intersections[0].object : null;
        this.setShowcasePickLabel(hit ? (hit.name || '(unnamed)') : null);

        if (this.showcasePointerDown) {
            this.applyShowcaseHighlight(hit);
        } else {
            this.clearShowcaseHighlight();
        }
    }

    private clearShowcasePickingState(): void {
        this.showcasePointerDown = false;
        this.showcasePointerInside = false;
        this.setShowcasePickLabel(null);
        this.clearShowcaseHighlight();
    }

    /** Horizontal ENU spawn of the plane (used for terrain preload before Y is known). */
    /**
     * The spawn actually usable in this area.
     *
     * Every area has an airbase now — the bake flattens a pad at the centre of
     * each — and every area has a carrier: off the coast where there is one,
     * moored on level ground where there is not (see `chooseCarrierSite`).
     */
    private spawnForArea(spawn: SpawnMode): SpawnMode {
        // The close-wingman start is an airborne start over the base: it loads the terrain as an approach does.
        if (spawn === 'closeWing') {
            return 'approach';
        }
        return spawn;
    }

    private spawnCenterEnu(spawn: SpawnMode): { x: number; z: number } {
        if (spawn === 'runway') {
            const p = this.runwaySpawnPosition();
            return { x: p.x, z: p.z };
        }
        if (spawn === 'carrier') {
            const p = this.carrierApproachSpawnPosition();
            return { x: p.x, z: p.z };
        }
        if (spawn === 'carrierBarricade') {
            const p = this.carrierBarricadeSpawnPosition();
            return { x: p.x, z: p.z };
        }
        if (spawn === 'carrierTakeoff') {
            const pose = this.carrierPose();
            return {
                x: pose.position.x + PLAYER_CARRIER_TAKEOFF_LOCAL_X,
                z: pose.position.z + PLAYER_CARRIER_TAKEOFF_LOCAL_Z,
            };
        }
        if (spawn === 'highAlt' || spawn === 'space') {
            const f = this.spawnFrame;
            return { x: f.centerX, z: f.centerZ };
        }
        // Approach and head-on.
        return this.onRunwayAxis(LAND_APPROACH_FINAL_M);
    }

    /**
     * Pin the tiles around the plane so the spawn area cannot be evicted.
     * `onProgress` hears the fraction of the plan's tiles that arrived, 0..1.
     */
    private async preloadTerrainAroundPlane(
        x: number, z: number, spawn?: SpawnMode, onProgress?: (fraction: number) => void,
    ): Promise<void> {
        const plan = this.terrainSeedPlan(spawn);
        const rings = plan.rings.length;
        for (const [i, ring] of plan.rings.entries()) {
            await this.planetTerrain.pinArea(
                x, z, ring.radiusM, ring.zoom ?? this.planetTerrain.maxZoom,
                (done, total) => onProgress?.((i + (total > 0 ? done / total : 1)) / rings),
            );
        }
    }

    /** A pin download as boot-bar progress between `min` and `max` percent. */
    private bootTileProgress(min: number, max: number): (fraction: number) => void {
        return fraction => setBootProgress(
            min + (max - min) * fraction,
            `Loading terrain tiles... ${Math.floor(100 * fraction)}%`);
    }

    /**
     * After a spawn the pinned set is in, but the per-frame LOD pass still
     * asks for finer tiles, cover textures and roads for a few seconds. Hold
     * the whole game still under the blurred overlay until that backlog stays
     * empty for STREAM_SETTLE_MS (or STREAM_HOLD_MAX_MS passes), so the first
     * thing the player sees is the finished view rather than it popping in.
     * Needs the kernel running: LOD is chosen in render3D, which keeps
     * drawing while update() sits out the hold.
     *
     * With `stream` false (a respawn into terrain that is all resident) the
     * overlay and the wait are skipped.
     */
    async holdUntilStreamed(stream = true): Promise<void> {
        if (this.mapView) {
            // The map has no flight to hold still: it fills in as tiles arrive.
            this.kernelRunning = true;
            void fadeOutBootProgress();
            return;
        }
        const token = ++this.streamHoldToken;
        this.streamHeld = true;
        this.kernelRunning = true;
        const wasPaused = !this.player.controlsEnabled;
        this.player.setSimulationPaused(true);
        if (stream) {
            await this.waitForStreamBacklog(token);
        }
        // A newer hold (another spawn) took over; it releases the game.
        if (token !== this.streamHoldToken) {
            return;
        }
        // The bar finishes, then the blur clears and the flight starts at
        // once. Unconditional: a resident respawn can interrupt a hold whose
        // blur is still up.
        await fadeOutBootProgress();
        if (token !== this.streamHoldToken) {
            return;
        }
        this.streamHeld = false;
        // Something else (a fixed camera from the URL, the menu) may have
        // wanted the flight paused all along; only undo our own pause.
        if (!wasPaused && this.state === GameState.PLAYER && !this.menuPaused) {
            this.player.setSimulationPaused(false);
        }
    }

    /** Whether the spawn's pin rings (see terrainSeedPlan) are all resident. */
    private isSeedAreaResident(x: number, z: number, spawn: SpawnMode): boolean {
        return this.terrainSeedPlan(spawn).rings.every(ring => this.planetTerrain.isAreaResident(
            x, z, ring.radiusM, ring.zoom ?? this.planetTerrain.maxZoom));
    }

    /** The streaming bar: resolves once the LOD backlog stays empty. */
    private async waitForStreamBacklog(token: number): Promise<void> {
        startStreamHoldBar('Loading scenery details...');
        this.planetTerrain.loadingHold = true;
        const start = performance.now();
        let idleSince: number | undefined;
        await new Promise<void>(resolve => {
            const tick = () => {
                if (token !== this.streamHoldToken) {
                    this.planetTerrain.loadingHold = false;
                    resolve();
                    return;
                }
                const now = performance.now();
                // The bar runs on time, not on the backlog: the LOD pass
                // keeps finding work as tiles land, so on a Pages-speed link
                // the backlog drains 85 % in a few seconds and then refills
                // for seconds. Easing out over STREAM_BAR_TAU_MS leaves a
                // short last sweep whether the hold settles at 5 s, at 13 s
                // (Pages speed: 80 %) or runs to the 45 s cap.
                setBootStreaming(100 * (1 - Math.exp(-(now - start) / STREAM_BAR_TAU_MS)), 'Loading scenery details...');
                if (this.planetTerrain.streamingBacklog > 0) {
                    idleSince = undefined;
                } else {
                    idleSince ??= now;
                }
                const settled = idleSince !== undefined && now - idleSince >= STREAM_SETTLE_MS;
                if (settled || now - start >= STREAM_HOLD_MAX_MS) {
                    this.planetTerrain.loadingHold = false;
                    resolve();
                    return;
                }
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        });
    }

    private reportTerrainBootProgress(meshed: number, total: number, min: number, max: number): void {
        const frac = total > 0 ? meshed / total : 1;
        const pct = min + (max - min) * frac;
        const label = total > 0
            ? `Loading terrain (${meshed}/${total})...`
            : 'Loading terrain...';
        setBootProgress(pct, label);
    }

    private async waitForRequiredTerrain(min: number, max: number): Promise<void> {
        await this.planetTerrain.waitForPinned((done, total) => {
            this.reportTerrainBootProgress(done, total, min, max);
        });
        this.player.updateDisplayTransform();
        this.cameraUpdater.update(0);
        this.playerCamera.update();
        this.render();
    }

    /**
     * Prefetch radius + pin rings for the spawn altitude.
     * High-alt: dense DEM-max core (fullRes inland) + coarse outer ring.
     */
    private terrainSeedPlan(spawn?: SpawnMode): {
        prefetchRadiusM: number;
        rings: { radiusM: number; zoom?: number; dense?: boolean }[];
    } {
        const demMax = this.planetTerrain.maxZoom;
        if (spawn === 'highAlt' && demMax !== undefined) {
            return {
                prefetchRadiusM: HIGH_ALT_OUTER_RADIUS_M,
                rings: [
                    { radiusM: HIGH_ALT_OUTER_RADIUS_M, zoom: HIGH_ALT_OUTER_ZOOM },
                    { radiusM: HIGH_ALT_PRELOAD_RADIUS_M, zoom: demMax, dense: true },
                ],
            };
        }
        if (spawn === 'space' && demMax !== undefined) {
            return {
                prefetchRadiusM: HIGH_ALT_OUTER_RADIUS_M,
                rings: [{
                    radiusM: HIGH_ALT_OUTER_RADIUS_M,
                    zoom: terrainMaxZoomForAltitudeM(SPACE_ALTITUDE_M, demMax),
                }],
            };
        }
        return {
            prefetchRadiusM: TERRAIN_PRELOAD_RADIUS_M,
            rings: [{ radiusM: TERRAIN_PRELOAD_RADIUS_M }],
        };
    }

    /**
     * Where the base is and which way it faces, in scene space.
     *
     * The real runway when the bake found one, and otherwise the authored
     * airbase at the ENU origin — which is what every area had before the
     * airfields existed, and what an older pyramid still has.
     */
    private frameOf(r: SceneRunway | undefined): { centerX: number; centerZ: number;
        heading: number; halfLength: number; halfWidth: number; slope: number } {
        return r === undefined
            ? {
                centerX: AIRBASE_RUNWAY.x, centerZ: AIRBASE_RUNWAY.z,
                heading: PLAYER_STARTING_HEADING,
                halfLength: RUNWAY_HALF_LENGTH_M, halfWidth: RUNWAY_STRIP_HALF_WIDTH,
                slope: 0,
            }
            : {
                centerX: r.center.x, centerZ: r.center.z, heading: r.heading,
                halfLength: r.halfLength, halfWidth: r.halfWidth, slope: r.slope,
            };
    }

    /** Where the authored furniture stands: the area's main airfield. */
    private get baseFrame() {
        return this.frameOf(this.homeRunway);
    }

    /**
     * The airport buildings, as cylinders for the AI to steer around.
     *
     * Obstacles only: they are not collision meshes. A ground-height query
     * walks every scenery soup, and two hundred and sixty boxes in that loop
     * would be paid for on every contact test of every frame — for buildings
     * nothing on the ground ever taxis into.
     */
    private osmBuildings: Array<{ x: number; z: number; radius: number; height: number }> = [];

    /** Where the player starts and which way they face. */
    private get spawnFrame() {
        return this.frameOf(this.activeRunway);
    }

    /** Which way the runway the player launches from is flown. */
    private get baseHeading(): number {
        return this.spawnFrame.heading;
    }

    /** A point `distance` m before the spawn runway's centre, on its axis. */
    private onRunwayAxis(distance: number): { x: number; z: number } {
        const f = this.spawnFrame;
        const fwd = headingForward(f.heading);
        return { x: f.centerX - fwd.x * distance, z: f.centerZ - fwd.z * distance };
    }

    /** Runway spawn position; Y matches FM2 gear rest height above local ground. */
    private runwaySpawnPosition(): THREE.Vector3 {
        const gearY = this.currentDef.flight
            ? fm2GroundRestHeight(this.currentDef.flight)
            : PLANE_DISTANCE_TO_GROUND;
        // Lined up at the threshold with the roll-out ahead, whatever the
        // runway's length: the inset is from the threshold, not from a fixed
        // point that happened to be inside a 3 km strip.
        // A start point a couple of hundred metres long (a deck, a ski-jump
        // run-up) is started from its very end, or there is no run left.
        const inset = Math.min(RUNWAY_SPAWN_INSET_M, this.spawnFrame.halfLength * 0.15);
        const p = this.onRunwayAxis(this.spawnFrame.halfLength - inset);
        return new THREE.Vector3(p.x, this.groundHeightAt(p.x, p.z) + gearY, p.z);
    }

    /** Short final toward the runway, AGL above DEM. */
    private landApproachSpawnPosition(): THREE.Vector3 {
        const p = this.onRunwayAxis(LAND_APPROACH_FINAL_M);
        return new THREE.Vector3(
            p.x, this.groundHeightAt(p.x, p.z) + LAND_APPROACH_FINAL_M * ILS_GLIDESLOPE_TAN, p.z);
    }

    /** Overhead the airbase at high altitude (10 km AGL). */
    private highAltSpawnPosition(): THREE.Vector3 {
        const f = this.spawnFrame;
        return new THREE.Vector3(
            f.centerX, this.groundHeightAt(f.centerX, f.centerZ) + HIGH_ALTITUDE_M, f.centerZ);
    }

    /** Overhead the airbase at a low cruising height, for the wingtip start. */
    private closeWingSpawnPosition(): THREE.Vector3 {
        const f = this.spawnFrame;
        return new THREE.Vector3(
            f.centerX, this.groundHeightAt(f.centerX, f.centerZ) + CLOSE_WING_ALTITUDE_AGL_M, f.centerZ);
    }

    /** Overhead the airbase at LEO altitude. */
    private spaceSpawnPosition(): THREE.Vector3 {
        const f = this.spawnFrame;
        return new THREE.Vector3(
            f.centerX, this.groundHeightAt(f.centerX, f.centerZ) + SPACE_ALTITUDE_M, f.centerZ);
    }

    /** Airborne spawn state pointing down the runway at approach speed. */
    private approachSpawnState(throttle: number | undefined): PlayerSpawnState {
        return {
            velocity: headingForward(this.baseHeading).multiplyScalar(APPROACH_SPEED_MPS),
            throttle: throttle ?? 0,
            airborne: true,
        };
    }

    /** {@link sampleCarrierMeshSurfaceYMax} over the scenery colliders, through {@link sceneryIndex}. */
    private sceneryYMax(x: number, z: number): number {
        if (!this.sceneryIndex || this.sceneryIndexCount !== this.sceneryMeshes.length) {
            this.sceneryIndex = new MeshColliderIndex(this.sceneryMeshes);
            this.sceneryIndexCount = this.sceneryMeshes.length;
        }
        return this.sceneryIndex.sampleYMax(x, z);
    }

    /** Highest solid ground Y at (x, z): DEM/flat datum, hills, ski jumps, surface pads, scenery + carrier meshes. */
    private groundHeightAt(x: number, z: number): number {
        const demY = this.planetTerrain.heightAtWorld(x, z);
        return Math.max(
            demY,
            sampleSkiJumpSurfaceYMax(x, z, this.skiJumps),
            this.surfacePads.sampleYMax(x, z),
            this.sceneryYMax(x, z),
            sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes),
        );
    }

    /**
     * Same surface, but reading the terrain off the mesh on screen rather than
     * the DEM where the two disagree — which they routinely do, because the
     * DEM query tier is a level coarser than the deepest drawn mesh.
     *
     * Only decals want this. A ground shadow has to land on the triangles the
     * depth test will compare it against or it is simply not drawn, whereas
     * physics wants the one surface that does not shift under an LOD change.
     *
     * On a pad's own footprint - runway, apron, roof - the pad *is* what is
     * drawn, and it replaces the terrain rather than competing with it. A
     * coarse tile drawn before the fine ones stream in can sit metres above a
     * runway (3 m at BER on z9), and taking the higher of the two floated the
     * shadow at canopy height over the pavement the aircraft stood on.
     */
    private drawnGroundHeightAt(x: number, z: number): number {
        const paved = this.surfacePads.sampleCoreYMax(x, z);
        const ground = paved > -Infinity
            ? paved
            : this.planetTerrain.drawnHeightAtWorld(x, z) ?? this.planetTerrain.heightAtWorld(x, z);
        return Math.max(
            ground,
            sampleSkiJumpSurfaceYMax(x, z, this.skiJumps),
            this.surfacePads.sampleYMax(x, z),
            this.sceneryYMax(x, z),
            sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes),
        );
    }

    /**
     * Ground an obstacle cylinder stands on.
     *
     * Terrain and pavement only. Deliberately not {@link groundHeightAt},
     * which maxes in the scenery collision soups — that would read the
     * building's own roof and lift the cylinder off the top of it.
     */
    private obstacleBaseY(x: number, z: number): number {
        return Math.max(
            this.planetTerrain.heightAtWorld(x, z),
            sampleSkiJumpSurfaceYMax(x, z, this.skiJumps),
            this.surfacePads.sampleYMax(x, z),
        );
    }

    /**
     * Dev aid: snapshot the ground surfaces the instant the aircraft is
     * declared crashed, so `__lastCrash` holds the numbers even though the
     * moment itself is gone by the time anyone can type. Paired with
     * {@link groundProbe}, which reads the same thing on demand.
     */
    private captureCrashProbe(): void {
        const crashed = this.player?.isCrashed ?? false;
        const landed = this.player?.isLanded ?? false;
        // Two triggers, because "stops in mid-air" is not always a crash: the
        // sim can equally decide the aircraft is *resting* on a surface that is
        // not there. Either edge, while the drawn ground is well below, is the
        // thing worth a snapshot.
        const edge = (crashed && !this.wasCrashed) || (landed && !this.wasLanded);
        if (edge) {
            const probe = this.groundProbe();
            const above = probe.aboveDrawn as number | null;
            const suspicious = above !== null && above > 20;
            (globalThis as Record<string, unknown>).__lastCrash = probe;
            // Quiet on a normal touchdown; loud only when the aircraft met the
            // ground well above the ground, which is the bug worth shouting at.
            if (suspicious) {
                console.warn('[GROUND CONTACT IN CLEAR AIR]',
                    crashed ? 'crashed' : 'landed', probe);
            }
        }
        this.wasCrashed = crashed;
        this.wasLanded = landed;
    }

    /**
     * Dev aid: every surface that claims to be the ground under the aircraft,
     * side by side. Call `__probe()` from the console — with no argument it
     * reads the player's current position.
     *
     * The point is to tell apart the two ways an aircraft can stop in clear
     * air. If `dem` sits at the aircraft and `drawn` is far below, the mesh on
     * screen is a coarse parent that has not been replaced yet and physics is
     * right. If both sit far below, something in `worldGround` — a pad, a
     * stale carrier or scenery collider — is holding a floor up there.
     */
    private groundProbe(at?: { x: number; z: number }): Record<string, unknown> {
        if (this.planetTerrain === undefined || this.player === undefined) {
            return { ready: false, note: 'world not built yet - start a flight first' };
        }
        const p = this.player.getDisplayPosition();
        const x = at?.x ?? p.x;
        const z = at?.z ?? p.z;
        const dem = this.planetTerrain.heightAtWorld(x, z);
        const drawn = this.planetTerrain.drawnHeightAtWorld(x, z);
        const pad = this.surfacePads.sampleYMax(x, z);
        const ski = sampleSkiJumpSurfaceYMax(x, z, this.skiJumps);
        const scenery = this.sceneryYMax(x, z);
        const carrier = sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes);
        const worldGround = this.groundHeightAt(x, z);
        const fin = (v: number) => (Number.isFinite(v) ? +v.toFixed(1) : null);
        return {
            aircraft: { x: +x.toFixed(1), y: +p.y.toFixed(1), z: +z.toFixed(1) },
            altimeterMsl: +this.planetTerrain.geodeticAltitudeAtWorld(x, p.y, z).toFixed(1),
            dem: fin(dem),
            drawn: drawn === undefined ? null : fin(drawn),
            worldGround: fin(worldGround),
            aboveDem: +(p.y - dem).toFixed(1),
            aboveDrawn: drawn === undefined ? null : +(p.y - drawn).toFixed(1),
            aboveWorldGround: +(p.y - worldGround).toFixed(1),
            contributors: { pad: fin(pad), skiJump: fin(ski), scenery: fin(scenery), carrier: fin(carrier) },
            counts: {
                surfacePads: this.surfacePads.length,
                skiJumps: this.skiJumps.length,
                sceneryMeshes: this.sceneryMeshes.length,
                carrierMeshes: this.carrierMeshes.length,
            },
            tier: this.planetTerrain.heights.heightResolutionAtWorld(x, z),
            area: this.playArea?.area.name,
        };
    }

    /**
     * Max ground Y under a footprint so wide buildings are not buried by DEM relief.
     * Samples a grid in [x±halfW]×[z±halfD].
     */
    private groundHeightMaxUnder(
        x: number,
        z: number,
        halfW: number,
        halfD: number,
        step: number = 20,
    ): number {
        const sx = Math.max(5, step);
        const sz = Math.max(5, step);
        let y = this.groundHeightAt(x, z);
        for (let dz = -halfD; dz <= halfD; dz += sz) {
            for (let dx = -halfW; dx <= halfW; dx += sx) {
                y = Math.max(y, this.groundHeightAt(x + dx, z + dz));
            }
        }
        // Include corners even when half extents are not multiples of step.
        y = Math.max(
            y,
            this.groundHeightAt(x - halfW, z - halfD),
            this.groundHeightAt(x + halfW, z - halfD),
            this.groundHeightAt(x - halfW, z + halfD),
            this.groundHeightAt(x + halfW, z + halfD),
        );
        return y;
    }

    /** On-deck carrier takeoff spawn; Y = deck surface + FM2 gear rest height. */
    private carrierTakeoffSpawnPosition(): THREE.Vector3 {
        const gearY = this.currentDef.flight
            ? fm2GroundRestHeight(this.currentDef.flight)
            : PLANE_DISTANCE_TO_GROUND;
        const pose = this.carrierPose();
        const x = pose.position.x + PLAYER_CARRIER_TAKEOFF_LOCAL_X;
        const z = pose.position.z + PLAYER_CARRIER_TAKEOFF_LOCAL_Z;
        return new THREE.Vector3(x, this.groundHeightAt(x, z) + gearY, z);
    }

    /**
     * On the angled-deck line `astern` m behind the ramp, the CG exactly on
     * the glide path the HUD and the Luna fly (so the ball starts centred).
     */
    private carrierGlidePathSpawnPosition(astern: number): THREE.Vector3 {
        const pose = this.carrierPose();
        const at = angledDeckPoint(-astern);
        const height = KUZ_DECK_Y + CARRIER_CG_ABOVE_HOOK_M
            + (astern + HOOK_TOUCHDOWN_STATION_M) * CARRIER_GLIDESLOPE_TAN;
        return new THREE.Vector3(at.x, height, at.z)
            .applyQuaternion(pose.quaternion ?? KUZ_REST_QUAT)
            .add(pose.position as THREE.Vector3);
    }

    /** Final approach spawn relative to the live carrier stern. */
    private carrierApproachSpawnPosition(): THREE.Vector3 {
        return this.carrierGlidePathSpawnPosition(CARRIER_APPROACH_FINAL_DISTANCE_M);
    }

    /**
     * Short-final spawn: on the glide path down the angled deck, 300 m astern
     * of the ramp. Stern Z is taken from the live pose, so it tracks the ship.
     */
    private carrierBarricadeSpawnPosition(): THREE.Vector3 {
        return this.carrierGlidePathSpawnPosition(CARRIER_GROOVE_DISTANCE_M);
    }

    /**
     * World velocity for a final at `airspeed` (the air is still, so that is
     * the world speed) whose track over the moving deck runs straight down the
     * angled centreline: flown on the angled heading through the air, the ship
     * steaming out from under it would leave the jet ~1.5° to port, 6-8 m off
     * the centreline by the ramp. The ship's velocity comes from its heading
     * and set speed, not the per-frame value, which is still zero before the
     * first frame after boot.
     */
    private carrierFinalVelocity(airspeed: number): THREE.Vector3 {
        const q = this.kuz?.quaternion ?? KUZ_REST_QUAT;
        const axis = new THREE.Vector3().copy(ANGLED_DECK_AXIS as THREE.Vector3).applyQuaternion(q);
        const ship = new THREE.Vector3(0, 0, -1).applyQuaternion(q).setY(0).normalize().multiplyScalar(this.carrierSpeedMps);
        // |k·axis + ship| = airspeed, k > 0: the closing speed down the deck.
        const b = axis.dot(ship);
        const k = -b + Math.sqrt(Math.max(0, b * b - ship.lengthSq() + airspeed * airspeed));
        return axis.multiplyScalar(k).add(ship);
    }

    /** Heading (rad) the nose points on a carrier final at `airspeed`: along its velocity. */
    private carrierFinalHeading(airspeed: number): number {
        const v = this.carrierFinalVelocity(airspeed);
        return headingAlong(v.x, v.z);
    }

    /** Short final: on speed, descending down the glide path, trimmed for it. */
    private carrierBarricadeSpawn(): PlayerSpawnState {
        const setup = this.carrierGrooveSetup();
        const speed = setup.speedKmh / 3.6;
        const velocity = this.carrierFinalVelocity(speed);
        velocity.y = -speed * CARRIER_GLIDESLOPE_TAN;
        return {
            velocity, throttle: setup.throttle, airborne: true,
            pitchDeg: CARRIER_GROOVE_PITCH_DEG, idleOnTouchdown: true,
            pitchTrim: setup.pitchTrim, flaps: setup.flaps,
        };
    }

    /** The barricade arrival's set-up for the flight model flying it. */
    private carrierGrooveSetup(): CarrierGrooveSetup {
        return CARRIER_GROOVE_SETUP[this.playerSimModelKind()] ?? CARRIER_GROOVE_SETUP.fm2;
    }

    /** Approach: the ship's speed plus the groove speed, tracking down the angled deck. */
    private carrierApproachSpawn(): PlayerSpawnState {
        return {
            velocity: this.carrierFinalVelocity(this.carrierSpeedMps + APPROACH_SPEED_MPS),
            throttle: 0.38,
            airborne: true,
        };
    }

    /** On-deck takeoff: world velocity matches ship cruise along the bow. */
    private carrierTakeoffSpawn(): PlayerSpawnState {
        return {
            velocity: FORWARD.clone().applyAxisAngle(UP, PLAYER_CARRIER_TAKEOFF_HEADING).multiplyScalar(this.carrierSpeedMps),
            throttle: 0,
            airborne: false,
        };
    }

    private onViewportResize() {
        this.updateHdResolution();
    }

    private updateHdResolution() {
        const [width, height] = this.renderer.getMaxViewportResolution();
        // A video export draws everything at full quality: no render scale cut.
        const renderScale = this.videoExport ? 1 : this.configService.renderScale.getActive();
        const supersampling = this.configService.supersampling.getActive();
        const foveation = this.configService.foveation.getActive();
        if (width === this.hdResolutionWidth && height === this.hdResolutionHeight
            && renderScale === this.hdRenderScale && supersampling === this.hdSupersampling
            && foveation === this.hdFoveation) {
            return;
        }

        this.hdResolutionWidth = width;
        this.hdResolutionHeight = height;
        this.hdRenderScale = renderScale;
        this.hdSupersampling = supersampling;
        this.hdFoveation = foveation;
        // Resolved from the *main* viewport, not each target's own size: the
        // MFD sub-target is a fraction of the screen, but it should still
        // taper with it rather than staying at full supersample cost just
        // because it individually looks small-resolution.
        const supersampleScale = supersampling ? hdSupersampleScale(width, height) : 1;
        // The render-scale option replaces the supersample rather than
        // multiplying it: it exists to cut fill rate, and a 2x supersample
        // at 50% would cost exactly what native does. The compose pass's
        // linear magnification stretches the smaller texture to the screen;
        // the HUD canvas and the weapons display keep their full size and
        // composite on top of it.
        // Foveated, only the middle of the screen keeps the supersample (an
        // inset target over the main one, Renderer.setFovea) and the rest
        // drops to the outer scale. Only where that is a drop, and not on
        // top of a render scale, which already cuts the whole view.
        const foveated = !this.videoExport && renderScale >= 1 && foveation.outerScale > 0 && foveation.outerScale < supersampleScale;
        const mainScale = renderScale < 1 ? renderScale : foveated ? foveation.outerScale : supersampleScale;
        // Terrain detail follows the sharpest pixels on screen: the fovea's.
        this.hdMainScale = foveated ? supersampleScale : mainScale;
        // Optional: the first sizing can come before the terrain is built.
        this.planetTerrain?.setRenderScale(this.hdMainScale);

        if (!this.renderer.hasRenderTarget(MAIN_RENDER_TARGET_HD)) {
            const textColors = this.getTextColors();
            this.renderer.createRenderTarget(MAIN_RENDER_TARGET_HD, RenderTargetType.WEBGL, 0, 0, width, height, { textureScale: mainScale });
            this.renderer.createRenderTarget(CANVAS_RENDER_TARGET_HD, RenderTargetType.CANVAS, 0, 0, width, height, { textColors });
            const mfdSize = CockpitMFDSize(height, width);
            this.renderer.createRenderTarget(WEAPONSTARGET_RENDER_TARGET_HD, RenderTargetType.WEBGL, CockpitMFD2X(width, height, mfdSize), CockpitMFD2Y(width, height, mfdSize), mfdSize, mfdSize, { textureScale: supersampleScale * MFD_RENDER_SCALE });
        } else {
            this.renderer.resizeRenderTarget(MAIN_RENDER_TARGET_HD, 0, 0, width, height, mainScale);
            this.renderer.resizeRenderTarget(CANVAS_RENDER_TARGET_HD, 0, 0, width, height);
            const mfdSize = CockpitMFDSize(height, width);
            this.renderer.resizeRenderTarget(WEAPONSTARGET_RENDER_TARGET_HD, CockpitMFD2X(width, height, mfdSize), CockpitMFD2Y(width, height, mfdSize), mfdSize, mfdSize, supersampleScale * MFD_RENDER_SCALE);
        }
        this.renderer.setFovea(MAIN_RENDER_TARGET_HD, foveated ? foveation.size : 0, supersampleScale);

        this.renderer.setComposeSize(width, height);
        this.setHdCameraAspect(width, height);
    }

    private setHdCameraAspect(width: number, height: number) {
        const aspect = width / height;
        this.playerCamera.main.aspect = aspect;
        this.playerCamera.main.updateProjectionMatrix();
        this.playerCamera.update();
    }

    private getTextColors(): string[] {
        return Array.from(new Set(
            [HDNoonPalette, HDMidnightPalette]
                .flatMap(p => ([
                    PaletteColor(p, PaletteCategory.HUD_TEXT),
                    PaletteColor(p, PaletteCategory.HUD_TEXT_WARN),
                    PaletteColor(p, PaletteCategory.HUD_TEXT_SECONDARY),
                    PaletteColor(p, PaletteCategory.HUD_TEXT_EFFECT)
                ]))
        ));
    }

    /**
     * Give a runway strip the colour of the ground under it, as that ground
     * is drawn: once per tile level, since a coarse tile's facet says "crop"
     * over a district that is grass at the strip itself, and the finest tile
     * has the last word. The reading is averaged over the strip's own three
     * sample points (see {@link sampleGroundStrip}), so its worst sample is
     * what decides whether this level counts as an improvement. Cheap: a few
     * triangle tests per strip still waiting, and none once every strip is
     * final.
     */
    private paintGroundStrips(): void {
        if (this.pendingGroundStrips.length === 0) {
            return;
        }
        const finest = this.planetTerrain.maxZoom;
        this.pendingGroundStrips = this.pendingGroundStrips.filter(strip => {
            // Finalized already, by the direct finest-tile fetch in
            // finalizeGroundStrip - nothing this LOD-driven pass reads can
            // improve on that, so it is done with this strip for good.
            if (strip.paintedZoom === Infinity) {
                return false;
            }
            const cover = sampleGroundStrip(
                strip, (x, z) => this.planetTerrain.drawnCoverAtWorld(x, z));
            if (cover === undefined) {
                return true;
            }
            if (cover.zoom > strip.paintedZoom) {
                repaintGroundStrip(strip, cover, this.materials);
            }
            return cover.zoom < finest;
        });
    }

    /**
     * Bypasses the draw list entirely: fetches the finest baked tile at each
     * of a runway strip's three sample points directly (see
     * `finestCoverAtWorld`) and repaints it once, from the real satellite-
     * imagery colour rather than whatever LOD happens to be on screen.
     *
     * Fired once per strip, right when it is built, independent of the
     * per-frame `paintGroundStrips` pass above - that pass gives a strip a
     * decent interim colour the moment *something* streams in nearby; this
     * gives it its final, authoritative one, however long the fetch takes.
     */
    private finalizeGroundStrip(strip: GroundStrip): void {
        void Promise.all(strip.samples.map(
            p => this.planetTerrain.finestCoverAtWorld(p.x, p.z)))
            .then(covers => {
                const cover = combineCover(covers);
                if (cover === undefined) {
                    return;
                }
                repaintGroundStrip(strip, cover, this.materials);
                // Marks it done for paintGroundStrips above - see there.
                strip.paintedZoom = Infinity;
            });
    }

    update(delta: number) {
        this.paintGroundStrips();
        if (this.menuPaused || this.streamHeld) {
            return;
        }
        advanceFxClock(delta);
        this.flakeSeconds += delta;
        if (this.cameraBlend) {
            this.cameraBlend.elapsed += delta;
        }
        if (this.replaying) {
            // The world holds still; only the recorded aircraft moves.
            const ex = this.videoExport;
            if (ex) {
                // Exporting: frame n shows exactly start + n frames of flight
                // time, whatever the kernel's step did to get here.
                this.replayPlayer.time = Math.min(ex.start + ex.index / ex.fps, this.recorder.endTime);
            } else {
                this.replayPlayer.advance(delta);
            }
            if (this.view === PlayerViewState.FIXED) {
                this.moveFixedCamera(delta);
            } else {
                this.updateOrbitFromKeys(delta);
            }
            this.recorder.sample(this.replayPlayer.time, this.replayPose);
            this.player.setReplayPose(this.replayPose);
            this.applyWorldReplay(this.replayPlayer.time);
            if (this.replayRecordCamera) {
                this.recordReplayCamera();
            } else if (this.replayFollowCamera) {
                this.followRecordedCamera();
            }
            if (!ex) {
                this.updateReplayHud();
            }
            return;
        }
        if (this.state === GameState.PLAYER || this.state === GameState.FIXED_CAMERA) {
            this.snowSeconds += delta;
        }
        if (this.state === GameState.PLAYER) {
            this.maybeRebase();
            this.streamAirfields();
            this.recordFlightFrame(delta);
        }
        if (this.state === GameState.PLAYER) {
            if ((this.view === PlayerViewState.TARGET_TO || this.view === PlayerViewState.TARGET_FROM) && !this.player.weaponsTarget) {
                this.setCockpitFrontView();
            }
            if (this.cockpitPadlock && (!this.player.weaponsTarget || this.view !== PlayerViewState.COCKPIT_FRONT)) {
                this.setCockpitPadlock(false);
            }
            if (this.view === PlayerViewState.FIXED) {
                this.moveFixedCamera(delta);
            } else {
                this.updateOrbitFromKeys(delta);
            }
            this.captureCrashProbe();
            this.holdForHangarSpawn();
            this.advanceCarrier(delta);
            this.syncCarrierSystems();
            this.driveWalkerDemo(delta);
            this.updateOnFoot(delta);
            this.syncCrew(delta);
            this.scene.update(delta);
            this.syncOnFootCutaway(delta);
            this.pumpCombatSim(delta);
            this.syncBarricade(false);
            this.syncBarricadeAirframe();
            this.updateAiStraightTimer(delta);
            this.updateMission(delta);
            this.publishAiStats();
            this.followFlightCameraInUrl(delta);

            if (this.player.isCrashed) {
                this.transitionFromPlayerToCrashed();
            } else {
                this.crashTransitionDone = false;
            }
        } else if (this.state === GameState.SPAWN_MENU || this.state === GameState.FIXED_CAMERA) {
            if (this.state === GameState.FIXED_CAMERA) {
                if (this.mapView) {
                    this.syncLoadoutPreview();
                    if (this.loadoutPreview?.active) {
                        this.placeLoadoutPreviewCamera();
                    } else {
                        this.placeMapCamera();
                        this.fitMapDetail();
                    }
                } else {
                    this.moveFixedCamera(delta);
                    // No flight, but the camera's own path can be replayed and exported too.
                    this.recordFlightFrame(delta);
                }
                this.streamAirfields();
                this.maybeRebase();
            }
            this.advanceCarrier(delta);
            this.syncCarrierSystems();
            // A pilot on foot on the carrier goes along with it, even standing still;
            // and the pilots aboard stand at their spots, seen from a URL's camera too.
            this.syncOnFootWalker();
            this.syncCrew(delta);
            this.scene.update(delta);
            // A flight paused under the map waits whole: its AI too.
            if (!(this.mapView && this.mapReturn?.state === GameState.PLAYER)) {
                this.pumpCombatSim(delta);
            }
        }
    }

    /** Seconds of wreckage still recorded after the crash, then the recording stops. */
    private static readonly REPLAY_POST_CRASH_S = 6;
    private postCrashRecorded = 0;

    private recordFlightFrame(delta: number): void {
        if (this.player.isCrashed && this.state === GameState.PLAYER) {
            this.postCrashRecorded += delta;
            if (this.postCrashRecorded > Game.REPLAY_POST_CRASH_S) {
                return;
            }
        } else {
            this.postCrashRecorded = 0;
        }
        const pose = this.replayPose;
        pose.position.copy(this.player.position);
        pose.quaternion.copy(this.player.quaternion);
        pose.velocity.copy(this.player.velocityVector);
        pose.devices.throttle = this.player.throttleUnit;
        pose.crashed = this.player.isCrashed;
        pose.alive = this.player.isAlive();
        const gear = this.player.landingGear;
        pose.devices.gear = gear === AircraftDeviceState.EXTENDED || gear === AircraftDeviceState.EXTENDING;
        pose.devices.gearShown = this.player.gearShown;
        pose.devices.hook = this.player.hookShown;
        pose.arrestorLatch = this.player.arrestorLatch;
        this.player.captureSurfaceInputs(pose.surfaces);
        this.captureReplayCamera(pose.camera);
        if (this.recorder.record(delta, pose)) {
            this.recordWorldFrame();
        }
    }

    /** The camera in use, as the recording keeps it. */
    private captureReplayCamera(out: ReplayCamera): void {
        out.view = this.view;
        out.subject = this.recordedCameraSubject();
        out.yaw = this.viewYaw;
        out.pitch = this.viewPitch;
        out.zoom = this.viewZoom;
        this.fixedCameraUpdater.getPosition(out.eye);
        this.fixedCameraUpdater.getDirection(out.look);
    }

    private clearRecording(): void {
        this.recorder.clear();
        this.worldRecorder.clear();
        this.effectLog.clear();
    }

    /** Every aircraft that is not the player, once each. */
    private otherAircraft(): Set<AiAircraftEntity> {
        const all = new Set<AiAircraftEntity>(this.aiOpponents);
        if (this.aiOpponent) all.add(this.aiOpponent);
        if (this.wingman) all.add(this.wingman);
        for (const ai of this.missionAircraft) all.add(ai);
        return all;
    }

    /** The world around the player, on the sample the player recorder just kept. */
    private recordWorldFrame(): void {
        const actors: { id: number; state: ActorState }[] = [];
        for (const ai of this.otherAircraft()) {
            const state = this.replayActorScratch[actors.length] ??= newActorState();
            if (!ai.captureReplayState(state)) continue;
            let id = this.replayActorIds.get(ai);
            if (id === undefined) {
                id = this.replayActorIds.size;
                this.replayActorIds.set(ai, id);
            }
            actors.push({ id, state });
        }
        const kuz = this.kuz?.enabled ? this.kuz : undefined;
        this.worldRecorder.record(this.recorder.endTime, {
            actors,
            rounds: { buffer: this.combatSim.getProjectileBuffer(), count: this.combatSim.getProjectileCount() },
            carrier: kuz ? { position: kuz.position, quaternion: kuz.quaternion } : undefined,
            barricade: kuz && this.barricade?.captureReplayState(
                this.playerBarricadeEngagement() !== BarricadeEngagement.NONE),
            crew: this.captureCrew(),
        });
        this.worldRecorder.trimBefore(this.recorder.startTime);
        this.effectLog.trimBefore(this.recorder.startTime - REPLAY_EFFECT_LOOKBACK_S);
    }

    /**
     * Put the world where it was at replay time `t`: the other aircraft
     * (hidden when they were not flying then), the rounds in the air, the
     * ship and its barricade, and the wrecks only once something has crashed.
     */
    private applyWorldReplay(t: number): void {
        if (!this.replayLive) {
            const kuz = this.kuz;
            this.replayLive = {
                carrier: kuz ? { position: kuz.position.clone(), quaternion: kuz.quaternion.clone() } : undefined,
                effects: [this.wreckField, this.damageSmoke, this.debrisField, this.impactMarks]
                    .filter((e): e is NonNullable<typeof e> => e !== undefined)
                    .map(entity => ({ entity, enabled: entity.enabled })),
            };
            // The live effects keep their state for after the replay; it runs its own.
            for (const { entity } of this.replayLive.effects) {
                entity.enabled = false;
            }
            this.replayEffectsAt = undefined;
        }
        this.poseWorldAt(t);
        this.worldRecorder.sampleRounds(t, this.replayRounds);
        this.weaponsField?.setReplayRounds(this.replayRounds);
        this.driveReplayEffects(t);
        const rig = this.worldRecorder.sampleBarricade(t);
        // The webbing goes with the aircraft where the replay draws it, as it does live.
        this.barricade?.setReplayState(rig && { ...rig, web: rig.web && { ...rig.web, drawn: this.playerAsDrawn() } });
        this.replayCrewTo(t);
    }

    /** The player where it is drawn, for the webbing to go with it (BarricadeEntity.webToDrawn). */
    private playerAsDrawn(): { position: THREE.Vector3; quaternion: THREE.Quaternion; velocity: THREE.Vector3 } {
        return {
            position: this.player.getDisplayPosition(),
            quaternion: this.player.getDisplayQuaternion(),
            velocity: this.player.getDisplayVelocity(),
        };
    }

    /** The other aircraft and the ship where they were at `t`. */
    private poseWorldAt(t: number): void {
        for (const [ai, id] of this.replayActorIds) {
            let state = this.replayActorStates.get(ai);
            if (!state) {
                state = newActorState();
                this.replayActorStates.set(ai, state);
            }
            ai.setReplayState(this.worldRecorder.sampleActor(id, t, state) ? state : null);
        }
        if (this.kuz && this.worldRecorder.sampleCarrier(t, this.kuz.position, this.kuz.quaternion)) {
            this.placeCarrierMeshes(this.kuz.position);
        }
    }

    /**
     * Run the replay's effects up to `t`: forward from where they are, setting
     * off the recorded triggers on the way, or, after a jump back or a long
     * skip, started over a little before `t` and caught up in coarse steps.
     */
    private driveReplayEffects(t: number): void {
        const fx = this.replayEffects ??= this.buildReplayEffects();
        // Dragging the seek bar would start them over on every move: hide
        // them until it is let go.
        const show = !this.replayScrubbing;
        for (const field of effectFieldList(fx)) {
            field.enabled = show;
        }
        if (!show) {
            this.replayEffectsAt = undefined;
            return;
        }
        const at = this.replayEffectsAt;
        if (at === undefined || t < at - 1e-6 || t - at > REPLAY_EFFECT_MAX_STEP_S) {
            this.resimulateReplayEffects(fx, t);
        } else {
            this.stepReplayEffects(fx, at, t);
        }
    }

    private buildReplayEffects(): EffectFields {
        const fx = this.buildEffectFields();
        for (const field of effectFieldList(fx)) {
            field.enabled = false;
            this.scene.add(field);
        }
        return fx;
    }

    private resimulateReplayEffects(fx: EffectFields, t: number): void {
        clearEffectFields(fx);
        const first = this.effectLog.firstTime;
        // Effects started more than the look-back ago are left out: most have
        // burnt out by then, and catching up costs a step per 1/15 s.
        let cur = Math.max(t - REPLAY_EFFECT_LOOKBACK_S, (first ?? t) - 1e-3);
        this.replayEffectsAt = t;
        if (cur >= t) {
            return;
        }
        const began = performance.now();
        let steps = 0;
        while (cur < t) {
            const next = Math.min(t, cur + REPLAY_EFFECT_RESIM_STEP_S);
            // Smoke rides on the aircraft: put them where they were then.
            this.recorder.sample(next, this.replayPose);
            this.player.setReplayPose(this.replayPose);
            this.poseWorldAt(next);
            this.stepReplayEffects(fx, cur, next);
            cur = next;
            steps++;
        }
        this.recorder.sample(t, this.replayPose);
        this.player.setReplayPose(this.replayPose);
        this.poseWorldAt(t);
        console.info(`[replay] effects caught up over ${steps} steps in ${Math.round(performance.now() - began)} ms`);
    }

    private stepReplayEffects(fx: EffectFields, from: number, to: number): void {
        this.effectLog.forEachBetween(from, to, e => this.fireReplayEffect(fx, e));
        const dt = to - from;
        if (dt > 0) {
            for (const field of effectFieldList(fx)) {
                field.update(dt);
            }
        }
        this.replayEffectsAt = to;
    }

    /** One recorded trigger into the replay's effects, the way the live flight handled it. */
    private fireReplayEffect(fx: EffectFields, e: EffectEvent): void {
        switch (e.kind) {
            case 'hits': {
                const gunHits = e.hits.filter(h => h.source !== 'scrape');
                const scrapes = e.hits.filter(h => h.source === 'scrape');
                if (gunHits.length > 0) {
                    fx.debris.spawnFromHits(gunHits);
                    fx.smoke.spawnFromHits(gunHits);
                }
                if (scrapes.length > 0) {
                    fx.smoke.spawnGroundScrapes(scrapes);
                    fx.debris.spawnGroundScrapes(
                        scrapes.filter(h => this.surfaceKindAt(h.position[0], h.position[2]) !== 'water'));
                }
                break;
            }
            case 'wreck': {
                // A fresh copy: the break-up may keep and move what it is given.
                const copy = copyEffectEvent(e);
                if (copy.kind === 'wreck') fx.wrecks.spawn(copy.src);
                break;
            }
            case 'crashPlume':
                fx.smoke.ensureCrashPlume(e.targetId);
                break;
        }
    }

    /** Keep an effect trigger for the replay, while the flight is being recorded. */
    private logEffect(e: EffectEvent): void {
        if (this.state !== GameState.PLAYER || this.replaying) return;
        if (this.player.isCrashed && this.postCrashRecorded > Game.REPLAY_POST_CRASH_S) return;
        this.effectLog.push(this.recorder.now, e);
    }

    /** Back to the live world after a replay. */
    private restoreWorldFromReplay(): void {
        const live = this.replayLive;
        if (!live) return;
        this.replayLive = undefined;
        for (const ai of this.replayActorIds.keys()) {
            ai.setReplayState(undefined);
        }
        this.weaponsField?.setReplayRounds(undefined);
        this.barricade?.setReplayState(undefined);
        this.restoreCrewFromReplay();
        if (this.kuz && live.carrier) {
            this.kuz.position.copy(live.carrier.position);
            this.kuz.quaternion.copy(live.carrier.quaternion);
            this.placeCarrierMeshes(this.kuz.position);
        }
        for (const { entity, enabled } of live.effects) {
            entity.enabled = enabled;
        }
        if (this.replayEffects) {
            clearEffectFields(this.replayEffects);
            for (const field of effectFieldList(this.replayEffects)) {
                field.enabled = false;
            }
        }
        this.replayEffectsAt = undefined;
    }

    /** The deck colliders under the drawn ship (the sim keeps its own copy, untouched). */
    private placeCarrierMeshes(p: THREE.Vector3): void {
        for (const m of this.carrierMeshes) {
            m.originX = p.x;
            m.originY = p.y;
            m.originZ = p.z;
        }
    }

    /**
     * Shift+F4: watch the flight so far (up to the last ten minutes) from the
     * replay camera; from the free camera with no flight, the camera's own path.
     */
    private toggleReplay(): void {
        if (this.replaying) {
            this.stopReplay();
            return;
        }
        const free = this.state === GameState.FIXED_CAMERA && !this.mapView;
        if (!(this.state === GameState.PLAYER || free) || this.menuPaused || this.recorder.length < 2) {
            return;
        }
        // Leave the showcase first: it pauses the sim, which the replay would
        // otherwise read as the flight's own pause and restore on exit.
        if (this.view === PlayerViewState.SHOWCASE) {
            this.exitShowcaseView();
        }
        this.replaying = true;
        this.replayWasPaused = !this.player.controlsEnabled;
        this.player.setSimulationPaused(true);
        this.replayLiveView = {
            view: this.view, subject: this.exteriorSubject,
            yaw: this.viewYaw, pitch: this.viewPitch, zoom: this.viewZoom,
            eye: this.fixedCameraUpdater.getPosition(new THREE.Vector3()),
            look: this.fixedCameraUpdater.getDirection(new THREE.Vector3()),
        };
        // A key held or a glide still running must not push the played-back camera.
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        this.replayFollowCamera = true;
        this.replayRecordCamera = false;
        this.followedAt = NaN;
        this.followedFlyBy = -1;
        this.followedOrbit = undefined;
        this.resetOrbit();
        this.replayPlayer.start();
        if (this.view === PlayerViewState.COCKPIT_FRONT) {
            this.setReplayView(PlayerViewState.EXTERIOR_BEHIND);
        }
        // That was not the user picking a view: keep following the recording.
        this.replayFollowCamera = true;
    }

    private replayWasPaused = false;

    private stopReplay(): void {
        if (!this.replaying) {
            return;
        }
        if (this.videoExport) {
            void this.endVideoExport('cancel');
        }
        this.closeVideoExportDialog();
        this.restoreWorldFromReplay();
        this.replaying = false;
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        this.player.setReplayPose(undefined);
        this.player.setSimulationPaused(this.replayWasPaused);
        const live = this.replayLiveView;
        this.replayLiveView = undefined;
        if (live && (live.view !== this.view || live.subject !== this.exteriorSubject)) {
            this.applyRecordedView(live.view, live.subject);
        }
        if (live) {
            this.fixedCameraUpdater.setLook(live.eye, live.look);
            this.viewYaw = live.yaw;
            this.viewPitch = live.pitch;
            this.viewZoom = live.zoom;
        }
        // The aircraft jumps back to where it really is: no glide across that.
        this.endCameraBlend();
        if (this.replayUi) {
            this.replayUi.root.style.display = 'none';
        }
    }

    /** Replay keys: space pauses, arrows seek/speed (move the camera in the free view), Esc leaves. True if used. */
    private handleReplayKey(event: KeyboardEvent): boolean {
        if (this.videoExport) {
            // Nothing may move the replay under an export; Esc cancels it.
            if (event.code === 'Escape') {
                this.videoExport.cancelled = true;
            }
            return true;
        }
        if (this.videoDialog && event.code === 'Escape') {
            this.closeVideoExportDialog();
            return true;
        }
        switch (event.code) {
            case 'Space': this.replayPlayer.paused = !this.replayPlayer.paused; break;
            case 'Comma': this.replayPlayer.seek(-5); break;
            case 'Period': this.replayPlayer.seek(5); break;
            case 'BracketRight': this.replayPlayer.changeSpeed(1); break;
            case 'BracketLeft': this.replayPlayer.changeSpeed(-1); break;
            case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown':
            case 'PageUp': case 'PageDown':
            case 'Numpad4': case 'Numpad6': case 'Numpad8': case 'Numpad2':
                // The arrows move the camera in the free view only; elsewhere
                // they seek (left/right) and change speed (up/down).
                // Not while it follows its recorded path: there they seek too.
                if (this.view === PlayerViewState.FIXED && !this.replayFollowCamera) {
                    this.heldFixedCameraKeys.add(event.code);
                } else if (event.code === 'ArrowLeft') {
                    this.replayPlayer.seek(-5);
                } else if (event.code === 'ArrowRight') {
                    this.replayPlayer.seek(5);
                } else if (event.code === 'ArrowUp') {
                    this.replayPlayer.changeSpeed(1);
                } else if (event.code === 'ArrowDown') {
                    this.replayPlayer.changeSpeed(-1);
                } else if (this.view !== PlayerViewState.FIXED) {
                    return false;
                }
                break;
            case 'Home': this.replayPlayer.start(); break;
            case 'Escape': this.stopReplay(); break;
            default: return false;
        }
        return true;
    }

    private replayUi: {
        root: HTMLDivElement; play: HTMLButtonElement; seek: HTMLInputElement;
        time: HTMLSpanElement; speed: HTMLButtonElement; views: Map<PlayerViewState, HTMLButtonElement>;
        follow: HTMLButtonElement;
        rec: HTMLButtonElement;
    } | undefined;
    private replayScrubbing = false;

    private buildReplayUi(): NonNullable<Game['replayUi']> {
        const root = document.createElement('div');
        root.style.cssText = 'position:fixed;left:0;right:0;bottom:0;display:flex;flex-direction:column;'
            + 'gap:6px;padding:8px 16px 12px;background:linear-gradient(transparent,rgba(0,0,0,0.8));'
            + 'color:#fff;font:13px sans-serif;z-index:50;user-select:none';
        const btnCss = 'background:rgba(255,255,255,0.12);color:#fff;border:1px solid rgba(255,255,255,0.3);'
            + 'border-radius:4px;padding:4px 10px;cursor:pointer;font:inherit';
        const button = (label: string, title: string, onClick: () => void): HTMLButtonElement => {
            const b = document.createElement('button');
            b.textContent = label;
            b.title = title;
            b.style.cssText = btnCss;
            // Keep keyboard focus off the button so Space still pauses.
            b.addEventListener('mousedown', e => e.preventDefault());
            b.addEventListener('click', onClick);
            return b;
        };
        const seek = document.createElement('input');
        seek.type = 'range';
        seek.min = '0';
        seek.max = '1000';
        seek.style.cssText = 'width:100%;cursor:pointer';
        const scrub = () => {
            this.replayPlayer.time = this.recorder.startTime + (Number(seek.value) / 1000) * this.recorder.duration;
        };
        seek.addEventListener('pointerdown', () => { this.replayScrubbing = true; });
        seek.addEventListener('input', scrub);
        seek.addEventListener('pointerup', () => { this.replayScrubbing = false; });
        seek.addEventListener('change', () => { this.replayScrubbing = false; });

        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';
        const play = button('Pause', 'Play / pause (Space)', () => {
            this.replayPlayer.paused = !this.replayPlayer.paused;
        });
        const time = document.createElement('span');
        time.style.cssText = 'font-family:monospace;min-width:90px';
        const speed = button('1x', 'Playback speed (click: faster, Shift-click: slower)', () => {});
        speed.addEventListener('click', e => {
            if (e.shiftKey) this.replayPlayer.changeSpeed(-1); else this.replayPlayer.cycleSpeed();
        });
        const spacer = document.createElement('span');
        spacer.style.flex = '1';
        row.append(
            button('|<', 'Restart (Home)', () => this.replayPlayer.start()),
            button('-5s', 'Back 5 s (Left or ,)', () => this.replayPlayer.seek(-5)),
            play,
            button('+5s', 'Forward 5 s (Right or .)', () => this.replayPlayer.seek(5)),
            time, speed, spacer);
        const follow = button('Recorded camera', 'Watch through the views used in flight (picking a view turns this off)', () => {
            this.replayFollowCamera = !this.replayFollowCamera;
            this.followedAt = NaN;
            this.followedFlyBy = -1;
            this.followedOrbit = undefined;
        });
        const rec = button('Rec camera', 'While on, the views you pick as the replay plays are recorded into it, for later replays and the video', () => {
            this.setReplayRecordCamera(!this.replayRecordCamera);
        });
        row.append(follow, rec);
        const views = new Map<PlayerViewState, HTMLButtonElement>();
        const addView = (label: string, v: PlayerViewState, title: string) => {
            const b = button(label, title, () => this.setReplayView(v));
            views.set(v, b);
            row.append(b);
        };
        addView('Cockpit', PlayerViewState.COCKPIT_FRONT, 'Cockpit (F1)');
        addView('Behind', PlayerViewState.EXTERIOR_BEHIND, 'Chase from behind (F2)');
        addView('Front', PlayerViewState.EXTERIOR_FRONT, 'From the front');
        addView('Left', PlayerViewState.EXTERIOR_LEFT, 'Left side');
        addView('Right', PlayerViewState.EXTERIOR_RIGHT, 'Right side');
        addView('Free', PlayerViewState.FIXED, 'Free camera: arrows move it, Page Up/Down raise and lower, numpad 4/6/8/2 turn');
        addView('Fly-by', PlayerViewState.FLY_BY, 'Fly-by (F3)');
        addView('Chase', PlayerViewState.CHASE, 'Close chase, rolling with the aircraft (F4)');
        addView('Tower', PlayerViewState.TOWER, 'From the nearest tower or the carrier (F7)');
        addView('Carrier', PlayerViewState.CARRIER_OVER_STERN, 'Over-the-stern view (F9)');
        row.append(button('Export video', 'Render this replay to a smooth 30 or 60 fps MP4', () => this.openVideoExportDialog()));
        row.append(button('Exit', 'Leave replay (Shift+F4 / Esc)', () => this.stopReplay()));
        root.append(seek, row);
        document.body.appendChild(root);
        return { root, play, seek, time, speed, views, follow, rec };
    }

    private setReplayView(v: PlayerViewState): void {
        this.replayFollowCamera = false;
        this.resetOrbit();
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        if (v === PlayerViewState.FIXED) {
            // Free camera: starts where the current one is, then flies on its own.
            const cam = this.playerCamera.main;
            const d = cam.getWorldDirection(new THREE.Vector3());
            this.fixedCameraUpdater.setPose(
                cam.position.clone(),
                (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360,
                Math.asin(Math.max(-1, Math.min(1, d.y))) * 180 / Math.PI);
            this.applyRecordedView(v, undefined);
            return;
        }
        if (v === PlayerViewState.COCKPIT_FRONT) {
            this.setCockpitFrontView();
            return;
        }
        if (v === PlayerViewState.FLY_BY) {
            this.flyByCameraUpdater.reset();
            this.flyByDrops++;
        }
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(v);
    }

    private updateReplayHud(): void {
        const ui = this.replayUi ??= this.buildReplayUi();
        const r = this.replayPlayer;
        const rec = this.recorder;
        const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
        ui.root.style.display = 'flex';
        ui.play.textContent = r.paused ? 'Play' : 'Pause';
        ui.time.textContent = `${fmt(r.time - rec.startTime)} / ${fmt(rec.duration)}`;
        ui.speed.textContent = `${r.speed}x`;
        if (!this.replayScrubbing) {
            ui.seek.value = String(Math.round(r.fraction * 1000));
        }
        for (const [v, b] of ui.views) {
            b.style.background = v === this.view ? 'rgba(80,160,255,0.6)' : 'rgba(255,255,255,0.12)';
        }
        ui.follow.style.background = this.replayFollowCamera && !this.replayRecordCamera ? 'rgba(80,160,255,0.6)' : 'rgba(255,255,255,0.12)';
        ui.rec.style.background = this.replayRecordCamera ? 'rgba(220,40,40,0.8)' : 'rgba(255,255,255,0.12)';
        ui.rec.textContent = this.replayRecordCamera ? '\u25CF Rec camera' : 'Rec camera';
    }

    // --- Video export: the replay rendered offline, one exact frame at a time ---

    private kernel: Kernel | undefined;

    /** index.ts hands the kernel over once it exists; a video export drives it frame by frame. */
    setKernel(kernel: Kernel): void {
        this.kernel = kernel;
    }

    private videoExport: {
        writer: Mp4VideoWriter;
        /** Recorder time of frame 0, and the file's frame rate. */
        start: number;
        fps: number;
        frames: number;
        /** Frames written so far; also the frame now on screen. */
        index: number;
        /** When the current frame began waiting for terrain. */
        holdSince: number | undefined;
        cancelled: boolean;
        startedAt: number;
        fileName: string;
        /** Overlay switches as they were before the export hid them. */
        overlays: { perfHud: boolean; exterior: boolean[] };
        ui: { root: HTMLDivElement; text: HTMLDivElement; bar: HTMLDivElement };
    } | undefined;
    private videoDialog: HTMLDivElement | undefined;

    private closeVideoExportDialog(): void {
        this.videoDialog?.remove();
        this.videoDialog = undefined;
    }

    /** The replay bar's Export video button: range, speed and size, then go. */
    private openVideoExportDialog(): void {
        if (this.videoExport || this.videoDialog) {
            return;
        }
        this.replayPlayer.paused = true;
        const rec = this.recorder;
        let start = rec.startTime;
        let end = rec.endTime;
        const fmt = (s: number) => {
            const t = Math.max(0, s - rec.startTime);
            return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
        };

        const root = document.createElement('div');
        root.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:51;'
            + 'background:rgba(20,24,32,0.95);color:#fff;font:13px sans-serif;border:1px solid rgba(255,255,255,0.25);'
            + 'border-radius:8px;padding:14px 18px;display:flex;flex-direction:column;gap:10px;'
            + 'min-width:min(360px,calc(100vw - 32px));max-width:calc(100vw - 32px);box-sizing:border-box;user-select:none';
        const btnCss = 'background:rgba(255,255,255,0.12);color:#fff;border:1px solid rgba(255,255,255,0.3);'
            + 'border-radius:4px;padding:4px 10px;cursor:pointer;font:inherit';
        const button = (label: string, onClick: () => void, primary = false): HTMLButtonElement => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText = btnCss + (primary ? ';background:rgba(80,160,255,0.75);border-color:rgba(120,190,255,0.9)' : '');
            b.addEventListener('mousedown', e => e.preventDefault());
            b.addEventListener('click', onClick);
            return b;
        };
        const line = (label: string, ...content: HTMLElement[]): HTMLDivElement => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';
            const l = document.createElement('span');
            l.textContent = label;
            l.style.cssText = 'width:52px;opacity:0.75';
            row.append(l, ...content);
            return row;
        };
        const select = (options: [string, string][], value: string): HTMLSelectElement => {
            const s = document.createElement('select');
            s.style.cssText = btnCss + ';background:#2a3140';
            for (const [v, label] of options) {
                const o = document.createElement('option');
                o.value = v;
                o.textContent = label;
                s.append(o);
            }
            s.value = value;
            // Keys go to the game otherwise (Space would pause the replay).
            s.addEventListener('keydown', e => e.stopPropagation());
            return s;
        };
        const timeLabel = (): HTMLSpanElement => {
            const t = document.createElement('span');
            t.style.cssText = 'font-family:monospace;min-width:64px';
            return t;
        };

        const title = document.createElement('div');
        title.textContent = 'Export video (MP4)';
        title.style.cssText = 'font-weight:bold;font-size:14px';
        const startText = timeLabel();
        const endText = timeLabel();
        // Always real time; only the file's frame rate is a choice.
        const fpsSelect = select(VIDEO_EXPORT_FPS_CHOICES.map(f => [String(f), `${f} fps`]), '60');
        const size = select([
            ['1920x1080', 'HD (1920 x 1080)'],
            ['3840x2160', 'UHD (3840 x 2160)'],
            ['4096x2160', '4K (4096 x 2160)'],
        ], '1920x1080');
        const info = document.createElement('div');
        info.style.cssText = 'opacity:0.75;font-size:12px;line-height:1.4;max-width:420px';
        const supported = videoExportSupported();
        const go = button('Export', () => {
            if (!(end > start) || !supported) return;
            const [w, h] = size.value.split('x').map(Number);
            void this.startVideoExport(start, end, Number(fpsSelect.value), w, h, overlays.checked, info);
        }, true);
        const refresh = () => {
            startText.textContent = fmt(start);
            endText.textContent = fmt(end);
            const seconds = Math.max(0, end - start);
            info.textContent = !supported
                ? 'This browser cannot encode video (no WebCodecs). Chrome or Edge can.'
                : end > start
                    ? `${seconds.toFixed(1)} s of video, ${videoExportFrames(end - start, Number(fpsSelect.value))} frames. `
                        + 'Scrub the bar below to pick start and end. Keep this tab visible while it renders.'
                    : 'The end must come after the start.';
            go.disabled = !(end > start) || !supported;
            go.style.opacity = go.disabled ? '0.4' : '1';
        };
        fpsSelect.addEventListener('change', refresh);
        const overlays = document.createElement('input');
        overlays.type = 'checkbox';
        overlays.checked = false;
        const overlaysLabel = document.createElement('label');
        overlaysLabel.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer';
        overlaysLabel.append(overlays, 'Show flight data and the F9 stats');

        const startRow = line('Start', startText,
            button('Set to playhead', () => { start = this.replayPlayer.time; refresh(); }),
            button('Beginning', () => { start = rec.startTime; refresh(); }));
        const endRow = line('End', endText,
            button('Set to playhead', () => { end = this.replayPlayer.time; refresh(); }),
            button('End', () => { end = rec.endTime; refresh(); }));
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px';
        actions.append(button('Cancel', () => this.closeVideoExportDialog()), go);
        root.append(title, startRow, endRow, line('FPS', fpsSelect), line('Size', size), line('Overlays', overlaysLabel), info, actions);
        document.body.appendChild(root);
        this.videoDialog = root;
        refresh();
    }

    private async startVideoExport(
        start: number, end: number, fps: number, width: number, height: number, showOverlays: boolean, info: HTMLElement,
    ): Promise<void> {
        const kernel = this.kernel;
        if (!kernel || this.videoExport || !this.replaying) {
            return;
        }
        if (this.replayRecordCamera) {
            // The video plays back the camera just recorded.
            this.setReplayRecordCamera(false);
        }
        let writer: Mp4VideoWriter;
        try {
            writer = await Mp4VideoWriter.create(width, height, fps);
        } catch (e) {
            info.textContent = e instanceof Error ? e.message : String(e);
            return;
        }
        if (this.videoExport || !this.replaying) {
            writer.cancel();
            return;
        }
        this.closeVideoExportDialog();
        if (this.replayUi) {
            this.replayUi.root.style.display = 'none';
        }
        const ui = this.buildVideoExportProgress();
        const stamp = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        this.videoExport = {
            writer, start, fps,
            frames: videoExportFrames(end - start, fps),
            index: 0,
            holdSince: undefined,
            cancelled: false,
            startedAt: performance.now(),
            fileName: `flight-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
                + `-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
                + `${fps !== 60 ? `-${fps}fps` : ''}.mp4`,
            ui,
            overlays: { perfHud: this.perfHud?.enabled ?? false, exterior: this.exteriorEntities.map(e => e.enabled) },
        };
        if (!showOverlays) {
            // A clean picture: no frame-rate readout, no SPD / ALT line.
            if (this.perfHud) this.perfHud.enabled = false;
            this.exportHidesOverlays = true;
            for (const e of this.exteriorEntities) e.enabled = false;
        }
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        this.replayPlayer.paused = false;
        this.renderer.setExportSize([width, height]);
        this.hdResolutionWidth = -1; // re-size the HD targets even if the window matches
        this.updateHdResolution();
        // Each video frame steps the flight by exactly one frame time.
        kernel.setCaptureMode(1 / fps, () => this.captureVideoFrame());
    }

    private buildVideoExportProgress(): NonNullable<Game['videoExport']>['ui'] {
        const root = document.createElement('div');
        root.style.cssText = 'position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:52;'
            + 'background:rgba(20,24,32,0.92);color:#fff;font:13px sans-serif;border:1px solid rgba(255,255,255,0.25);'
            + 'border-radius:8px;padding:12px 16px;display:flex;flex-direction:column;gap:8px;'
            + 'width:min(420px,calc(100vw - 32px));box-sizing:border-box;user-select:none';
        const text = document.createElement('div');
        text.textContent = 'Exporting video...';
        const track = document.createElement('div');
        track.style.cssText = 'height:6px;background:rgba(255,255,255,0.15);border-radius:3px;overflow:hidden';
        const bar = document.createElement('div');
        bar.style.cssText = 'height:100%;width:0;background:rgb(80,160,255)';
        track.append(bar);
        const cancel = document.createElement('button');
        cancel.textContent = 'Cancel (Esc)';
        cancel.style.cssText = 'align-self:flex-end;background:rgba(255,255,255,0.12);color:#fff;'
            + 'border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:4px 10px;cursor:pointer;font:inherit';
        cancel.addEventListener('mousedown', e => e.preventDefault());
        cancel.addEventListener('click', () => {
            if (this.videoExport) this.videoExport.cancelled = true;
            else root.remove();
        });
        root.append(text, track, cancel);
        document.body.appendChild(root);
        return { root, text, bar };
    }

    /**
     * The kernel's capture hook, run right after each render: hold the frame
     * while the terrain it needs is still streaming in (false: render the
     * same moment again), otherwise write it and move on.
     */
    private async captureVideoFrame(): Promise<boolean> {
        const ex = this.videoExport;
        if (!ex) {
            return true;
        }
        if (ex.cancelled || !this.replaying) {
            void this.endVideoExport('cancel');
            return true;
        }
        if (this.menuPaused || this.streamHeld) {
            return false;
        }
        const now = performance.now();
        if (this.planetTerrain.streamingBacklog > 0) {
            ex.holdSince ??= now;
            const limit = ex.index === 0 ? VIDEO_FIRST_FRAME_STREAM_WAIT_MS : VIDEO_FRAME_STREAM_WAIT_MS;
            if (now - ex.holdSince < limit) {
                this.showVideoExportProgress(ex, true);
                return false;
            }
        }
        ex.holdSince = undefined;
        try {
            // Grabs the canvas before its first await: still this render's task.
            await ex.writer.addFrame(this.renderer.canvas);
        } catch (e) {
            void this.endVideoExport(e instanceof Error ? e : new Error(String(e)));
            return true;
        }
        if (this.videoExport !== ex) {
            return true;
        }
        ex.index++;
        this.showVideoExportProgress(ex, false);
        if (ex.index >= ex.frames) {
            void this.endVideoExport('done');
        }
        return true;
    }

    private showVideoExportProgress(ex: NonNullable<Game['videoExport']>, streaming: boolean): void {
        const fraction = ex.index / ex.frames;
        const elapsed = (performance.now() - ex.startedAt) / 1000;
        const left = ex.index > 10 ? elapsed / ex.index * (ex.frames - ex.index) : NaN;
        const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
        ex.ui.text.textContent = `Exporting video: frame ${ex.index} / ${ex.frames} (${Math.floor(fraction * 100)}%)`
            + (Number.isFinite(left) ? `, about ${mmss(left)} left` : '')
            + (streaming ? ' - loading terrain...' : '');
        ex.ui.bar.style.width = `${(fraction * 100).toFixed(1)}%`;
    }

    private async endVideoExport(outcome: 'done' | 'cancel' | Error): Promise<void> {
        const ex = this.videoExport;
        if (!ex) {
            return;
        }
        this.videoExport = undefined;
        this.kernel?.clearCaptureMode();
        if (this.perfHud) this.perfHud.enabled = ex.overlays.perfHud;
        this.exportHidesOverlays = false;
        this.exteriorEntities.forEach((e, i) => { e.enabled = ex.overlays.exterior[i] ?? e.enabled; });
        this.renderer.setExportSize(undefined);
        this.hdResolutionWidth = -1;
        this.updateHdResolution();
        this.replayPlayer.paused = true;
        const close = (ms: number) => setTimeout(() => ex.ui.root.remove(), ms);
        if (outcome === 'cancel') {
            ex.writer.cancel();
            ex.ui.root.remove();
            return;
        }
        if (outcome instanceof Error) {
            ex.writer.cancel();
            ex.ui.text.textContent = `Video export failed: ${outcome.message}`;
            close(8000);
            return;
        }
        ex.ui.text.textContent = 'Finishing video...';
        try {
            const blob = await ex.writer.finish();
            downloadBlob(blob, ex.fileName);
            ex.ui.text.textContent = `Saved ${ex.fileName} (${(blob.size / 1e6).toFixed(1)} MB, `
                + `${ex.frames} frames at ${ex.fps} fps).`;
            ex.ui.bar.style.width = '100%';
        } catch (e) {
            ex.ui.text.textContent = `Video export failed: ${e instanceof Error ? e.message : String(e)}`;
        }
        close(6000);
    }

    private readonly carrierAheadProbe = new THREE.Vector3();
    /** The hull materials' waterline clips, moved with the sea under the ship. */
    private carrierClipData: { clipBelowYAbs?: number }[] = [];
    /** Afloat rather than moored on land: the ship rides the sea surface as it steams. */
    private carrierAtSea = false;

    /**
     * Keep the hull on the sea it is over. Scene Y is measured from the play
     * origin's tangent plane, and the sea curves away from that plane, so a
     * ship steaming toward the origin's latitude would otherwise sink under
     * a surface rising 15 m in four kilometres.
     */
    private seatCarrierOnSea(): void {
        const kuz = this.kuz;
        if (!kuz || !this.carrierAtSea) return;
        const { x, z } = kuz.position;
        // The DEM near a coast reads as land; the sea itself is the sphere.
        const seaY = Math.min(this.planetTerrain.heightAtWorld(x, z), seaLevelSceneY(x, z) + 2);
        kuz.position.y = ARRESTOR_CARRIER_ORIGIN.y + seaY + KUZ_HULL_RAISE_M;
        for (const d of this.carrierClipData) {
            d.clipBelowYAbs = seaY + 0.05;
        }
    }

    /** True when ground lies within a few hundred metres ahead of the bow. */
    private landAheadOfCarrier(): boolean {
        const kuz = this.kuz;
        if (!kuz) return false;
        for (const dx of [KUZ_HULL.minX - 30, KUZ_DECK_MID_X, KUZ_HULL.maxX + 30]) {
            for (const dz of [KUZ_HULL.minZ - 150, KUZ_HULL.minZ - 600]) {
                this.carrierAheadProbe.set(dx, 0, dz).applyQuaternion(kuz.quaternion).add(kuz.position);
                if (this.planetTerrain.isLandAtWorld(this.carrierAheadProbe.x, this.carrierAheadProbe.z)) {
                    return true;
                }
            }
        }
        return false;
    }

    /** Steam the Kuznetsov at {@link CARRIER_SPEED_MPS} along its bow (−Z at identity). */
    private advanceCarrier(delta: number): void {
        if (!this.kuz) return;
        // The ship holds still while the flight does (the spawn's streaming
        // hold, the menu, a pause): steaming on under a frozen
        // jet left the barricade arrival hundreds of metres further astern
        // than spawned, and off its glide path, by the time it was let go.
        if (!this.player.controlsEnabled) return;
        // On the sim's clock: below 10 fps a frame is worth less sim time
        // than wall time, and the ship ran ahead of the jets on it.
        delta = simStepFor(delta);
        if (this.carrierSpeedMps > 0 && this.landAheadOfCarrier()) {
            // Land across the bow: drop anchor rather than steam into it.
            this.carrierSpeedMps = 0;
        }
        // Along the sea: level, whatever trim the rotation carries.
        this.carrierBowDir.set(0, 0, -1).applyQuaternion(this.kuz.quaternion).setY(0).normalize();
        this.carrierVelocity.copy(this.carrierBowDir).multiplyScalar(this.carrierSpeedMps);
        this.kuz.position.addScaledVector(this.carrierVelocity, delta);
        this.seatCarrierOnSea();
    }

    /**
     * The barricade's frame: the carrier's pose turned onto the angled deck
     * and moved to where the net is rigged (see barricadeSpec.ts).
     */
    private barricadePose(): { position: THREE.Vector3; quaternion: THREE.Quaternion; velocity: THREE.Vector3 } {
        const ship = this.carrierPose();
        barricadeFrameWorld(ship.position, ship.quaternion, this.barricadePosition, this.barricadeQuaternion);
        return { position: this.barricadePosition, quaternion: this.barricadeQuaternion, velocity: this.carrierVelocity };
    }
    private readonly barricadePosition = new THREE.Vector3();
    private readonly barricadeQuaternion = new THREE.Quaternion();

    /** Carrier pose for arrestor visuals / latched hook (always live). */
    private carrierPose(): ArrestorCarrierPose {
        if (this.kuz) {
            return {
                position: this.kuz.position,
                quaternion: this.kuz.quaternion,
                velocity: this.carrierVelocity,
            };
        }
        return { position: KUZ_POSITION, quaternion: KUZ_REST_QUAT, velocity: this.carrierVelocity };
    }

    /**
     * When the Kuznetsov moves, keep trap cables, deck collision, and the
     * combat-sim worker in sync with its world pose.
     */
    private syncCarrierSystems(): void {
        if (!this.kuz) return;
        const p = this.kuz.position;
        const q = this.kuz.quaternion;
        // The hangar's lamps ride with the ship (shaders/lamps.ts).
        setLampCarrier(p, q);
        this.syncCarrierLifts();
        this.syncCarrierBlocks();
        this.syncHangarOutline();
        if (
            Math.abs(p.x - this.syncedCarrierPos.x) < 1e-4 &&
            Math.abs(p.y - this.syncedCarrierPos.y) < 1e-4 &&
            Math.abs(p.z - this.syncedCarrierPos.z) < 1e-4 &&
            Math.abs(q.x - this.syncedCarrierQuat.x) < 1e-6 &&
            Math.abs(q.y - this.syncedCarrierQuat.y) < 1e-6 &&
            Math.abs(q.z - this.syncedCarrierQuat.z) < 1e-6 &&
            Math.abs(q.w - this.syncedCarrierQuat.w) < 1e-6
        ) {
            return;
        }
        this.syncedCarrierPos.copy(p);
        this.syncedCarrierQuat.copy(q);

        for (const m of this.carrierMeshes) {
            m.originX = p.x;
            m.originY = p.y;
            m.originZ = p.z;
        }

        // The land wires go along every time: the sim replaces the whole list.
        const field = defaultArrestorCableField(p.x, p.y, p.z, q);
        this.combatSim.setArrestorCables(
            [field, ...landArrestorFields(this.landWires)].map(serializeArrestorCables));
        this.syncBarricade(true);
        this.combatSim.setCarrierMeshOrigins(
            this.carrierMeshes.map(c => ({
                originX: c.originX, originY: c.originY, originZ: c.originZ,
            })),
        );
        this.combatSim.setCarrierVelocity(
            this.carrierVelocity.x, this.carrierVelocity.y, this.carrierVelocity.z,
        );
    }

    /** The lifts' colliders, here and in the sim, where the lifts are now. */
    private syncCarrierLifts(): void {
        const lifts = this.carrierMeshes[0]?.lifts;
        const rises = this.carrierMachinery?.liftRises();
        if (!lifts || !rises || lifts.every((l, i) => l.rise === rises[i])) return;
        lifts.forEach((l, i) => { l.rise = rises[i]; });
        this.combatSim.setCarrierLiftRises([rises]);
    }

    /** The hangar's doors and parked aircraft, solid to aircraft in the sim, whenever one of them has moved. */
    private syncCarrierBlocks(): void {
        if (!this.kuz) return;
        const obstacles: WalkObstacle[] = [];
        this.parkedAircraft?.footprints(obstacles);
        this.carrierMachinery?.doorObstacles(obstacles);
        const blocks = obstacles.map(o => this.carrierBlock(o));
        const key = blocks.flatMap(b => [b.x, b.y, b.z, b.heading, b.halfWidth, b.halfLength, b.height].map(v => v.toFixed(3))).join();
        if (key === this.carrierBlocksSent) return;
        this.carrierBlocksSent = key;
        this.combatSim.setCarrierBlocks(blocks);
    }
    private carrierBlocksSent = '';

    /** A carrier-local obstacle as the sim takes it: turned with the ship, from her origin. */
    private carrierBlock(o: WalkObstacle): CarrierBlock {
        const q = this.kuz?.quaternion ?? KUZ_REST_QUAT;
        const at = new THREE.Vector3(o.x, o.level ?? 0, o.z).applyQuaternion(q);
        const aft = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
        return {
            x: at.x, y: at.y, z: at.z, heading: o.heading + Math.atan2(aft.x, aft.z),
            halfWidth: o.halfWidth, halfLength: o.halfLength, height: o.height ?? 0,
        };
    }

    /**
     * While the player's aircraft is below deck, its outline from above as
     * drawn (few types have a baked collision mesh), taken again when its
     * wings have folded or start to unfold.
     */
    private syncHangarOutline(): void {
        // A wreck stays where it is: see wreckedBelowDeck.
        if (this.player.isCrashed) return;
        const p = this.player.getDisplayPosition();
        if (!this.carrierMeshes.some(c => carrierBelowDeck(p.x, p.y, p.z, c, true))) {
            this.hangarOutline = undefined;
            this.hangarOutlineKey = '';
            return;
        }
        const key = `${this.currentDef.id}:${this.player.wingsFolded}`;
        if (key === this.hangarOutlineKey) return;
        const drawn = this.player.bakeDrawnAirframe();
        if (!drawn) return;
        this.hangarOutlineKey = key;
        this.hangarOutline = outlineFromAbove(drawn);
        this.combatSim.setAircraftOutline(PLAYER_SIM_ID, this.hangarOutline);
    }
    /** Whether the player's aircraft was wrecked below deck. */
    private wreckedBelowDeck(): boolean {
        return this.player.isCrashed && this.hangarOutline !== undefined;
    }

    /** The ground its wreckage lies on: down there the lift or the hangar floor, not the deck above. */
    private wreckGroundHeightAt(x: number, z: number): number {
        const c = this.carrierMeshes[0];
        if (!c || !this.wreckedBelowDeck() || !Number.isFinite(sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes))) {
            return this.drawnGroundHeightAt(x, z);
        }
        const lift = sampleCarrierLiftY(x, z, c);
        return Number.isFinite(lift) ? lift : c.originY + KUZ_HANGAR_FLOOR_Y;
    }
    private hangarOutline: AircraftOutline | undefined;
    private hangarOutlineKey = '';

    /** Whether the player's aircraft stands where a hangar door would roll to. */
    private playerInDoorway(door: WalkObstacle): boolean {
        if (!this.hangarOutline || !this.kuz) return false;
        const at = this.player.getDisplayPosition().clone().sub(this.kuz.position);
        return blockContact(at, this.player.getDisplayQuaternion(), this.hangarOutline,
            this.carrierBlock(door), DOOR_CLEARANCE_M) !== undefined;
    }

    /** The player's barricade engagement as the sim last reported it. */
    private playerBarricadeEngagement(): number {
        const fm = this.player.getFlightModel();
        const engagement = fm instanceof SimProxyFlightModel ? fm.getBarricadeEngagement() : BarricadeEngagement.NONE;
        if (this.barricadeStaleAfterSpawn) {
            // Not believed until the sim has reported this aircraft free once.
            if (engagement === BarricadeEngagement.NONE) this.barricadeStaleAfterSpawn = false;
            return BarricadeEngagement.NONE;
        }
        return engagement;
    }

    /**
     * Tell the sim the rig state when it changes or the ship has moved, and
     * book a catch the sim reported against the webbing.
     */
    private syncBarricade(shipMoved: boolean): void {
        const rig = this.barricade;
        if (!rig || !this.kuz) return;
        if (this.playerBarricadeEngagement() !== BarricadeEngagement.NONE) {
            rig.markExpended();
        }
        const armed = rig.armed;
        const webbing = rig.webbingUp;
        if (!shipMoved && armed === this.barricadeSentArmed && rig.generation === this.barricadeSentGeneration
            && webbing === this.barricadeSentWebbing) {
            return;
        }
        this.barricadeSentArmed = armed;
        this.barricadeSentGeneration = rig.generation;
        this.barricadeSentWebbing = webbing;
        const { position: p, quaternion: q } = this.barricadePose();
        this.combatSim.setBarricades([{
            originX: p.x, originY: p.y, originZ: p.z,
            quaternion: [q.x, q.y, q.z, q.w],
            armed,
            generation: rig.generation,
            webbing,
        }]);
    }

    /**
     * Give the sim the player's airframe as drawn, for the barricade webbing
     * to meet it with: whenever the jet is within reach of the ship, rigged
     * or not (so it is there before any net goes up), and again for a new
     * rig generation, another aircraft or the gear going up or down. Until it
     * is in (a second or two in the airframe worker) the webbing meets the
     * player with its type's hull (pushAircraftMeshes), so there is no catch
     * the webbing does not take.
     */
    private syncBarricadeAirframe(): void {
        const rig = this.barricade;
        if (!rig || !this.kuz) return;
        if (!this.player.isAlive() || this.player.position.distanceTo(this.kuz.position) > BARRICADE_AIRFRAME_BAKE_M) return;
        const fm = this.player.getFlightModel();
        const gear = fm instanceof SimProxyFlightModel ? fm.getSimGearDeployed() !== false : true;
        const key = `${this.currentDef.id}:${rig.generation}:${gear ? 'gear' : 'clean'}`;
        if (key === this.barricadeAirframeKey) return;
        const drawn = this.player.bakeDrawnAirframe();
        if (!drawn) return;
        this.barricadeAirframeKey = key;
        const triangles = Float32Array.from(drawn.triangles);
        this.barricadeAirframeBaker().postMessage({ key, kind: 'drawn', gear, triangles }, [triangles.buffer]);
        console.info(`[barricade] baking the webbing's airframe: ${triangles.length / 9} drawn triangles`);
    }

    /**
     * The webbing's hull for an aircraft type (its collision mesh), for every
     * aircraft of it: the AI's, and the player's until its drawn airframe is
     * in. Built once per type in the airframe worker.
     */
    private pushBarricadeHull(simId: string, def: FlyableAircraftDef): void {
        const hull = this.barricadeHulls.get(def.id);
        if (hull) {
            this.combatSim.setBarricadeAirframe(simId, hull, true);
            return;
        }
        const waiting = this.barricadeHullWaiting.get(def.id);
        if (waiting) {
            waiting.add(simId);
            return;
        }
        if (!def.collisionMesh || def.collisionMesh.triangles.length < 9) return;
        this.barricadeHullWaiting.set(def.id, new Set([simId]));
        const triangles = Float32Array.from(def.collisionMesh.triangles);
        this.barricadeAirframeBaker().postMessage({ key: def.id, kind: 'hull', triangles }, [triangles.buffer]);
    }
    private readonly barricadeHulls = new Map<string, AirframeCollider>();
    private readonly barricadeHullWaiting = new Map<string, Set<string>>();

    /** The worker that turns airframes into the webbing's colliders (webAirframeWorker.ts). */
    private barricadeAirframeBaker(): Worker {
        if (this.barricadeAirframeWorker) return this.barricadeAirframeWorker;
        const worker = new Worker(new URL('../physics/barricade/webAirframeWorker.ts', import.meta.url), { name: carrierWorkerName() });
        worker.onmessage = (e: MessageEvent<{ key: string; kind: 'drawn' | 'hull'; airframe: AirframeCollider }>) => {
            const { key, kind, airframe } = e.data;
            if (kind === 'hull') {
                this.barricadeHulls.set(key, airframe);
                for (const simId of this.barricadeHullWaiting.get(key) ?? []) this.combatSim.setBarricadeAirframe(simId, airframe, true);
                this.barricadeHullWaiting.delete(key);
                return;
            }
            if (key !== this.barricadeAirframeKey) return;
            console.info(`[barricade] airframe for the webbing: ${airframe.triangles} triangles, coverage p99 ${airframe.coverageP99.toFixed(3)} m`);
            this.combatSim.setBarricadeAirframe(PLAYER_SIM_ID, airframe, false, true);
        };
        worker.onerror = e => console.error('[barricade] airframe worker', e.message);
        return this.barricadeAirframeWorker = worker;
    }
    private barricadeAirframeWorker: Worker | undefined;

    /**
     * The carrier's deck under the barricade, from its mesh (as the gear meets
     * it), for the drawn webbing and stanchions to stand on; sampled ahead a
     * little each frame (WebDeck).
     */
    private barricadeDeckMap(): WebDeck | undefined {
        const kuz = this.kuz;
        if (!kuz || this.carrierMeshes.length === 0) return undefined;
        // A new carrier (another area) has a deck of its own.
        if (this.barricadeDeckFor !== kuz) {
            this.barricadeDeck = undefined;
            this.barricadeDeckFor = kuz;
        }
        const deck = this.barricadeDeck ??= new WebDeck(
            (x, z) => sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes),
            () => {
                const pose = this.barricadePose();
                return { origin: pose.position, quaternion: pose.quaternion };
            });
        const t0 = performance.now();
        while (performance.now() - t0 < 0.5 && !deck.fill(4)) { /* more */ }
        return deck;
    }
    private barricadeDeck: WebDeck | undefined;
    private barricadeDeckFor: unknown;

    /**
     * Pump one frame into the combat sim worker after entities have latched their
     * inputs. When the player's model is not sim-owned, inject its live state so
     * in-worker AI pilots can still target it.
     */
    private pumpCombatSim(delta: number): void {
        this.updateHeightFieldMirror(delta);
        if (!(this.configService.flightModels.getActive() instanceof SimProxyFlightModel)) {
            this.combatSim.setExternalState(
                PLAYER_SIM_ID, Faction.PLAYER,
                this.player.position, this.player.velocityVector, this.player.isAlive());
        }
        this.combatSim.tick(delta);
    }

    /**
     * Start mirroring the DEM into the sim worker. The worker decides crashes,
     * so it reads the same tiles the renderer draws rather than a lattice
     * sampled once at boot.
     */
    private startHeightFieldMirror(): void {
        const heights = this.planetTerrain.heights;
        this.combatSim.setHeightField(this.heightFieldConfig());
        this.heightSender = new HeightFieldSender(
            heights, update => this.combatSim.postHeightTiles(update),
        );
        this.heightSender.sendCoarse();
        this.planetTerrain.setPowerCollisionSink(update => this.combatSim.postPowerLines(update));
        this.heightMirrorTimer = SIM_TERRAIN_MIRROR_INTERVAL_S;
        this.updateHeightFieldMirror(0);
    }

    /** The sim worker's DEM sampler config, in the current frame. */
    private heightFieldConfig(): SerializedHeightField {
        const heights = this.planetTerrain.heights;
        return {
            basis: cloneEnuBasis(this.planetTerrain.basis),
            seaLevel: heights.seaLevel,
            queryZoom: heights.queryZoom,
            coarseZoom: heights.coarseZoom,
            pads: [...heights.flattenPads],
        };
    }

    /** Keep the worker's fine tier over the player (lead included) and the AI. */
    private updateHeightFieldMirror(delta: number): void {
        if (!this.heightSender) return;
        this.heightMirrorTimer += delta;
        if (this.heightMirrorTimer < SIM_TERRAIN_MIRROR_INTERVAL_S) return;
        this.heightMirrorTimer = 0;

        const focus = this.heightMirrorFocus;
        focus.length = 0;
        const p = this.player.position;
        const v = this.player.velocityVector;
        focus.push({ x: p.x, z: p.z });
        focus.push({
            x: p.x + v.x * SIM_TERRAIN_MIRROR_LEAD_S,
            z: p.z + v.z * SIM_TERRAIN_MIRROR_LEAD_S,
        });
        for (const ai of this.aiOpponents) {
            if (ai.isAlive()) {
                focus.push({ x: ai.position.x, z: ai.position.z });
            }
        }
        if (this.wingman?.isAlive()) {
            focus.push({ x: this.wingman.position.x, z: this.wingman.position.z });
        }
        for (const ai of this.missionAircraft) {
            if (ai.enabled && ai.isAlive()) {
                focus.push({ x: ai.position.x, z: ai.position.z });
            }
        }
        this.heightSender.update(focus, SIM_TERRAIN_MIRROR_RADIUS_M);
    }

    render() {
        this.player.updateDisplayTransform();

        if (this.state === GameState.PLAYER || this.state === GameState.SPAWN_MENU
            || this.state === GameState.FIXED_CAMERA) {
            // On foot the orbit is the camera's own to place, clear of walls and deckheads.
            this.onFootCameraUpdater?.setOrbit(this.viewYaw, this.viewPitch, this.viewZoom);
            this.cameraUpdater.update(0);
            // Fly-by and tower stand still on the ground or in the air; an orbit
            // round the aircraft would carry them along with it.
            if (!this.cockpitPadlock
                && this.view !== PlayerViewState.FLY_BY && this.view !== PlayerViewState.TOWER
                && this.view !== PlayerViewState.ON_FOOT
                && (this.viewYaw !== 0 || this.viewPitch !== 0 || this.viewZoom !== 1)) {
                this.orbitCameraAroundAircraft();
            }
            this.placeDriveCamera();
            this.applyCameraBlend();
            this.playerCamera.update();
            this.updateSeason();
            this.applyAltitudeCameraFar();
            if (this.loadoutPreview?.active) {
                this.loadoutPreview.placeLabels(this.playerCamera.main);
            }
            if (this.mapDrawn) {
                // Straight down from high up, the sky and the weather are
                // between the camera and the map, and stay off. The shell
                // stays on, but only for the globe map where nothing was baked.
                this.updateAtmosphereShell();
                ATMOSPHERE_SHELL_UNIFORMS.uMapMode.value = 1;
                this.setShellMapWater();
                // Never the globe over baked terrain: the map keeps the bake.
                ATMOSPHERE_SHELL_UNIFORMS.uGlobe.value = 0;
                SPACE_FOG.scale = 0;
                this.updateHdResolution();
                // Nor the flat sky billboard: the map is on black. The flight
                // sets it again every frame (applySpaceSkyState).
                if (this.skyEntity) {
                    this.skyEntity.enabled = false;
                }
                this.applySpaceClearColor(this.exteriorRenderLayersHd);
                this.syncCarrierSight();
                this.renderer.render(this.scene, this.exteriorRenderLayersHd);
                this.mapView!.updateOverlay();
                this.missionOverlay?.update();
                return;
            }
            // Aim the target-window camera before the MFD's 3D layer is drawn (and
            // before its orientation is copied to the background cameras), so a
            // moving target stays centred instead of lagging a frame and stuttering.
            if (this.player.weaponsTarget) {
                updateTargetCamera(this.player, this.playerCamera.main, this.targetCamera.main);
            }
            this.targetCamera.update();
            this.applySpaceSkyState();
            this.updateAtmosphereShell();
            this.updateOvercast();
            this.updateSnowfall();
            this.updateSunVisibility();
        }
        this.updateHdResolution();
        this.updateShowcasePicking(this.hdResolutionWidth || H_RES);
        this.updateCoverTooltip();

        let layers: RenderLayer[];
        if (this.view === PlayerViewState.SHOWCASE) {
            layers = this.showcaseRenderLayersHd;
        } else {
            layers = this.cockpitRenderLayersHd;
            if (this.view !== PlayerViewState.COCKPIT_FRONT) {
                layers = this.exteriorRenderLayersHd;
            } else if (this.player.weaponsTarget) {
                layers = this.cockpitTargetRenderLayersHd;
            }
        }

        if (this.player.weaponsTarget && this.view !== PlayerViewState.SHOWCASE) {
            const weaponsTargetId = WEAPONSTARGET_RENDER_TARGET_HD;
            const nightVisionPalette = this.player.nightVision ? this.configService.techProfiles.getActive().nightVisionPalette : undefined;
            // The target MFD is a full scene pass; rebuild it every fourth frame.
            const refreshTargetMfd = this.targetMfdFrame++ % 4 === 1;
            for (let i = 0; i < layers.length; i++) {
                const layer = layers[i];
                if (layer.target === weaponsTargetId) {
                    layer.palette = nightVisionPalette;
                    layer.skipRefresh = !refreshTargetMfd;
                } else {
                    layer.skipRefresh = false;
                }
            }
        } else if (this.view === PlayerViewState.SHOWCASE) {
            for (let i = 0; i < layers.length; i++) {
                layers[i].palette = ShowcasePalette;
                layers[i].skipRefresh = false;
            }
        } else {
            for (let i = 0; i < layers.length; i++) {
                layers[i].palette = undefined;
                layers[i].skipRefresh = false;
            }
        }
        this.applySpaceClearColor(layers);
        this.syncCarrierSight();
        this.renderer.render(this.scene, layers);
    }

    /** The player's main 3D pass, in every view that flies or walks. */
    private playerMainLayer: RenderLayer | undefined;
    private readonly _sightMatrix = new THREE.Matrix4();
    private readonly _sightShip = new THREE.Matrix4();
    private readonly _sightEye = new THREE.Vector3();
    private readonly _sightPilot = new THREE.Vector3();
    private readonly _sightSphere = new THREE.Sphere(new THREE.Vector3(), CREW_SPHERE_M);
    private readonly _sightFrustum = new THREE.Frustum();

    /**
     * Below deck, leave out of the frame what no opening shows: the land, sea
     * and sky, and from the rooms the hangar (carrierSight.ts).
     */
    private syncCarrierSight(): void {
        const sight = this.carrierView;
        sight.outside = sight.hangar = true;
        this.carrierFrustum = undefined;
        const walk = this.carrierWalk;
        const cam = this.playerCamera.main;
        const pose = this.kuz && walk ? this.carrierPose() : undefined;
        if (walk && pose && cam.position.distanceTo(pose.position as THREE.Vector3) < CREW_SHOWN_WITHIN_M) {
            const eye = this.carrierWalkFrame.toLocal(cam.position, this._sightEye);
            cam.updateMatrixWorld();
            this._sightShip.compose(pose.position as THREE.Vector3, this._sightQuat.copy(pose.quaternion ?? NO_TURN), UNIT_SCALE);
            this._sightMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(this._sightShip);
            this.carrierFrustum = this._sightFrustum.setFromProjectionMatrix(
                this._sightMatrix, THREE.WebGLCoordinateSystem, cam.reversedDepth);
            if (!(globalThis as Record<string, unknown>).__debugDrawUnseen) {
                const covered = walk.isCovered(eye.x, eye.z, eye.y) && Number.isFinite(walk.floorAt(eye.x, eye.z, eye.y, false));
                const onFoot = this.view === PlayerViewState.ON_FOOT && this.onFoot?.frame.onCarrier ? this.onFoot.controller : undefined;
                carrierSight(eye, this._sightFrustum, covered,
                    onFoot && this._sightPilot.set(onFoot.x, onFoot.y, onFoot.z), sight);
            }
        }
        if (this.playerMainLayer) {
            this.playerMainLayer.unseenList = sight.outside ? undefined : SceneLayers.Terrain;
        }
    }
    private readonly _sightQuat = new THREE.Quaternion();

    /** Whether a figure with its feet at (x, y, z), carrier-local, was in the last frame's view: posed only then. */
    private figureInView(x: number, y: number, z: number): boolean {
        this._sightSphere.center.set(x, y + 1, z);
        if (this.carrierFrustum?.intersectsSphere(this._sightSphere) ?? true) return true;
        // Or in the command room's glass.
        return IS_ULYANOVSK && imageInGlass(x, y + 1, z, this._sightSphere.center) && this.carrierFrustum!.intersectsSphere(this._sightSphere);
    }

    /** Raise main / target far planes with altitude so the planetary limb stays in range. */
    private applyAltitudeCameraFar(): void {
        const altitude = this.playerCamera.main.position.y;
        // The map's camera can be higher than a flight's far plane reaches.
        const far = this.mapDrawn ? Math.max(cameraFarForAltitudeM(altitude), altitude * 1.5)
            : cameraFarForAltitudeM(altitude);
        if (Math.abs(this.playerCamera.main.far - far) > 1) {
            this.playerCamera.main.far = far;
            this.playerCamera.main.updateProjectionMatrix();
        }
        if (Math.abs(this.targetCamera.main.far - far) > 1) {
            this.targetCamera.main.far = far;
            this.targetCamera.main.updateProjectionMatrix();
        }
    }

    /**
     * Sets how much of the sun's disc the camera can see over the terrain, for
     * the clouds' lighting.
     *
     * Walks the ground out along the sun's bearing and keeps the steepest angle
     * it subtends from the camera: that is the skyline the sun has to clear. The
     * step widens with range, as the picking march does, since a far ridge
     * needs far less resolution to be found.
     */
    private updateSunVisibility(): void {
        if (this.sunSkylineFrame++ % SUN_SKYLINE_EVERY_FRAMES !== 0) {
            return;
        }
        const cam = this.playerCamera.main.position;
        const horizontal = Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z);
        let skylineDeg = -90;
        if (horizontal > 1e-4) {
            const dx = SUN_DIRECTION.x / horizontal;
            const dz = SUN_DIRECTION.z / horizontal;
            let steepest = -Infinity;
            for (let t = 20; t <= SUN_SKYLINE_RANGE_M; t += Math.max(20, t * 0.03)) {
                const h = this.planetTerrain.heightAtWorld(cam.x + dx * t, cam.z + dz * t);
                steepest = Math.max(steepest, (h - cam.y) / t);
            }
            skylineDeg = Math.atan(steepest) * THREE.MathUtils.RAD2DEG;
        }
        SUN_VISIBILITY.value = sunVisibilityFor(
            SUN_STATE.elevationDeg, skylineDeg, SUN_DISC_DIAMETER_DEG);
    }

    /**
     * Feeds the atmosphere shell the frame's camera and the planet's place.
     *
     * The ellipsoid's centre and polar axis are expressed in scene axes from
     * the terrain's ENU basis, so the shell agrees with the tiles to the
     * metre. The centre goes in camera-relative and the camera's height above
     * the ellipsoid comes from doubles here, because the shader's floats
     * cannot difference two numbers 6.4 Mm long.
     */
    private updateAtmosphereShell(): void {
        const camera = this.playerCamera.main;
        const altitude = camera.position.y;
        // The haze integrates its air from this height down each ray.
        HAZE_UNIFORMS.uHazeCameraAlt.value = altitude;
        if (!this.atmosphereShell) {
            setTerrainRangeCapM(Infinity);
            return;
        }
        // The player's Blue Marble range: the shell paints the map past it,
        // and no tile wholly beyond it is drawn. Not in the map view.
        const mapFromM = this.mapDrawn ? Infinity : viewBandsM(this.configService.viewRanges.getActive()).blueMarbleFromM;
        setTerrainRangeCapM(mapFromM);
        // The map draws the shell at any height, for the globe map outside
        // the baked areas (uMapMode), and without the air.
        const weight = this.mapDrawn ? 1
            : THREE.MathUtils.smoothstep(altitude, ATMOSPHERE_SHELL_FADE_IN_M, SPACE_SKY_ALTITUDE_M);
        // Below the shell it still paints the map's land past the areas' edges.
        const lowFill = !this.mapDrawn && this.areaList.length > 0;
        const show = (weight > 0 || lowFill || (this.overcastOn && !this.mapDrawn) || mapFromM < Infinity) && this.view !== PlayerViewState.SHOWCASE;
        SPACE_FOG.scale = show ? 1 - weight : 1;
        this.atmosphereShell.enabled = show;
        if (!show) {
            return;
        }
        const basis = this.planetTerrain.basis;
        const centre = sceneFromEnu(ecefToEnu(basis, { x: 0, y: 0, z: 0 }), SHELL_CENTRE);
        const m = basis.ecefToEnu;
        // Polar axis (ECEF z) in ENU is the third column of the ecef->enu matrix.
        SHELL_AXIS.set(m[2], m[8], -m[5]).normalize();

        // Height above the ellipsoid, in doubles: distance from the centre with
        // the polar axis stretched by a / b, less the equatorial radius.
        const rel = SHELL_REL.set(-centre.x + camera.position.x, -centre.y + camera.position.y,
            -centre.z + camera.position.z);
        const along = rel.dot(SHELL_AXIS) * (WGS84_A / WGS84_B - 1);
        const stretched = SHELL_STRETCHED.copy(rel).addScaledVector(SHELL_AXIS, along);
        const height = stretched.length() - WGS84_A;

        const u = ATMOSPHERE_SHELL_UNIFORMS;
        u.uCentre.value.copy(centre).sub(camera.position);
        u.uAxis.value.copy(SHELL_AXIS);
        // The equator's 0 E and 90 E directions, the same way: ECEF x and y.
        u.uEcefX.value.set(m[0], m[6], -m[3]).normalize();
        u.uEcefY.value.set(m[1], m[7], -m[4]).normalize();
        // The point under the camera, for the colour map's detail block. The
        // stretch already put a / b on the polar part; geodetic latitude takes
        // it once more.
        const px = stretched.dot(u.uEcefX.value);
        const py = stretched.dot(u.uEcefY.value);
        const pz = stretched.dot(SHELL_AXIS) * (WGS84_A / WGS84_B);
        earthMap().update(
            THREE.MathUtils.radToDeg(Math.atan2(pz, Math.hypot(px, py))),
            THREE.MathUtils.radToDeg(Math.atan2(py, px)), height);
        const areas = this.areaList;
        const count = Math.min(areas.length, SHELL_MAX_AREAS);
        const rad = THREE.MathUtils.DEG2RAD;
        for (let i = 0; i < count; i++) {
            const a = areas[i];
            u.uAreas.value[i].set(a.west * rad, a.south * rad, a.east * rad, a.north * rad);
        }
        u.uAreaCount.value = count;
        u.uGlobe.value = THREE.MathUtils.smoothstep(height, GLOBE_MAP_FADE_START_M, GLOBE_MAP_FADE_END_M);
        u.uLowFill.value = lowFill ? 1 : 0;
        u.uMapFromM.value = mapFromM < Infinity ? mapFromM : -1;
        const inside = bakedInsideRadiusM(Math.atan2(pz, Math.hypot(px, py)), Math.atan2(py, px), u.uAreas.value, count, height);
        u.uInsideM.value = Math.min(inside, mapFromM < Infinity ? mapFromM * 0.9 : Infinity);
        u.uRampM.value = EDGE_LIFT_FADE_M;
        u.uRampTopM.value = this.planetTerrain.edgeLiftTopM;
        this.setShellMapWater();
        const light = this.palette.light ?? [1, 1, 1];
        (u.uFillLight.value as THREE.Vector3).set(light[0], light[1], light[2]);
        u.uSun.value.copy(SUN_DIRECTION);
        u.uCamHeight.value = height;
        u.uWeight.value = weight;
        u.uSkyWeight.value = THREE.MathUtils.smoothstep(altitude, ATMOSPHERE_SHELL_FADE_IN_M, SHELL_SKY_FULL_M);
        u.uSkyGain.value = THREE.MathUtils.lerp(SHELL_SKY_GAIN, 1,
            THREE.MathUtils.smoothstep(altitude, SHELL_SKY_GAIN_START_M, SHELL_SKY_GAIN_END_M));
        // The view ray (rotation, projection, viewport) is set per draw by the
        // shell itself: the fovea and the weapons-target MFD draw it through
        // cameras of their own.
    }

    /** The globe map's low-altitude sea: the baked sea's colour, with the player's water adjustment on it as there. */
    private setShellMapWater(): void {
        const water = ATMOSPHERE_SHELL_UNIFORMS.uMapWater.value as THREE.Color;
        water.set(PaletteColor(this.palette, PaletteCategory.TERRAIN_WATER));
        adjustColourInPlace(water, this.configService.colourAdjust.getActive().water);
    }

    /** The snow on the ground; made when a date is first set. */
    private snow: SnowField | undefined;
    /** The same for the globe map; made with it. */
    private globeSnow: GlobeSnowMap | undefined;
    /** Where and when the sun was last placed for; undefined for the fixed equinox sun. */
    private sunPlacedFor: { lat: number; day: number } | undefined;

    /** Keeps the sun and the snow with the date, when one is set, and with the place under the camera. */
    private updateSeason(): void {
        const season = this.configService.season.getActive();
        const terrain = this.planetTerrain;
        const cam = this.playerCamera.main.position;
        // The map is always at noon under the fixed sun: a polar winter's would be dark.
        const dated = season.on && terrain !== undefined && this.view !== PlayerViewState.SHOWCASE;
        // Until updateSnowfall, which the map leaves out.
        SNOWFALL_UNIFORMS.uSnowSide.value = SnowSide.NONE;
        SNOWFALL_UNIFORMS.uFlakes.value = 0;
        const place = dated && !this.mapDrawn
            ? { lat: geodeticOnSurfaceAtEnu(terrain.basis, cam.x, -cam.z).lat, day: season.day } : undefined;
        const was = this.sunPlacedFor;
        // A tenth of a degree is 11 km: the sun creeps rather than jumps.
        if (place?.day !== was?.day || (place && was && Math.abs(place.lat - was.lat) > 0.1)) {
            this.sunPlacedFor = place;
            setSunPlace(place?.lat, place?.day);
            setSunTime(SUN_STATE.hours);
            this.refreshDaytimePalette();
            this.updateSunEntity();
        }
        if (dated && !this.snow) {
            this.snow = new SnowField({
                basis: terrain.basis,
                heightAtWorld: (x, z) => terrain.heightAtWorld(x, z),
                geodeticAltitudeAtWorld: (x, y, z) => terrain.geodeticAltitudeAtWorld(x, y, z),
                isFineAt: (x, z) => terrain.heights.heightResolutionAtWorld(x, z) === 'fine',
            }, this.cloudSnowAt);
        }
        this.snow?.setDay(season.on ? season.day : undefined);
        if (dated) {
            this.globeSnow ??= new GlobeSnowMap();
        }
        this.globeSnow?.setDay(season.on ? season.day : undefined);
        if (dated) {
            // In flight to the horizon; on the map to the corner of the screen.
            const altitude = Math.max(0, cam.y);
            const reachM = this.mapDrawn && this.mapView
                ? this.mapView.metresPerPixel * Math.hypot(window.innerWidth, window.innerHeight) / 2 / Math.max(0.2, Math.cos(this.mapView.tiltRad))
                : Math.sqrt(2 * WGS84_A * altitude);
            this.snow?.update(cam, performance.now(), reachM);
        }
    }

    /** Time since the last frame the flakes have to move by: none while the flight is held. */
    private flakeSeconds = 0;
    /** The same for what builds up on the ground: none in a replay either. */
    private snowSeconds = 0;
    /** Where the camera was a frame ago; undefined after a change of frame. */
    private snowfallCam: THREE.Vector3 | undefined;
    /** How far the air has carried the flakes, scene metres. */
    private readonly flakeDrift = new THREE.Vector3();

    /** How hard the cloud over a scene point snows, 0..1. */
    private readonly cloudSnowAt = (x: number, z: number): number => {
        if (!this.overcastOn || !this.configService.season.getActive().fall) {
            return 0;
        }
        const u = OVERCAST_UNIFORMS, drift = u.uDrift.value;
        // A third into the layer, where its clouds are fullest.
        const y = snowTopM(u.uBase.value, u.uTop.value) - u.uOriginAlt.value - (x * x + z * z) * (0.5 / WGS84_A);
        const q = ecefOfScene(x + drift.x, y + drift.y, z + drift.z, CLOUD_SNOW_FIELD);
        return cloudSnow(cloudWeather(q, this.overcastCover)[0], cloudShape(q));
    };

    /** Lets it snow from the cover, once the clouds are placed for the frame. */
    private updateSnowfall(): void {
        const season = this.configService.season.getActive();
        const now = performance.now(), seconds = Math.min(0.25, this.flakeSeconds), falls = Math.min(0.25, this.snowSeconds);
        this.flakeSeconds = this.snowSeconds = 0;
        const was = this.snowfallCam;
        const cam = this.playerCamera.main.position;
        const seaLevelC = this.snow?.seaLevelTempAt(cam.x, cam.z);
        if (!season.on || !season.fall || !this.snow || seaLevelC === undefined || !this.overcast?.enabled
            || this.view === PlayerViewState.SHOWCASE) {
            this.snowfallCam = undefined;
            if (season.on && this.view !== PlayerViewState.SHOWCASE) {
                this.snow?.keepFallen(cam, now);
            }
            return;
        }
        this.snow.fall(cam, falls * season.pace, now);
        const clouds = this.configService.clouds.getActive();
        const altitude = this.planetTerrain.geodeticAltitudeAtWorld(cam.x, cam.y, cam.z);
        const top = snowTopM(clouds.base, clouds.top);
        const u = SNOWFALL_UNIFORMS;
        u.uSnowLine.value = (seaLevelC - 1) / LAPSE_C_PER_M;
        const [r, g, b] = this.palette.light ?? [1, 1, 1];
        u.uSnowHue.value.set(r, g, b).divideScalar(Math.max(0.2126 * r + 0.7152 * g + 0.0722 * b, 1e-3));
        u.uFlakes.value = this.snow.falling.sample(this.snow.falling.rate, cam.x, cam.z)
            * snowShare(seaLevelC - LAPSE_C_PER_M * altitude) * (1 - THREE.MathUtils.smoothstep(altitude, top, top + 300));
        this.flakeDrift.addScaledVector(FLAKE_VELOCITY, seconds);
        placeFlakes(cam, this.flakeDrift);
        // Held, the streaks stay as they were.
        if (seconds > 0) {
            const v = u.uFlakeV.value.copy(FLAKE_VELOCITY);
            const past = FLAKE_PAST.copy(cam).sub(was ?? cam).divideScalar(seconds);
            // A cut to another view is no flight.
            if (past.length() < 1500) {
                v.sub(past);
            }
        }
        this.snowfallCam = cam.clone();
        u.uSnowSide.value = altitude < top ? SnowSide.BELOW : SnowSide.ABOVE;
    }

    /** Feeds the overcast pass the frame's camera, sun, wind and palette light. */
    private updateOvercast(): void {
        const u = OVERCAST_UNIFORMS;
        const clouds = this.configService.clouds.getActive();
        // Where the layer lies: the blur wants it high up too, with the overcast off.
        if (this.overcast?.enabled || this.cloudBlur?.enabled) {
            u.uMode.value = 'ABCD'.indexOf(clouds.mode);
            u.uBase.value = clouds.base;
            u.uTop.value = clouds.top;
            u.uCamPos.value.copy(this.playerCamera.main.position);
            // Scene y = 0 is where the frame was based, not sea level: the cloud
            // heights are above the ellipsoid, so the shader adds this back.
            u.uOriginAlt.value = this.planetTerrain.geodeticAltitudeAtWorld(0, 0, 0);
        }
        if (!this.overcast?.enabled) {
            GLARE_CLOUD_T.value = 1;
            return;
        }
        setOvercastFrame(this.planetTerrain.basis);
        u.uCoverage.value = this.overcastCover;
        OVERCAST_SCALE.value = this.configService.overcastQuality.getActive();
        u.uEdge.value = clouds.edge;
        u.uDetailAmp.value = clouds.detailAmp;
        u.uDetailFar.value = clouds.detailKm * 1000;
        u.uWeatherOn.value = clouds.weather ? 1 : 0;
        u.uShadowsOn.value = clouds.shadows ? 1 : 0;
        u.uGloom.value = clouds.gloom ? 1 : 0;
        u.uStipple.value = clouds.edgeStyle === 'blur' ? 0 : 1;
        u.uNoiseDither.value = clouds.edgeStyle === 'noise' ? 1 : 0;
        setImpostorBlur(clouds.edgeStyle === 'blur');
        u.uRimSharp.value = clouds.rimSharp;
        u.uTent.value = clouds.upscale === 'tent' ? 1 : 0;
        OVERCAST_TEMPORAL.value = clouds.temporal;
        const iu = IMPOSTOR_UNIFORMS;
        iu.uBump.value = clouds.bump;
        iu.uSoft.value = clouds.soft;
        iu.uLowDetail.value = clouds.lowDetail;
        iu.uEdgeSharp.value = clouds.cloudSharp;
        iu.uFluffDensity.value = clouds.fluffDensity;
        iu.uFluffSharp.value = clouds.fluffSharp;
        u.uSun.value.copy(SUN_DIRECTION);
        const puffs = clouds.mode === 'D';
        const fluff = puffs || (clouds.mode === 'C' && clouds.cFluff);
        if (this.overcastImpostors) {
            this.overcastImpostors.enabled = fluff;
            if (fluff) {
                updateImpostorLayout(clouds, this.overcastCover, puffs);
            }
        }
        GLARE_CLOUD_T.value = overcastSunTransmittance();
        const day = THREE.MathUtils.smoothstep(SUN_DIRECTION.y, -0.1, 0.25);
        const light = this.palette.light ?? [1, 1, 1];
        const l = (i: number) => light[i] * THREE.MathUtils.lerp(0.04, 1, day);
        const fog = OVERCAST_FOG.set(PaletteColor(this.palette, PaletteCategory.FOG_SKY));
        u.uHazeColour.value.set(fog.r * 0.8 * l(0), fog.g * 0.8 * l(1), fog.b * 0.8 * l(2));
    }

    /** The globe's cloud layer (drawn by the atmosphere shell from high up): the scene clouds' settings. */
    private updateGlobeClouds(): void {
        const g = GLOBE_CLOUD_UNIFORMS;
        g.uGlobeCloud.value = this.overcastCover;
        if (!this.overcastOn) {
            return;
        }
        const clouds = this.configService.clouds.getActive();
        g.uCloudBase.value = clouds.base;
        g.uCloudTop.value = clouds.top;
        g.uCloudWeather.value = clouds.weather ? 1 : 0;
        g.uCloudShadow.value = clouds.shadows ? 1 : 0;
        const u = OVERCAST_UNIFORMS;
        // A steady westerly, 12 m/s; it holds still with the wind off.
        const now = performance.now();
        if (clouds.wind && this.overcastWindAt !== undefined) {
            u.uDrift.value.x -= (now - this.overcastWindAt) * 0.012;
        }
        this.overcastWindAt = now;
        const light = this.palette.light ?? [1, 1, 1];
        const day = THREE.MathUtils.smoothstep(SUN_DIRECTION.y, -0.1, 0.25);
        const l = (i: number) => light[i] * THREE.MathUtils.lerp(0.04, 1, day);
        u.uSunColour.value.set(l(0) * 1.1, l(1) * 1.05, l(2) * 0.95);
        u.uAmbientTop.value.set(l(0) * 0.45, l(1) * 0.5, l(2) * 0.6);
        u.uAmbientBase.value.set(l(0) * 0.26, l(1) * 0.28, l(2) * 0.32);
        const cam = this.playerCamera.main.position, at = u.uAnchor.value;
        g.uCloudCamCell.value.set(cam.x - at.x + u.uDrift.value.x, cam.z - at.z + u.uDrift.value.z);
        // The scene drift, turned into the planet's frame.
        setOvercastFrame(this.planetTerrain.basis);
        const dr = OVERCAST_UNIFORMS.uDrift.value;
        const p = ecefOfScene(dr.x, dr.y, dr.z), o = ecefOfScene(0, 0, 0);
        g.uCloudDrift.value.set(p[0] - o[0], p[1] - o[1], p[2] - o[2]);
    }

    /** Hide the flat sky billboard in space; restore it in atmosphere. */
    private applySpaceSkyState(): void {
        if (!this.skyEntity) {
            return;
        }
        const altitude = this.playerCamera.main.position.y;
        const showcase = this.view === PlayerViewState.SHOWCASE;
        const inSpace = altitude >= SPACE_SKY_ALTITUDE_M && !showcase;
        this.skyEntity.enabled = !inSpace;
        // The weather fades out under the globe map as it takes over (the
        // shell paints the map over every scene pixel, clouds included), and
        // is switched off only once the map covers it completely.
        const cloudsShown = altitude < GLOBE_MAP_FADE_END_M || showcase;
        this.updateGlobeClouds();
        // C and D hand over to the globe's cloud layer by distance, A and B by
        // altitude; the scene's clouds stop once none is in reach.
        const clouds = this.configService.clouds.getActive();
        const handover = OVERCAST_UNIFORMS.uHandover.value, shadow = OVERCAST_UNIFORMS.uShadowHandover.value;
        GLOBE_CLOUD_UNIFORMS.uCloudPuffs.value = clouds.mode === 'D' ? 1 : 0;
        let sceneClouds = altitude < OVERCAST_HANDOVER_M;
        GLOBE_CLOUD_UNIFORMS.uCloudOn.value = 1;
        if (showcase) {
            handover.set(1e9, 2e9);
            shadow.set(1e9, 2e9);
        } else if (clouds.mode === 'C' || clouds.mode === 'D') {
            sceneClouds = cloudHandover(altitude, clouds.top, clouds.mode === 'D', handover, shadow);
        } else {
            handover.set(0, 1);
            shadow.set(0, 1);
            GLOBE_CLOUD_UNIFORMS.uCloudOn.value = THREE.MathUtils.smoothstep(altitude, 20_000, OVERCAST_HANDOVER_M);
        }
        if (this.cloudField) {
            this.cloudField.enabled = cloudsShown && !this.overcastOn;
        }
        if (this.overcast) {
            this.overcast.enabled = (sceneClouds || showcase) && !this.mapDrawn && this.overcastOn;
        }
        if (!this.overcast?.enabled) {
            CLOUD_DISTANCE.value = null;
        }
        if (this.cloudBlur) {
            this.cloudBlur.enabled = !showcase && !this.mapDrawn && this.overcastOn;
        }
        if (this.overcastImpostors && !this.overcast?.enabled) {
            this.overcastImpostors.enabled = false;
        }
        if (this.cirrusField) {
            this.cirrusField.enabled = cloudsShown;
            setCloudsSoft(this.configService.clouds.getActive().edgeStyle === 'blur');
        }
    }

    /** Black clear behind terrain above the atmosphere threshold, and in the map. */
    private applySpaceClearColor(layers: RenderLayer[]): void {
        // The map is drawn on black, like space, whatever its height.
        const inSpace = this.mapDrawn || this.loadoutPreview?.active === true || (this.skyEntity !== undefined
            && !this.skyEntity.enabled
            && this.view !== PlayerViewState.SHOWCASE);
        for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            if (inSpace && layer.target === MAIN_RENDER_TARGET_HD) {
                layer.clearColor = '#000000';
            } else {
                layer.clearColor = undefined;
            }
        }
    }

    getPlayer(): PlayerEntity {
        return this.player;
    }

    /** True while the player is flying: not the menu, map, replay or free camera. */
    isFlying(): boolean {
        return this.state === GameState.PLAYER && !this.mapView && !this.replaying;
    }

    /** The touch controls' view button: cockpit, then behind, then chase. */
    cycleTouchView(): void {
        if (!this.isFlying()) {
            return;
        }
        this.resetOrbit();
        if (this.view === PlayerViewState.COCKPIT_FRONT) {
            restoreMainCameraParameters(this.playerCamera.main);
            this.setExteriorView(PlayerViewState.EXTERIOR_BEHIND);
        } else if (this.view === PlayerViewState.EXTERIOR_BEHIND) {
            this.setChaseView();
        } else {
            this.setCockpitFrontView();
        }
    }

    private resetOrbit() {
        this.viewYaw = 0;
        this.viewPitch = 0;
        this.viewZoom = 1;
    }

    // Accumulates the orbit yaw/pitch/zoom from any held numpad keys.
    private updateOrbitFromKeys(delta: number) {
        if (this.heldOrbitKeys.size === 0) {
            return;
        }
        let yawDir = 0;
        let pitchDir = 0;
        let zoomDir = 0;
        for (const code of this.heldOrbitKeys) {
            const dir = NUMPAD_ORBIT_DIR[code];
            if (dir) {
                yawDir += dir.yaw;
                pitchDir += dir.pitch;
            }
            const zoom = NUMPAD_ZOOM_DIR[code];
            if (zoom !== undefined) {
                zoomDir += zoom;
            }
        }
        this.viewYaw += yawDir * ORBIT_RATE * delta;
        this.viewPitch = clamp(this.viewPitch + pitchDir * ORBIT_RATE * delta,
            -ORBIT_PITCH_LIMIT, ORBIT_PITCH_LIMIT);
        if (zoomDir !== 0) {
            this.viewZoom = clamp(this.viewZoom * (1 + zoomDir * ZOOM_RATE * delta),
                ZOOM_MIN, ZOOM_MAX);
        }
    }

    // Orbits the active player camera around the view pivot by `viewYaw` (about the
    // world UP axis) and `viewPitch` (elevation), keeping the subject centred.
    private orbitCameraAroundAircraft() {
        const f2Subject = this.isF2ExteriorView() ? this.exteriorSubjectFollowed() : undefined;
        if (this.view === PlayerViewState.AI_CHASE && this.aiOpponent) {
            this._orbitPivot.copy(this.aiOpponent.getDisplayPosition());
        } else if (f2Subject) {
            this._orbitPivot.copy(f2Subject.getDisplayPosition());
        } else if (this.view === PlayerViewState.CARRIER_OVER_STERN && this.kuz) {
            this._orbitPivot.copy(this.kuz.position);
        } else if (this.view === PlayerViewState.ON_FOOT && this.walkedFigure) {
            this._orbitPivot.copy(this.onFootShown(this.walkedFigure));
            this._orbitPivot.y += ON_FOOT_AIM_HEIGHT_M;
        } else {
            this._orbitPivot.copy(this.player.getDisplayPosition());
        }
        this._orbitOffset
            .copy(this.playerCamera.main.position)
            .sub(this._orbitPivot)
            .applyAxisAngle(UP, this.viewYaw);
        // Elevation: rotate about the horizontal axis perpendicular to the offset.
        this._orbitAxis
            .copy(UP)
            .cross(this._orbitOffset);
        if (this._orbitAxis.lengthSq() > 1e-6) {
            this._orbitAxis.normalize();
            this._orbitOffset.applyAxisAngle(this._orbitAxis, this.viewPitch);
        }
        this._orbitOffset.multiplyScalar(this.viewZoom);
        this.playerCamera.main.position
            .copy(this._orbitPivot)
            .add(this._orbitOffset);
        this.playerCamera.main.up.copy(UP);
        this.playerCamera.main.lookAt(this._orbitPivot);
    }

    private isF2ExteriorView(): boolean {
        return this.view === PlayerViewState.EXTERIOR_BEHIND
            || this.view === PlayerViewState.EXTERIOR_FRONT;
    }

    /**
     * Num Enter in F2: lock on other aircraft only, the T-targeted one first
     * if it is one, then each press the nearest not yet locked this cycle;
     * after the last one it unlocks.
     */
    private toggleExteriorEnemyLock(): void {
        const current = this.exteriorLockAircraft;
        if (!current || !current.isAlive()) {
            // A fresh cycle (or the locked one died: start over).
            this.exteriorLockVisited.clear();
        }
        const next = this.nextExteriorLockAircraft();
        this.exteriorLockAircraft = next;
        if (next) {
            this.exteriorLockVisited.add(next);
        } else {
            this.exteriorLockVisited.clear();
        }
        this.resetOrbit();
        this.syncExteriorEnemyLockTarget();
    }

    private nextExteriorLockAircraft(): AiAircraftEntity | undefined {
        const subject = this.exteriorSubjectFollowed();
        const p = (subject ?? this.player).getDisplayPosition();
        const target = this.player.weaponsTarget;
        let best: AiAircraftEntity | undefined;
        let bestD = Infinity;
        for (const entity of this.scene.listByTag(ENTITY_TAGS.AIRCRAFT)) {
            if (!(entity instanceof AiAircraftEntity) || !entity.isAlive()
                || entity === subject || this.exteriorLockVisited.has(entity)) {
                continue;
            }
            if (entity === (target as unknown)) {
                return entity;
            }
            const d = entity.getDisplayPosition().distanceToSquared(p);
            if (d < bestD) {
                bestD = d;
                best = entity;
            }
        }
        return best;
    }

    /** Where the F2 lock's aircraft is; undefined once it is gone (the plain view returns). */
    private exteriorLockPosition(): THREE.Vector3 | undefined {
        const a = this.exteriorLockAircraft;
        return a?.isAlive() ? a.getDisplayPosition() : undefined;
    }

    private syncExteriorEnemyLockTarget(): void {
        const target = this.exteriorLockAircraft ? () => this.exteriorLockPosition() : undefined;
        (this.cameraUpdaters.get(PlayerViewState.EXTERIOR_BEHIND) as ExteriorFrontBehindCameraUpdater)
            .setLookAtTarget(target);
        (this.cameraUpdaters.get(PlayerViewState.EXTERIOR_FRONT) as ExteriorFrontBehindCameraUpdater)
            .setLookAtTarget(target);
    }

    private clearExteriorEnemyLock(): void {
        if (!this.exteriorLockAircraft) {
            return;
        }
        this.exteriorLockAircraft = undefined;
        this.exteriorLockVisited.clear();
        this.syncExteriorEnemyLockTarget();
    }

    private setCockpitPadlock(enabled: boolean): void {
        this.cockpitPadlock = enabled && !!this.player.weaponsTarget;
        if (this.cockpitPadlock) {
            this.resetOrbit();
        }
        (this.cameraUpdaters.get(PlayerViewState.COCKPIT_FRONT) as CockpitFrontCameraUpdater)
            .setPadlock(this.cockpitPadlock);
    }

    /** Tab: emit debris + hit smoke from the enemy plane for VFX debugging. */
    private debugEmitDebris(): void {
        if (!this.aiOpponent?.enabled) {
            return;
        }
        this._debugDebrisPos.copy(this.aiOpponent.getDisplayPosition());
        this.aiOpponent.readVelocity(this._debugDebrisVel);
        this.debrisField?.spawnDebugBurst(this._debugDebrisPos, this._debugDebrisVel);
        this.damageSmoke?.spawnDebugLeak(this.aiOpponent.simId);
    }

    /**
     * One wired set of the fight's after-effects: debris, scorch marks, wrecks
     * and smoke and fire, each feeding the others (a wreck's break-up sets off
     * fireballs, fires, splashes and marks). The live flight has one; a replay
     * builds a second to run the recorded triggers through.
     */
    private buildEffectFields(): EffectFields {
        const debris = new DebrisField(this.materials);
        const marks = new ImpactMarks(this.materials);
        marks.setMovingSurface(this.carrierSurface);
        const wrecks = new WreckField();
        wrecks.setMovingSurface(this.carrierSurface);
        // The sea: open water that is neither land nor the carrier's deck nor a pad standing in it.
        const isOpenWater = (x: number, z: number): boolean =>
            !this.planetTerrain.isLandAtWorld(x, z)
            && !Number.isFinite(sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes))
            && this.surfacePads.sampleYMax(x, z) === -Infinity;
        // The sea's own height, not the ground height (which includes the carrier's hull and deck).
        wrecks.setWaterTest(
            isOpenWater,
            (x, z) => this.planetTerrain.drawnHeightAtWorld(x, z) ?? this.planetTerrain.heightAtWorld(x, z));
        wrecks.onSplash = (position, _velocity, strength) => {
            smoke.spawnSplash(position, strength);
        };
        wrecks.onFoam = (position, radius, count) => {
            smoke.spawnFoam(position, radius, count);
        };
        wrecks.onMark = (position, normal, dirX, dirZ, length, width, strength) => {
            marks.add(position, normal, dirX, dirZ, length, width, strength);
        };
        wrecks.setGroundHeightAt((x, z) => this.wreckGroundHeightAt(x, z));
        wrecks.onBreakup = (e) => {
            // A burst per fireball-sized chunk of the hit: harder impacts throw more.
            const bursts = 1 + Math.round(e.severity * 3);
            for (let i = 0; i < bursts; i++) {
                this._debugDebrisPos.copy(e.position);
                this._debugDebrisPos.x += (Math.random() - 0.5) * 6;
                this._debugDebrisPos.z += (Math.random() - 0.5) * 6;
                this._debugDebrisPos.y += Math.random() * 3;
                debris.spawnDebugBurst(this._debugDebrisPos, e.velocity);
            }
            // The fireball at the moment of impact, and the lake of burning fuel it leaves.
            smoke.spawnFireball(e.position, e.velocity, e.severity);
            const field = wrecks;
            // The lake is made of the fuel that falls out of the aircraft, from the crash on.
            // (On the sea there is no ground for it to spread over: the fuel just splashes.)
            if (!e.water) {
                smoke.addFirePool(e.position, e.velocity, e.severity);
            }
            // Dust cloud where it hit, bigger and wider for a harder hit.
            if (e.water) {
                // Into the sea: a big splash and a mist, not dust.
                smoke.spawnSplash(e.position, e.severity * 1.3);
            } else {
                smoke.spawnDust(e.position, e.velocity, Math.round(25 + 45 * e.severity), e.severity);
            }
            // Fires ride on the pieces: big at the fuselage, smaller at the wing roots.
            for (const fire of e.fires) {
                const fuselage = fire.kind === 'fuselage';
                if (fire.kind === 'brand') {
                    // A burning shard flung clear: a short, fierce fire that rides on it.
                    smoke.addAnchoredFire(
                        e.id, (out) => field?.fireWorld(fire, out) ?? false,
                        { rate: 26, life: 8 + Math.random() * 14, trickle: 14, small: true, drips: 0 });
                    continue;
                }
                smoke.addAnchoredFire(
                    e.id, (out) => field?.fireWorld(fire, out) ?? false,
                    {
                        rate: fuselage ? 44 : 15,
                        life: fuselage ? FUSELAGE_FIRE_LIFE_S : WING_ROOT_FIRE_LIFE_S,
                        trickle: fuselage ? FUSELAGE_SMOULDER_S : WING_ROOT_SMOULDER_S,
                        small: !fuselage,
                        // Burning fuel runs off the fuselage and the wing roots and falls into the lake.
                        drips: fuselage ? 9 : 3,
                    });
            }
        };
        // Fuel fires start as soon as the airframe is bent or torn, riding on the aircraft.
        wrecks.onDamage = (e) => {
            const entity = e.id === PLAYER_SIM_ID
                ? this.player
                : this.aiBySimId(e.id);
            if (!entity) {
                return;
            }
            for (const fire of e.fires) {
                const fuselage = fire.kind === 'fuselage';
                smoke.addAnchoredFire(
                    // Not the aircraft's own id: that would stand in for the wreck's fires at a crash.
                    e.id + ':damage',
                    (out) => entity.damagePointWorld(fire.local, out),
                    {
                        rate: fuselage ? 44 : 15,
                        life: fuselage ? FUSELAGE_FIRE_LIFE_S : WING_ROOT_FIRE_LIFE_S,
                        trickle: fuselage ? FUSELAGE_SMOULDER_S : WING_ROOT_SMOULDER_S,
                        small: !fuselage,
                        // The fuel runs out of the break and falls: the lake builds under it.
                        drips: fuselage ? 9 : 3,
                    });
            }
        };
        wrecks.onBurn = (position, life, intensity) => {
            smoke.addBurnSpot(position, life, intensity);
        };
        wrecks.onSplit = (position, velocity, strength) => {
            // A piece shattering on the ground: a spray of chips and a puff of dust.
            debris.spawnDebugBurst(position, velocity);
            smoke.spawnDust(position, velocity, Math.round(10 + 15 * strength), strength * 0.8);
        };
        wrecks.onDust = (position, velocity, count, strength) => {
            smoke.spawnDust(position, velocity, count, strength * 0.6);
        };
        const smoke = new DamageSmokeField(this.materials);
        smoke.setGroundHeightAt((x, z) => this.wreckGroundHeightAt(x, z));
        smoke.setMovingSurface(this.carrierSurface);
        smoke.setWaterTest((x, z) =>
            !this.planetTerrain.isLandAtWorld(x, z)
            && !Number.isFinite(sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes))
            && this.surfacePads.sampleYMax(x, z) === -Infinity);
        // The ground under the lake of fire is scorched as it spreads along the fuselage path.
        smoke.onPoolMark = (position, dirX, dirZ, length, width) => {
            const ground = (x: number, z: number) => this.wreckGroundHeightAt(x, z);
            const h = 2;
            const normal = new THREE.Vector3(
                -(ground(position.x + h, position.z) - ground(position.x - h, position.z)) / (2 * h),
                1,
                -(ground(position.x, position.z + h) - ground(position.x, position.z - h)) / (2 * h),
            ).normalize();
            marks.add(position, normal, dirX, dirZ, length, width, 0.7);
        };
        // Burn marks appear under the fires and darken over time.
        smoke.onBurnMark = (position, radius, strength, growSeconds) => {
            const heading = Math.random() * Math.PI * 2;
            const size = radius * 2;
            marks.addBurn(
                position, this.groundNormalAt(position.x, position.z),
                Math.sin(heading), Math.cos(heading), size * (0.8 + 0.5 * Math.random()), size, strength, growSeconds);
        };
        // The dust a contact throws up is the colour of what it touches.
        smoke.surfaceAt = (x, z) => this.surfaceKindAt(x, z);
        smoke.setPoseProvider((targetId) => this.getDamageSmokePose(targetId));
        return { debris, marks, wrecks, smoke };
    }

    private getDamageSmokePose(targetId: string): { position: THREE.Vector3; quaternion: THREE.Quaternion; velocity: THREE.Vector3; isAlive: boolean; isCrashed: boolean } | undefined {
        if (targetId === PLAYER_SIM_ID) {
            const crashed = this.replaying ? this.replayPose.crashed : this.player.isCrashed;
            return {
                position: this.player.getDisplayPosition(),
                quaternion: this.player.getDisplayQuaternion(),
                velocity: this.player.getDisplayVelocity(),
                isAlive: this.replaying ? this.replayPose.alive : this.player.isAlive(),
                isCrashed: crashed,
            };
        }
        for (const ai of this.otherAircraft()) {
            if (ai.simId !== targetId) continue;
            const replay = ai.replay;
            if (replay === null) return undefined;
            if (replay) {
                return {
                    position: replay.position, quaternion: replay.quaternion, velocity: replay.velocity,
                    isAlive: replay.alive, isCrashed: replay.crashed,
                };
            }
            return ai.enabled ? this.aiDamageSmokePose(ai) : undefined;
        }
        return undefined;
    }

    private aiDamageSmokePose(ai: AiAircraftEntity): { position: THREE.Vector3; quaternion: THREE.Quaternion; velocity: THREE.Vector3; isAlive: boolean; isCrashed: boolean } {
        ai.readVelocity(this._damageSmokeVel);
        return {
            position: ai.getDisplayPosition(),
            quaternion: ai.getDisplayQuaternion(),
            velocity: this._damageSmokeVel,
            isAlive: ai.isAlive(),
            isCrashed: ai.isCrashed(),
        };
    }

    /**
     * Terrain wireframe coloured by QT zoom (one hue per LOD), plus aircraft
     * wireframe and visibility filtering for LOD debugging.
     */
    private toggleWireframeDebug(): void {
        setTerrainWireframe(!isTerrainWireframe());
        setAircraftWireframe(!isAircraftWireframe());
        setVisibleMeshesOnly(!isVisibleMeshesOnly());
    }

    private setupControls() {
        // Ctrl+arrows swing the camera like the numpad's 4/6/8/2 (keyboards
        // without a numpad): re-sent as those keys, so every view treats them alike.
        const CTRL_ARROW_TO_NUMPAD: Record<string, { code: string, key: string }> = {
            ArrowLeft: { code: 'Numpad4', key: '4' },
            ArrowRight: { code: 'Numpad6', key: '6' },
            ArrowUp: { code: 'Numpad8', key: '8' },
            ArrowDown: { code: 'Numpad2', key: '2' },
        };
        const swingArrows = new Map<string, { code: string, key: string }>();
        const resend = (type: 'keydown' | 'keyup', original: KeyboardEvent, to: { code: string, key: string }) => {
            original.preventDefault();
            original.stopImmediatePropagation();
            document.dispatchEvent(new KeyboardEvent(type, {
                code: to.code, key: to.key, location: KeyboardEvent.DOM_KEY_LOCATION_NUMPAD,
                repeat: original.repeat, bubbles: true, cancelable: true,
            }));
        };
        window.addEventListener('keydown', (event: KeyboardEvent) => {
            const target = event.target;
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
                return;
            }
            const to = swingArrows.get(event.code)
                ?? (event.ctrlKey && !event.altKey && !event.metaKey ? CTRL_ARROW_TO_NUMPAD[event.code] : undefined);
            if (!to) return;
            swingArrows.set(event.code, to);
            resend('keydown', event, to);
        }, true);
        window.addEventListener('keyup', (event: KeyboardEvent) => {
            const to = swingArrows.get(event.code);
            if (!to) return;
            swingArrows.delete(event.code);
            resend('keyup', event, to);
        }, true);
        window.addEventListener('blur', () => swingArrows.clear());

        document.addEventListener('keydown', (event: KeyboardEvent) => {
            if (isOverlayKeyEvent(event)) {
                return;
            }
            if (event.code === 'F9' && event.shiftKey) {
                event.preventDefault();
                void openSettingsDialog('World');
                return;
            }
            if (event.code === 'F10' && event.shiftKey) {
                event.preventDefault();
                this.triggerModImport();
                return;
            }
            if (this.mapView) {
                // The map is the whole page: its keys, nothing of the free
                // camera's, and no menu on Escape.
                const close = (event.code === 'F12' || event.code === 'F10')
                    && !event.shiftKey;
                if ((this.mapDrawn && this.mapView.handleKey(event)) || close || event.code === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                }
                // Opened over the game: closing is Back, so the history stays the way it reads.
                if (close && !event.repeat && this.mapReturn) {
                    this.nav?.back();
                }
                return;
            }
            // F10 is Flanker's map key; F12 stays as it was.
            if ((event.code === 'F12' || event.code === 'F10') && !event.shiftKey) {
                event.preventDefault();
                if (!event.repeat) {
                    this.openTerrainView();
                }
                return;
            }
            if (event.code === 'F7' && event.shiftKey) {
                event.preventDefault();
                if (!event.repeat) {
                    if (this.drivenCar) this.endDriving();
                    else this.spawnCarAtView();
                }
                return;
            }
            if (this.drivenCar && (ON_FOOT_KEYS.has(event.code) || event.code === 'Space')) {
                event.preventDefault();
                event.stopPropagation();
                this.heldDriveKeys.add(event.code);
                return;
            }
            if (event.code === 'F4' && event.shiftKey) {
                event.preventDefault();
                if (!event.repeat) {
                    this.toggleReplay();
                }
                return;
            }
            if (this.replaying && this.handleReplayKey(event)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (this.state === GameState.SPAWN_MENU) {
                if (event.code === 'Escape') {
                    // The menu lives in the settings dialog; Esc closes that
                    // (seen as an overlay key above), so it has to reopen too.
                    event.preventDefault();
                    event.stopPropagation();
                    this.spawnPanel.show();
                }
                return;
            }
            if (this.state === GameState.FIXED_CAMERA) {
                if (event.code === 'Escape') {
                    // Opens the menu over the free camera, which stays put:
                    // closing the dialog lands back here, and only a spawn
                    // from it (via enterSpawnMenu) leaves this state.
                    event.preventDefault();
                    // As for a flight below: the dialog's own Esc handler
                    // would otherwise close it within this same key press.
                    event.stopPropagation();
                    this.heldFixedCameraKeys.clear();
                    this.fixedCameraRates = zeroFixedCameraRates();
                    this.spawnPanel.show();
                } else if (event.key === 'F8' && event.shiftKey) {
                    event.preventDefault();
                    this.toggleWireframeDebug();
                } else if (FIXED_CAMERA_MOVE_KEYS.has(event.code)) {
                    event.preventDefault();
                    this.heldFixedCameraKeys.add(event.code);
                }
                return;
            }
            if (this.state !== GameState.PLAYER) {
                return;
            }
            if (this.handleOnFootKey(event)) {
                return;
            }
            if (this.view === PlayerViewState.FIXED && FIXED_CAMERA_MOVE_KEYS.has(event.code)) {
                // In the free camera (F3) these keys move it; the aircraft (whose
                // keyboard listens later, in the bubble phase) does not get them.
                event.preventDefault();
                event.stopPropagation();
                this.heldFixedCameraKeys.add(event.code);
                return;
            }
            if (event.code === 'Escape') {
                // Opens the menu; the dialog opening pauses the flight
                // (pauseForMenu) and closing it resumes.
                event.preventDefault();
                // The dialog attaches within this same key press (its opening
                // promises settle between listeners); without this its own Esc
                // handler, further down the dispatch, closes it straight away.
                event.stopPropagation();
                this.spawnPanel.show();
                return;
            }
            if (this.replaying && /^F[1-9]$/.test(event.key)) {
                // Picking a view by hand takes the camera off the recording.
                this.replayFollowCamera = false;
            }
            switch (event.key) {
                case 'F1': {
                    event.preventDefault();
                    this.resetOrbit();
                    if (this.view !== PlayerViewState.COCKPIT_FRONT) {
                        this.setCockpitFrontView();
                    } else if (this.player.weaponsTarget) {
                        // Second F1 in cockpit toggles padlock on the current target.
                        this.setCockpitPadlock(!this.cockpitPadlock);
                    }
                    break;
                }
                case 'F2': {
                    event.preventDefault();
                    this.resetOrbit();
                    this.cycleExteriorSubject();
                    break;
                }
                // F3-F9 follow Flanker 1.5; see VIEWS_HELP for what stands in where.
                case 'F3': {
                    event.preventDefault();
                    // Free camera, starting from wherever the current view is.
                    this.setFreeCameraView();
                    break;
                }
                case 'F4': {
                    // Shift+F4 (replay) was taken above.
                    event.preventDefault();
                    this.resetOrbit();
                    this.setChaseView();
                    break;
                }
                case 'F5': {
                    event.preventDefault();
                    this.resetOrbit();
                    this.setTargetViewFrom(false);
                    break;
                }
                case 'F6': {
                    event.preventDefault();
                    this.resetOrbit();
                    this.setAiChaseView();
                    break;
                }
                case 'F7': {
                    event.preventDefault();
                    this.resetOrbit();
                    this.setTowerView();
                    break;
                }
                case 'F8': {
                    event.preventDefault();
                    if (event.shiftKey) {
                        this.toggleWireframeDebug();
                    } else {
                        this.resetOrbit();
                        this.setTargetViewFrom(true);
                    }
                    break;
                }
                case 'F9': {
                    // Shift+F9 (World tab) was taken above.
                    event.preventDefault();
                    this.resetOrbit();
                    this.setCarrierOverSternView();
                    break;
                }
                case 'F12': {
                    // Shift+F12 only: plain F12 opens the terrain view, above.
                    event.preventDefault();
                    this.toggleShowcaseView();
                    break;
                }
            }

            if (event.code === 'KeyV') {
                event.preventDefault();
                this.player.setForceVectorsEnabled(!this.player.forceVectorsEnabled);
            } else if (event.code === 'KeyN') {
                // Wing sweep: AUTO (Mach schedule) -> SPREAD -> SWEPT. Visual only.
                event.preventDefault();
                this.player.cycleWingSweepMode();
            } else if (event.code === 'KeyM') {
                // The tactical MFD's map page: the cover rasters under the scope.
                event.preventDefault();
                this.cockpit?.setMovingMapEnabled(!this.cockpit.movingMapEnabled);
            } else if (event.code === 'Tab') {
                if (event.repeat) {
                    return;
                }
                event.preventDefault();
                this.debugEmitDebris();
            } else if (event.code === 'Numpad5') {
                event.preventDefault();
                this.resetOrbit();
            } else if (event.code === 'NumpadEnter' && this.isF2ExteriorView()) {
                event.preventDefault();
                this.toggleExteriorEnemyLock();
            } else if (event.code === 'NumpadEnter' && this.view === PlayerViewState.COCKPIT_FRONT) {
                event.preventDefault();
                if (this.player.weaponsTarget) {
                    this.setCockpitPadlock(!this.cockpitPadlock);
                }
            } else if (event.code in NUMPAD_ORBIT_DIR || event.code in NUMPAD_ZOOM_DIR) {
                event.preventDefault();
                this.heldOrbitKeys.add(event.code);
            }
        }, { capture: true });

        // On foot, a right-click on the view opens the pilot's menu (helmet on or off).
        document.addEventListener('contextmenu', (event: MouseEvent) => {
            if (!this.onFoot || this.state !== GameState.PLAYER || !(event.target instanceof HTMLCanvasElement)) {
                return;
            }
            event.preventDefault();
            this.openOnFootMenu(event.clientX, event.clientY);
        });
        document.addEventListener('pointerdown', (event: PointerEvent) => {
            if (this.onFootMenu && !(event.target instanceof Node && this.onFootMenu.contains(event.target))) {
                this.closeOnFootMenu();
            }
        }, { capture: true });

        // A click on a pilot takes them over: one standing aboard, or your own in the cockpit (climbs out).
        document.addEventListener('pointerdown', (event: PointerEvent) => {
            this.pilotClickDown = event.button === 0 && event.target instanceof HTMLCanvasElement
                ? { x: event.clientX, y: event.clientY } : undefined;
        });
        document.addEventListener('pointerup', (event: PointerEvent) => {
            const down = this.pilotClickDown;
            this.pilotClickDown = undefined;
            if (!down || event.button !== 0 || Math.hypot(event.clientX - down.x, event.clientY - down.y) > PILOT_CLICK_SLOP_PX) {
                return;
            }
            this.clickPilot(event.clientX, event.clientY);
        });
        // A click on a lift, a lift door or a button on the box beside one sends it the other way.
        document.addEventListener('pointerdown', (event: PointerEvent) => {
            this.machineClickDown = event.button === 0 && event.target instanceof HTMLCanvasElement
                ? { x: event.clientX, y: event.clientY } : undefined;
        });
        document.addEventListener('pointerup', (event: PointerEvent) => {
            const down = this.machineClickDown;
            this.machineClickDown = undefined;
            if (!down || event.button !== 0 || Math.hypot(event.clientX - down.x, event.clientY - down.y) > PILOT_CLICK_SLOP_PX) {
                return;
            }
            if (this.pilotAt(event.clientX, event.clientY) !== undefined) return;
            const machine = this.machineAt(event.clientX, event.clientY);
            if (machine) this.carrierMachinery?.toggle(machine);
        });

        document.addEventListener('keyup', (event: KeyboardEvent) => {
            this.heldOrbitKeys.delete(event.code);
            this.heldFixedCameraKeys.delete(event.code);
            this.heldWalkKeys.delete(event.code);
            this.heldDriveKeys.delete(event.code);
        });

        window.addEventListener('blur', () => {
            this.heldWalkKeys.clear();
            this.heldDriveKeys.clear();
            this.heldOrbitKeys.clear();
            this.heldFixedCameraKeys.clear();
            this.clearShowcasePickingState();
        });

        document.addEventListener('mousemove', (event: MouseEvent) => {
            this.updateShowcasePointerFromEvent(event);
            this.onCoverTooltipMove(event);
            if (event.target instanceof HTMLCanvasElement) {
                // A hand over a pilot you can take over.
                const cursor = event.buttons === 0 && (this.pilotAt(event.clientX, event.clientY) !== undefined
                    || this.machineAt(event.clientX, event.clientY) !== undefined) ? 'pointer' : '';
                if (event.target.style.cursor !== cursor) event.target.style.cursor = cursor;
            }
        });
        document.addEventListener('mousedown', (event: MouseEvent) => {
            if (event.button !== 0 || this.view !== PlayerViewState.SHOWCASE) {
                return;
            }
            this.showcasePointerDown = true;
            this.updateShowcasePointerFromEvent(event);
        });
        document.addEventListener('mouseup', (event: MouseEvent) => {
            if (event.button !== 0) {
                return;
            }
            this.showcasePointerDown = false;
            this.clearShowcaseHighlight();
        });

        document.addEventListener('keypress', (event: KeyboardEvent) => {
            if (!isOverlayKeyEvent(event) && this.state === GameState.PLAYER) {
                switch (event.key) {
                    case '4': {
                        if (this.player.weaponsTarget) {
                            this.setTargetView();
                        }
                        break;
                    }
                    case 'k': {
                        // Deck crew: rig the barricade, or strike it.
                        this.barricade?.toggle();
                        break;
                    }
                }
            } else if (this.state === GameState.SPAWN_MENU) {
                switch (event.key) {
                    case '1': {
                        void this.beginFlight('approach');
                        break;
                    }
                    case '2': {
                        void this.beginFlight('runway');
                        break;
                    }
                    case '3': {
                        void this.beginFlight('headon');
                        break;
                    }
                    case '4': {
                        void this.beginFlight('carrier');
                        break;
                    }
                    case '5': {
                        void this.beginFlight('carrierTakeoff');
                        break;
                    }
                    case '6': {
                        void this.beginFlight('highAlt');
                        break;
                    }
                    case '7': {
                        void this.beginFlight('space');
                        break;
                    }
                    case '8': {
                        void this.beginFlight('carrierBarricade');
                        break;
                    }
                    case '9': {
                        void this.beginFlight('closeWing');
                        break;
                    }
                    case '0': {
                        void this.beginFlight('carrierHangar');
                        break;
                    }
                    case 'r': {
                        void this.beginFlight('carrierReadyRoom');
                        break;
                    }
                }
            }

            switch (event.key) {
                case 'n': {
                    // Quick day/night flip: jumps the time-of-day setting between
                    // the default afternoon sun and midnight.
                    // By the clock, not the light: a polar winter's afternoon is dark.
                    const hours = this.configService.daytime.getActive();
                    this.configService.daytime.setActive(hours > 6 && hours < 18 ? 0 : DEFAULT_SUN_HOURS);
                    break;
                }
            }
        });
    }

    private leaveShowcaseIfActive() {
        if (this.view !== PlayerViewState.SHOWCASE) {
            return;
        }
        this.player.setShowcaseMode(false);
        this.player.setSimulationPaused(false);
        this.scene.setRenderFilter(undefined);
        this.viewBeforeShowcase = null;
        this.clearShowcasePickingState();
    }

    /**
     * The map mode (F12): the fixed camera turns straight down through a long
     * lens, the sky's altitude effects go, and the map's own input
     * (mapView.ts) drives the camera. Everything it changes is put back by
     * {@link exitMapView}; the MapView and the waypoint editor are built the
     * first time and kept, so a reopened map has the mission as it was.
     */
    private enterMapView(search: string = location.search): void {
        const fixed = this.fixedCameraUpdater;
        setCoverUnderlay(true);
        this.materials.setFog(FogQuality.NONE);
        for (const e of [this.cloudField, this.cirrusField]) {
            if (e) {
                e.enabled = false;
            }
        }
        setMapLod(true);
        setLeafCoverFromM(1e9);
        // The map is always at noon, whatever the flight's time of day. Set
        // here, not through config.daytime, whose listener saves the setting.
        setSunTime(MAP_SUN_HOURS);
        this.refreshDaytimePalette();
        this.updateSunEntity();
        setBuildingsAtOnce(true);
        this.mapSaved = {
            shading: this.configService.terrainShading.getActive(),
            budget: this.configService.triangleBudget.getActive(),
            perfHud: this.perfHud?.enabled ?? false,
        };
        // Smooth shading reads better as a map: the slopes as relief, not
        // facets. Not saved, like the budget below.
        this.configService.terrainShading.setActive(TerrainShading.SMOOTH);
        // Leaves held further out (setMapLod) cost triangles: at the flight
        // budget a wide map merged patches of them back into flat parents,
        // squares that came and went. Not saved: only the settings dialog
        // writes this setting, and the map never opens it.
        this.configService.triangleBudget.setActive(
            Math.max(this.configService.triangleBudget.getActive(), MAP_TRIANGLE_BUDGET));
        SPACE_FOG.scale = 0;
        if (this.perfHud) {
            this.perfHud.enabled = false;
        }
        // The flight's aircraft (or the boot's, parked at the base) waits
        // hidden; the map marks where it is instead.
        this.player.enabled = false;
        const route = this.cameraRoute;
        this.mapCentre = route ? { lat: route.lat, lon: route.lon } : { ...this.playArea.origin };
        const basis = () => this.planetTerrain.basis;
        const map = this.mapViewKept ??= new MapView({
            container: document.getElementById('container')!,
            camera: this.playerCamera.main,
            // In the centre's own east/north, which is how the camera looks
            // at it: the scene's axes lean away from those far from the
            // frame's origin, and the ground slid off the cursor.
            pan: (dx, dz) => {
                const c = this.mapCentre;
                const g = geodeticOnSurfaceAtEnu(makeEnuBasis(c.lat, c.lon, 0), dx, -dz);
                c.lat = g.lat;
                c.lon = g.lon;
            },
            setCentre: (lat, lon) => {
                this.mapCentre.lat = lat;
                this.mapCentre.lon = lon;
            },
            centre: () => geodeticToWorld(basis(), this.mapCentre.lat, this.mapCentre.lon, 0),
            worldOf: (lat, lon, heightM = 0) => geodeticToWorld(basis(), lat, lon, heightM),
            geodeticOf: (x, z) => geodeticOnSurfaceAtEnu(basis(), x, -z),
            writeRoute: (lat, lon) => writeCameraRouteToLocation({
                lat, lon, altM: fixed.getPosition(this._fixedCameraPos).y, headingDeg: 0, pitchDeg: -89,
            }),
            groundAt: (px, py) => this.mapGroundAt(px, py),
        });
        map.open(search);
        this.mapView = map;
        this.mapDetailScale = 1;
        this.mapDetailFloor = 1;
        this.mapDetailView = -1;
        this.placeMapCamera();
        if (!this.missionEditor) {
            // The waypoint editor: its panel in the left pane, its routes over the map.
            const editor = this.missionEditor = new MissionEditor({
                aircraft: this.aircraftRegistry.offered().map(d => ({
                    id: d.id, name: d.name, model: d.modelName, livery: d.liveryName, pylons: pylonsOf(d),
                })),
                defaultAircraftId: this.currentDef.id,
                area: this.playArea.area.name,
                centre: () => ({ ...this.mapCentre }),
                runwayEndAt: (lat, lon) => this.runwayEndAt(lat, lon),
                runwayEnds: () => this.runwayEnds(),
                fly: (id, mission) => {
                    this.missionCache.set(id, mission);
                    this.missionToFly = id;
                    this.navigateApp(missionUrl(id));
                },
            });
            this.loadoutPreview = new LoadoutPreview(
                this.models, document.getElementById('container')!);
            this.scene.add(this.loadoutPreview);
            editor.units.set(this.configService.unitSystem.getActive());
            this.configService.unitSystem.addChangeListener(units => editor.units.set(units));
            this.missionOverlay = new MissionOverlay(
                map, editor, this.playerCamera.main, () => this.chartAirfields);
            this.missionPanelHost = document.body.appendChild(document.createElement('rfs-mission-panel'));
            void mountMissionPanel(this.missionPanelHost, editor);
        }
        this.missionOverlay?.setShown(true);
        if (this.missionPanelHost) {
            this.missionPanelHost.style.display = '';
        }
    }

    /** The map is what the page shows: open, and not standing aside for the loadout view. */
    private get mapDrawn(): boolean {
        return this.mapView !== undefined && !this.loadoutPreview?.active;
    }

    /**
     * Follow the editor's loadout tab: show the selected flight's aircraft at
     * its start in place of the map while it is open, the map again after.
     */
    private syncLoadoutPreview(): void {
        const preview = this.loadoutPreview;
        const editor = this.missionEditor;
        if (!preview || !editor) {
            return;
        }
        preview.selectedPylon = editor.selectedPylon();
        preview.selectTwin = editor.symmetric();
        const f = editor.previewFlight();
        if (f === this.loadoutPreviewOf) {
            return;
        }
        this.loadoutPreviewOf = f;
        if (!f) {
            this.setLoadoutPreviewLook(false);
            preview.hide();
            return;
        }
        const def = this.aircraftRegistry.get(f.aircraftId) ?? this.currentDef;
        void (async () => {
            await this.preloadAircraftModels(def);
            const pose = await this.missionPose(f.start, def, 0);
            // Superseded by a later edit, or the tab or map closed meanwhile.
            if (this.loadoutPreviewOf !== f || !this.mapView) {
                return;
            }
            if (!pose) {
                editor.status.set(`No runway ${f.start.kind === 'runway' ? f.start.designator : ''} here to stand the aircraft on.`);
                return;
            }
            preview.show(def, { position: pose.position, heading: pose.heading }, f.loadout);
            this.setLoadoutPreviewLook(true);
        })();
    }

    /** True while the scene is drawn as the game draws it, for the loadout view. */
    private loadoutPreviewLook = false;

    /**
     * The game's own look for the loadout view, or the map's back: what
     * {@link enterMapView} turns off for the map, put back while it shows.
     */
    private setLoadoutPreviewLook(on: boolean): void {
        if (on === this.loadoutPreviewLook) {
            return;
        }
        this.loadoutPreviewLook = on;
        const camera = this.playerCamera.main;
        this.mapView?.setSuspended(on);
        this.missionOverlay?.setShown(!on && this.mapView !== undefined);
        setCoverUnderlay(!on);
        setMapLod(!on);
        setMapDetailScale(on ? 1 : this.mapDetailScale);
        setLeafCoverFromM(on ? undefined : 1e9);
        this.materials.setFog(on ? this.configService.techProfiles.getActive().fogQuality : FogQuality.NONE);
        // Only the aircraft, on black: no terrain, sky or weather round it.
        const preview = this.loadoutPreview;
        this.scene.setRenderFilter(on && preview ? entity => entity === preview : undefined);
        if (on) {
            ATMOSPHERE_SHELL_UNIFORMS.uMapMode.value = 0;
            this.fixedCameraUpdater.setStraightDown(undefined);
            restoreMainCameraParameters(camera);
        }
    }

    /** The loadout view's camera (the canvas is the pane right of the editor, as for the map). */
    private placeLoadoutPreviewCamera(): void {
        const pose = this.loadoutPreview!.cameraPose(this._fixedCameraPos, this.playerCamera.main);
        this.fixedCameraUpdater.setPose(pose.position, pose.headingDeg, pose.pitchDeg);
    }

    /** Undo {@link enterMapView}; the caller decides what the game does next. */
    private exitMapView(): void {
        const map = this.mapView;
        if (!map) {
            return;
        }
        this.loadoutPreview?.hide();
        this.setLoadoutPreviewLook(false);
        this.loadoutPreviewOf = undefined;
        this.mapView = undefined;
        map.close();
        this.missionOverlay?.setShown(false);
        if (this.missionPanelHost) {
            this.missionPanelHost.style.display = 'none';
        }
        setCoverUnderlay(false);
        setMapLod(false);
        setMapDetailScale(1);
        this.mapDetailScale = 1;
        setLeafCoverFromM(undefined);
        setSunTime(this.configService.daytime.getActive());
        this.refreshDaytimePalette();
        this.updateSunEntity();
        setBuildingsAtOnce(false);
        this.materials.setFog(this.configService.techProfiles.getActive().fogQuality);
        const saved = this.mapSaved;
        if (saved) {
            this.configService.terrainShading.setActive(saved.shading);
            this.configService.triangleBudget.setActive(saved.budget);
            if (this.perfHud) {
                this.perfHud.enabled = saved.perfHud;
            }
            this.mapSaved = undefined;
        }
        // The clouds and SPACE_FOG are set again each frame from the altitude.
        ATMOSPHERE_SHELL_UNIFORMS.uMapMode.value = 0;
        this.fixedCameraUpdater.setStraightDown(undefined);
        restoreMainCameraParameters(this.playerCamera.main);
        this.player.enabled = true;
    }

    /**
     * Open the map over whatever the game is doing: a flight is paused, AI
     * and all, and comes back where it was when the map closes. `search` and
     * `hash` are the map's URL, the router navigation's (applyRoute).
     */
    private openMap(search: string, hash: string): void {
        if (this.mapView) {
            return;
        }
        // A replay's branch of update() returns before the map camera is placed.
        this.stopReplay();
        this.leaveShowcaseIfActive();
        this.mapReturn = { state: this.state, view: this.view, route: this.cameraRoute };
        // A spawn's hold still running would keep update(), and so the map, still.
        this.streamHoldToken++;
        this.streamHeld = false;
        void fadeOutBootProgress();
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        const route = parseCameraRoute(search, hash);
        if (route) {
            this.enterFixedCamera(route);
        } else {
            this.player.setSimulationPaused(true);
        }
        this.enterMapView(search);
    }

    /** Close the map, and with `restore` go back to what it was opened over. */
    private async closeMap(restore: boolean): Promise<void> {
        if (!this.mapView) {
            return;
        }
        this.exitMapView();
        const back = this.mapReturn;
        this.mapReturn = undefined;
        if (!restore) {
            return;
        }
        if (back?.state === GameState.PLAYER) {
            await this.resumeFlight(back.view);
        } else if (back?.state === GameState.FIXED_CAMERA && back.route) {
            this.enterFixedCamera(back.route);
        } else {
            // Loaded as the map, or opened over the menu: the boot's parked aircraft and the menu.
            this.enterSpawnMenu();
        }
    }

    /**
     * Fly on from where the map paused the flight. The map may have looked
     * far away and had the terrain around the aircraft evicted: stream it
     * back under the blur, as a respawn does, then count down.
     */
    private async resumeFlight(view: PlayerViewState): Promise<void> {
        this.state = GameState.PLAYER;
        const p = this.player.position;
        // The map may have left the frame's origin under its own camera.
        this.streamHeld = true;
        if (this.isRebaseDistance(p.x, p.z)) {
            await this.quietForRebase();
            this.maybeRebase();
        }
        this.restoreView(view);
        const resident = this.isSeedAreaResident(p.x, p.z, 'approach');
        if (!resident) {
            setBootStreaming(0, 'Loading terrain...');
            await this.preloadTerrainAroundPlane(p.x, p.z, 'approach',
                f => setBootStreaming(RESPAWN_PRELOAD_SHARE * f, `Loading terrain... ${Math.floor(100 * f)}%`));
        }
        // Unpaused first: the hold pauses for itself and resumes on "Go".
        this.player.setSimulationPaused(false);
        void this.holdUntilStreamed(!resident);
    }

    /** Fly `mission` from the map's editor (or Back / Forward onto its URL), in this page. */
    private async flyMission(id: string, mission: Mission): Promise<void> {
        this.missionCache.set(id, mission);
        if (mission.area && mission.area !== this.playArea.area.name) {
            // Another area's terrain is a new origin and new scenery: still a reload.
            updateSettings({ terrainArea: mission.area });
            window.location.reload();
            return;
        }
        await this.closeMap(false);
        this.setCockpitFrontView();
        const settings = loadSettings();
        const player = mission.flights.find(f => f.control === 'player');
        if (player) {
            this.selectAircraftById(player.aircraftId, settings.aircraftId);
        }
        await this.beginFlight(settings.spawnMode, player ? { lat: player.start.lat, lon: player.start.lon } : undefined);
        await this.startMission(mission, id);
    }

    /** A mission by id, from this session's cache or the dev server; undefined when it cannot be had. */
    private async missionById(id: string): Promise<Mission | undefined> {
        const cached = this.missionCache.get(id);
        if (cached) {
            return cached;
        }
        try {
            const m = await loadMission(id);
            this.missionCache.set(id, m);
            return m;
        } catch (err) {
            console.error(`Mission ${id} could not be loaded`, err);
            return undefined;
        }
    }

    /** Go to another of the page's routes through the router; a page load if it never started. */
    private navigateApp(url: string): void {
        if (this.nav) {
            this.nav.navigate(url);
        } else {
            window.location.assign(url);
        }
    }

    /**
     * Move the game to a router navigation's URL: F12, Fly, Back or Forward.
     * The map opens over the flight or closes back onto it; a mission URL
     * whose mission is not the one in the air (or was just flown from the
     * editor) flies it; within one page a changed camera route (an edited
     * `#@lat,lon`) moves the camera there.
     */
    private async applyRoute(url: string): Promise<void> {
        const { search, hash } = splitAppUrl(url);
        const next = parseAppRoute(search);
        const route = parseCameraRoute(search, hash);
        if (next.map) {
            if (!this.mapView) {
                this.openMap(search, hash);
            } else if (route) {
                this.mapCentre = { lat: route.lat, lon: route.lon };
            }
            return;
        }
        const fly = this.missionToFly;
        this.missionToFly = undefined;
        if (next.mission && (next.mission !== this.missionId || next.mission === fly)) {
            const m = await this.missionById(next.mission);
            if (m) {
                await this.flyMission(next.mission, m);
                return;
            }
        }
        if (this.mapView) {
            await this.closeMap(true);
            return;
        }
        const here = this.cameraRoute;
        if (route && !(here && Math.abs(route.lat - here.lat) < 1e-6 && Math.abs(route.lon - here.lon) < 1e-6
            && Math.abs(route.altM - here.altM) < 1)) {
            this.enterFixedCamera(route);
        }
    }

    /** Stop the mission in the air, if any: its AI flights leave and the player's cue goes. */
    private endMission(): void {
        if (!this.mission) {
            return;
        }
        for (const ai of this.missionAircraft) {
            ai.enabled = false;
            this.combatSim.setRoute(ai.simId, null);
            this.combatSim.setEnabled(ai.simId, false);
        }
        this.combatSim.setRoute(PLAYER_SIM_ID, null);
        this.missionTakeoffs = [];
        this.missionPlayer = undefined;
        this.player.waypointCue = undefined;
        this.player.setLoadout(this.currentDef, undefined);
        this.mission = undefined;
        this.missionId = undefined;
    }

    /**
     * The runway end a click on the map means: on or beside a runway, the end
     * nearer the click - the threshold a take-off rolls from or a landing
     * touches down after.
     */
    /** Every runway end loaded around the map, both designators of each runway. */
    private runwayEnds(): RunwayEnd[] {
        const basis = this.planetTerrain.basis;
        return this.sceneRunways.flatMap(r => {
            const mid = geodeticOnSurfaceAtEnu(basis, r.center.x, -r.center.z);
            return r.ref.split('/').filter(d => d).map(designator =>
                ({ airfield: runwayKey(r), designator, lat: mid.lat, lon: mid.lon }));
        });
    }

    private runwayEndAt(lat: number, lon: number): RunwayEnd | undefined {
        const basis = this.planetTerrain.basis;
        const p = geodeticToWorld(basis, lat, lon, 0);
        let best: RunwayEnd | undefined;
        let bestAcross = Infinity;
        for (const r of this.sceneRunways) {
            const fwd = headingForward(r.heading);
            const dx = p.x - r.center.x;
            const dz = p.z - r.center.z;
            const along = dx * fwd.x + dz * fwd.z;
            const across = Math.abs(dx * fwd.z - dz * fwd.x);
            if (across > Math.max(150, r.halfWidth * 3) || Math.abs(along) > r.halfLength + 500 || across >= bestAcross) {
                continue;
            }
            // Landing on the low designator flies along `heading`, from the end behind the centre.
            const [low, high] = r.ref.split('/');
            const mid = geodeticOnSurfaceAtEnu(basis, r.center.x, -r.center.z);
            best = { airfield: runwayKey(r), designator: along < 0 || !high ? low : high, lat: mid.lat, lon: mid.lon };
            bestAcross = across;
        }
        return best;
    }

    /**
     * Fly a mission: the player from its flight's start, every AI flight
     * spawned with its aircraft and handed its route (AiFlightPhase.WAYPOINT).
     * AI flights sharing a runway end line up one behind another and roll
     * MISSION_TAKEOFF_GAP_S apart, the one furthest down the runway first.
     */
    private async startMission(m: Mission, id: string): Promise<void> {
        this.mission = m;
        this.missionId = id;
        // Only the mission's flights: the free flight's wingman and opponent
        // fly the player's airframe and passed for flights ignoring theirs.
        this.clearOtherAircraft();
        const endKey = (f: Flight) => f.start.kind === 'runway' ? `${f.start.airfield}/${f.start.designator}` : '';
        const onEnd = new Map<string, number>();
        for (const f of m.flights) {
            onEnd.set(endKey(f), (onEnd.get(endKey(f)) ?? 0) + 1);
        }
        const slot = new Map<string, number>();
        // Friendly flights fight only when the mission has someone to fight.
        const hostiles = m.flights.some(f => f.control === 'ai' && f.side === 'hostile');
        let pool = 0;
        for (const f of m.flights) {
            const key = endKey(f);
            const k = slot.get(key) ?? 0;
            slot.set(key, k + 1);
            const def = (f.control === 'player' ? this.currentDef : this.aircraftRegistry.get(f.aircraftId))
                ?? this.currentDef;
            const back = (onEnd.get(key)! - 1 - k) * MISSION_RUNWAY_SPACING_M;
            const pose = await this.missionPose(f.start, def, back);
            if (!pose) {
                console.warn(`Mission flight ${f.name}: no runway ${f.start.kind === 'runway' ? key : ''} here`);
                continue;
            }
            const route = await this.missionRoute(f);
            if (f.control === 'player') {
                // Flown in the game's aircraft: the stores go on when that is the flight's airframe (any livery).
                const chosen = this.aircraftRegistry.get(f.aircraftId);
                const sameAirframe = chosen !== undefined
                    && (chosen.modelName ?? chosen.name) === (def.modelName ?? def.name);
                this.player.setLoadout(def, sameAirframe ? f.loadout : undefined);
                this.player.reset(pose.position, pose.heading, {
                    velocity: pose.velocity, throttle: pose.throttle ?? 0, airborne: pose.airborne ?? false,
                });
                this.combatSim.setRoute(PLAYER_SIM_ID, route);
                this.missionPlayer = { flight: f, next: 0 };
                continue;
            }
            if (pool >= MAX_FLIGHTS) {
                break;
            }
            await this.preloadAircraftModels(def);
            const simId = `mf${pool}`;
            const hostile = f.side === 'hostile';
            const faction = hostile ? Faction.ENEMY : Faction.PLAYER;
            const pilot = missionPilotOptions(f);
            let ai = this.missionAircraft[pool];
            if (ai) {
                ai.loadAircraft(def);
                if (ai.faction !== faction) {
                    ai.setFaction(faction);
                }
                // Before the route: a rebuilt pilot is handed the sim's route.
                this.combatSim.setPilotOptions(simId, pilot);
                ai.respawn(pose);
            } else {
                ai = new AiAircraftEntity(this.models, def, this.combatSim, simId, faction, pose,
                    this.materials, PLAYER_GUN, pilot);
                ai.setGroundHeightAt((x, z) => this.drawnGroundHeightAt(x, z));
                if (this.wreckField) ai.setWreckField(this.wreckField);
                this.scene.add(ai);
                this.missionAircraft.push(ai);
            }
            ai.setLoadout(def, f.loadout);
            // loadAircraft's config swap clears the sim's collision mesh, and a
            // new slot never had a barricade hull: push both, as for the player.
            this.pushAircraftMeshes(simId, def);
            this.combatSim.setRoute(simId, route);
            if (hostile || hostiles) {
                this.combatSim.setTargetFaction(simId, hostile ? Faction.PLAYER : Faction.ENEMY);
            } else {
                this.combatSim.setTarget(simId, null);
            }
            if (pose.airborne) {
                this.combatSim.setPhase(simId, AiFlightPhase.WAYPOINT);
            } else {
                this.combatSim.setPhase(simId, AiFlightPhase.GROUND_IDLE);
                this.missionTakeoffs.push({ simId, at: this.missionClock + k * MISSION_TAKEOFF_GAP_S });
            }
            pool++;
        }
    }

    /** Where and how a flight starts: on a runway end `back` metres short of the usual spot, or in the air. */
    private async missionPose(
        e: FlightEndpoint, def: FlyableAircraftDef, back: number,
    ): Promise<AiAircraftSpawn | undefined> {
        const basis = this.planetTerrain.basis;
        if (e.kind === 'air') {
            const p = geodeticToWorld(basis, e.lat, e.lon, this.missionMslM(e));
            // A compass bearing, clockwise from north; scene heading PI is north.
            const heading = Math.PI - THREE.MathUtils.degToRad(e.headingDeg);
            return {
                position: new THREE.Vector3(p.x, p.y, p.z), heading, airborne: true, throttle: 0.8,
                velocity: headingForward(heading).multiplyScalar(e.speedMps),
            };
        }
        const near = geodeticToWorld(basis, e.lat, e.lon, 0);
        await this.buildAirfieldsNear(near.x, near.z);
        const r = this.missionRunway(e);
        if (!r) {
            return undefined;
        }
        const heading = e.designator === r.ref.split('/')[0] ? r.heading : r.heading + Math.PI;
        const fwd = headingForward(heading);
        // From the threshold the take-off rolls away from, the line-up spot and then back along the runway.
        const fromCentre = -r.halfLength + Math.max(60, MISSION_LINEUP_M + back);
        const x = r.center.x + fwd.x * Math.min(fromCentre, r.halfLength - 200);
        const z = r.center.z + fwd.z * Math.min(fromCentre, r.halfLength - 200);
        const rest = def.flight ? fm2GroundRestHeight(def.flight) : PLANE_DISTANCE_TO_GROUND;
        return {
            position: new THREE.Vector3(x, this.groundHeightAt(x, z) + rest, z), heading,
            airborne: false, throttle: 0, velocity: new THREE.Vector3(),
        };
    }

    /** A flight's waypoints in the scene frame, for the worker (which re-bases them with the scene). */
    private async missionRoute(f: Flight): Promise<AiRoute> {
        const basis = this.planetTerrain.basis;
        const end = f.land;
        const at = end && geodeticToWorld(basis, end.lat, end.lon, 0);
        let land: AiRoute['land'] = at && { x: at.x, z: at.z };
        if (land && end?.kind === 'runway') {
            await this.buildAirfieldsNear(land.x, land.z);
            const r = this.missionRunway(end);
            // The end picked: landing on the high designator is the runway turned round.
            if (r) {
                land = { ...land, heading: end.designator === r.ref.split('/')[0] ? r.heading : r.heading + Math.PI };
            }
        }
        return {
            points: f.waypoints.map(w => {
                const p = geodeticToWorld(basis, w.lat, w.lon, this.missionMslM(w));
                return { x: p.x, y: p.y, z: p.z, speed: w.speedMps };
            }),
            next: 0,
            land,
        };
    }

    /**
     * A mission point's altitude above sea level. AGL is taken over the DEM
     * at the point itself (sea counts as 0) - the leg is flown level at the
     * MSL that makes, not terrain-following.
     */
    private missionMslM(p: { lat: number; lon: number; altM: number; altRef?: AltitudeRef }): number {
        if (p.altRef !== 'agl') {
            return p.altM;
        }
        const g = geodeticToWorld(this.planetTerrain.basis, p.lat, p.lon, 0);
        return Math.max(0, this.planetTerrain.heights.geodeticHeightAtWorld(g.x, g.z)) + p.altM;
    }

    private missionRunway(e: FlightEndpoint & { kind: 'runway' }): SceneRunway | undefined {
        return this.sceneRunways.find(s => runwayKey(s) === e.airfield && s.ref.split('/').includes(e.designator));
    }

    /** Per frame while flying: AI flights rolling in turn, and the player's waypoint cue. */
    private updateMission(delta: number): void {
        this.missionClock += delta;
        if (this.missionTakeoffs.length > 0) {
            this.missionTakeoffs = this.missionTakeoffs.filter(t => {
                if (this.missionClock < t.at) {
                    return true;
                }
                this.combatSim.setPhase(t.simId, AiFlightPhase.TAKEOFF_ROLL);
                return false;
            });
        }
        const mp = this.missionPlayer;
        if (!mp) {
            return;
        }
        const w = mp.flight.waypoints[mp.next];
        if (!w) {
            const land = mp.flight.land;
            this.player.waypointCue = land?.kind === 'runway' ? `LAND ${land.designator}` : undefined;
            return;
        }
        // Geodetic every frame, so a re-base cannot leave it pointing at the old frame.
        const p = geodeticToWorld(this.planetTerrain.basis, w.lat, w.lon, 0, this._missionPoint);
        const dx = p.x - this.player.position.x;
        const dz = p.z - this.player.position.z;
        const dist = Math.hypot(dx, dz);
        // The capture radius the AI flies by (AiPilot.doWaypoint).
        const v = Math.max(50, this.player.velocityVector.length());
        if (dist < Math.max(400, 0.5 * v * v / 9.81)) {
            mp.next++;
            return;
        }
        const bearing = Math.round((540 - THREE.MathUtils.radToDeg(Math.atan2(dx, dz))) % 360);
        this.player.waypointCue = `WP${mp.next + 1} ${String(bearing).padStart(3, '0')} ${(dist / 1852).toFixed(1)}NM`;
    }

    /**
     * Hold the map camera over its centre, at the height its zoom asks for.
     *
     * The centre is kept as latitude and longitude, and the camera is put on
     * the true vertical there and turned to look down it: the scene's own
     * vertical leans away from it by degrees far from the frame's origin, and
     * a camera stood up along that would look at the wrong place - and carry
     * the next re-base (maybeRebase, read off the camera) there with it.
     */
    private placeMapCamera(): void {
        const map = this.mapView!;
        const { lat, lon } = this.mapCentre;
        const basis = this.planetTerrain.basis;
        const ground = geodeticToWorld(basis, lat, lon, 0, this._fixedCameraPos);
        const groundAlt = Math.max(0, this.planetTerrain.heightAtWorld(ground.x, ground.z) - ground.y);
        const above = map.cameraHeightAboveGround();
        // Tilted, the camera swings south round the centre at the same
        // distance, so the scale there holds; straight down it is right above.
        const localToScene = enuFrameRotation(makeEnuBasis(lat, lon, 0), basis);
        const tilt = map.tiltRad;
        const groundPoint = geodeticToWorld(basis, lat, lon, groundAlt);
        this.mapGround.copy(groundPoint);
        this.mapUp.set(0, 1, 0).applyQuaternion(localToScene);
        const offset = this._mapOffset.set(0, Math.cos(tilt), Math.sin(tilt))
            .multiplyScalar(above).applyQuaternion(localToScene);
        this.fixedCameraUpdater.setPosition(groundPoint.add(offset));
        this.fixedCameraUpdater.setStraightDown(localToScene, tilt);
        const camera = this.playerCamera.main;
        const near = Math.max(PLANE_DISTANCE_TO_GROUND, above * 0.02);
        if (camera.fov !== MAP_FOV_DEG || Math.abs(camera.near - near) > near * 0.1) {
            camera.fov = MAP_FOV_DEG;
            camera.near = near;
            camera.updateProjectionMatrix();
        }
    }

    /**
     * Keep the map's request inside the triangle budget. Over it, the budget
     * folds tiles into their parents, and which ones changes with every tile
     * that arrives: the map flickers. So once streaming has gone quiet, a
     * view that needed folding asks for a coarser cut, and one well under the
     * budget for a finer one - but never finer than a scale that has already
     * overflowed for this view. The count does not move smoothly with the
     * scale (a leaf holds several times its parent's triangles), so without
     * that floor the two rules took turns, a level flip every second.
     */
    private fitMapDetail(): void {
        const now = performance.now();
        if (now - this.mapDetailCheckMs < MAP_DETAIL_CHECK_MS) {
            return;
        }
        this.mapDetailCheckMs = now;
        const s = this.planetTerrain.stats;
        if (s.queued > 0 || s.inflight > 0 || s.pendingUploads > 0) {
            return;
        }
        const view = this.mapView!.viewVersion;
        if (view !== this.mapDetailView) {
            this.mapDetailView = view;
            this.mapDetailFloor = 1;
        }
        const budget = this.configService.triangleBudget.getActive();
        let scale = this.mapDetailScale;
        if (s.coarsenedTiles > 0 || s.triangleBudgetHit) {
            scale = Math.min(MAP_DETAIL_SCALE_MAX, scale * MAP_DETAIL_STEP);
            this.mapDetailFloor = scale;
        } else if (s.triangles < budget * MAP_DETAIL_FINER_BELOW && scale > this.mapDetailFloor) {
            scale = Math.max(this.mapDetailFloor, scale / MAP_DETAIL_STEP);
        }
        if (scale !== this.mapDetailScale) {
            this.mapDetailScale = scale;
            setMapDetailScale(scale);
        }
    }

    /** The map's ground plane (through its centre, square to the local up) under a CSS pixel. */
    private mapGroundAt(px: number, py: number): THREE.Vector3 | undefined {
        const container = document.getElementById('container')!;
        const camera = this.playerCamera.main;
        camera.updateMatrixWorld();
        const ndc = this._mapOffset.set(
            (px / container.clientWidth) * 2 - 1, -(py / container.clientHeight) * 2 + 1, 0.5);
        const ray = this._mapRay;
        ray.origin.copy(camera.position);
        ray.direction.copy(ndc.unproject(camera)).sub(camera.position).normalize();
        this._mapPlane.setFromNormalAndCoplanarPoint(this.mapUp, this.mapGround);
        return ray.intersectPlane(this._mapPlane, new THREE.Vector3()) ?? undefined;
    }

    private openTerrainView(): void {
        let aircraft: { lat: number; lon: number; headingDeg?: number } | undefined;
        if (this.state === GameState.PLAYER) {
            const p = this.player.position;
            const g = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
            const f = FORWARD.clone().applyQuaternion(this.player.quaternion);
            const headingDeg = (Math.atan2(f.x, -f.z) * 180 / Math.PI + 360) % 360;
            aircraft = { lat: g.lat, lon: g.lon, headingDeg };
        } else {
            const route = this.state === GameState.FIXED_CAMERA ? this.fixedCameraRoute() : this.cameraRoute;
            if (route) {
                aircraft = { lat: route.lat, lon: route.lon };
            }
        }
        const at = aircraft ?? this.playArea.origin;
        // A router navigation, not a load; applyRoute opens the map, and Back closes it onto the flight.
        this.navigateApp(mapViewUrl({ lat: at.lat, lon: at.lon, aircraft }));
    }

    private toggleShowcaseView() {
        if (this.view === PlayerViewState.SHOWCASE) {
            this.exitShowcaseView();
        } else if (!this.player.isCrashed) {
            this.enterShowcaseView();
        }
    }

    private enterShowcaseView() {
        this.beginCameraBlend(PlayerViewState.SHOWCASE);
        this.viewBeforeShowcase = this.view;
        this.resetOrbit();
        restoreMainCameraParameters(this.playerCamera.main);
        this.player.setShowcaseMode(true);
        this.player.setSimulationPaused(true);
        this.scene.setRenderFilter(entity => entity === this.player);
        this.clearShowcasePickingState();
        this.setShowcaseView();
    }

    private exitShowcaseView() {
        // The glide starts around the showcase stand, where the camera is.
        this.blendReference = {
            position: this.player.getDisplayPosition().clone(),
            quaternion: this.player.getDisplayQuaternion().clone(),
        };
        this.player.setShowcaseMode(false);
        this.player.setSimulationPaused(false);
        this.scene.setRenderFilter(undefined);
        this.resetOrbit();
        const previous = this.viewBeforeShowcase ?? PlayerViewState.COCKPIT_FRONT;
        this.viewBeforeShowcase = null;
        restoreMainCameraParameters(this.playerCamera.main);
        this.clearShowcasePickingState();
        this.restoreView(previous);
        this.blendReference = undefined;
    }

    private setShowcaseView() {
        this.view = PlayerViewState.SHOWCASE;
        this.player.exteriorView = true;
        this.cameraUpdater = this.getCameraUpdater(this.view);
        for (let i = 0; i < this.cockpitEntities.length; i++) {
            this.cockpitEntities[i].enabled = false;
        }
        for (let i = 0; i < this.exteriorEntities.length; i++) {
            this.exteriorEntities[i].enabled = false;
        }
    }

    private restoreView(view: PlayerViewState) {
        switch (view) {
            case PlayerViewState.COCKPIT_FRONT:
                this.setCockpitFrontView();
                break;
            case PlayerViewState.ON_FOOT:
                if (this.onFoot) {
                    restoreMainCameraParameters(this.playerCamera.main);
                    this.setExteriorView(view);
                } else {
                    this.setCockpitFrontView();
                }
                break;
            case PlayerViewState.EXTERIOR_BEHIND:
            case PlayerViewState.EXTERIOR_FRONT:
                this.setExteriorView(view);
                break;
            case PlayerViewState.EXTERIOR_LEFT:
            case PlayerViewState.EXTERIOR_RIGHT:
                this.setExteriorView(view);
                break;
            case PlayerViewState.TARGET_TO:
            case PlayerViewState.TARGET_FROM:
                if (this.player.weaponsTarget) {
                    this.setExteriorView(view);
                } else {
                    this.setCockpitFrontView();
                }
                break;
            case PlayerViewState.CHASE:
            case PlayerViewState.FLY_BY:
            case PlayerViewState.TOWER:
            case PlayerViewState.CARRIER_OVER_STERN:
                restoreMainCameraParameters(this.playerCamera.main);
                this.setExteriorView(view);
                break;
            case PlayerViewState.AI_CHASE:
                if (this.aiOpponent?.enabled && this.cameraUpdaters.has(view)) {
                    restoreMainCameraParameters(this.playerCamera.main);
                    this.setExteriorView(view);
                } else {
                    this.setCockpitFrontView();
                }
                break;
            case PlayerViewState.CRASHED:
                this.beginCameraBlend(view);
                this.leaveShowcaseIfActive();
                restoreMainCameraParameters(this.playerCamera.main);
                this.view = view;
                this.cameraUpdater = this.getCameraUpdater(view);
                break;
            default:
                this.setCockpitFrontView();
                break;
        }
        // The crash turned the cockpit and the exterior layers off, whatever
        // view carried on through it (transitionFromPlayerToCrashed), and it
        // runs only once: coming back from the map or the showcase must not
        // switch a live cockpit back on over the wreck.
        if (this.player.isCrashed) {
            this.player.exteriorView = true;
            for (let i = 0; i < this.cockpitEntities.length; i++) {
                this.cockpitEntities[i].enabled = false;
            }
            for (let i = 0; i < this.exteriorEntities.length; i++) {
                this.exteriorEntities[i].enabled = false;
            }
        }
    }

    private setCockpitFrontView() {
        this.beginCameraBlend(PlayerViewState.COCKPIT_FRONT);
        this.leaveShowcaseIfActive();
        restoreMainCameraParameters(this.playerCamera.main);
        this.view = PlayerViewState.COCKPIT_FRONT;
        this.cameraUpdater = this.getCameraUpdater(this.view);
        // Entering cockpit always starts unlocked; toggle padlock with F1 / Numpad Enter.
        this.setCockpitPadlock(false);
        // Gliding in, the airframe stays drawn until the camera reaches the seat.
        this.applyViewLayers(this.cameraBlend?.cockpit !== 'to');
    }

    /**
     * Draw the flight as seen from the cockpit (cockpit layers, no airframe)
     * or from outside (airframe and the exterior overlay, which the showcase,
     * the crash and a clean video export keep off).
     */
    private applyViewLayers(cockpit: boolean) {
        this.player.exteriorView = !cockpit;
        const exterior = !cockpit && !this.exportHidesOverlays && this.state !== GameState.FIXED_CAMERA
            && this.view !== PlayerViewState.SHOWCASE && this.view !== PlayerViewState.CRASHED;
        for (let i = 0; i < this.cockpitEntities.length; i++) {
            this.cockpitEntities[i].enabled = cockpit;
        }
        for (let i = 0; i < this.exteriorEntities.length; i++) {
            this.exteriorEntities[i].enabled = exterior;
        }
    }

    /**
     * F2: from any other view, behind the player; each further press moves on
     * to the next aircraft still flying, and after the last back to the player.
     */
    private cycleExteriorSubject() {
        restoreMainCameraParameters(this.playerCamera.main);
        let next: ExteriorSubject | undefined;
        if (this.isF2ExteriorView()) {
            const aircraft = this.exteriorSubjectCandidates();
            const current = this.exteriorSubject ? aircraft.indexOf(this.exteriorSubject) : -1;
            // A subject gone since the last press counts as the player: start over.
            next = this.exteriorSubject && current < 0 ? undefined : aircraft[current + 1];
        }
        this.setExteriorView(PlayerViewState.EXTERIOR_BEHIND);
        this.setExteriorSubject(next);
    }

    /**
     * The other aircraft F2 steps through, in a stable order: the flying ones
     * (scene order), then those on the carrier (the hangar run's, then the
     * parked ones in slot order).
     */
    private exteriorSubjectCandidates(): ExteriorSubject[] {
        const out: ExteriorSubject[] = [];
        for (const entity of this.scene.listByTag(ENTITY_TAGS.AIRCRAFT)) {
            if (entity instanceof AiAircraftEntity && entity.enabled && entity.isAlive()) {
                out.push(entity);
            }
        }
        if (this.hangarSpawn?.chaseTarget.isAvailable()) {
            out.push(this.hangarSpawn.chaseTarget);
        }
        out.push(...(this.parkedAircraft?.chaseTargets() ?? []));
        return out;
    }

    /** Whom the F2 view follows (undefined: the player); drops any lock, which was on the old one's line. */
    private setExteriorSubject(subject: ExteriorSubject | undefined) {
        this.clearExteriorEnemyLock();
        this.exteriorSubject = subject;
        const follow = subject ? () => this.exteriorSubjectFollowed() : undefined;
        (this.cameraUpdaters.get(PlayerViewState.EXTERIOR_BEHIND) as ExteriorFrontBehindCameraUpdater)
            .setSubject(follow);
        (this.cameraUpdaters.get(PlayerViewState.EXTERIOR_FRONT) as ExteriorFrontBehindCameraUpdater)
            .setSubject(follow);
    }

    /** The F2 subject while it is alive; after that the camera returns to the player. */
    private exteriorSubjectFollowed(): ExteriorSubject | undefined {
        const s = this.exteriorSubject;
        if (s instanceof AiAircraftEntity) {
            return s.enabled && s.isAlive() ? s : undefined;
        }
        return s?.isAvailable() ? s : undefined;
    }


    /**
     * Run the player's aircraft up from the hangar (carrierHangarSpawn.ts): the
     * player is already at take-off position 1, held and hidden there, and
     * takes over when the stand-in arrives on that very spot.
     */
    private startHangarSpawn(): void {
        const seq = this.hangarSpawn;
        if (!seq) return;
        this.player.hiddenForSequence = true;
        this.player.setSimulationPaused(true);
        seq.start(this.currentDef, {
            x: PLAYER_CARRIER_TAKEOFF_LOCAL_X,
            z: PLAYER_CARRIER_TAKEOFF_LOCAL_Z,
            heading: PLAYER_CARRIER_TAKEOFF_HEADING,
        }, () => {
            this.player.hiddenForSequence = false;
            if (this.state === GameState.PLAYER && !this.menuPaused && !this.streamHeld) {
                this.player.setSimulationPaused(false);
            }
        });
        // The camera is left alone: the player watches from whatever view they pick.
    }

    /** Called every frame: the stand-in is out, so the real aircraft stays held and unseen. */
    private holdForHangarSpawn(): void {
        const seq = this.hangarSpawn;
        const walkingDown = this.onFoot?.toHangarRun === true;
        if (!seq?.active && !walkingDown) return;
        if (seq?.active) seq.setRunning(true);
        if (this.player.controlsEnabled) {
            // The streaming hold lets go when the terrain is in; the run is not over.
            this.player.setSimulationPaused(true);
        }
    }

    /** Abandon a hangar run still under way (a new flight, the map). */
    private endHangarSpawn(): void {
        if (this.hangarSpawn?.active) {
            this.hangarSpawn.cancel();
        }
        this.player.hiddenForSequence = false;
    }

    /**
     * F3: a free camera that starts exactly where the current view is looking
     * from, then moves on its own (arrows, Page Up/Down, numpad 4/6/8/2).
     */
    private setFreeCameraView(): void {
        const cam = this.playerCamera.main;
        cam.updateMatrixWorld();
        const at = cam.getWorldPosition(new THREE.Vector3());
        const d = cam.getWorldDirection(new THREE.Vector3());
        this.resetOrbit();
        this.heldFixedCameraKeys.clear();
        this.fixedCameraRates = zeroFixedCameraRates();
        this.fixedCameraUpdater.setPose(at,
            (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360,
            Math.asin(Math.max(-1, Math.min(1, d.y))) * 180 / Math.PI);
        restoreMainCameraParameters(cam);
        this.setExteriorView(PlayerViewState.FIXED);
    }

    private setCarrierOverSternView() {
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(PlayerViewState.CARRIER_OVER_STERN);
    }

    private setChaseView() {
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(PlayerViewState.CHASE);
    }

    private setTowerView() {
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(PlayerViewState.TOWER);
    }

    /** F5 / F8: from the player to the target, or from the target back at the player. */
    private setTargetViewFrom(fromTarget: boolean) {
        if (!this.player.weaponsTarget) {
            return;
        }
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(fromTarget ? PlayerViewState.TARGET_FROM : PlayerViewState.TARGET_TO);
    }

    private readonly _towerProbe = new THREE.Vector3();

    /**
     * The F7 camera's stand for an aircraft at `from`: beside the nearest
     * runway at tower height, or off the carrier's island when that is closer.
     */
    private towerFor(from: THREE.Vector3, out: THREE.Vector3): boolean {
        let best = Infinity;
        for (const r of this.sceneRunways) {
            if (r.startOnly) continue;
            const off = r.halfWidth + TOWER_RUNWAY_OFFSET_M;
            const x = r.center.x + Math.cos(r.heading) * off;
            const z = r.center.z - Math.sin(r.heading) * off;
            const d = (x - from.x) ** 2 + (z - from.z) ** 2;
            if (d < best) {
                best = d;
                out.set(x, this.groundHeightAt(x, z) + TOWER_HEIGHT_M, z);
            }
        }
        if (this.kuz?.enabled) {
            const p = this._towerProbe
                .set(KUZ_HULL.maxX + TOWER_CARRIER_OFFSET_M, TOWER_CARRIER_HEIGHT_M, 0)
                .applyQuaternion(this.kuz.quaternion)
                .add(this.kuz.position);
            const d = (p.x - from.x) ** 2 + (p.z - from.z) ** 2;
            if (d < best) {
                best = d;
                out.copy(p);
            }
        }
        return best < Infinity;
    }

    private setTargetView() {
        restoreMainCameraParameters(this.playerCamera.main);
        if (this.view !== PlayerViewState.TARGET_TO) {
            this.setExteriorView(PlayerViewState.TARGET_TO);
        } else {
            this.setExteriorView(PlayerViewState.TARGET_FROM);
        }
    }

    private setAiChaseView() {
        if (!this.aiOpponent || !this.aiOpponent.enabled || !this.cameraUpdaters.has(PlayerViewState.AI_CHASE)) {
            return;
        }
        restoreMainCameraParameters(this.playerCamera.main);
        if (this.view !== PlayerViewState.AI_CHASE) {
            this.aiChaseHeading = ExteriorViewHeading.BACK;
        } else {
            this.aiChaseHeading = this.aiChaseHeading === ExteriorViewHeading.BACK
                ? ExteriorViewHeading.FRONT
                : ExteriorViewHeading.BACK;
        }
        (this.cameraUpdaters.get(PlayerViewState.AI_CHASE) as AiExteriorCameraUpdater)
            .setHeading(this.aiChaseHeading);
        this.setExteriorView(PlayerViewState.AI_CHASE);
    }


    private setExteriorView(view: PlayerViewState) {
        this.beginCameraBlend(view);
        this.leaveShowcaseIfActive();
        if (view !== PlayerViewState.EXTERIOR_BEHIND && view !== PlayerViewState.EXTERIOR_FRONT) {
            this.clearExteriorEnemyLock();
            if (this.exteriorSubject) {
                this.setExteriorSubject(undefined);
            }
        }
        this.setCockpitPadlock(false);
        // The F4 chase and the padlock tilt it with the aircraft; views that
        // only lookAt would inherit that roll.
        this.playerCamera.main.up.copy(UP);
        this.view = view;
        this.cameraUpdater = this.getCameraUpdater(this.view);
        this.applyViewLayers(false);
    }

    private getCameraUpdater(view: PlayerViewState): CameraUpdater {
        const updater = this.cameraUpdaters.get(view);
        assertIsDefined(updater);
        return updater;
    }

    /**
     * Views the camera glides into and out of: all of the flight's. The free
     * camera (URL camera and the F12 map) is not one: it is not watching the
     * aircraft, and coming back from it is a jump across the world.
     */
    private blendsCamera(view: PlayerViewState): boolean {
        return view !== PlayerViewState.FIXED;
    }

    /** Start a glide from where the camera is now to wherever `to`, the view about to be set, puts it. */
    private beginCameraBlend(to: PlayerViewState): void {
        // Spawning or in the menu the aircraft is being moved, not watched.
        if (this.state !== GameState.PLAYER || !this.blendsCamera(this.view) || !this.blendsCamera(to)) {
            return;
        }
        const fromCockpit = this.view === PlayerViewState.COCKPIT_FRONT;
        const toCockpit = to === PlayerViewState.COCKPIT_FRONT;
        if (fromCockpit && toCockpit) {
            return;
        }
        const cam = this.playerCamera.main;
        const ref = this.blendReference;
        this.blendReference = undefined;
        const pos = ref?.position ?? this.player.getDisplayPosition();
        const world = to === PlayerViewState.CRASHED || this.player.isCrashed;
        if (world) {
            _blendInvQ.identity();
        } else {
            _blendInvQ.copy(ref?.quaternion ?? this.player.getDisplayQuaternion()).invert();
        }
        const b = this.cameraBlend ??= {
            relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion(), elapsed: 0,
            offFrom: undefined, world: false, cockpit: undefined,
        };
        b.relPos.copy(cam.position).sub(pos).applyQuaternion(_blendInvQ);
        b.relQuat.copy(_blendInvQ).multiply(cam.quaternion);
        b.elapsed = 0;
        b.offFrom = undefined;
        b.world = world;
        b.cockpit = fromCockpit ? 'from' : toCockpit ? 'to' : undefined;
    }

    /** Stop any glide; the layers it held back for the cockpit go to what the view wants. */
    private endCameraBlend(): void {
        const b = this.cameraBlend;
        this.cameraBlend = undefined;
        if (b?.cockpit && !this.player.isCrashed) {
            this.applyViewLayers(this.view === PlayerViewState.COCKPIT_FRONT);
        }
    }

    /** Ease the camera from the old view's pose to the one the current view just set. */
    private applyCameraBlend(): void {
        const b = this.cameraBlend;
        if (!b) {
            return;
        }
        if (b.elapsed >= CAMERA_BLEND_S || !this.blendsCamera(this.view)) {
            this.endCameraBlend();
            return;
        }
        const x = b.elapsed / CAMERA_BLEND_S;
        const k = x * x * (3 - 2 * x);
        const cam = this.playerCamera.main;
        if (b.world) {
            _blendFrom.copy(b.relPos).add(this.player.getDisplayPosition());
            _blendFromQ.copy(b.relQuat);
        } else {
            const q = this.player.getDisplayQuaternion();
            _blendFrom.copy(b.relPos).applyQuaternion(q).add(this.player.getDisplayPosition());
            _blendFromQ.copy(q).multiply(b.relQuat);
        }
        _blendTo.copy(cam.position);
        _blendPlainQ.copy(_blendFromQ).slerp(cam.quaternion, k);
        // Aim at the aircraft all the way, so it stays framed while the
        // camera travels: each view's pose is split into "look straight at
        // the focus" and its own turn away from that, and only the turn is
        // blended. Both ends land exactly on the two views' own poses. The
        // cockpit looks ahead, not at the aircraft: a glide to or from it aims
        // at a point out past the nose instead, so it ends up looking forward.
        // The aim moves from that point onto the aircraft as the camera
        // leaves the cockpit (and back as it comes in), so the aircraft is in
        // frame for the outside part of the glide.
        const focus = b.cockpit
            ? _blendFocus.copy(FORWARD).applyQuaternion(this.player.getDisplayQuaternion())
                .multiplyScalar(CAMERA_BLEND_COCKPIT_LOOK_M).add(this.player.getDisplayPosition())
                .lerp(this.cameraFocus(), b.cockpit === 'from' ? k : 1 - k)
            : this.cameraFocus();
        if (!b.offFrom) {
            b.offFrom = lookRotation(_blendFrom, focus, new THREE.Quaternion()).invert().multiply(_blendFromQ);
        }
        lookRotation(_blendTo, focus, _blendToQ).invert().multiply(cam.quaternion); // the new view's turn
        const inCockpitZone = this.blendCameraPosition(b.cockpit, b.world, x, k, cam);
        _blendFromQ.copy(b.offFrom).slerp(_blendToQ, k);
        lookRotation(cam.position, focus, cam.quaternion).multiply(_blendFromQ);
        // Right beside the focus (the cockpit) aiming at it is ill-posed: turn
        // plainly instead. Both ways land on the two views' poses at the ends.
        const aim = THREE.MathUtils.clamp(
            (cam.position.distanceTo(focus) - CAMERA_BLEND_AIM_NEAR_M) / (CAMERA_BLEND_AIM_FAR_M - CAMERA_BLEND_AIM_NEAR_M), 0, 1);
        if (aim < 1) {
            cam.quaternion.copy(_blendPlainQ.slerp(cam.quaternion, aim));
        }
        if (b.cockpit && !this.player.isCrashed) {
            this.applyViewLayers(inCockpitZone);
        }
        cam.updateMatrixWorld();
    }

    /**
     * Where the gliding camera is: travelling AROUND the aircraft (direction
     * and distance blended apart), not on the straight line between the two
     * views, which can pass right by or through it. So the glide is never
     * closer than the nearer of the two views. The cockpit is the one view
     * inside the airframe: a glide to or from it crosses the space where the
     * aircraft would overfill the screen quickly, showing the cockpit there.
     * True while the camera is in that space.
     */
    private blendCameraPosition(cockpit: 'from' | 'to' | undefined, world: boolean,
        x: number, k: number, cam: THREE.PerspectiveCamera): boolean {
        const centre = this.player.getDisplayPosition();
        const dA = _blendDirA.subVectors(_blendFrom, centre).length();
        const dB = _blendDirB.subVectors(_blendTo, centre).length();
        if (dA < 1e-3 || dB < 1e-3) {
            cam.position.lerpVectors(_blendFrom, _blendTo, k);
            return false;
        }
        _blendDirA.divideScalar(dA);
        _blendDirB.divideScalar(dB);
        // Turn the direction about the axis between the two; straight
        // opposite (cockpit to a view behind), go over the top.
        const angle = Math.acos(THREE.MathUtils.clamp(_blendDirA.dot(_blendDirB), -1, 1));
        _blendAxis.crossVectors(_blendDirA, _blendDirB);
        if (_blendAxis.lengthSq() < 1e-6) {
            _blendUp.copy(UP);
            if (!world) {
                _blendUp.applyQuaternion(this.player.getDisplayQuaternion());
            }
            _blendAxis.crossVectors(_blendDirA, _blendUp);
            if (_blendAxis.lengthSq() < 1e-6) {
                _blendAxis.set(1, 0, 0).cross(_blendDirA);
            }
        }
        _blendAxis.normalize();
        _blendDirA.applyAxisAngle(_blendAxis, angle * k);

        let d: number;
        let inside = false;
        if (cockpit) {
            // Out of the seat to where the aircraft fits the screen in the
            // first sliver of the glide (or in, in the last), then on out.
            const away = cockpit === 'from' ? x : 1 - x;
            const dEye = cockpit === 'from' ? dA : dB;
            const dOut = cockpit === 'from' ? dB : dA;
            const dEdge = Math.max(dEye, Math.min(this.cameraClearance(cam), dOut));
            if (away < CAMERA_BLEND_COCKPIT_SHARE) {
                d = dEye + (dEdge - dEye) * (away / CAMERA_BLEND_COCKPIT_SHARE);
                inside = true;
            } else {
                const t = (away - CAMERA_BLEND_COCKPIT_SHARE) / (1 - CAMERA_BLEND_COCKPIT_SHARE);
                d = dEdge + (dOut - dEdge) * t * t * (3 - 2 * t);
            }
        } else {
            d = dA + (dB - dA) * k;
        }
        cam.position.copy(centre).addScaledVector(_blendDirA, d);
        return inside;
    }

    /** How far the camera must stay from the aircraft for all of it to fit on the screen. */
    private cameraClearance(cam: THREE.PerspectiveCamera): number {
        const halfV = THREE.MathUtils.degToRad(cam.fov) / 2;
        const halfH = Math.atan(Math.tan(halfV) * cam.aspect);
        return CAMERA_CLEARANCE_MARGIN * 0.5 * this.player.getModelSize() / Math.tan(Math.min(halfV, halfH));
    }

    /** What the current view is watching: the F2 subject, the AI in the AI chase, else the player. */
    private cameraFocus(): THREE.Vector3 {
        if (this.view === PlayerViewState.AI_CHASE && this.aiOpponent?.enabled) {
            return this.aiOpponent.getDisplayPosition();
        }
        const subject = this.exteriorSubjectFollowed();
        if (subject && (this.view === PlayerViewState.EXTERIOR_BEHIND || this.view === PlayerViewState.EXTERIOR_FRONT)) {
            return subject.getDisplayPosition();
        }
        return this.player.getDisplayPosition();
    }

    /** The aircraft a recording id stands for, if it is still in the world. */
    private replayActorById(id: number): AiAircraftEntity | undefined {
        if (id < 0) return undefined;
        for (const [ai, i] of this.replayActorIds) {
            if (i === id) return ai;
        }
        return undefined;
    }

    /** Put on a view as it was recorded (or as it was before a replay). */
    private applyRecordedView(view: PlayerViewState, subject: ExteriorSubject | undefined): void {
        switch (view) {
            case PlayerViewState.FIXED:
                // Its pose is set apart (fixedCameraUpdater.setLook).
                restoreMainCameraParameters(this.playerCamera.main);
                if (this.state === GameState.FIXED_CAMERA) {
                    this.setFixedCameraNear();
                }
                this.setExteriorView(view);
                return;
            case PlayerViewState.SHOWCASE:
                return; // not a preset: the camera stays where it is
            case PlayerViewState.COCKPIT_FRONT:
                this.setCockpitFrontView();
                return;
            case PlayerViewState.FLY_BY:
                restoreMainCameraParameters(this.playerCamera.main);
                this.flyByCameraUpdater.reset();
                this.setExteriorView(view);
                return;
            case PlayerViewState.EXTERIOR_BEHIND:
            case PlayerViewState.EXTERIOR_FRONT:
                restoreMainCameraParameters(this.playerCamera.main);
                this.setExteriorView(view);
                this.setExteriorSubject(subject);
                return;
            default:
                this.restoreView(view);
        }
    }

    /**
     * Rec camera on: from now on, whatever view is picked is written into the
     * recording as the replay plays through it. Off: play the recording back.
     */
    private setReplayRecordCamera(on: boolean): void {
        this.replayRecordCamera = on;
        this.recordCameraFrom = NaN;
        this.followedAt = NaN;
        this.followedFlyBy = -1;
        this.followedOrbit = undefined;
        // Recording takes over from following; stopping it plays the result back.
        this.replayFollowCamera = !on;
    }

    /** Write the camera in use over the samples played since the last frame. */
    private recordReplayCamera(): void {
        const t = this.replayPlayer.time;
        const from = Number.isNaN(this.recordCameraFrom) ? t - 1e-6 : this.recordCameraFrom;
        this.recordCameraFrom = t;
        // Only what is played through forwards; a seek or scrub writes nothing.
        if (!(t > from && t - from <= 1)) {
            return;
        }
        const c = this.recordCameraScratch;
        this.captureReplayCamera(c);
        this.recorder.writeCamera(from, t, c);
    }

    /** The camera record's subject: the F2 aircraft's id, or in the fly-by which drop it is. */
    private recordedCameraSubject(): number {
        if (this.view === PlayerViewState.FLY_BY) {
            return this.flyByDrops;
        }
        // Carrier aircraft are not in the recording: replayed, the view returns to the player.
        const s = this.exteriorSubject;
        return s instanceof AiAircraftEntity ? this.replayActorIds.get(s) ?? -1 : -1;
    }

    /** Replay: watch through the camera the flight was watched through. */
    private followRecordedCamera(): void {
        const c = this.replayPose.camera;
        if (c.view < 0) {
            return;
        }
        // Turned by hand since the last frame: the user has the camera now.
        const o = this.followedOrbit;
        if (o && (o.yaw !== this.viewYaw || o.pitch !== this.viewPitch || o.zoom !== this.viewZoom)) {
            this.replayFollowCamera = false;
            return;
        }
        const t = this.replayPlayer.time;
        const jumped = !(Math.abs(t - this.followedAt) <= 1);
        this.followedAt = t;
        const view = c.view as PlayerViewState;
        const flyBy = view === PlayerViewState.FLY_BY;
        const subject = flyBy ? undefined : this.replayActorById(c.subject);
        const f2 = view === PlayerViewState.EXTERIOR_BEHIND || view === PlayerViewState.EXTERIOR_FRONT;
        if (view !== this.view || (f2 && subject !== this.exteriorSubject)
            || (flyBy && c.subject !== this.followedFlyBy)) {
            this.followedFlyBy = flyBy ? c.subject : -1;
            this.applyRecordedView(view, subject);
            if (jumped) {
                // A seek lands on the view straight away; only played-through changes glide.
                this.endCameraBlend();
            }
        }
        if (view === PlayerViewState.FIXED) {
            this.fixedCameraUpdater.setLook(c.eye, c.look);
        }
        this.viewYaw = c.yaw;
        this.viewPitch = c.pitch;
        this.viewZoom = c.zoom;
        this.followedOrbit = { yaw: c.yaw, pitch: c.pitch, zoom: c.zoom };
    }

    /** Views that keep running after a crash rather than cutting to the crash camera. */
    private keepsViewThroughCrash(view: PlayerViewState): boolean {
        switch (view) {
            case PlayerViewState.COCKPIT_FRONT:
            case PlayerViewState.EXTERIOR_BEHIND:
            case PlayerViewState.EXTERIOR_FRONT:
            case PlayerViewState.EXTERIOR_LEFT:
            case PlayerViewState.EXTERIOR_RIGHT:
            case PlayerViewState.AI_CHASE:
            case PlayerViewState.TARGET_TO:
            case PlayerViewState.TARGET_FROM:
            case PlayerViewState.CHASE:
            case PlayerViewState.FLY_BY:
            case PlayerViewState.TOWER:
                return true;
            default:
                return false;
        }
    }

    /**
     * A hard ground impact that did not destroy the aircraft: it bends and
     * tears from this on (see WreckField.applyDamage), not only when it finally
     * crashes. The same crash scale as the break-up, from the speed into the ground
     * and the speed along it.
     */
    private noteSurvivableImpact(hit: SimHitEvent): void {
        // The fatal impact is the break-up's business; this is for ones it survives.
        if (hit.impactSpeed === undefined || hit.damage >= 50) {
            return;
        }
        const along = Math.hypot(hit.velocity[0], hit.velocity[2]);
        // The sim says how hard it was when it has worked that out (a belly landing's damage grows
        // linearly from nothing); otherwise it is the speed into the ground and along it.
        const severity = hit.severity ?? (hit.impactSpeed + 0.35 * along) / 110;
        if (severity < (hit.severity !== undefined ? 0.2 : LIVE_DAMAGE_MIN_SEVERITY)) {
            return;
        }
        const at = this._survivableHit.set(hit.position[0], hit.position[1], hit.position[2]);
        if (hit.targetId === PLAYER_SIM_ID) {
            this.player.noteGroundImpact(severity, at);
            return;
        }
        this.aiBySimId(hit.targetId)?.noteGroundImpact(severity, at);
    }

    private readonly _survivableHit = new THREE.Vector3();

    /** The AI aircraft (opponent, wingman or mission flight) with this sim id. */
    private aiBySimId(id: string): AiAircraftEntity | undefined {
        return this.aiOpponents.find(a => a.simId === id)
            ?? (this.wingman?.simId === id ? this.wingman : undefined)
            ?? this.missionAircraft.find(a => a.simId === id);
    }

    /** What a point on the ground is, for the colour of the dust thrown up from it. */
    private surfaceKindAt(x: number, z: number): 'dirt' | 'water' | 'concrete' {
        if (!Number.isFinite(sampleCarrierMeshSurfaceYMax(x, z, this.carrierMeshes))) {
            if (!this.planetTerrain.isLandAtWorld(x, z) && this.surfacePads.sampleYMax(x, z) === -Infinity) {
                return 'water';
            }
        } else {
            return 'concrete'; // the carrier's deck
        }
        if (this.surfacePads.sampleYMax(x, z) !== -Infinity) {
            return 'concrete';
        }
        for (const r of this.sceneRunways) {
            const dx = x - r.center.x;
            const dz = z - r.center.z;
            const s = Math.sin(r.heading);
            const c = Math.cos(r.heading);
            if (Math.abs(dx * s + dz * c) <= r.halfLength && Math.abs(dx * c - dz * s) <= r.halfWidth + 3) {
                return 'concrete';
            }
        }
        return 'dirt';
    }

    /** Unit normal of the drawn ground at a point, from its slope. */
    private groundNormalAt(x: number, z: number): THREE.Vector3 {
        const h = 2;
        return new THREE.Vector3(
            -(this.drawnGroundHeightAt(x + h, z) - this.drawnGroundHeightAt(x - h, z)) / (2 * h),
            1,
            -(this.drawnGroundHeightAt(x, z + h) - this.drawnGroundHeightAt(x, z - h)) / (2 * h),
        ).normalize();
    }

    /** Set once the crash has been handled, so a view that carries on through it is not reset every frame. */
    private crashTransitionDone = false;

    transitionFromPlayerToCrashed() {
        if (this.view === PlayerViewState.CRASHED || this.crashTransitionDone) {
            return;
        }
        this.crashTransitionDone = true;
        this.damageSmoke?.ensureCrashPlume(PLAYER_SIM_ID);
        this.logEffect({ kind: 'crashPlume', targetId: PLAYER_SIM_ID });
        this.leaveShowcaseIfActive();
        // A flight view carries on through the crash with the same angles and
        // distance (the camera follows the cockpit piece, see the player's
        // wreck pose); anything else falls back to the orbiting crash camera.
        const keepView = PlayerViewState.CARRIER_OVER_STERN === this.view || this.keepsViewThroughCrash(this.view);
        if (!keepView) {
            this.resetOrbit();
        }
        if (this.view !== PlayerViewState.COCKPIT_FRONT || !keepView) {
            restoreMainCameraParameters(this.playerCamera.main);
        }
        if (!keepView) {
            this.beginCameraBlend(PlayerViewState.CRASHED);
            this.view = PlayerViewState.CRASHED;
            this.cameraUpdater = this.getCameraUpdater(this.view);
        }
        this.player.exteriorView = true;
        for (let i = 0; i < this.cockpitEntities.length; i++) {
            this.cockpitEntities[i].enabled = false;
        }
        for (let i = 0; i < this.exteriorEntities.length; i++) {
            this.exteriorEntities[i].enabled = false;
        }
    }

    /** The settings dialog opened, by Esc, the ⋮ button or F9: a flight holds still under it. */
    private pauseForMenu() {
        if (this.state !== GameState.PLAYER || this.menuPaused) {
            return;
        }
        this.menuPaused = true;
        this.player.setSimulationPaused(true);
        this.heldOrbitKeys.clear();
    }

    /** The menu closed: a flight the dialog paused picks up again. A spawn has already cleared the flag. */
    private resumeFromMenu() {
        if (!this.menuPaused) {
            return;
        }
        this.menuPaused = false;
        if (this.state === GameState.PLAYER) {
            this.player.setSimulationPaused(false);
        }
    }

    private enterSpawnMenu() {
        this.menuPaused = false;
        this.state = GameState.SPAWN_MENU;
        this.player.setSimulationPaused(true);
        this.spawnMenu.afterCrash = false;
        this.spawnMenu.enabled = true;
        this.refreshAircraftMenu();
        this.spawnPanel.show();
        // The aircraft stays where it is: only a spawn button places it
        // (beginFlight), so opening the menu never moves anything.
        this.setCockpitFrontView();
    }

    /**
     * Arrow keys slide the fixed camera along and across its heading, Page
     * Up/Down raise and lower it, numpad 4/6 turn it and 8/2 pitch it. Moves
     * accelerate for as long as the key is held, see FIXED_CAMERA_TUNING.
     */
    private moveFixedCamera(delta: number): void {
        const r = this.fixedCameraRates;
        const input = fixedCameraInput(this.heldFixedCameraKeys);
        if (!stepFixedCameraRates(r, input, delta, FIXED_CAMERA_TUNING)) {
            if (!Number.isNaN(this.fixedCameraUrlAge)) {
                // Came to rest: the URL gets the exact final pose.
                this.syncFixedCameraUrl();
            }
            return;
        }
        this.fixedCameraUpdater.move(r.forward * delta, r.right * delta, r.up * delta);
        this.fixedCameraUpdater.turn(r.yaw * delta, r.pitch * delta);
        this.fixedCameraUrlAge = (Number.isNaN(this.fixedCameraUrlAge) ? 0 : this.fixedCameraUrlAge) + delta;
        if (this.fixedCameraUrlAge >= FIXED_CAMERA_URL_INTERVAL_S) {
            this.syncFixedCameraUrl();
            this.fixedCameraUrlAge = 0;
        }
    }

    /** The fixed camera's pose as a route: geodetic position, heading, pitch. */
    private fixedCameraRoute(): CameraRoute {
        const p = this.fixedCameraUpdater.getPosition(this._fixedCameraPos);
        const g = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
        return {
            lat: g.lat, lon: g.lon, altM: g.height,
            headingDeg: this.fixedCameraUpdater.heading, pitchDeg: this.fixedCameraUpdater.pitch,
        };
    }

    /** Write the camera's pose back to the page URL so it can be copied or reloaded. */
    private syncFixedCameraUrl(): void {
        this.cameraRoute = this.fixedCameraRoute();
        writeCameraRouteToLocation(this.cameraRoute);
        this.fixedCameraUrlAge = NaN;
    }

    /**
     * While flying, keep the page URL on the camera's current pose (whichever
     * view is active), so a copy or reload opens the fixed camera there, or the ready
     * room while walking from it.
     */
    private followFlightCameraInUrl(delta: number): void {
        this.flightCameraUrlAge += delta;
        if (this.flightCameraUrlAge < FLIGHT_CAMERA_URL_INTERVAL_S) {
            return;
        }
        this.flightCameraUrlAge = 0;
        const camera = this.playerCamera.main;
        camera.updateMatrixWorld();
        const p = camera.getWorldPosition(this._fixedCameraPos);
        const d = camera.getWorldDirection(this._flightCameraDir);
        const g = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
        // Same convention as FixedCameraUpdater: north is scene −z, up positive.
        const headingDeg = (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360;
        const pitchDeg = Math.asin(Math.max(-1, Math.min(1, d.y))) * 180 / Math.PI;
        this.cameraRoute = { lat: g.lat, lon: g.lon, altM: g.height, headingDeg, pitchDeg };
        writeCameraRouteToLocation(this.cameraRoute, this.onFoot?.fromReadyRoom);
    }

    /**
     * Write the just-placed spawn's pose to the page URL, replacing whatever
     * camera route brought us here: otherwise a reload or copied link right
     * after spawning would drop the player back at that URL's area instead
     * of the runway/carrier/approach they actually spawned into.
     */
    private syncSpawnCameraUrl(headingRad: number, onFoot: boolean): void {
        if (this.urlCameraPending) {
            return;
        }
        const p = this.player.position;
        const g = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
        // Player heading is a scene rotation (0 = +z); the URL/camera
        // convention is heading from north = scene −z, i.e. +180°.
        const headingDeg = (headingRad * 180 / Math.PI + 180 + 360) % 360;
        this.cameraRoute = { lat: g.lat, lon: g.lon, altM: g.height, headingDeg, pitchDeg: 0 };
        writeCameraRouteToLocation(this.cameraRoute, onFoot);
        this.flightCameraUrlAge = 0;
    }

    /** Scene position of a URL camera: its altitude is metres above the ellipsoid. */
    private cameraRouteWorld(route: CameraRoute): THREE.Vector3 {
        return geodeticToWorld(this.planetTerrain.basis, route.lat, route.lon, route.altM);
    }

    /**
     * Look from the URL's camera with the sim held. The aircraft stays where
     * the boot put it; the HUD and cockpit are off since nobody is in them.
     */
    private enterFixedCamera(route: CameraRoute) {
        this.cameraRoute = route;
        writeCameraRouteToLocation(route);
        // The boot spawn just wrote its own pose to the URL; put ours back.
        writeCameraRouteToLocation(route);
        this.state = GameState.FIXED_CAMERA;
        this.player.setSimulationPaused(true);
        this.spawnMenu.enabled = false;
        this.spawnPanel.hide();
        this.leaveShowcaseIfActive();
        this.resetOrbit();
        this.setCockpitPadlock(false);
        restoreMainCameraParameters(this.playerCamera.main);
        this.setFixedCameraNear();
        this.fixedCameraUpdater.setPose(this.cameraRouteWorld(route), route.headingDeg, route.pitchDeg);
        this.view = PlayerViewState.FIXED;
        this.player.exteriorView = true;
        this.cameraUpdater = this.getCameraUpdater(this.view);
        for (let i = 0; i < this.cockpitEntities.length; i++) {
            this.cockpitEntities[i].enabled = false;
        }
        for (let i = 0; i < this.exteriorEntities.length; i++) {
            this.exteriorEntities[i].enabled = false;
        }
        console.log(`fixed camera at (${route.lat}, ${route.lon}) ${route.altM} m, `
            + `heading ${route.headingDeg}, pitch ${route.pitchDeg}`);
    }

    /**
     * A URL can put the camera anywhere, a ready room among the chairs
     * included: the flight views' 2 m near plane would slice off whatever
     * stands closer (a chair drawn as its own inside, the floor gone). The
     * on-foot one.
     */
    private setFixedCameraNear(): void {
        this.playerCamera.main.near = ON_FOOT_NEAR_M;
        this.playerCamera.main.updateProjectionMatrix();
    }

    /** Begin a flight using the aircraft + livery chosen in the spawn menu. */
    private async beginFlight(requested: SpawnMode, at?: { lat: number; lon: number }) {
        // Persist what was asked for, fly what this area allows: coming back
        // home should restore the runway start rather than the one an
        // imported area forced.
        this.persistSpawnSelection(requested);
        // A new flight is not the mission's; flyMission starts it again after.
        this.endMission();
        // The hangar spawn is the deck take-off spawn, reached from the hangar;
        // the ready room's, the hangar spawn once the pilot has walked down and boarded.
        const fromHangar = requested === 'carrierHangar' || requested === 'carrierReadyRoom';
        const hangar = fromHangar && at === undefined && this.hangarSpawn !== undefined;
        // With no hangar run (the Ulyanovsk) the ready room start walks you up to the deck instead.
        const readyRoom = requested === 'carrierReadyRoom' && at === undefined && this.carrierWalk !== undefined
            && (hangar || !CARRIER_HAS_HANGAR_RUN);
        this.endHangarSpawn();
        this.walkerDemo?.reset();
        this.endOnFoot();
        const spawn = this.spawnForArea(fromHangar ? 'carrierTakeoff' : requested);
        if (hangar && this.aircraftRegistry.get(HANGAR_SPAWN_AIRCRAFT_ID)) {
            // The hangar spawn brings up the Su-33 from its slot, whatever was selected.
            this.selectedAircraftId = HANGAR_SPAWN_AIRCRAFT_ID;
        }
        const def = this.selectedAircraftDef();
        if (def) {
            await this.preloadAircraftModels(def);
        }
        this.applySelectedAircraft();
        this.state = GameState.PLAYER;
        this.stopReplay();
        this.clearExteriorEnemyLock();
        this.clearRecording();
        const seedMode: SpawnMode = at !== undefined ? 'approach' : spawn;
        const spawnCenter = () => at !== undefined ? this.locationSpawnPosition(at) : this.spawnCenterEnu(spawn);
        let center = spawnCenter();
        // Respawning where the last flight was finds the whole pinned ring
        // still resident (pins are never released): nothing to stream, so no
        // blur and no streaming wait.
        const resident = this.kernelRunning && this.isSeedAreaResident(center.x, center.z, seedMode);
        if (this.kernelRunning) {
            // Still until holdUntilStreamed releases it, so no sim step starts
            // and no re-base moves the frame while the flight is being placed.
            this.streamHeld = true;
            if (!resident) {
                // A respawn: blur the old view straight away rather than showing
                // the aircraft jump and the terrain around it fill in.
                setBootStreaming(0, 'Loading terrain...');
            }
        }
        // Held until the terrain under the spawn is in (see below); the menu
        // already paused it, the boot path has not.
        this.player.setSimulationPaused(true);
        this.spawnMenu.enabled = false;
        this.spawnPanel.hide();
        this.damageSmoke?.reset();
        this.wreckField?.clear();
        this.impactMarks?.clear();
        // A respawn at another airfield of a big area can land where nothing
        // has streamed in yet: build it, and its neighbours, before placing.
        const near = at !== undefined
            ? geodeticToWorld(this.planetTerrain.basis, at.lat, at.lon, 0)
            : this.activeRunway?.center;
        if (near !== undefined) {
            await this.buildAirfieldsNear(near.x, near.z);
        }

        // Place the plane first, then warm DEM/meshes around it with the
        // simulation still paused from the menu. The other order - warm, then
        // place - left the aircraft sitting live on the runway for the whole
        // preload, which for the 10 km spawn is several hundred tiles: long
        // enough to read as the spawn having done nothing. Pausing rather
        // than stepping through the wait means an airborne spawn does not
        // spend its groove falling into terrain that is not there yet.
        const closeWing = requested === 'closeWing' && at === undefined;
        const place = () => {
            if (closeWing) {
                // Airborne over the base, level, at a cruising speed.
                this.player.reset(this.closeWingSpawnPosition(), this.baseHeading,
                    this.approachSpawnState(CLOSE_WING_SPAWN_THROTTLE));
            } else if (at !== undefined) {
                this.player.reset(this.locationSpawnPosition(at), LOCATION_SPAWN_HEADING, {
                    velocity: headingForward(LOCATION_SPAWN_HEADING).multiplyScalar(APPROACH_SPEED_MPS),
                    throttle: PLAYER_APPROACH_SPAWN.throttle,
                    airborne: true,
                });
            } else if (spawn === 'runway') {
                this.player.reset(this.runwaySpawnPosition(), this.baseHeading, PLAYER_LAND_SPAWN);
            } else if (spawn === 'carrier') {
                this.player.reset(
                    this.carrierApproachSpawnPosition(),
                    this.carrierFinalHeading(this.carrierSpeedMps + APPROACH_SPEED_MPS),
                    this.carrierApproachSpawn(),
                );
            } else if (spawn === 'carrierBarricade') {
                this.player.reset(
                    this.carrierBarricadeSpawnPosition(),
                    this.carrierFinalHeading(this.carrierGrooveSetup().speedKmh / 3.6),
                    this.carrierBarricadeSpawn(),
                );
            } else if (spawn === 'carrierTakeoff') {
                this.player.reset(
                    this.carrierTakeoffSpawnPosition(),
                    PLAYER_CARRIER_TAKEOFF_HEADING,
                    this.carrierTakeoffSpawn(),
                );
            } else if (spawn === 'highAlt') {
                this.player.reset(this.highAltSpawnPosition(), this.baseHeading,
                    this.approachSpawnState(PLAYER_SPACE_SPAWN.throttle));
            } else if (spawn === 'space') {
                this.player.reset(this.spaceSpawnPosition(), this.baseHeading,
                    this.approachSpawnState(PLAYER_SPACE_SPAWN.throttle));
            } else {
                // Approach and head-on both start on a short final toward the runway.
                this.player.reset(this.landApproachSpawnPosition(), this.baseHeading,
                    this.approachSpawnState(PLAYER_APPROACH_SPAWN.throttle));
            }
        };
        if (this.kernelRunning && this.isRebaseDistance(center.x, center.z)) {
            // Placed and levelled within one frame: left to update(), the
            // horizon tips once the hold is over.
            await this.quietForRebase();
        }
        place();
        if (this.kernelRunning) {
            this.maybeRebase();
            center = spawnCenter();
        }
        // The map has no flight to seed: its own tiles stream in on screen.
        if (!this.mapMode) {
            // The boot bar between "Loading aircraft" and the meshing wait,
            // or the respawn's blurred bar; nothing when all is resident.
            const progress = !this.kernelRunning ? this.bootTileProgress(74, 97)
                : !resident ? (f: number) => setBootStreaming(RESPAWN_PRELOAD_SHARE * f, `Loading terrain... ${Math.floor(100 * f)}%`)
                : undefined;
            await this.preloadTerrainAroundPlane(center.x, center.z, seedMode, progress);
        }
        // Again, now that the DEM under the spawn is resident: a runway or
        // final picked at another airfield was placed above whatever height
        // the coarse tier answered.
        place();
        const spawnHeading = at !== undefined ? LOCATION_SPAWN_HEADING
            : spawn === 'carrier' || spawn === 'carrierBarricade' ? PLAYER_CARRIER_HEADING
            : spawn === 'carrierTakeoff' ? PLAYER_CARRIER_TAKEOFF_HEADING : this.baseHeading;
        this.syncSpawnCameraUrl(spawnHeading, readyRoom);
        this.player.setSimulationPaused(false);
        if (this.kernelRunning) {
            void this.holdUntilStreamed(!resident);
        }

        // Fresh sortie: the deck crew has struck the barricade, except for the
        // barricade arrival, which starts with fresh webbing across the deck.
        this.barricade?.reset(at === undefined && spawn === 'carrierBarricade');
        this.barricadeStaleAfterSpawn = true;
        this.syncBarricade(true);
        if (at === undefined && spawn === 'carrierBarricade') {
            // A barricade arrival is a deck exercise, not a sortie: an opponent
            // spawned a few hundred metres ahead would be inside the ship.
            this.clearOtherAircraft();
            this.setCarrierOverSternView();
        } else {
            this.spawnOpponent(spawn === 'headon');
            this.spawnWingman(closeWing, at === undefined && spawn === 'runway');
            this.setCockpitFrontView();
        }
        if (readyRoom) {
            this.startInReadyRoom();
        } else if (hangar) {
            this.startHangarSpawn();
        }
        // A new flight starts in its view, not gliding from the last one's.
        this.endCameraBlend();
        if (this.aiOpponent?.enabled) {
            this.player.setWeaponsTarget(this.aiOpponent);
        }
    }

    /**
     * Build the shared combat systems: a {@link SceneWorldQuery} for AI terrain
     * and obstacle awareness, the projectile pool, the player's gun + AI
     * autopilot, and one AI-flown opponent.
     */
    /**
     * The static world as the sim worker wants it: colliders, obstacles, and
     * every runway with the active one first. Sent once by setupCombat and
     * again after every re-base.
     */
    private serializeSceneWorld(): SerializedWorld {
        // The AI is handed every runway in the area, with the one this session
        // is based at first: `runway()` means "the main one" and a pilot picks
        // its own by proximity. On a pyramid with no airfields this is the
        // authored airbase, exactly as it always was.
        const runways: Runway[] = this.sceneRunways.length > 0
            ? this.sceneRunways.filter(r => !r.startOnly)
                .sort((a, b) => Number(b === this.activeRunway) - Number(a === this.activeRunway))
                .map(r => ({
                    center: r.center.clone(),
                    heading: r.heading,
                    halfLength: r.halfLength,
                    halfWidth: r.halfWidth,
                }))
            : [{
                center: AIRBASE_RUNWAY.clone(),
                heading: PLAYER_STARTING_HEADING,
                halfLength: RUNWAY_HALF_LENGTH_M,
                halfWidth: RUNWAY_STRIP_HALF_WIDTH,
            }];

        return serializeWorld(
            [], this.obstacles, runways, this.skiJumps, this.carrierMeshes,
            (() => {
                const pose = this.carrierPose();
                return [defaultArrestorCableField(
                    pose.position.x, pose.position.y, pose.position.z, pose.quaternion,
                ), ...landArrestorFields(this.landWires)];
            })(),
            this.surfacePads.pads,
            this.sceneryMeshes,
        );
    }

    private setupCombat() {
        this.obstacles.length = 0;
        // The cylinder stands on the ground, not on Y = 0. Those are the same
        // point only at the play area's origin: scene Y is up from the tangent
        // plane there, so the ground falls away from it with distance and a
        // cylinder pinned to zero floats. At the Canaries airfield that put the
        // hangars a few tens of metres up; at a Crimean one, over a hundred —
        // an invisible column near every airbase that stopped an aircraft in
        // clear air. Same root as the altimeter reading raw Y: Y = 0 is not
        // the ground.
        const addObstacle = (x: number, z: number, radius: number, height: number) =>
            this.obstacles.push({
                position: new THREE.Vector3(x, this.obstacleBaseY(x, z), z),
                radius,
                height,
            });
        // Every airport building OSM knows about, so an AI turning final over
        // a terminal knows it is there. A cylinder each: the pilot's avoidance
        // asks for the nearest one within a horizon, and a box would buy
        // nothing at the range that matters.
        for (const b of this.osmBuildings) {
            addObstacle(b.x, b.z, b.radius, b.height);
        }

        // Hand the static world (terrain hills, ski jump, carrier deck, obstacles, runway)
        // to the sim worker so its AI pilots can navigate; then register the player as a
        // sim-owned aircraft (its physics + gun + autopilot all live there).
        this.combatSim.setWorld(this.serializeSceneWorld());
        this.worldSent = true;
        this.startHeightFieldMirror();
        this.combatSim.addAircraft({
            id: PLAYER_SIM_ID,
            faction: Faction.PLAYER,
            control: 'external',
            model: this.playerSimModelKind(),
            aircraftConfig: flightConfigWithArrestorHook(this.currentDef),
            pilotOptions: { cruiseAltitude: 3000, cruiseSpeed: 220, hardDeck: 150 },
            hitRadius: PLAYER_HIT_RADIUS_M,
            maxHealth: 100,
            gun: PLAYER_GUN,
            collision: this.currentDef.collisionMesh,
            spawn: this.playerSimSpawn(),
            enabled: true,
        });
        this.pushAircraftMeshes(PLAYER_SIM_ID, this.currentDef);
        this.player.setCombatSimClient(this.combatSim);
        this.player.setHasGun(true);
        this.player.setGroundHeightAt((x, z) => {
            // On a lowered lift or in the hangar its shadow falls there, not on the deck above.
            const p = this.player.getDisplayPosition();
            const below = this.carrierMeshes.find(c => carrierBelowDeck(p.x, p.y, p.z, c, true));
            return below ? sampleCarrierBelowDeckY(x, z, below) : this.drawnGroundHeightAt(x, z);
        });
        this.player.setAltitudeAt(
            (x, y, z) => this.planetTerrain.geodeticAltitudeAtWorld(x, y, z));

        // The weapons field is now a pure renderer of the worker's projectile pool.
        this.weaponsField = new WeaponsField(this.models, this.combatSim);
        this.scene.add(this.weaponsField);

        const effects = this.buildEffectFields();
        this.debrisField = effects.debris;
        this.impactMarks = effects.marks;
        this.wreckField = effects.wrecks;
        this.damageSmoke = effects.smoke;
        for (const field of effectFieldList(effects)) {
            this.scene.add(field);
        }
        this.player.setWreckField(this.wreckField);
        this.wreckField.onSpawn = (src) => this.logEffect({ kind: 'wreck', src });
        this.combatSim.onHits = (hits) => {
            const gunHits = hits.filter(h => h.source !== 'scrape');
            const scrapes = hits.filter(h => h.source === 'scrape');
            if (hits.length > 0) {
                this.logEffect({ kind: 'hits', hits });
            }
            if (gunHits.length > 0) {
                this.debrisField?.spawnFromHits(gunHits);
                this.damageSmoke?.spawnFromHits(gunHits);
                // A collision with another aircraft says how hard it was: the airframe bends and tears.
                for (const hit of gunHits) {
                    if (hit.severity !== undefined) {
                        this.noteSurvivableImpact(hit);
                    }
                }
            }
            if (scrapes.length > 0) {
                this.damageSmoke?.spawnGroundScrapes(scrapes);
                // Sparks fly off ground and concrete, not off water.
                this.debrisField?.spawnGroundScrapes(
                    scrapes.filter(h => this.surfaceKindAt(h.position[0], h.position[2]) !== 'water'));
                for (const scrape of scrapes) {
                    this.noteSurvivableImpact(scrape);
                }
            }
        };

        // Spawn N AI opponents (the snapshot + worker are already multi-aircraft;
        // each gets a distinct sim id ai0..aiN-1). They start disabled until the
        // player triggers a merge (see spawnOpponent). Same FlyableAircraftDef /
        // FM / FX as the player — only control: 'ai' vs keyboard/joystick.
        this.aiOpponents.length = 0;
        for (let i = 0; i < AI_OPPONENT_COUNT; i++) {
            const ai = new AiAircraftEntity(
                this.models,
                this.currentDef,
                this.combatSim,
                aiSimId(i),
                Faction.ENEMY,
                {
                    position: this.landApproachSpawnPosition().add(
                        headingForward(this.baseHeading).multiplyScalar(AI_SPAWN_DISTANCE_M)),
                    heading: this.baseHeading,
                    airborne: true,
                    throttle: PLAYER_APPROACH_SPAWN.throttle,
                    velocity: this.approachSpawnState(
                        PLAYER_APPROACH_SPAWN.throttle).velocity!.clone(),
                },
                this.materials,
                PLAYER_GUN,
                this.opponentPilotOptions(),
            );
            ai.enabled = false;
            this.combatSim.setEnabled(ai.simId, false);
            ai.setGroundHeightAt((x, z) => this.drawnGroundHeightAt(x, z));
            if (this.wreckField) ai.setWreckField(this.wreckField);
            this.scene.add(ai);
            this.aiOpponents.push(ai);
        }
        this.aiOpponent = this.aiOpponents[0];

        // The player's wingman: identical airframe/FM/FX to the opponents, but
        // Faction.PLAYER — so the projectile pool's same-faction check already
        // rules out friendly fire in both directions — and flown in the
        // FORMATION phase off the player rather than sent to ENGAGE.
        this.wingman = new AiAircraftEntity(
            this.models,
            this.currentDef,
            this.combatSim,
            WINGMAN_SIM_ID,
            Faction.PLAYER,
            {
                position: this.landApproachSpawnPosition().add(
                    RIGHT.clone().applyAxisAngle(UP, this.baseHeading)
                        .multiplyScalar(FORMATION_SLOT.side)),
                heading: this.baseHeading,
                airborne: true,
                throttle: PLAYER_APPROACH_SPAWN.throttle,
                velocity: this.approachSpawnState(
                    PLAYER_APPROACH_SPAWN.throttle).velocity!.clone(),
            },
            this.materials,
            PLAYER_GUN,
            this.opponentPilotOptions(),
        );
        this.wingman.enabled = false;
        this.combatSim.setEnabled(this.wingman.simId, false);
        this.wingman.setGroundHeightAt((x, z) => this.drawnGroundHeightAt(x, z));
        if (this.wreckField) this.wingman.setWreckField(this.wreckField);
        this.scene.add(this.wingman);

        this.cameraUpdaters.set(
            PlayerViewState.AI_CHASE,
            new AiExteriorCameraUpdater(this.player, this.playerCamera.main, this.aiOpponent!,
                ExteriorViewHeading.BACK, (x, z) => this.groundHeightAt(x, z)));
    }

    /** Current player transform as a combat-sim spawn descriptor. */
    private playerSimSpawn(): SimAircraftSpawn {
        return {
            position: this.player.position.toArray() as [number, number, number],
            quaternion: this.player.quaternion.toArray() as [number, number, number, number],
            velocity: this.player.velocityVector.toArray() as [number, number, number],
            landed: this.player.isLanded,
            throttle: this.player.throttleUnit,
            airborne: !this.player.isLanded,
        };
    }

    /** Pilot options for the next opponent spawn (includes active AI model). */
    private opponentPilotOptions(): AiPilotOptions {
        const model = this.configService.aiPilotModels.getActive();
        return {
            cruiseAltitude: APPROACH_ALTITUDE_M,
            cruiseSpeed: APPROACH_SPEED_MPS,
            combatSpeed: 180,
            gunRange: 900,
            hardDeck: 200,
            // CLASSIC-only knob; Shaw and Aggressive each run their own tactical
            // matrix (Offensive/Neutral/Defensive, resp. Attack/Merge/Counter).
            alwaysEngage: model === AiPilotModels.CLASSIC,
            skill: AiSkillLevel.ACE,
            model,
            // TUNABLE-only; the other models ignore it.
            personality: this.configService.aiPersonality.getActive(),
        };
    }

    /**
     * Spawn/enable AI opponents at the player's altitude/speed.
     * Same-heading: ahead on the player's nose. Head-on: ahead facing the player.
     */
    /** Empty sky: park every AI airframe and drop the player's autopilot target. */
    private clearOtherAircraft(): void {
        for (const ai of this.aiOpponents) {
            ai.enabled = false;
            this.combatSim.setEnabled(ai.simId, false);
        }
        if (this.wingman) {
            this.wingman.enabled = false;
            this.combatSim.setEnabled(this.wingman.simId, false);
        }
        this.aiStraightTimer = 0;
        this.combatSim.setTarget(PLAYER_SIM_ID, null);
        this.player.setWeaponsTarget(undefined);
    }

    private spawnOpponent(headOn = false) {
        if (this.aiOpponents.length === 0) {
            return;
        }
        const p = this.player.position;
        const playerForward = FORWARD.clone()
            .applyQuaternion(this.player.quaternion)
            .setY(0)
            .normalize();
        const playerHeading = Math.atan2(playerForward.x, playerForward.z);
        const right = RIGHT.clone().applyAxisAngle(UP, playerHeading);
        const speed = this.player.velocityVector.length();
        const aiHeading = headOn ? playerHeading + Math.PI : playerHeading;
        const aiForward = headOn
            ? playerForward.clone().negate()
            : playerForward.clone();
        const velocity = aiForward.multiplyScalar(speed);
        // Preserve vertical speed so co-altitude spawn stays level with the player.
        velocity.y = this.player.velocityVector.y;

        const standoff = headOn ? AI_HEADON_SPAWN_DISTANCE_M : AI_ENGAGE_SPAWN_DISTANCE_M;
        const pilotOptions = this.opponentPilotOptions();
        const scramble = this.configService.opponentsScramble.getActive();
        const field = scramble ? this.opponentField() : undefined;
        this.opponentSpawnNote = field ? `scramble ${field.runway.icao || field.runway.name} ${field.runway.ref}`
            : scramble ? `merge: no field (${this.sceneRunways.length} runways, base ${this.activeRunway?.ref ?? 'authored'})` : 'merge';
        if (field) {
            this.scrambleOpponents(field, pilotOptions);
            return;
        }
        const LATERAL_SPACING_M = 80;
        for (let i = 0; i < this.aiOpponents.length; i++) {
            const ai = this.aiOpponents[i];
            // Ahead at standoff; fan extras slightly aside.
            const lateral = this.aiOpponents.length === 1 ? 0 : (i - (this.aiOpponents.length - 1) / 2) * LATERAL_SPACING_M;
            const position = new THREE.Vector3(p.x, p.y, p.z)
                .addScaledVector(playerForward, standoff)
                .addScaledVector(right, lateral);

            // With the player parked there is no merge to fly: the opponent
            // used to be parked too, on the player's runway in ENGAGE, a
            // ground obstacle that got airborne only on its terrain guard. It
            // starts in the air above the field instead, as the wingman would.
            let throttle = this.player.throttleUnit;
            let aiVelocity = velocity;
            if (this.player.isLanded) {
                position.y = this.groundHeightAt(position.x, position.z) + WINGMAN_HOLD_ALTITUDE_AGL_M;
                aiVelocity = headingForward(aiHeading).multiplyScalar(WINGMAN_HOLD_SPEED_MPS);
                throttle = 1;
            }

            // Rebuild pilot so OSD AI-model changes apply on this merge.
            this.combatSim.setPilotOptions(ai.simId, pilotOptions);
            ai.respawn({ position, heading: aiHeading, airborne: true, throttle, velocity: aiVelocity });
            // Fight the whole friendly side — the player *and* the wingman —
            // re-picking as the fight develops, rather than tunnelling on the
            // one aircraft handed over at spawn.
            this.combatSim.setTargetFaction(ai.simId, Faction.PLAYER);
            this.combatSim.setPhase(ai.simId, AiFlightPhase.ENGAGE);
        }
        this.aiStraightTimer = 0;

        this.armPlayerAutopilot();
    }

    /**
     * Put the wingman on the player's wing for this flight. It always spawns
     * airborne: with the player parked on a runway or deck there is no wing slot
     * to sit in, so it starts overhead at {@link WINGMAN_HOLD_ALTITUDE_AGL_M}
     * and its pilot holds there until the player is actually flying.
     */
    private spawnWingman(close = false, onRunway = false): void {
        const wingman = this.wingman;
        if (!wingman) {
            return;
        }
        if (close) {
            this.spawnCloseWingman(wingman);
            return;
        }
        if (onRunway) {
            this.spawnScrambleWingman(wingman);
            return;
        }
        const p = this.player.position;
        const playerForward = FORWARD.clone()
            .applyQuaternion(this.player.quaternion)
            .setY(0)
            .normalize();
        const heading = Math.atan2(playerForward.x, playerForward.z);
        const right = RIGHT.clone().applyAxisAngle(UP, heading);

        const position = new THREE.Vector3(p.x, p.y, p.z)
            .addScaledVector(playerForward, -FORMATION_SLOT.trail)
            .addScaledVector(right, FORMATION_SLOT.side);
        position.y += FORMATION_SLOT.stack;

        let velocity: THREE.Vector3;
        let throttle: number;
        if (this.player.isLanded) {
            position.y = this.groundHeightAt(position.x, position.z) + WINGMAN_HOLD_ALTITUDE_AGL_M;
            velocity = playerForward.clone().multiplyScalar(WINGMAN_HOLD_SPEED_MPS);
            throttle = 1;
        } else {
            velocity = this.player.velocityVector.clone();
            throttle = this.player.throttleUnit;
        }

        // Rebuild the pilot so an OSD AI-model change applies to the wingman too.
        this.combatSim.setPilotOptions(wingman.simId, this.opponentPilotOptions());
        wingman.respawn({ position, heading, airborne: true, throttle, velocity });
        this.combatSim.setFormationLead(wingman.simId, PLAYER_SIM_ID);
        // Symmetrically, the wingman takes on whichever hostile is the best
        // target, and drops back to the wing when none is left alive.
        this.combatSim.setTargetFaction(wingman.simId, Faction.ENEMY);
        this.combatSim.setPhase(wingman.simId, AiFlightPhase.FORMATION);
    }

    /**
     * The runway opponents take off from when they scramble, and which way:
     * the nearest of another airfield's runways between OPPONENT_FIELD_MIN_M
     * and _MAX_M from the player. Failing that - an island with its
     * neighbours 100 km off - another runway of the player's own field, from
     * its far end, so they roll towards the player rather than in line behind.
     * Neither means an ordinary airborne merge.
     */
    private opponentField(): { runway: SceneRunway; heading: number } | undefined {
        const p = this.player.position;
        const home = this.activeRunway;
        const sameField = (r: SceneRunway) => home !== undefined && r.icao === home.icao && r.name === home.name;
        let best: SceneRunway | undefined;
        let bestD = Infinity;
        for (const r of this.sceneRunways) {
            if (sameField(r) || r.startOnly) continue;
            const d = Math.hypot(r.center.x - p.x, r.center.z - p.z);
            if (d >= OPPONENT_FIELD_MIN_M && d <= OPPONENT_FIELD_MAX_M && d < bestD) {
                bestD = d;
                best = r;
            }
        }
        if (best) {
            return { runway: best, heading: best.heading };
        }
        const other = this.sceneRunways.find(r => r !== home && sameField(r) && !r.startOnly);
        return other && home ? { runway: other, heading: wrapAngle(home.heading + Math.PI) } : undefined;
    }

    /**
     * Opponents parked on a threshold of `field`, lined up one behind another
     * facing `heading`, taking off to fight the friendly side: the pilot goes
     * from climb-out straight to its target.
     */
    private scrambleOpponents(field: { runway: SceneRunway; heading: number }, pilotOptions: AiPilotOptions): void {
        const r = field.runway;
        // The runway axis the way it is flown, to whichever end that starts from.
        const fwd = headingForward(field.heading);
        const reciprocal = Math.abs(wrapAngle(field.heading - r.heading)) > Math.PI / 2;
        const axis = reciprocal ? wrapAngle(r.heading + Math.PI) : r.heading;
        const axisFwd = headingForward(axis);
        for (let i = 0; i < this.aiOpponents.length; i++) {
            const ai = this.aiOpponents[i];
            const along = r.halfLength - RUNWAY_SPAWN_INSET_M - i * WINGMAN_SCRAMBLE_TRAIL_M;
            const x = r.center.x - axisFwd.x * along;
            const z = r.center.z - axisFwd.z * along;
            const position = new THREE.Vector3(x, this.groundHeightAt(x, z) + this.gearRestHeight(), z);
            this.combatSim.setPilotOptions(ai.simId, pilotOptions);
            ai.respawn({ position, heading: Math.atan2(fwd.x, fwd.z), airborne: false, throttle: 0, velocity: new THREE.Vector3() });
            this.combatSim.setTargetFaction(ai.simId, Faction.PLAYER);
            this.combatSim.setPhase(ai.simId, AiFlightPhase.TAKEOFF_ROLL);
        }
        this.aiStraightTimer = 0;
        this.armPlayerAutopilot();
    }

    /**
     * The player's in-worker autopilot (the `p` key) takes off, flies home and
     * lands; it does not fight. It used to be handed the opponent as a target
     * "for later", which now would turn every autopilot climb-out - and its
     * loiter - into a dogfight flown for the player.
     */
    private armPlayerAutopilot(): void {
        this.combatSim.setTarget(PLAYER_SIM_ID, null);
        this.combatSim.setPhase(PLAYER_SIM_ID, AiFlightPhase.RTB);
    }

    /**
     * The wingman parked on the runway behind the player, a little to the
     * right, nose down the runway: it rolls when the player does, holding its
     * own line, and joins the wing after climb-out (see
     * {@link AiFlightPhase.GROUND_IDLE} and the pilot's scramble).
     */
    private spawnScrambleWingman(wingman: AiAircraftEntity): void {
        const f = this.spawnFrame;
        const fwd = headingForward(f.heading);
        const side = THREE.MathUtils.clamp(f.halfWidth * 0.5, 5, WINGMAN_SCRAMBLE_SIDE_MAX_M);
        const p = this.player.position;
        const x = p.x - fwd.x * WINGMAN_SCRAMBLE_TRAIL_M + Math.cos(f.heading) * side;
        const z = p.z - fwd.z * WINGMAN_SCRAMBLE_TRAIL_M - Math.sin(f.heading) * side;
        const position = new THREE.Vector3(x, this.groundHeightAt(x, z) + this.gearRestHeight(), z);
        this.combatSim.setPilotOptions(wingman.simId, this.opponentPilotOptions());
        wingman.respawn({ position, heading: f.heading, airborne: false, throttle: 0, velocity: new THREE.Vector3() });
        this.combatSim.setFormationLead(wingman.simId, PLAYER_SIM_ID);
        this.combatSim.setTargetFaction(wingman.simId, Faction.ENEMY);
        this.combatSim.setPhase(wingman.simId, AiFlightPhase.GROUND_IDLE);
    }

    /** Height (m) of the current airframe's CG above the ground, resting on its gear. */
    private gearRestHeight(): number {
        return this.currentDef.flight ? fm2GroundRestHeight(this.currentDef.flight) : PLANE_DISTANCE_TO_GROUND;
    }

    /**
     * The wingman right beside the player on a parallel course: 4 m to the
     * right and 2 m above, abreast, at the player's speed, flying straight. It
     * holds heading, altitude and speed (it does not fly a formation slot of its
     * own, which would pull it away), so any contact is the player's doing.
     */
    private spawnCloseWingman(wingman: AiAircraftEntity): void {
        const p = this.player.position;
        const forward = FORWARD.clone().applyQuaternion(this.player.quaternion).setY(0).normalize();
        const heading = Math.atan2(forward.x, forward.z);
        const right = RIGHT.clone().applyAxisAngle(UP, heading);
        const position = new THREE.Vector3(p.x, p.y, p.z)
            .addScaledVector(right, CLOSE_WING_SIDE_M)
            .addScaledVector(UP, CLOSE_WING_ABOVE_M);
        const velocity = this.player.velocityVector.clone();
        this.combatSim.setPilotOptions(wingman.simId, this.opponentPilotOptions());
        wingman.respawn({ position, heading, airborne: true, throttle: this.player.throttleUnit, velocity });
        this.combatSim.setPhase(wingman.simId, AiFlightPhase.STRAIGHT);
    }

    /**
     * Dev telemetry, like __kernelStats: what each sim-flown aircraft's pilot
     * is doing, where it is and how fast, for the browser pane and headless
     * checks of the airfield phases. Read-only; nothing in the game uses it.
     */
    /** How the last opponent spawn was decided, for __aiStats. */
    private opponentSpawnNote = '';

    private publishAiStats(): void {
        const row = (id: string, pos: THREE.Vector3, enabled = true) => ({
            label: this.combatSim.getManeuverLabel(id) ?? '-', enabled,
            x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z),
            agl: Math.round(pos.y - this.groundHeightAt(pos.x, pos.z)),
        });
        const stats: Record<string, unknown> = {
            opponentSpawn: this.opponentSpawnNote,
            player: { ...row(PLAYER_SIM_ID, this.player.position), autopilot: this.player.isAutopilotEnabled,
                speed: Math.round(this.player.velocityVector.length()), landed: this.player.isLanded,
                vy: Math.round(this.player.velocityVector.y * 10) / 10,
                pitch: Math.round(Math.asin(FORWARD.clone().applyQuaternion(this.player.quaternion).y) * 573) / 10 },
        };
        if (this.wingman) stats.wingman = row(this.wingman.simId, this.wingman.position, this.wingman.enabled);
        this.aiOpponents.forEach((ai, i) => { stats[`opponent${i}`] = row(ai.simId, ai.position, ai.enabled); });
        this.missionAircraft.forEach(ai => {
            const g = worldToGeodetic(this.planetTerrain.basis, ai.position.x, ai.position.y, ai.position.z);
            stats[ai.simId] = { ...row(ai.simId, ai.position, ai.enabled), lat: g.lat, lon: g.lon };
        });
        (globalThis as Record<string, unknown>).__aiStats = stats;
    }

    /** After the straight-flight hold, promote AI opponents into ENGAGE. */
    private updateAiStraightTimer(delta: number): void {
        if (this.aiStraightTimer <= 0) {
            return;
        }
        this.aiStraightTimer -= delta;
        if (this.aiStraightTimer > 0) {
            return;
        }
        this.aiStraightTimer = 0;
        for (let i = 0; i < this.aiOpponents.length; i++) {
            const ai = this.aiOpponents[i];
            if (ai.enabled) {
                this.combatSim.setPhase(ai.simId, AiFlightPhase.ENGAGE);
            }
        }
    }

    private async setupScene(spawn: SpawnMode) {
        let terrainUrl = terrainManifestUrl(loadSettings().terrainTree);
        let manifest = await loadTerrainManifest(terrainUrl, setBootProgress);
        // A camera link outside every area of the picked tree (Settings left on
        // a one-area extract) flies the default tree for this session instead
        // of a bare Blue Marble; the saved pick is left alone.
        if (this.cameraRoute && terrainUrl !== DEFAULT_TERRAIN_URL
            && !homeArea(terrainAreas(manifest), { ...this.cameraRoute, height: 0 })) {
            try {
                const fallback = await loadTerrainManifest(DEFAULT_TERRAIN_URL, setBootProgress);
                if (homeArea(terrainAreas(fallback), { ...this.cameraRoute, height: 0 })) {
                    console.log(`camera route is outside ${terrainUrl}; flying the default tree`);
                    terrainUrl = DEFAULT_TERRAIN_URL;
                    manifest = fallback;
                }
            } catch (e) {
                console.warn('default terrain tree unavailable for the camera route', e);
            }
        }
        // Which baked area this session flies in, and therefore where the ENU
        // origin sits. Home keeps PLAY_ORIGIN exactly and gets the authored
        // scenery; anywhere else is terrain only, rebased onto its own centre
        // so vertices stay near the origin instead of a continent away from it.
        // A URL camera flies in whichever area holds it, not the saved one:
        // the terrain is only meshed near its area's origin.
        const routeArea = this.cameraRoute
            ? homeArea(terrainAreas(manifest), { ...this.cameraRoute, height: 0 })
            : undefined;
        if (this.cameraRoute && !routeArea) {
            console.warn(`camera route (${this.cameraRoute.lat}, ${this.cameraRoute.lon}) `
                + 'is outside every baked area');
        }
        this.playArea = resolvePlayArea(
            manifest, PLAY_ORIGIN, routeArea?.name ?? loadSettings().terrainArea,
        );
        this.areaList = terrainAreas(manifest);
        if (this.pendingDestination?.kind === 'airfield') {
            this.preferredIcao = this.pendingDestination.airfieldKey;
        }
        if (!this.playArea.isHome) {
            console.log(`flying in imported area "${this.playArea.area.name}" `
                + `(${this.playArea.origin.lat.toFixed(4)}, `
                + `${this.playArea.origin.lon.toFixed(4)}) — terrain only`);
        }
        spawn = this.spawnForArea(spawn);

        this.sunModel = this.models.getModel('lib:sun');
        const skyModel = this.models.getModel('lib:skyDome');
        this.skyEntity = new SimpleEntity(skyModel, SceneLayers.BackgroundSky, SceneLayers.BackgroundSky);
        this.scene.add(this.skyEntity);
        this.skyDome = skyDomeOf(skyModel);
        this.repaintSkyDome();

        // Above the air the dome is the wrong picture; this pass ray-marches the
        // shell instead. Its own weight keeps it off near the ground.
        this.atmosphereShell = new SimpleEntity(
            this.models.getModel('lib:atmosphereShell'), SceneLayers.ForegroundSky, SceneLayers.ForegroundSky);
        this.atmosphereShell.enabled = false;
        this.scene.add(this.atmosphereShell);

        this.overcast = new SimpleEntity(
            this.models.getModel('lib:overcast'), SceneLayers.ForegroundSky, SceneLayers.ForegroundSky);
        this.overcast.enabled = false;
        this.scene.add(this.overcast);
        this.cloudBlur = new SimpleEntity(
            this.models.getModel('lib:cloudBlur'), SceneLayers.ForegroundSky, SceneLayers.ForegroundSky);
        this.cloudBlur.enabled = false;
        this.scene.add(this.cloudBlur);
        this.overcastImpostors = new SimpleEntity(
            this.models.getModel('lib:overcastImpostors'), SceneLayers.EntityVolumes, SceneLayers.EntityVolumes);
        this.overcastImpostors.enabled = false;
        this.scene.add(this.overcastImpostors);

        // Same layer as the billboard, so it rides the rotation-only background
        // camera and the terrain pass paints over it where the ground is.
        // Disc into the background pass, glare into the foreground one: the
        // model keeps the two in separate LOD collections precisely so they can
        // be routed apart here.
        this.sunEntity = new SimpleEntity(this.sunModel, SceneLayers.BackgroundSky, SceneLayers.ForegroundSky);
        this.scene.add(this.sunEntity);
        for (const sky of [this.atmosphereShell, this.overcast, this.cloudBlur, this.overcastImpostors, this.sunEntity]) {
            this.outdoorEntities.add(sky);
        }
        this.updateSunEntity();

        // Low-poly cumulus deck, tiled around the camera (see SceneryField) with a
        // huge bounding area so it always covers wherever the player roams. Altitude
        // undulates smoothly per puff so the deck doesn't look perfectly flat.
        const cloudFieldOptions: SceneryFieldSettings = {
            tilesInField: 9,
            cellsInTile: 2,
            // Spaced with the cloud size so coverage stays a broken deck.
            tileLength: 6000 * CLOUD_SCALE,
            cellVariations: [
                // Lower (negative) LOD bias than the default: clouds are huge,
                // numerous and never inspected up close like a vehicle, so
                // their haze-tier LOD levels (see cloudModelBuilder.ts) should
                // start shedding detail well before the default bias would
                // ever let them.
                { probability: 0.12, model: 'lib:cloudLarge', jitter: 1, randomRotation: true, lodBias: -2 },
                { probability: 0.18, model: 'lib:cloudMedium', jitter: 1, randomRotation: true, lodBias: -2 },
                { probability: 0.15, model: 'lib:cloudSmall', jitter: 1, randomRotation: true, lodBias: -2 },
                { probability: 0.55, model: 'lib:cloudNone', jitter: 0, randomRotation: false, empty: true },
            ],
            statsKey: 'cloud',
        };
        // The deck follows the ground: each cloud's base is a fixed height
        // above the highest terrain under its footprint (the Alps run past
        // 4 km, so a sea-level deck sat in the hills). Keyed by field coordinates,
        // which a floating-origin re-base leaves alone (the height itself is
        // re-probed after one).
        const cloudGround = new Map<string, { y: number; at: number; sx: number; sz: number }>();
        const cloudGroundAt = (fx: number, fz: number, sx: number, sz: number): number => {
            const terrain = this.planetTerrain as TerrainEntity | undefined;
            if (!terrain) return -Infinity;
            const key = `${fx}|${fz}`;
            const now = performance.now();
            const hit = cloudGround.get(key);
            // A re-base moves the scene frame under the cell, and the height is in that frame.
            if (hit && now - hit.at < CLOUD_GROUND_REFRESH_MS && hit.sx === sx && hit.sz === sz) return hit.y;
            let y = -Infinity;
            for (const r of CLOUD_GROUND_PROBE_RADII_M) {
                const n = r === 0 ? 1 : CLOUD_GROUND_PROBE_DIRECTIONS;
                for (let i = 0; i < n; i++) {
                    const a = (i / n) * Math.PI * 2;
                    y = Math.max(y, terrain.heightAtWorld(sx + Math.cos(a) * r, sz + Math.sin(a) * r));
                }
            }
            // Scene Y already curves down with the earth; the field subtracts
            // that drop again, so hand it back a height above the tangent plane.
            y += (sx * sx + sz * sz) / (2 * WGS84_A);
            if (cloudGround.size > 4096) cloudGround.clear();
            cloudGround.set(key, { y, at: now, sx, sz });
            return y;
        };
        const cloudAltitudeAt = (x: number, z: number, sx: number, sz: number) =>
            Math.max(0, cloudGroundAt(x, z, sx, sz)) + CLOUD_BASE_ABOVE_GROUND_M
            + Math.sin(x * 0.00021) * Math.cos(z * 0.00017) * CLOUD_ALTITUDE_VARIATION_M;
        this.cloudField = new SceneryField(
            this.models,
            new THREE.Box2(new THREE.Vector2(-1e7, -1e7), new THREE.Vector2(1e7, 1e7)),
            cloudFieldOptions,
            cloudAltitudeAt,
        );
        this.scene.add(this.cloudField);
        this.outdoorEntities.add(this.cloudField);

        // High-altitude cirrus streaks — a separate, sparser, much higher
        // band above the cumulus deck. Bigger tiles since streaks are large
        // and meant to read as occasional wisps rather than a solid layer.
        // No random rotation: real cirrus streaks all align with the same
        // high-altitude wind shear, so every streak keeps the same heading.
        const cirrusFieldOptions: SceneryFieldSettings = {
            tilesInField: 7,
            cellsInTile: 2,
            tileLength: 60000,
            cellVariations: [
                { probability: 0.08, model: 'lib:cirrusWide', jitter: 1, randomRotation: false },
                { probability: 0.12, model: 'lib:cirrusThin', jitter: 1, randomRotation: false },
                { probability: 0.8, model: 'lib:cirrusNone', jitter: 0, randomRotation: false, empty: true },
            ],
            statsKey: 'cirrus',
        };
        const cirrusAltitudeAt = (x: number, z: number) =>
            CIRRUS_BASE_ALTITUDE_M + Math.sin(x * 0.00013 + 5) * Math.cos(z * 0.00009 + 5) * CIRRUS_ALTITUDE_VARIATION_M;
        this.cirrusField = new SceneryField(
            this.models,
            new THREE.Box2(new THREE.Vector2(-1e7, -1e7), new THREE.Vector2(1e7, 1e7)),
            cirrusFieldOptions,
            cirrusAltitudeAt,
        );
        this.scene.add(this.cirrusField);
        this.outdoorEntities.add(this.cirrusField);

        setBootProgress(8, 'Loading terrain...');
        this.planetTerrain = new TerrainEntity({
            manifest,
            manifestUrl: terrainUrl,
            materials: this.materials,
            enuOrigin: this.playArea.origin,
            terrainColour: this.configService.terrainColour,
            terrainShading: this.configService.terrainShading,
            terrainDetail: this.configService.terrainDetail,
            landuseBlend: this.configService.landuseBlend,
            landuseReach: this.configService.landuseReach,
            visibleZoom: this.configService.visibleZoom,
            landuseReveal: this.configService.landuseReveal,
            triangleBudget: this.configService.triangleBudget,
            farTileTextures: this.configService.farTileTextures,
            adaptiveDetail: this.configService.adaptiveDetail,
            buildings: this.configService.buildings,
            roads: this.configService.roads,
            treeDensity: this.configService.treeDensity,
            viewRanges: this.configService.viewRanges,
        });
        this.planetTerrain.setRenderScale(this.hdMainScale);
        await this.planetTerrain.load(terrainUrl);
        this.planetTerrain.setLodCamera(this.playerCamera.main);
        this.scene.add(this.planetTerrain);
        const center = this.spawnCenterEnu(spawn);
        setBootProgress(11, 'Loading terrain tiles...');
        // The airbase flatten pad is baked into both the mesh and the height
        // field, so there is no pad to lock here any more — that DEM sample and
        // the re-mesh it forced were the slowest step in the old boot.
        //
        // This download is most of a first launch: move the bar with it.
        const routeAt = this.cameraRoute && !this.mapMode && !this.urlOnFoot ? this.cameraRouteWorld(this.cameraRoute) : undefined;
        if (!this.mapMode) {
            await this.preloadTerrainAroundPlane(center.x, center.z, spawn,
                this.bootTileProgress(11, routeAt ? 40 : 63));
        }
        if (routeAt) {
            await this.preloadTerrainAroundPlane(routeAt.x, routeAt.z, 'highAlt', this.bootTileProgress(40, 63));
        }
        // Airfields first: the runway this session is based at decides where
        // the spawns are, which way the ILS points and where the carrier goes
        // — so it has to be chosen before any of that is placed.
        setBootProgress(63, 'Loading airfields...');
        this.surfacePads.clear();
        this.sceneryMeshes.length = 0;
        this.sceneryIndex = undefined;
        await this.addOsmAirfields(this.scene);

        setBootProgress(71, 'Loading airbase...');
        await this.addAirBase(this.scene, this.models);

        // Nothing grows on the pavement and roofs the surface pads stand for.
        this.planetTerrain.setSurfaceExclusion(buildSurfaceExclusion(this.surfacePads.pads));

        this.scene.add(this.player);

        this.setupCombat();

        const hud = new HUDEntity(this.player, this.configService);
        this.cockpitEntities.push(hud);
        this.scene.add(hud);

        const cockpit = new CockpitEntity(
            this.player, this.playerCamera.main, this.targetCamera.main,
            { basis: this.planetTerrain.basis, coverTextures: this.planetTerrain.coverTextures },
        );
        this.cockpit = cockpit;
        this.cockpitEntities.push(cockpit);
        this.scene.add(cockpit);

        const cockpitInterior = new CockpitInteriorEntity(this.player, this.models);
        this.cockpitEntities.push(cockpitInterior);
        this.scene.add(cockpitInterior);

        const exteriorData = new ExteriorDataEntity(this.player, this.configService);
        exteriorData.enabled = false;
        this.exteriorEntities.push(exteriorData);
        this.scene.add(exteriorData);

        this.scene.add(this.spawnMenu);

        this.perfHud = new PerfHudEntity();
        this.scene.add(this.perfHud);
        // Dev aid: scripts/visual switches the readout off, its figures change with every run.
        (globalThis as Record<string, unknown>).__perfHud = this.perfHud;
    }

    /**
     * Draw every airfield the bake found in this area.
     *
     * The terrain under each was already cut to its own plane by the mesh bake,
     * so the pavement here is laid on that same plane and the two agree by
     * construction rather than by both being roughly flat.
     *
     * A runway also becomes solid ground. Its collider is fitted to the drawn
     * surface rather than derived from the plane: sampling the pavement at
     * three points and taking the line through them folds in both the runway's
     * slope and the first-order curvature of the earth falling away from the
     * play origin, which over a 3 km strip is metres.
     */
    private async addOsmAirfields(scene: Scene): Promise<void> {
        const file = await this.planetTerrain.loadAirfields();
        this.spawnPanel.setSearchIndex(
            file.items.map(airfieldEntryOf), this.areaList, this.playArea.area.name);
        // The F12 map charts every area's airfields, not only this one's.
        this.chartAirfields = file.items.map(airfield => ({ airfield }));
        const here = airfieldsInArea(file, this.playArea.area.name);
        this.sceneRunways = sceneRunwaysOf(
            here, this.planetTerrain.basis, AIRFIELD_SURFACE_EPS_M);
        this.planetTerrain.setAirfieldExclusion(here);
        this.landWires = landArrestorWiresOf(here, this.planetTerrain.basis);
        this.osmSkiJumps = [];
        for (const { source, collider } of osmSkiJumpsOf(here, this.planetTerrain.basis)) {
            this.osmSkiJumps.push(collider);
            const ramp = new StaticSceneryEntity(new SkiJumpModelLibBuilder(
                'osmSkiJump', collider.length, collider.height, collider.halfWidth * 2,
            ).build(this.materials));
            ramp.position.set(collider.originX, collider.originY, collider.originZ);
            ramp.quaternion.setFromAxisAngle(UP, collider.heading);
            scene.add(ramp);
            if (!source.runUpFound) {
                console.warn(`ski-jump "${source.name}": no run-up in reach, uphill way guessed`);
            }
        }
        // The region's own base where it has one (Saki for Krim), else the
        // long runway nearest the middle of the area.
        const regionalHome = regionalHomeBase(this.playArea.area);
        this.homeRunway = pickStartRunway(this.sceneRunways, undefined, regionalHome);
        this.activeRunway = pickStartRunway(this.sceneRunways, this.preferredIcao, regionalHome);
        this.builtAirfields.clear();
        this.areaAirfields = here.map(airfield => {
            const p = geodeticToWorld(this.planetTerrain.basis, airfield.lat, airfield.lon, 0);
            return { airfield, x: p.x, z: p.z };
        });
        if (here.length === 0) {
            return;
        }
        // Every runway is solid, near or far: a pad is the runway's own graded
        // profile and needs no terrain, and the sim worker only gets its
        // colliders once, below in setupCombat.
        for (const runway of this.sceneRunways) {
            this.addRunwayPad(runway);
        }
        this.osmBuildings = [];
        this.buildingPads = [];
        // The rest - pavement, buildings, the target - only near the spawn;
        // the others stream in as the aircraft comes within range.
        const centre = this.activeRunway?.center;
        // Each field waits on the height tiles under it: count them off, or
        // the boot bar sits still at "Loading airfields" for seconds.
        await this.buildAirfieldsNear(centre?.x ?? 0, centre?.z ?? 0, (done, total) => setBootProgress(
            63 + 8 * done / total, `Loading airfields (${done}/${total})...`));
        const active = this.activeRunway;
        console.log(`airfields: ${here.length} in "${this.playArea.area.name}", `
            + `${this.sceneRunways.length} runways, ${this.builtAirfields.size} built within `
            + `${AIRFIELD_STREAM_RADIUS_M / 1000} km`
            + (active ? `; based at ${active.icao || active.name} ${active.ref}` : ''));
        // Dev aid, alongside __terrain: the pavement is laid on the same surface
        // the terrain under it was laid on, and the only way to see whether
        // those two agree is to read the numbers back.
        (globalThis as Record<string, unknown>).__airfields = here;
        (globalThis as Record<string, unknown>).__runways = this.sceneRunways;
        (globalThis as Record<string, unknown>).__airfieldsBuilt = this.builtAirfields;
        (globalThis as Record<string, unknown>).__surfacePads = this.surfacePads;
        this.spawnPanel.setAirfields(
            airfieldChoices(this.sceneRunways),
            active ? runwayKey(active) : undefined);
    }

    /**
     * AIRFIELD_STREAM_RADIUS_M, or the player's airfields view range where
     * that reaches further: a field has to be built to be seen.
     */
    private airfieldStreamRadiusM(): number {
        const range = viewLayerM(this.configService.viewRanges.getActive(), 'airfields');
        return Number.isFinite(range) ? Math.max(AIRFIELD_STREAM_RADIUS_M, range) : AIRFIELD_STREAM_RADIUS_M;
    }

    /**
     * Build every not-yet-built airfield within AIRFIELD_STREAM_RADIUS_M of a
     * scene (x, z), nearest first: pavement, buildings, target, and solid
     * buildings (see addBuildingColliders). Runways are solid from boot.
     */
    private async buildAirfieldsNear(
        x: number, z: number, onProgress?: (done: number, total: number) => void,
    ): Promise<void> {
        const radius = this.airfieldStreamRadiusM();
        const r2 = radius * radius;
        const due = this.areaAirfields
            .filter(a => !this.builtAirfields.has(a.airfield)
                && (a.x - x) ** 2 + (a.z - z) ** 2 <= r2)
            .sort((a, b) => ((a.x - x) ** 2 + (a.z - z) ** 2) - ((b.x - x) ** 2 + (b.z - z) ** 2));
        for (const [i, { airfield }] of due.entries()) {
            onProgress?.(i, due.length);
            if (this.builtAirfields.has(airfield)) {
                continue;
            }
            this.builtAirfields.add(airfield);
            await this.buildAirfield(airfield);
        }
    }

    private async buildAirfield(airfield: Airfield): Promise<void> {
        // The ground under the taxiways has to be readable before they can be
        // draped on it, and the height store is an LRU: loaded right before
        // this field is built, not for every field of the area up front, or
        // the first fields' tiles are gone again by the time they are built.
        const primary = this.sceneRunways.find(
            r => r.primary && r.icao === airfield.icao && r.name === airfield.name);
        const at = primary?.center ?? geodeticToWorld(this.planetTerrain.basis, airfield.lat, airfield.lon, 0);
        await this.planetTerrain.heights.ensureLoadedAroundWorld(at.x, -at.z, AIRFIELD_GROUND_RADIUS_M);
        // Elevation of the real ground, which on a runway, apron or graded
        // taxiway is its pad's surface and elsewhere is whatever is there.
        const groundElevationAt = (e: number, n: number) =>
            this.planetTerrain.heights.geodeticHeightAtWorld(e, -n);
        // What the ground is made of, for a strip that is drawn as ground.
        const groundCoverAt = (e: number, n: number) =>
            this.planetTerrain.drawnCoverAtWorld(e, -n);

        const built = buildAirfieldModel(
            airfield, this.planetTerrain.basis, this.materials,
            groundElevationAt, groundCoverAt);
        if (built !== undefined) {
            this.pendingGroundStrips.push(...built.groundStrips);
            for (const strip of built.groundStrips) {
                // Infinity already here means the sea-level guard built it
                // (see RUNWAY_SEA_LEVEL_GUARD_M) - its cover is never
                // trusted, at any zoom, so it must not be finalized either.
                if (strip.paintedZoom !== Infinity) {
                    this.finalizeGroundStrip(strip);
                }
            }
            // A weapons target rather than plain scenery: an airfield is what
            // the ILS needles guide to, and picking one as a target is how the
            // player asks for them.
            const entity = new GroundTargetEntity(
                built.model, undefined, 'Airbase', airfield.icao || airfield.name);
            entity.position.copy(built.origin);
            // Drawn only within the player's airfields view range; still solid past it.
            entity.renderRangeM = () => viewLayerM(this.configService.viewRanges.getActive(), 'airfields');
            if (primary !== undefined) {
                entity.approachRunway = {
                    center: primary.center.clone(),
                    heading: primary.heading,
                    halfLength: primary.halfLength,
                };
            }
            this.scene.add(entity);
            this.addPavementColliders(airfield, pavementColliders(
                built.solidPavement, built.origin, AIRFIELD_SURFACE_EPS_M));
        }
        this.addBuildingColliders(airfield);
    }

    /** At the wheel: the aircraft held where it is, the camera behind the car. */
    private beginDriving(car: PlayerCarEntity, roadsAt: THREE.Vector3): void {
        this.drivenCar = car;
        (globalThis as Record<string, unknown>).__drivenCar = car;
        this.driveRoadsAt.copy(roadsAt);
        this.driveWallsTime = -Infinity;
        this.heldDriveKeys.clear();
        this.driveCamReady = false;
        if (this.state === GameState.PLAYER) {
            this.player.setSimulationPaused(true);
            if (this.view !== PlayerViewState.EXTERIOR_BEHIND) {
                this.setExteriorView(PlayerViewState.EXTERIOR_BEHIND);
            }
        }
        this.showOnFootHint('W S: gas / brake / reverse   A D: steer   Space: handbrake   Shift+F7: get out', 8);
    }

    /** Building walls within DRIVE_WALLS_RADIUS_M of `p`: the terrain's, then the airfields' boxes. */
    private driveWallsNear(p: THREE.Vector3): Float32Array {
        const terrain = this.planetTerrain.wallSegmentsNear(p, DRIVE_WALLS_RADIUS_M);
        const boxes: number[] = [];
        for (const pad of this.buildingPads) {
            const reach = DRIVE_WALLS_RADIUS_M + pad.halfLength + pad.halfWidth;
            if ((pad.centerX - p.x) ** 2 + (pad.centerZ - p.z) ** 2 > reach * reach) continue;
            const sh = Math.sin(pad.heading), ch = Math.cos(pad.heading);
            const corner = (l: number, w: number): [number, number] =>
                [pad.centerX + sh * l * pad.halfLength + ch * w * pad.halfWidth,
                    pad.centerZ + ch * l * pad.halfLength - sh * w * pad.halfWidth];
            const c = [corner(1, 1), corner(1, -1), corner(-1, -1), corner(-1, 1)];
            const y = pad.surfaceY - 100; // a box's walls reach the ground, whatever its roof
            for (let i = 0; i < 4; i++) {
                const [ax, az] = c[i], [bx, bz] = c[(i + 1) % 4];
                boxes.push(ax, y, az, bx, y, bz);
            }
        }
        const out = new Float32Array(terrain.length + boxes.length);
        out.set(terrain);
        out.set(boxes, terrain.length);
        return out;
    }

    /** Out of the car (Shift+F7): it stays parked where it stopped, the aircraft goes on. */
    private endDriving(): void {
        const car = this.drivenCar;
        if (!car) return;
        car.input.throttle = 0;
        car.input.steer = 0;
        car.input.handbrake = true;
        car.state.speed = 0;
        this.drivenCar = undefined;
        this.heldDriveKeys.clear();
        if (this.state === GameState.PLAYER) {
            this.player.setSimulationPaused(false);
        }
        this.showOnFootHint('', 0);
    }

    /** Each frame at the wheel: the keys to the car, fresh roads ahead, the camera behind it. */
    private placeDriveCamera(): void {
        const car = this.drivenCar;
        if (!car) return;
        const held = (keys: Set<string>) => [...keys].some(k => this.heldDriveKeys.has(k));
        car.input.throttle = (held(ON_FOOT_FORWARD_KEYS) ? 1 : 0) - (held(ON_FOOT_BACK_KEYS) ? 1 : 0);
        car.input.steer = (held(ON_FOOT_RIGHT_KEYS) ? 1 : 0) - (held(ON_FOOT_LEFT_KEYS) ? 1 : 0);
        car.input.handbrake = this.heldDriveKeys.has('Space');

        const p = car.position;
        if ((p.x - this.driveRoadsAt.x) ** 2 + (p.z - this.driveRoadsAt.z) ** 2 > DRIVE_ROADS_REFRESH_M ** 2) {
            this.driveRoadsAt.copy(p);
            car.setRoads(this.planetTerrain.roadSegmentsNear(p, DRIVE_ROADS_RADIUS_M));
        }
        // Walls nearer and fresher: buildings stream in as the car goes.
        const wallsNow = performance.now();
        if (wallsNow - this.driveWallsTime > DRIVE_WALLS_REFRESH_MS
            || (p.x - this.driveWallsAt.x) ** 2 + (p.z - this.driveWallsAt.z) ** 2 > DRIVE_WALLS_REFRESH_M ** 2) {
            this.driveWallsAt.copy(p);
            this.driveWallsTime = wallsNow;
            car.setWalls(this.driveWallsNear(p));
        }

        const h = car.state.heading;
        const want = this._driveCamWant.set(
            p.x - Math.sin(h) * DRIVE_CAM_BEHIND_M, p.y + DRIVE_CAM_ABOVE_M, p.z - Math.cos(h) * DRIVE_CAM_BEHIND_M);
        const now = performance.now();
        const dt = this.driveCamReady ? Math.min(0.1, (now - this.driveCamAt) / 1000) : 1;
        this.driveCamAt = now;
        if (!this.driveCamReady) {
            this.driveCam.copy(want);
            this.driveCamReady = true;
        } else {
            this.driveCam.lerp(want, 1 - Math.exp(-DRIVE_CAM_FOLLOW_PER_S * dt));
        }
        // Not inside a house: drawn in toward the car, short of a wall between.
        const clear = car.clearTo(this.driveCam.x, this.driveCam.z, 0.5);
        if (clear < 1) {
            this.driveCam.x = p.x + (this.driveCam.x - p.x) * clear;
            this.driveCam.z = p.z + (this.driveCam.z - p.z) * clear;
        }
        const ground = car.surfaceAt(this.driveCam.x, this.driveCam.z);
        if (ground !== undefined) {
            this.driveCam.y = Math.max(this.driveCam.y, ground + 1.5);
        }
        const camera = this.playerCamera.main;
        camera.position.copy(this.driveCam);
        camera.up.copy(UP);
        camera.lookAt(p.x, p.y + 1.2, p.z);
        this.showOnFootHint(`${car.kmh.toFixed(0)} km/h`, 1);
    }

    /**
     * Shift+F7: a car on the street nearest to where the middle of the view
     * meets the ground (or on the ground there, with no street within
     * SPAWN_CAR_ROAD_REACH_M), and the player at its wheel (playerCar.ts).
     */
    private spawnCarAtView(): void {
        const camera = this.playerCamera.main;
        this.spawnCarRaycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
        const { origin, direction } = this.spawnCarRaycaster.ray;
        const terrain = this.planetTerrain;
        const below = (t: number) => {
            const h = terrain.heightAtWorld(origin.x + direction.x * t, origin.z + direction.z * t);
            return Number.isFinite(h) && origin.y + direction.y * t < h;
        };
        let lo = 0;
        let hi = -1;
        for (let t = 2; t <= 20_000; t += Math.max(2, t * 0.02)) {
            if (below(t)) {
                hi = t;
                break;
            }
            lo = t;
        }
        if (hi < 0) {
            console.info('spawn car: the view does not meet the ground');
            return;
        }
        for (let i = 0; i < 20; i++) {
            const mid = (lo + hi) / 2;
            if (below(mid)) {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        const hit = origin.clone().addScaledVector(direction, hi);
        const segments = terrain.roadSegmentsNear(hit, DRIVE_ROADS_RADIUS_M);
        const look = new THREE.Vector3(direction.x, 0, direction.z).normalize();
        const road = nearestSegment(segments, hit.x, hit.z, look.x, look.z, SPAWN_CAR_ROAD_REACH_M)
            ?? nearestSegment(segments, hit.x, hit.z, -look.z, look.x, SPAWN_CAR_ROAD_REACH_M);
        // On the street when there is one near, else where the view meets the ground.
        const x = road?.x ?? hit.x;
        const z = road?.z ?? hit.z;
        const heading = road ? Math.atan2(road.dx, road.dz) : Math.atan2(look.x, look.z);
        const car = new PlayerCarEntity(this.models.getModel(PLAYER_CAR_MODEL_URL), x, z, heading,
            (gx, gz) => terrain.drawnHeightAtWorld(gx, gz) ?? terrain.heightAtWorld(gx, gz), segments);
        this.scene.add(car);
        this.beginDriving(car, hit);
    }

    /**
     * Make an airfield's aprons, taxiways and steel decks solid at the height
     * they are drawn, as its runways already are - before, an aircraft that
     * left the runway sank 1.5 m into them. Before setupCombat they join the
     * world it sends; streamed in later, they go to the sim worker themselves.
     */
    private addPavementColliders(airfield: Airfield, colliders: CarrierMeshCollider[]): void {
        if (colliders.length === 0) {
            return;
        }
        // Pavement appearing around an aircraft on the ground below it would
        // put it 1.5 m into the surface. Only after a teleport onto a field
        // that is not yet built; that field is left soft rather than crashing it.
        if (this.worldSent && colliders.some(c => this.aircraftInBox(c))) {
            console.warn(`airfield ${airfield.icao || airfield.name}: pavement left soft, an aircraft is on it`);
            return;
        }
        this.sceneryMeshes.push(...colliders);
        if (this.worldSent) {
            this.combatSim.addStaticColliders(serializeStaticColliders([], [], colliders));
        }
    }

    /** True when a live aircraft is inside a collider's box, up to a few metres above its top. */
    private aircraftInBox(c: CarrierMeshCollider): boolean {
        const positions: THREE.Vector3[] = [this.player.position];
        for (const ai of this.aiOpponents) {
            if (ai.isAlive()) {
                positions.push(ai.position);
            }
        }
        if (this.wingman?.isAlive()) {
            positions.push(this.wingman.position);
        }
        return positions.some(p => {
            const x = p.x - c.originX, y = p.y - c.originY, z = p.z - c.originZ;
            return x >= c.aabb.min[0] && x <= c.aabb.max[0] && z >= c.aabb.min[2] && z <= c.aabb.max[2]
                && y <= c.aabb.max[1] + BUILDING_STREAM_CLEARANCE_M;
        });
    }

    /**
     * Move the scene's origin under the aircraft - or under the fixed camera,
     * when that is what is looking - once it is {@link REBASE_DISTANCE_M}
     * from it.
     *
     * The scene is the tangent plane at its origin, so "up" is only up there:
     * at Leipzig, 175 km from the DACH centre, the horizon leaned 1.6 degrees
     * and level flight was not level. Re-basing keeps the lean under a fifth
     * of a degree. Everything holding scene coordinates is carried across by
     * the same rigid shift, so nothing on the ground moves.
     *
     * Only away from home: the carrier, the ski jump and the authored airbase
     * are colliders that cannot take a tilt, and that area is small enough
     * not to need it. Waits for a quiet moment - no sim step in flight (its
     * answer would come back in the old frame) and no airfield half built
     * from the old one.
     */
    private maybeRebase(): void {
        if (this.airfieldStreamBusy || !this.combatSim.isIdle()) {
            return;
        }
        const p = this.rebaseDue();
        if (p !== undefined) {
            const under = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
            this.rebaseWorld(under.lat, under.lon);
        }
    }

    /**
     * Wait for a moment maybeRebase can act in. Call with streamHeld set: no
     * new sim step starts then, so the one in flight (and any airfield half
     * built) only has to finish. Gives up after REBASE_QUIET_WAIT_MS, and
     * update() re-bases once the hold is over.
     */
    private async quietForRebase(): Promise<void> {
        const until = performance.now() + REBASE_QUIET_WAIT_MS;
        while ((this.airfieldStreamBusy || !this.combatSim.isIdle()) && performance.now() < until) {
            await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
        }
    }

    /** Whether an aircraft at scene (x, z) is far enough out for the origin to move under it. */
    private isRebaseDistance(x: number, z: number): boolean {
        return !this.playArea.isHome && Math.hypot(x, z) >= REBASE_DISTANCE_M;
    }

    /** The scene point the origin should move under, or undefined while it is near enough. */
    private rebaseDue(): THREE.Vector3 | undefined {
        if (this.playArea.isHome || !this.worldSent) {
            return undefined;
        }
        const p = this.state === GameState.FIXED_CAMERA
            ? this.fixedCameraUpdater.getPosition(this._fixedCameraPos)
            : this.player.position;
        // Zoomed far out, the map moves further than that with every mouse
        // move: a re-base a frame dragged the map. The view only needs the
        // origin within its own height.
        const reach = this.mapView
            ? Math.max(REBASE_DISTANCE_M, this.mapView.cameraHeightAboveGround())
            : REBASE_DISTANCE_M;
        return Math.hypot(p.x, p.z) < reach ? undefined : p;
    }

    /**
     * Keys while flying or on foot. C climbs out or back in. On foot the walk
     * keys move the pilot, Shift+C works the canopy and doors, Esc and the
     * numpad orbit work as ever, and nothing else reaches the parked aircraft
     * or changes the view. True when handled.
     */
    private handleOnFootKey(event: KeyboardEvent): boolean {
        if (event.code === 'KeyC' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat && !this.replaying) {
                if (event.shiftKey && this.player.hasDoors) {
                    this.toggleAircraftDoors();
                } else if (this.onFoot) {
                    this.boardAircraft();
                } else {
                    this.climbOut();
                }
            }
            return true;
        }
        if (!this.onFoot) {
            return false;
        }
        if (event.code === 'KeyE' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat && !this.replaying) {
                if (this.onFoot.seat?.seated) this.standUp();
                else this.sitDown();
            }
            return true;
        }
        if (ON_FOOT_KEYS.has(event.code)) {
            event.preventDefault();
            event.stopPropagation();
            this.heldWalkKeys.add(event.code);
            return true;
        }
        if (event.code === 'Escape' || event.code in NUMPAD_ORBIT_DIR || event.code in NUMPAD_ZOOM_DIR
            || event.code === 'Numpad5') {
            return false;
        }
        // Flight keys and view changes: not while out of the aircraft.
        event.stopPropagation();
        if (/^F\d+$/.test(event.key)) {
            event.preventDefault();
        }
        return true;
    }

    /** The parked aircraft's fuselage as a box on the ground, and its heading, in `frame`. */
    private aircraftFootprint(out: WalkObstacle, frame: WalkFrame): WalkObstacle {
        const p = frame.toLocal(this.player.getDisplayPosition(), this._frameV);
        const f = this._aircraftFwd.copy(FORWARD).applyQuaternion(this.player.getDisplayQuaternion());
        const heading = Math.atan2(f.x, f.z) - frame.yaw();
        const box = this.player.getBodyBox(this._bodyBox);
        const zMin = box.min.z;
        const zMax = box.max.z;
        const mid = (zMin + zMax) / 2;
        out.heading = heading;
        out.halfLength = (zMax - zMin) / 2;
        out.halfWidth = clamp((zMax - zMin) * ON_FOOT_FUSELAGE_HALF_WIDTH_SHARE,
            ON_FOOT_FUSELAGE_HALF_WIDTH_MIN_M, ON_FOOT_FUSELAGE_HALF_WIDTH_MAX_M);
        out.x = p.x + Math.sin(heading) * mid;
        out.z = p.z + Math.cos(heading) * mid;
        // On deck, it is not in the way down in the hangar.
        out.level = frame.onCarrier ? p.y : undefined;
        return out;
    }

    /**
     * Over the parked aircraft (its span and length, any height): the height
     * of its top (scene frame, m), which the on-foot camera stays above;
     * -Infinity elsewhere.
     */
    private aircraftTopOver(x: number, z: number): number {
        if (!this.onFoot) return -Infinity;
        const p = this.player.getDisplayPosition();
        const box = this.player.getBodyBox(this._bodyBox);
        const h = this.onFoot.obstacle.heading + this.onFoot.frame.yaw();
        const dx = x - p.x;
        const dz = z - p.z;
        // Into the body frame on the ground: +Z forward, +X left.
        const along = dx * Math.sin(h) + dz * Math.cos(h);
        const across = dx * Math.cos(h) - dz * Math.sin(h);
        const margin = 0.5;
        if (along < box.min.z - margin || along > box.max.z + margin
            || across < box.min.x - margin || across > box.max.x + margin) {
            return -Infinity;
        }
        return p.y + box.max.y;
    }

    /**
     * Where the pilot climbs down and back up: off the fuselage's left side,
     * level with the seat, in the footprint's frame (y: the aircraft's origin).
     */
    private ladderPoint(footprint: WalkObstacle, frame: WalkFrame, out: THREE.Vector3): THREE.Vector3 {
        const p = frame.toLocal(this.player.getDisplayPosition(), this._frameV);
        const seatZ = this.player.getPilotSeat(this._seat)?.z ?? 0;
        const h = footprint.heading;
        const out_ = footprint.halfWidth + ON_FOOT_LADDER_OUT_M;
        // Body +X is the aircraft's left: (cos h, -sin h) on the ground.
        return out.set(
            p.x + Math.sin(h) * seatZ + Math.cos(h) * out_,
            p.y,
            p.z + Math.cos(h) * seatZ - Math.sin(h) * out_);
    }

    /** The aircraft's speed over what it stands on: on the deck, standing still is moving with the ship. */
    private playerGroundSpeed(): number {
        const p = this.player.getDisplayPosition();
        return this.carrierSurface.contains(p.x, p.y, p.z)
            ? this._frameV.copy(this.player.velocityVector).sub(this.carrierVelocity).length()
            : this.player.velocityVector.length();
    }

    /** Shift+C: open the canopy and doors where the aircraft stands still, or shut them. */
    private toggleAircraftDoors(): void {
        const player = this.player;
        if (player.hiddenForSequence || player.isCrashed) {
            return;
        }
        const onFoot = this.onFoot;
        if (onFoot) {
            const ladder = this.ladderPoint(this.aircraftFootprint(onFoot.obstacle, onFoot.frame), onFoot.frame, this._ladder);
            const c = onFoot.controller;
            if (onFoot.toHangarRun || Math.hypot(c.x - ladder.x, c.z - ladder.z) > ON_FOOT_DOORS_RADIUS_M) {
                this.showOnFootHint('Walk to the aircraft to open the canopy', 2);
                return;
            }
        }
        if (!player.areDoorsOpen
            && (!player.isLanded || this.playerGroundSpeed() > ON_FOOT_EXIT_MAX_SPEED_MPS)) {
            this.showOnFootHint('Land and stop to open the canopy', 2);
            return;
        }
        player.toggleDoors();
    }

    /** C in flight: climb out, if the aircraft is standing still on the ground. */
    private climbOut(): void {
        if (this.view === PlayerViewState.SHOWCASE || this.view === PlayerViewState.FIXED) {
            return;
        }
        if (this.player.hiddenForSequence) {
            // On its way up from the hangar: nothing to climb out of yet.
            return;
        }
        const p = this.player.getDisplayPosition();
        if (!this.player.isLanded || this.player.isCrashed) {
            this.showOnFootHint('Land and stop to climb out', 2);
            return;
        }
        const walk = this.carrierWalk;
        const onCarrier = this.carrierSurface.contains(p.x, p.y, p.z);
        if (this.playerGroundSpeed() > ON_FOOT_EXIT_MAX_SPEED_MPS) {
            this.showOnFootHint('Stop to climb out', 2);
            return;
        }
        if (onCarrier && !walk) {
            this.showOnFootHint('The carrier is still loading', 2);
            return;
        }
        const frame = onCarrier ? this.carrierWalkFrame : this.sceneWalkFrame;
        const obstacle = this.aircraftFootprint({ x: 0, z: 0, heading: 0, halfWidth: 1, halfLength: 1 }, frame);
        const obstacles = [obstacle];
        const controller = new PilotWalkController(onCarrier && walk
            ? this.carrierWalkWorld(walk, obstacles)
            : {
                groundAt: (x, z) => this.groundHeightAt(x, z),
                // Water, unless a pad (a pier, a runway out on fill) stands in it.
                isWater: (x, z) => !this.planetTerrain.isLandAtWorld(x, z) && this.surfacePads.sampleYMax(x, z) === -Infinity,
                obstacles,
            });
        const ladder = this.ladderPoint(obstacle, frame, this._ladder);
        // Facing the aircraft, just climbed down: the camera behind them sees it.
        // On the carrier, on the level the aircraft stands on (its origin is above its wheels).
        controller.place(ladder.x, ladder.z, obstacle.heading - Math.PI / 2, onCarrier ? ladder.y : undefined);
        this.beginOnFoot({ controller, frame, obstacle, obstacles });
        this.showOnFootHint('W A S D: walk, Shift: run, C at the cockpit: board, E: sit, right-click: helmet', 4);
    }

    /** Carrier-local walking: the floor at the pilot's level, the hull's walls, `obstacles`. */
    private carrierWalkWorld(walk: CarrierWalkSurface, obstacles: WalkObstacle[]): WalkWorld {
        return {
            groundAt: (x, z, fromY) => walk.floorAt(x, z, fromY ?? Infinity),
            blocked: (x0, z0, x1, z1, y) => walk.blocked(x0, z0, x1, z1, y),
            obstacles,
        };
    }

    /** Out on foot, `onFoot` placed: the walker shown, the aircraft left, the camera behind. */
    private beginOnFoot(onFoot: NonNullable<Game['onFoot']>): void {
        if (!this.onFootWalker) {
            this.onFootWalker = new PilotWalkerEntity(this.models, loadSettings().pilotHelmet);
            this.onFootWalker.footGround = (x, z, fromY) => this.onFootFloorAt(x, z, fromY);
            this.scene.add(this.onFootWalker);
        }
        this.onFoot = onFoot;
        this.refreshOnFootObstacles();
        this.heldWalkKeys.clear();
        this.onFootWalker.enabled = true;
        // Out on your feet, whatever the figure was doing when last seen.
        this.onFootWalker.seated = false;
        this.onFootWalker.settle();
        this.syncOnFootWalker();
        this.player.setPilotOut(true);
        this.resetOrbit();
        restoreMainCameraParameters(this.playerCamera.main);
        this.setExteriorView(PlayerViewState.ON_FOOT);
    }

    /**
     * The ready room start: the player's aircraft held unseen at take-off
     * position 1 (as the hangar spawn), the pilot on foot in the ready room.
     * Boarding the Su-33 in the hangar's spawn slot runs it up to the deck.
     */
    private startInReadyRoom(hint = 'Your Su-33 is in the hangar: down the stair, through the starboard door. '
        + 'W A S D: walk, C at its cockpit: board'): void {
        const walk = this.carrierWalk;
        if (!walk) return;
        if (!CARRIER_HAS_HANGAR_RUN) {
            this.startInReadyRoomOnDeck(walk);
            return;
        }
        this.player.hiddenForSequence = true;
        this.player.setSimulationPaused(true);
        // The player's own box: nowhere the pilot can walk.
        const obstacle: WalkObstacle = { x: 0, z: 1e6, heading: 0, halfWidth: 0, halfLength: 0 };
        const obstacles = [obstacle];
        const controller = new PilotWalkController(this.carrierWalkWorld(walk, obstacles));
        const s = KUZ_READY_ROOM_START;
        controller.place(s.x, s.z, s.heading, s.y);
        this.beginOnFoot({ controller, frame: this.carrierWalkFrame, obstacle, obstacles, toHangarRun: true, fromReadyRoom: true, hint });
    }

    /**
     * The ready room start with no hangar run (the Ulyanovsk): the aircraft
     * stands at take-off position 1, there to be seen, and the pilot walks up
     * to it from the ready room: the trunk up into the island, out of its door
     * onto the flight deck, and boards it with C as after any walk.
     */
    private startInReadyRoomOnDeck(walk: CarrierWalkSurface): void {
        const frame = this.carrierWalkFrame;
        const obstacle = this.aircraftFootprint({ x: 0, z: 0, heading: 0, halfWidth: 1, halfLength: 1 }, frame);
        const obstacles = [obstacle];
        const controller = new PilotWalkController(this.carrierWalkWorld(walk, obstacles));
        const s = KUZ_READY_ROOM_START;
        controller.place(s.x, s.z, s.heading, s.y);
        this.beginOnFoot({
            controller, frame, obstacle, obstacles, fromReadyRoom: true,
            hint: 'Your aircraft is on deck at the ski-jump: to starboard and through the aft door, up the two ladders right behind it, one over the other, '
                + 'out at the island\'s stern. W A S D: walk, C at its cockpit: board',
        });
    }

    /**
     * Out of the aircraft wherever it is (flying, moving, seen from a URL's
     * camera) and aboard the carrier on foot, as the ready room start: the
     * aircraft set at the deck's take-off spot and held unseen until you
     * board in the hangar, when it comes up from there. From a URL's camera,
     * play starts here. Nothing without the carrier's floors.
     */
    private leaveAircraftAboard(): void {
        if (this.onFoot || !this.carrierWalk) return;
        if (this.state === GameState.FIXED_CAMERA) {
            this.heldFixedCameraKeys.clear();
            this.fixedCameraRates = zeroFixedCameraRates();
            this.state = GameState.PLAYER;
        }
        this.endHangarSpawn();
        this.player.reset(this.carrierTakeoffSpawnPosition(), PLAYER_CARRIER_TAKEOFF_HEADING, this.carrierTakeoffSpawn());
        this.startInReadyRoom('Your aircraft is in the hangar: C at its cockpit to board. W A S D: walk, E: sit');
    }

    /** C on foot: back in, from beside the cockpit. */
    private boardAircraft(): void {
        const onFoot = this.onFoot;
        if (!onFoot) return;
        if (onFoot.toHangarRun) {
            this.boardInHangar(onFoot.controller);
            return;
        }
        const ladder = this.ladderPoint(this.aircraftFootprint(onFoot.obstacle, onFoot.frame), onFoot.frame, this._ladder);
        const c = onFoot.controller;
        if (Math.hypot(c.x - ladder.x, c.z - ladder.z) > ON_FOOT_BOARD_RADIUS_M) {
            this.showOnFootHint('Walk to the cockpit, on the left, to board', 2);
            return;
        }
        this.endOnFoot();
        this.resetOrbit();
        this.setCockpitFrontView();
    }

    /** From the ready room: board the Su-33 in the hangar, which runs it up to the deck. */
    private boardInHangar(c: PilotWalkController): void {
        const at = this._ladder;
        const known = this.hangarBoardingPoint(at);
        if (!known || Math.abs(c.y - at.y) > 1 || Math.hypot(c.x - at.x, c.z - at.z) > ON_FOOT_BOARD_RADIUS_M) {
            this.showOnFootHint('Walk to the Su-33\'s cockpit, on its left, in the hangar', 3);
            return;
        }
        this.endOnFoot();
        this.resetOrbit();
        this.startHangarSpawn();
        // Watch it go up; the view comes back to the player when the run hands over.
        const run = this.hangarSpawn?.chaseTarget;
        this.setExteriorView(PlayerViewState.EXTERIOR_BEHIND);
        this.setExteriorSubject(run?.isAvailable() ? run : undefined);
    }

    /** Carrier-local: where to stand to board the Su-33 in the hangar's spawn slot; false if not there. */
    private hangarBoardingPoint(out: THREE.Vector3): boolean {
        const seatZ = this.player.getPilotSeat(this._seat)?.z ?? 0;
        return this.parkedAircraft?.boardingPoint(KUZ_HANGAR_SPAWN_SLOT, seatZ, READY_ROOM_BOARD_OUT_M, out) ?? false;
    }

    /** Back aboard, at once (boarding, a respawn). */
    /**
     * The pilots aboard, once the carrier's floors are in: shown standing at
     * their spots (moving with the ship), and only within sight of it.
     */
    private syncCrew(delta = 0, replay?: CrewState): void {
        if (!this.carrierWalk) return;
        if (this.crew.length === 0) {
            this.crew = KUZ_CREW_SPOTS.map((spot, i) => {
                // Some with their helmets off.
                // Each of their own size, build and suit, the same every time.
                const walker = new PilotWalkerEntity(this.models, i % 2 === 0, pilotLook(i + 1));
                // Found sitting, not sitting down.
                walker.seated = spot.seated === true;
                walker.settle();
                walker.xray = false;
                walker.footGround = (x, z, fromY) => this.carrierFloorAt(x, z, fromY);
                this.scene.add(walker);
                return { walker, spot: { ...spot } };
            });
        }
        const frame = this.carrierWalkFrame;
        const camera = this.playerCamera.main.position;
        // Nobody yet when the recording began: where they are found.
        for (const { walker, spot } of replay?.pilots.length ? replay.pilots : this.crew) {
            frame.toWorld(this._frameV.set(spot.x, spot.y, spot.z), walker.position);
            frame.toWorld(this._frameV.set(0, 0, 0), walker.floorOrigin);
            walker.heading = spot.heading + frame.yaw();
            walker.speedMps = 0;
            walker.grade = 0;
            walker.seated = spot.seated === true;
            walker.indoors = kuzIndoors(spot.x, spot.y, spot.z);
            walker.lampShare = kuzLampShare(spot.x, spot.y, spot.z);
            // In flight, or from a URL's camera (or behind the menus): wherever the camera is near.
            walker.enabled = walker.position.distanceTo(camera) < CREW_SHOWN_WITHIN_M;
            const inHangar = walker.indoors && inHangarPlan(spot.x);
            if (inHangar) this.hangarEntities.add(walker);
            else this.hangarEntities.delete(walker);
            walker.still = inHangar && !this.carrierView.hangar || !this.figureInView(spot.x, spot.y, spot.z);
        }
        this.syncShipCrew(camera, delta, replay);
    }

    /** The pilot on foot, drawn: the replay's while one plays. */
    private get walkedFigure(): PilotWalkerEntity | undefined {
        return this.replaying ? this.replayCrew?.onFoot?.walker : this.onFoot && this.onFootWalker;
    }

    /** Everyone aboard, and the pilot on foot, for the recording. */
    private captureCrew(): CrewState {
        const paces = new Float32Array(this.crewWalks.length * CREW_PACE_FLOATS);
        this.crewWalks.forEach((walk, i) => walk.capture(paces, i * CREW_PACE_FLOATS));
        const w = this.onFootWalker;
        const frame = this.onFoot?.frame;
        return {
            clock: this.crewClock,
            paces,
            pilots: this.crew,
            onFoot: w && frame && {
                walker: w,
                onCarrier: frame.onCarrier,
                position: frame.toLocal(w.position, new THREE.Vector3()),
                heading: w.heading - frame.yaw(),
                speedMps: w.speedMps,
                grade: w.grade,
                seated: w.seated,
                indoors: w.indoors,
                lampShare: w.lampShare,
            },
        };
    }

    /** Everyone aboard, and the pilot on foot, where they were at replay time `t`, moving as they did. */
    private replayCrewTo(t: number): void {
        const was = this.replayCrewAt;
        this.replayCrewAt = t;
        // A seek (or the loop back to the start) is a jump, not a stretch of walking.
        const delta = was === undefined || t < was || t - was > REPLAY_CREW_MAX_STEP_S ? 0 : t - was;
        const crew = this.replayCrew = this.worldRecorder.sampleCrew(t);
        if (!crew) return;
        if (this.onFootWalker) this.onFootWalker.enabled = false;
        for (const { walker } of this.crew) walker.enabled = false;
        for (const { walker } of crew.pilots) this.castPilot(walker, false);
        this.syncCrew(delta, crew);
        const { onFoot } = crew;
        if (onFoot) {
            const { walker } = onFoot;
            const frame = onFoot.onCarrier ? this.carrierWalkFrame : this.sceneWalkFrame;
            this.castPilot(walker, true);
            frame.toWorld(onFoot.position, walker.position);
            frame.toWorld(this._frameV.set(0, 0, 0), walker.floorOrigin);
            walker.footGround = onFoot.onCarrier
                ? (x, z, fromY) => this.carrierFloorAt(x, z, fromY)
                : (x, z) => this.groundHeightAt(x, z);
            walker.heading = onFoot.heading + frame.yaw();
            walker.speedMps = onFoot.speedMps;
            walker.grade = onFoot.grade;
            walker.seated = onFoot.seated;
            walker.indoors = onFoot.indoors;
            walker.lampShare = onFoot.lampShare;
            walker.still = false;
            walker.enabled = true;
        }
        this.player.setPilotOut(onFoot !== undefined);
        // The world holds still in a replay (scene.update is not run): these move by its clock.
        const figures = new Set([...crew.pilots, ...this.crew, ...this.shipCrew].map(m => m.walker));
        figures.add(onFoot?.walker);
        for (const walker of figures) {
            if (walker?.enabled) walker.update(delta);
        }
    }

    /** `walker` as the pilot on foot, seen through what hides them, or as one of those standing about. */
    private castPilot(walker: PilotWalkerEntity, onFoot: boolean): void {
        walker.xray = onFoot;
        walker.footGround = onFoot
            ? (x, z, fromY) => this.onFootFloorAt(x, z, fromY)
            : (x, z, fromY) => this.carrierFloorAt(x, z, fromY);
    }

    /** Everyone back in their live parts after a replay; the live flight's next frame places them. */
    private restoreCrewFromReplay(): void {
        this.replayCrewAt = undefined;
        if (!this.replayCrew) return;
        this.replayCrew = undefined;
        for (const { walker } of this.crew) this.castPilot(walker, false);
        if (this.onFootWalker) {
            this.castPilot(this.onFootWalker, true);
            this.onFootWalker.enabled = this.onFoot !== undefined;
            this.onFootWalker.seated = this.onFoot?.seat?.seated === true;
        }
        this.player.setPilotOut(this.onFoot !== undefined);
        this.syncOnFootWalker();
        this.syncCrew();
    }

    /**
     * The ship's company, moving with the ship: those in the rooms and the hangar
     * on the level of the pilot on foot (or the camera, with nobody on foot), and
     * those on the flight deck from anywhere near it.
     */
    private syncShipCrew(camera: THREE.Vector3, delta: number, replay?: CrewState): void {
        if (!replay) this.crewClock += delta;
        const clock = replay?.clock ?? this.crewClock;
        const frame = this.carrierWalkFrame;
        const at = this._shipCrewAt;
        const live = this.onFoot?.frame.onCarrier ? this.onFoot.controller : undefined;
        const visitor = replay ? (replay.onFoot?.onCarrier ? replay.onFoot.position : undefined) : live;
        if (visitor) {
            at.set(visitor.x, visitor.y, visitor.z);
        } else {
            frame.toLocal(camera, at);
            at.y -= CREW_PICK_HEIGHT_M;
        }
        for (const member of this.shipCrew) {
            const { post } = member;
            const walk: CrewPace | undefined = member.walk && replay
                ? member.walk.recorded(replay.paces, this.crewWalks.indexOf(member.walk) * CREW_PACE_FLOATS)
                : member.walk;
            if (member.walk && !replay) this.moveCrew(member, member.walk, delta, visitor);
            if (walk) this.placeCrew(member, walk);
            const outside = post.room === 'deck';
            const shown = (outside || kuzIndoors(at.x, at.y, at.z)) && crewPostInView(post, at.x, at.y, at.z);
            if (!shown) {
                if (member.walker) member.walker.enabled = false;
                continue;
            }
            if (!member.walker) {
                const made = new PilotWalkerEntity(this.models, false, post.look);
                made.seated = post.seated === true;
                made.upright = true;
                made.settle();
                made.xray = false;
                made.indoors = !outside;
                made.lampShare = outside ? 0 : 1;
                // The flight deck is not all one height.
                const floor = outside ? this.carrierWalk?.floorAt(post.x, post.z, post.y + 0.5) : undefined;
                if (floor !== undefined && Number.isFinite(floor)) post.y = floor;
                if (member.walk) made.footGround = (x, z, fromY) => this.carrierFloorAt(x, z, fromY);
                this.scene.add(made);
                member.walker = made;
                if (outside) this.outdoorEntities.add(made);
                else if (post.room === 'hangar') this.hangarEntities.add(made);
            }
            const walker = member.walker;
            if (walk && !outside) {
                if (post.room === 'hangar') this.hangarEntities.add(walker);
                else this.hangarEntities.delete(walker);
                walker.lampShare = kuzLampShare(post.x, post.y, post.z);
            }
            frame.toWorld(this._frameV.set(post.x, post.y, post.z), walker.position);
            frame.toWorld(this._frameV.set(0, 0, 0), walker.floorOrigin);
            // Whoever walks up to them is looked at, until they walk on.
            const near = visitor !== undefined && Math.abs(visitor.y - post.y) < 1
                && Math.hypot(visitor.x - post.x, visitor.z - post.z) < CREW_NOTICE_WITHIN_M;
            member.noticed = Math.max(0, Math.min(1, member.noticed + (near ? delta : -delta) / CREW_NOTICE_S));
            walker.gesture = crewGesture(post, clock, member.gesture);
            if (walk) fade(member.gesture, walk.settled);
            if (visitor) attend(member.gesture, post, visitor.x, visitor.z, member.noticed);
            // The feet go where they walk.
            if (walk) member.gesture.bodyTurn *= walk.settled;
            walker.speedMps = walk?.speed ?? 0;
            walker.grade = walk?.grade ?? 0;
            walker.heading = post.heading + member.gesture.bodyTurn + frame.yaw();
            walker.still = walker.position.distanceTo(camera) > (walk?.walking ? CREW_SHOWN_WITHIN_M : CREW_STILL_BEYOND_M)
                || !this.carrierView.outside && outside || !this.carrierView.hangar && post.room === 'hangar'
                || !this.figureInView(post.x, post.y, post.z);
            walker.enabled = true;
        }
    }

    /** One who walks taken on along their round, over the coamings and stopping for whoever is in front of them. */
    private moveCrew(member: ShipCrewMember, walk: CrewWalk, delta: number, visitor: { x: number; y: number; z: number } | undefined): void {
        const { post } = member;
        const inWay = this._crewInWay;
        inWay.length = 0;
        if (visitor && Math.abs(visitor.y - post.y) < 1.2) inWay.push(visitor);
        walk.update(delta, this.crewFloor, inWay, this.crewWalks);
    }

    /** Their post where they are on their round. */
    private placeCrew(member: ShipCrewMember, walk: CrewPace): void {
        const { post } = member;
        post.x = walk.x;
        post.y = walk.y;
        post.z = walk.z;
        post.heading = walk.heading;
        post.solo = walk.solo ?? member.solo;
        if (member.room === 'deck') return;
        // In and out of the hangar, and from deck to deck.
        post.room = inHangarPlan(post.x) ? 'hangar' : member.room === 'hangar' ? 'rooms' : member.room;
        post.climbing = Math.abs(walk.grade) > 0.4;
    }
    private readonly _crewInWay: { x: number; z: number }[] = [];
    private readonly crewWalks: readonly CrewWalk[] = this.shipCrew.flatMap(m => m.walk ?? []);
    private readonly crewFloor = (x: number, z: number, fromY: number): number => this.carrierWalk?.floorAt(x, z, fromY) ?? NaN;

    /**
     * The pilot under the pointer (page px), if there is one to take over:
     * the index of one standing aboard, in plain sight (or seen through the
     * cutaway), or 'seat' for your own in the cockpit, seen from outside.
     */
    private pilotAt(clientX: number, clientY: number): number | 'seat' | undefined {
        const ray = this.pointerRay(clientX, clientY);
        if (!ray) return undefined;
        const { origin, direction } = ray;
        const shown = this.crew.filter(m => m.walker.enabled);
        const hit = pickStandingPilot(origin, direction, shown.map(m => m.walker.position));
        if (hit >= 0 && this.crewInSight(shown[hit].spot, origin)) return this.crew.indexOf(shown[hit]);
        const seat = !this.onFoot && this.state === GameState.PLAYER && this.view !== PlayerViewState.COCKPIT_FRONT
            ? this.player.getSeatedPilotWorld(this._pickSeat) : undefined;
        if (seat && pickPoint(origin, direction, [seat], SEATED_PILOT_PICK_RADIUS_M) === 0) return 'seat';
        return undefined;
    }

    /** The ray from the camera through the pointer (page px), while playing or looking from a URL's camera; undefined otherwise. */
    private pointerRay(clientX: number, clientY: number): THREE.Ray | undefined {
        if (this.state !== GameState.PLAYER && this.state !== GameState.FIXED_CAMERA) return undefined;
        if (this.replaying || this.view === PlayerViewState.SHOWCASE) return undefined;
        const container = document.getElementById('container');
        if (!container) return undefined;
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return undefined;
        this._pickNdc.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
        this.pilotPickRaycaster.setFromCamera(this._pickNdc, this.playerCamera.main);
        return this.pilotPickRaycaster.ray;
    }

    /** The free seat under the pointer (page px) the pilot on foot is near enough to sit in, if any. */
    private seatAt(clientX: number, clientY: number): CrewSpot | undefined {
        const onFoot = this.onFoot;
        if (!onFoot?.frame.onCarrier || onFoot.seat) return undefined;
        const ray = this.pointerRay(clientX, clientY);
        if (!ray) return undefined;
        const c = onFoot.controller;
        const seats = KUZ_SEATS.filter(s => !this.seatTaken(s)
            && nearestSeat([s], c.x, c.y, c.z, SIT_CLICK_REACH_M) !== undefined);
        const points = seats.map(s => this.carrierWalkFrame.toWorld(new THREE.Vector3(s.x, s.y + SEAT_PICK_HEIGHT_M, s.z), new THREE.Vector3()));
        const hit = pickPoint(ray.origin, ray.direction, points, SEAT_PICK_RADIUS_M);
        return hit >= 0 ? seats[hit] : undefined;
    }

    /** The carrier's lift or lift door under the pointer (page px), if one is in plain sight there. */
    private machineAt(clientX: number, clientY: number): ReturnType<CarrierMachinery['pick']> {
        const machinery = this.carrierMachinery;
        if (!machinery || this.replaying) return undefined;
        // On foot or flying, and from a URL's free camera too (not over its map).
        const free = this.state === GameState.FIXED_CAMERA && !this.mapView;
        if (!free && (this.state !== GameState.PLAYER || this.view === PlayerViewState.SHOWCASE)) {
            return undefined;
        }
        const container = document.getElementById('container');
        if (!container) return undefined;
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return undefined;
        this._machineNdc.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
        this.machinePickRaycaster.setFromCamera(this._machineNdc, this.playerCamera.main);
        // Into the ship's frame: the parts' own faces, and the walk surface to see past nothing.
        const { origin, direction } = this.machinePickRaycaster.ray;
        const eye = this.carrierWalkFrame.toLocal(origin, this._machineEye);
        const ahead = this.carrierWalkFrame.toLocal(this._machineAhead.copy(origin).add(direction), this._machineDir).sub(eye).normalize();
        const walk = this.carrierWalk;
        return machinery.pick(eye, ahead, hit => {
            if (!walk || this.cutOpen > 0.5) return true;
            // Up to just short of it: the part itself is in the walk surface too.
            const d = hit.distanceTo(eye);
            const back = Math.max(0, d - MACHINE_PICK_CLEAR_M) / Math.max(d, 1e-6);
            return walk.clearShare(eye.x, eye.y, eye.z,
                eye.x + (hit.x - eye.x) * back, eye.y + (hit.y - eye.y) * back, eye.z + (hit.z - eye.z) * back) >= 1;
        });
    }

    /** No wall, deck or deckhead between the camera (scene frame) and the pilot at `spot`'s chest, or the cutaway is open. */
    private crewInSight(spot: CrewSpot, eye: THREE.Vector3): boolean {
        const walk = this.carrierWalk;
        if (!walk || this.cutOpen > 0.5) return true;
        const from = this.carrierWalkFrame.toLocal(eye, this._frameW);
        return walk.clearShare(from.x, from.y, from.z, spot.x, spot.y + 1.3, spot.z) > 0.97;
    }

    /** A click on the view: take over the pilot under it, if any. */
    private clickPilot(clientX: number, clientY: number): void {
        const at = this.pilotAt(clientX, clientY);
        if (at === undefined) {
            // Not a pilot: a free seat near enough, to sit in.
            const seat = this.seatAt(clientX, clientY);
            if (seat) this.sitDown(seat);
            return;
        }
        if (at === 'seat') {
            this.climbOut();
        } else {
            this.takeOverCrew(at);
        }
    }

    /**
     * Walk as the pilot standing at crew spot `i`: you are in their boots,
     * and the pilot you were stands where you left them. From the cockpit,
     * you climb out first where you can (landed and stopped); anywhere else
     * (flying, from a URL's camera) the flight is left for the ready room
     * start's (leaveAircraftAboard), and the pilot you were waits there.
     */
    private takeOverCrew(i: number): void {
        if (!this.crew[i]) return;
        if (!this.onFoot) {
            const canClimbOut = this.state === GameState.PLAYER && this.player.isLanded && !this.player.isCrashed
                && !this.player.hiddenForSequence;
            if (canClimbOut) this.climbOut();
            if (!this.onFoot) {
                this.leaveAircraftAboard();
                // Not "stop to climb out": you are out.
                this.showOnFootHint('', 0);
            }
            if (!this.onFoot) return;
        }
        const onFoot = this.onFoot;
        const walker = this.onFootWalker;
        if (!onFoot.frame.onCarrier || !walker) {
            this.showOnFootHint('Aboard the carrier only', 2);
            return;
        }
        // Copied, not changed in place: the recording keeps who stood where until now.
        const member = { ...this.crew[i] };
        this.crew = this.crew.map((m, k) => k === i ? member : m);
        const c = onFoot.controller;
        // The pilot you were stays where you left them: in their seat, if they sat in one.
        const left: CrewSpot = onFoot.seat?.seated ? { ...onFoot.seat, seated: true } : { x: c.x, y: c.y, z: c.z, heading: c.heading };
        const to = member.spot;
        // A seated pilot: you sit where they sit, standing in front of the seat once you get up.
        onFoot.seat = to.seated ? { ...to, seated: true } : undefined;
        const stand = to.seated ? seatStandSpot(to) : to;
        c.place(stand.x, stand.z, stand.heading, stand.y + 0.3);
        // Swap the figures: each keeps its own look (helmet) and gait.
        this.onFootWalker = member.walker;
        this.onFootWalker.still = false;
        this.onFootWalker.footGround = (x, z, fromY) => this.onFootFloorAt(x, z, fromY);
        this.onFootWalker.enabled = true;
        this.onFootWalker.xray = true;
        member.walker = walker;
        member.walker.xray = false;
        member.walker.footGround = (x, z, fromY) => this.carrierFloorAt(x, z, fromY);
        member.spot = left;
        this.closeOnFootMenu();
        this.refreshOnFootObstacles();
        this.syncOnFootWalker();
        this.syncCrew();
        this.resetOrbit();
    }

    /** The carrier's floor under (x, z), scene frame, for a figure whose body is at `fromY`; NaN where there is none. */
    private carrierFloorAt(x: number, z: number, fromY: number): number {
        const walk = this.carrierWalk;
        if (!walk) return NaN;
        const frame = this.carrierWalkFrame;
        const local = frame.toLocal(this._crewW.set(x, fromY, z), this._crewV);
        const floor = walk.floorAt(local.x, local.z, local.y);
        if (!Number.isFinite(floor)) return NaN;
        return frame.toWorld(local.setY(floor), this._crewW).y;
    }

    private readonly _crewV = new THREE.Vector3();
    private readonly _shipCrewAt = new THREE.Vector3();
    private readonly _crewW = new THREE.Vector3();

    private endOnFoot(): void {
        if (!this.onFoot) return;
        this.onFoot = undefined;
        this.heldWalkKeys.clear();
        if (this.onFootWalker) this.onFootWalker.enabled = false;
        this.player.setPilotOut(false);
        this.closeOnFootMenu();
        // The on-foot camera's close near plane is no good for the flight views.
        restoreMainCameraParameters(this.playerCamera.main);
        this.showOnFootHint('', 0);
    }

    /** Walk the pilot on foot from the held keys or a gamepad's left stick. */
    private updateOnFoot(delta: number): void {
        const onFoot = this.onFoot;
        if (!onFoot) return;
        if (this.player.isCrashed) {
            this.endOnFoot();
            return;
        }
        if (onFoot.hint && !this.streamHeld && !this.menuPaused) {
            this.showOnFootHint(onFoot.hint, 8);
            onFoot.hint = undefined;
        }
        if (!onFoot.toHangarRun) this.aircraftFootprint(onFoot.obstacle, onFoot.frame);
        this.refreshOnFootObstacles();
        const intent = this.walkIntent();
        if (onFoot.seat?.seated) {
            // Seated: a walk key gets them up; until then they stay put.
            if (intent.forward !== 0 || intent.turn !== 0) this.standUp();
        }
        if (!onFoot.seat?.seated) onFoot.controller.update(delta, intent);
        this.syncOnFootWalker();
    }

    /** The seats aboard taken by the other pilots, or by you. */
    private seatTaken(seat: CrewSpot): boolean {
        if (this.onFoot?.seat && sameSeat(this.onFoot.seat, seat)) return true;
        return this.crew.some(m => m.spot.seated && sameSeat(m.spot, seat));
    }

    /** Sit in `seat` (carrier-local), or the nearest free one within SIT_REACH_M; a hint if there is none. */
    private sitDown(seat?: CrewSpot): void {
        const onFoot = this.onFoot;
        if (!onFoot || !this.onFootWalker) return;
        const c = onFoot.controller;
        seat ??= onFoot.frame.onCarrier ? nearestSeat(KUZ_SEATS, c.x, c.y, c.z, SIT_REACH_M, s => this.seatTaken(s)) : undefined;
        if (!seat) {
            this.showOnFootHint('No free seat here', 1.5);
            return;
        }
        onFoot.seat = { ...seat, seated: true };
        this.onFootWalker.seated = true;
        this.showOnFootHint('W A S D: get up', 2);
    }

    /** Up out of the seat: standing in front of it, facing as it does. */
    private standUp(): void {
        const onFoot = this.onFoot;
        const seat = onFoot?.seat;
        if (!onFoot || !seat?.seated) return;
        const stand = seatStandSpot(seat);
        onFoot.controller.place(stand.x, stand.z, stand.heading, stand.y + 0.3);
        seat.seated = false;
        if (this.onFootWalker) this.onFootWalker.seated = false;
    }

    /** On the carrier, the aircraft parked in the hangar too: boxes to walk round. */
    private refreshOnFootObstacles(): void {
        const onFoot = this.onFoot;
        if (!onFoot) return;
        onFoot.obstacles.length = 1;
        if (onFoot.frame.onCarrier) {
            this.parkedAircraft?.footprints(onFoot.obstacles);
            // The other pilots and the ship's company, on your level: walked round, not through
            // (but past those on their way somewhere: they stop for you, and a passage is narrow).
            for (const spot of [...this.crew.map(m => m.spot), ...this.shipCrew.filter(m => !m.walk?.walking).map(m => m.post)]) {
                if (Math.abs(spot.y - onFoot.controller.y) > 1) continue;
                onFoot.obstacles.push({ x: spot.x, z: spot.z, heading: spot.heading, halfWidth: CREW_HALF_WIDTH_M, halfLength: CREW_HALF_DEPTH_M });
            }
        }
    }

    /** Ground under the on-foot camera (scene frame): on the carrier, the floor at the pilot's level. */
    private onFootCameraGroundAt(x: number, z: number): number {
        const onFoot = this.onFoot;
        const walk = this.carrierWalk;
        if (!onFoot?.frame.onCarrier || !walk) return this.groundHeightAt(x, z);
        const c = onFoot.controller;
        const local = onFoot.frame.toLocal(this._frameW.set(x, 0, z), this._frameV);
        let floor = walk.floorAt(local.x, local.z, c.y);
        if (!Number.isFinite(floor)) floor = c.y;
        local.set(local.x, floor, local.z);
        return onFoot.frame.toWorld(local, this._frameW).y;
    }

    /**
     * The floor a foot of the pilot on foot stands on at (x, z), scene frame,
     * with their body at `fromY`: the carrier's (a stair's tread) aboard,
     * the ground elsewhere; NaN where there is none.
     */
    private onFootFloorAt(x: number, z: number, fromY: number): number {
        const onFoot = this.onFoot;
        const walk = this.carrierWalk;
        if (!onFoot?.frame.onCarrier || !walk) return this.groundHeightAt(x, z);
        const local = onFoot.frame.toLocal(this._footW.set(x, fromY, z), this._footV);
        const floor = walk.floorAt(local.x, local.z, local.y);
        if (!Number.isFinite(floor)) return NaN;
        return onFoot.frame.toWorld(local.setY(floor), this._footW).y;
    }

    private readonly _footV = new THREE.Vector3();
    private readonly _footW = new THREE.Vector3();

    /**
     * How far along `from` → `to` (scene frame) the on-foot camera may go.
     * It stops short of a parked aircraft rather than looking out from inside
     * one. Below decks it stays in the pilot's room: it stops at the first
     * wall, fitting, deck or deckhead in the way, and inside the ship, not
     * out over the sea looking in through the hull. Only a room too small to
     * stand back in (nearer than ON_FOOT_WALL_MIN_M) lets it through a wall,
     * which is then cut away (syncOnFootCutaway).
     */
    private onFootCameraClear(from: THREE.Vector3, to: THREE.Vector3): number {
        const onFoot = this.onFoot;
        const walk = this.carrierWalk;
        if (!onFoot?.frame.onCarrier || !walk) return 1;
        const a = onFoot.frame.toLocal(from, this._frameV);
        const b = onFoot.frame.toLocal(to, this._frameW);
        const parked = this.parkedAircraftShare(a, b, onFoot.controller.y, onFoot.obstacles);
        if (!this.onFootWalker?.indoors) return parked;
        const least = Math.min(1, ON_FOOT_WALL_MIN_M / Math.max(a.distanceTo(b), 1e-6));
        const wall = Math.max(least, walk.clearShare(a.x, a.y, a.z, b.x, b.y, b.z));
        return Math.min(parked, wall, this.insideHullShare(a, b, walk));
    }

    /**
     * How far along a carrier-local line the camera may go before it is in a
     * parked aircraft: its footprint (the first is the pilot's own aircraft,
     * which the camera looks over instead: aircraftTopOver), up to
     * ON_FOOT_PARKED_TOP_M over the pilot's floor at `floorY`.
     */
    private parkedAircraftShare(a: THREE.Vector3, b: THREE.Vector3, floorY: number, obstacles: readonly WalkObstacle[]): number {
        let best = 1;
        for (let i = 1; i < obstacles.length; i++) {
            const o = obstacles[i];
            if (!obstacleOnLevel(o, floorY)) continue;
            const s = Math.sin(o.heading), c = Math.cos(o.heading);
            // Both ends into the footprint's frame: along its length, across it.
            const ax = a.x - o.x, az = a.z - o.z, bx = b.x - o.x, bz = b.z - o.z;
            const along0 = ax * s + az * c, along1 = bx * s + bz * c;
            const across0 = ax * c - az * s, across1 = bx * c - bz * s;
            const hl = o.halfLength + ON_FOOT_PARKED_MARGIN_M, hw = o.halfWidth + ON_FOOT_PARKED_MARGIN_M;
            const top = floorY + ON_FOOT_PARKED_TOP_M;
            // Slab clipping on the three axes: where the line is inside all of them.
            let t0 = 0, t1 = best;
            for (const [p0, p1, lo, hi] of [
                [along0, along1, -hl, hl], [across0, across1, -hw, hw], [a.y, b.y, -Infinity, top],
            ] as const) {
                const d = p1 - p0;
                if (Math.abs(d) < 1e-9) {
                    if (p0 < lo || p0 > hi) { t0 = 1; t1 = 0; break; }
                    continue;
                }
                let u0 = (lo - p0) / d, u1 = (hi - p0) / d;
                if (u0 > u1) [u0, u1] = [u1, u0];
                t0 = Math.max(t0, u0);
                t1 = Math.min(t1, u1);
                if (t0 > t1) break;
            }
            // Starting inside it (the pilot under its wing): no way round, so not a stop.
            if (t0 <= t1 && t0 > 0) best = Math.min(best, t0);
        }
        return best;
    }

    /**
     * How far along a carrier-local line it stays under a deck or deckhead:
     * inside the ship, not out under open sky. Never less than
     * ON_FOOT_HULL_MIN_M from its start: a hull wall that close is cut away.
     */
    private insideHullShare(a: THREE.Vector3, b: THREE.Vector3, walk: CarrierWalkSurface): number {
        const length = a.distanceTo(b);
        const steps = Math.max(1, Math.ceil(length / ON_FOOT_HULL_STEP_M));
        const least = Math.min(1, ON_FOOT_HULL_MIN_M / Math.max(length, 1e-6));
        for (let i = 1; i <= steps; i++) {
            const u = i / steps;
            const x = a.x + (b.x - a.x) * u;
            const y = a.y + (b.y - a.y) * u;
            const z = a.z + (b.z - a.z) * u;
            if (!walk.isCovered(x, z, y)) return Math.max(least, (i - 1) / steps);
        }
        return 1;
    }

    /**
     * On foot on the carrier, the ship is not drawn between the camera and the
     * pilot (cutaway.ts): a capsule from the camera to just short of their
     * chest, wide enough for the figure, so a wall, a deck or the hull between
     * never hides them. Only while they are wholly hidden: a chair or a rail
     * that hides part of them stays (their outline shows through it, the
     * walker's see-through copy). The hole opens quickly when a wall comes
     * between and closes gently once it is past, so open rooms and the flight
     * deck are drawn whole. Off elsewhere.
     */
    private syncOnFootCutaway(delta: number): void {
        const w = this.onFootWalker;
        if (this.view !== PlayerViewState.ON_FOOT || !this.onFoot?.frame.onCarrier || !w) {
            this.cutOpen = 0;
            clearCutaway();
            return;
        }
        const cam = this.playerCamera.main.position;
        const nearest = this.onFootNearestBlock(cam, w.position);
        const target = Number.isFinite(nearest) ? 1 : 0;
        // The room's edge: kept while the hole closes, so it shrinks where it stood.
        if (target === 1) this.cutBack = Math.max(nearest - ON_FOOT_CUT_INTO_ROOM_M, 0.05);
        const rate = target > this.cutOpen ? ON_FOOT_CUT_OPEN_PER_S : ON_FOOT_CUT_CLOSE_PER_S;
        this.cutOpen += (target - this.cutOpen) * (1 - Math.exp(-rate * delta));
        if (target === 0 && this.cutOpen < 0.01) this.cutOpen = 0;
        // From the camera to just inside the pilot's room, on the line to their chest.
        const chest = this._cutChest.set(w.position.x, w.shownY + ON_FOOT_LOOK_HEIGHT_M, w.position.z);
        const toCam = this._cutDir.subVectors(cam, chest);
        const d = toCam.length();
        const end = this._cutEnd.copy(chest).addScaledVector(toCam, Math.min(this.cutBack, d) / Math.max(d, 1e-6));
        setCutaway(cam, end, ON_FOOT_CUT_SHAPE, this.cutOpen, chest);
    }

    /**
     * How far from the pilot (m) the nearest bit of the ship stands between
     * them and the camera, when it hides them wholly; Infinity while any of
     * them is in sight. Lines out from their ankles, waist and head (and
     * either side of them) to the camera, each tested against the carrier's
     * walls, floors and ceilings (carrier-local): all must be blocked. The
     * first thing met going out from the pilot is the edge of their room.
     */
    private onFootNearestBlock(cam: THREE.Vector3, feet: THREE.Vector3): number {
        const onFoot = this.onFoot;
        const walk = this.carrierWalk;
        if (!onFoot || !walk) return Infinity;
        // Across the view, level, and the camera's side of the pilot.
        const side = this._cutSide.set(cam.z - feet.z, 0, feet.x - cam.x);
        if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
        side.normalize();
        const b = onFoot.frame.toLocal(cam, this._cutCam);
        let nearest = Infinity;
        for (const beside of ON_FOOT_CUT_PILOT_PROBES_M) {
            for (const h of ON_FOOT_CUT_PROBE_HEIGHTS_M) {
                const from = this._cutDir.set(feet.x, feet.y + h, feet.z).addScaledVector(side, beside);
                const a = onFoot.frame.toLocal(from, this._cutTo);
                // Beside them only if in their room: not past a wall they stand by.
                if (beside !== 0) {
                    const mid = onFoot.frame.toLocal(this._cutDir.set(feet.x, feet.y + h, feet.z), this._cutMid);
                    if (walk.clearShare(mid.x, mid.y, mid.z, a.x, a.y, a.z) < 1) continue;
                }
                const share = walk.clearShare(a.x, a.y, a.z, b.x, b.y, b.z);
                // Their head in sight: nothing to cut (a rail or a table may hide their legs).
                // Only their legs in sight (a low deckhead hides the rest): it is cut away.
                if (share >= 1) {
                    if (h === ON_FOOT_CUT_HEAD_M) return Infinity;
                    continue;
                }
                nearest = Math.min(nearest, share * Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
            }
        }
        return nearest;
    }

    /** How open the cutaway is, 0..1, and how far short of the pilot's chest it ends (m) (syncOnFootCutaway). */
    private cutOpen = 0;
    private cutBack = 0;
    private readonly _cutEnd = new THREE.Vector3();
    private readonly _cutChest = new THREE.Vector3();
    private readonly _onFootShown = new THREE.Vector3();

    /**
     * Where a view of walker `w` follows: its position at the height its body
     * is drawn, which rises evenly on a stair where the floor under it jumps
     * a riser at a time (the view would lurch at every step).
     */
    private onFootShown(w: PilotWalkerEntity): THREE.Vector3 {
        return this._onFootShown.set(w.position.x, w.shownY, w.position.z);
    }
    private readonly _cutDir = new THREE.Vector3();
    private readonly _cutCam = new THREE.Vector3();
    private readonly _cutSide = new THREE.Vector3();
    private readonly _cutTo = new THREE.Vector3();
    private readonly _cutMid = new THREE.Vector3();

    private readonly _walkIntent: WalkIntent = { forward: 0, turn: 0, run: false };

    private walkIntent(): WalkIntent {
        const held = (keys: Set<string>) => [...keys].some(k => this.heldWalkKeys.has(k));
        let forward = (held(ON_FOOT_FORWARD_KEYS) ? 1 : 0) - (held(ON_FOOT_BACK_KEYS) ? 1 : 0);
        let turn = (held(ON_FOOT_LEFT_KEYS) ? 1 : 0) - (held(ON_FOOT_RIGHT_KEYS) ? 1 : 0);
        let run = held(ON_FOOT_RUN_KEYS);
        const pad = typeof navigator !== 'undefined' && navigator.getGamepads
            ? [...navigator.getGamepads()].find(g => g?.connected)
            : undefined;
        if (pad) {
            const sx = pad.axes[0] ?? 0;
            const sy = pad.axes[1] ?? 0;
            if (Math.hypot(sx, sy) > ON_FOOT_STICK_DEADZONE) {
                forward = clamp(-sy, -1, 1);
                turn = clamp(-sx, -1, 1);
                // Stick pushed most of the way: run (or the A button held).
                run = run || -sy > 0.9 || (pad.buttons[0]?.pressed ?? false);
            }
        }
        this._walkIntent.forward = forward;
        this._walkIntent.turn = turn;
        this._walkIntent.run = run;
        return this._walkIntent;
    }

    private syncOnFootWalker(): void {
        const w = this.onFootWalker;
        const onFoot = this.onFoot;
        if (!w || !onFoot) return;
        const c = onFoot.controller;
        // Into a seat (or up out of it): from where they stand to the seat, by how far down they are.
        const seat = onFoot.seat;
        const sat = seat ? w.seatedShare : 0;
        if (seat && !seat.seated && sat === 0) onFoot.seat = undefined;
        const x = seat ? c.x + (seat.x - c.x) * sat : c.x;
        const z = seat ? c.z + (seat.z - c.z) * sat : c.z;
        const heading = seat ? c.heading + wrapAngle(seat.heading - c.heading) * sat : c.heading;
        onFoot.frame.toWorld(this._frameV.set(x, c.y, z), w.position);
        onFoot.frame.toWorld(this._frameV.set(0, 0, 0), w.floorOrigin);
        w.heading = heading + onFoot.frame.yaw();
        w.speedMps = seat?.seated ? 0 : c.groundSpeed;
        w.grade = seat ? 0 : c.grade;
        w.indoors = onFoot.frame.onCarrier && kuzIndoors(c.x, c.y, c.z);
        w.lampShare = onFoot.frame.onCarrier ? kuzLampShare(c.x, c.y, c.z) : 0;
        if (c.groundSpeed < 0.05 && !seat && this.onFootHintUntil < performance.now()) {
            const ladder = this.ladderPoint(onFoot.obstacle, onFoot.frame, this._ladder);
            if (Math.hypot(c.x - ladder.x, c.z - ladder.z) <= ON_FOOT_BOARD_RADIUS_M) {
                this.showOnFootHint('C: board', 0.5);
            } else if (onFoot.frame.onCarrier
                && nearestSeat(KUZ_SEATS, c.x, c.y, c.z, SIT_REACH_M, s => this.seatTaken(s))) {
                this.showOnFootHint('E: sit', 0.5);
            }
        }
    }

    private onFootHintUntil = 0;

    /** A short line of text over the bottom of the view for `seconds`; '' or 0 s clears it. */
    private showOnFootHint(text: string, seconds: number): void {
        if (!this.onFootHint) {
            if (!text) return;
            const el = document.createElement('div');
            el.style.cssText = 'position:fixed;left:50%;bottom:18%;transform:translateX(-50%);'
                + 'font:bold 14px monospace;color:#9f9;text-shadow:0 0 3px #000,0 0 3px #000;'
                + 'pointer-events:none;z-index:20;white-space:nowrap';
            document.body.appendChild(el);
            this.onFootHint = el;
        }
        const el = this.onFootHint;
        el.textContent = text;
        el.style.display = text && seconds > 0 ? 'block' : 'none';
        this.onFootHintUntil = performance.now() + seconds * 1000;
        window.clearTimeout(this.onFootHintTimer);
        if (text && seconds > 0) {
            this.onFootHintTimer = window.setTimeout(() => { el.style.display = 'none'; }, seconds * 1000);
        }
    }

    private onFootHintTimer: number | undefined;
    private onFootMenu: HTMLElement | undefined;

    /** The pilot's menu on foot, at the pointer (page px): the helmet on or off, kept in the settings. */
    private openOnFootMenu(x: number, y: number): void {
        this.closeOnFootMenu();
        const walker = this.onFootWalker;
        if (!walker) return;
        const menu = this.onFootMenu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.className = 'fixed z-50 min-w-36 rounded border border-white/20 bg-[#0d1a26] py-1 text-sm text-white/90 shadow-lg';
        const item = (label: string, helmet: boolean) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.setAttribute('role', 'menuitemradio');
            b.setAttribute('aria-checked', String(walker.helmet === helmet));
            b.className = 'flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left'
                + ' text-inherit hover:bg-white/10';
            const mark = document.createElement('span');
            mark.className = 'w-3';
            mark.textContent = walker.helmet === helmet ? '\u2713' : '';
            b.append(mark, label);
            // Keep keyboard focus on the game, so the walk keys still reach it.
            b.addEventListener('mousedown', e => e.preventDefault());
            b.addEventListener('click', () => {
                this.closeOnFootMenu();
                walker.helmet = helmet;
                updateSettings({ pilotHelmet: helmet });
            });
            menu.appendChild(b);
        };
        item('Helmet on', true);
        item('Helmet off', false);
        document.body.appendChild(menu);
        // Kept on the page: left of and above the pointer where it would run off.
        const box = menu.getBoundingClientRect();
        menu.style.left = `${x + box.width > window.innerWidth ? x - box.width : x}px`;
        menu.style.top = `${y + box.height > window.innerHeight ? y - box.height : y}px`;
    }

    private closeOnFootMenu(): void {
        this.onFootMenu?.remove();
        this.onFootMenu = undefined;
    }

    /** ?walker in the URL: lap the walking pilot around a point beside where the flight starts. */
    private driveWalkerDemo(delta: number): void {
        if (this.walkerDemo === undefined) {
            if (!new URLSearchParams(location.search).has('walker')) return;
            const walker = new PilotWalkerEntity(this.models, loadSettings().pilotHelmet);
            this.scene.add(walker);
            this.walkerDemo = new PilotWalkerDemo(walker, (x, z) => this.groundHeightAt(x, z));
        }
        // Off the left wing, clear of the aircraft, once it stands on the ground it spawned on.
        if (!this.player.isLanded) {
            this.walkerDemo.update(delta);
            return;
        }
        const p = this.player.position;
        const left = WALKER_DEMO_OFFSET.set(WALKER_DEMO_SIDE_M, 0, 0).applyQuaternion(this.player.quaternion);
        this.walkerDemo.placeOnce(p.x + left.x, p.z + left.z);
        this.walkerDemo.update(delta);
    }

    private rebaseWorld(lat: number, lon: number): void {
        const t0 = performance.now();
        const shift = this.planetTerrain.rebaseTo(lat, lon);

        // Aircraft, trails, particles, scenery, airfields, clouds.
        this.scene.rebase(shift);
        this.recorder.rebase(shift);
        this.worldRecorder.rebase(shift);
        this.effectLog.rebase(shift);
        this.fixedCameraUpdater.rebase(shift);
        this.flyByCameraUpdater.rebase(shift);
        this.walkerDemo?.rebase(shift);
        // The overcast's noise stays put on the ground.
        shift.point(OVERCAST_UNIFORMS.uAnchor.value);
        this.snow?.rebase(shift);
        this.snowfallCam = undefined;
        if (this.onFoot && this.onFootWalker && !this.onFoot.frame.onCarrier) {
            // The walker's feet were carried over with the scene; the controller follows them.
            // (On the carrier the controller is carrier-local: the ship's pose carries it.)
            const c = this.onFoot.controller;
            const w = this.onFootWalker.position;
            c.x = w.x;
            c.y = w.y;
            c.z = w.z;
        }

        // The game's own records, rewritten in place so references to them
        // (the active runway, the home runway) stay good.
        for (const r of this.sceneRunways) {
            rebaseRunway(r, shift);
        }
        const pads = [...this.surfacePads.pads];
        for (const pad of pads) {
            rebaseSurfacePad(pad, shift);
        }
        this.surfacePads.clear();
        this.surfacePads.add(pads);
        for (const s of this.skiJumps) {
            rebaseSkiJump(s, shift);
        }
        for (const w of this.landWires) {
            shift.point(w.a);
            shift.point(w.b);
        }
        for (const m of this.carrierMeshes) {
            rebaseMeshCollider(m, shift);
        }
        for (const m of this.sceneryMeshes) {
            rebaseMeshCollider(m, shift);
        }
        this.sceneryIndex = undefined;
        for (const o of this.obstacles) {
            shift.point(o.position);
        }
        const v = new THREE.Vector3();
        for (const b of this.osmBuildings) {
            shift.point(v.set(b.x, 0, b.z));
            b.x = v.x;
            b.z = v.z;
        }
        for (const a of this.areaAirfields) {
            shift.point(v.set(a.x, 0, a.z));
            a.x = v.x;
            a.z = v.z;
        }
        for (const strip of this.pendingGroundStrips) {
            for (const s of strip.samples) {
                shift.point(v.set(s.x, 0, s.z));
                s.x = v.x;
                s.z = v.z;
            }
        }
        // The terrain's tree exclusions stay in the frame they were built in
        // (see TerrainEntity.rebaseTo), so they need nothing here.

        // The worker: its aircraft and rounds, then the frame its DEM mirror
        // reads in, then the world, which rebuilds the pilots.
        this.combatSim.rebase(shift);
        this.combatSim.setHeightField(this.heightFieldConfig());
        this.combatSim.setWorld(this.serializeSceneWorld());
        this.rebaseCount++;
        console.log(`re-based the scene to (${lat.toFixed(4)}, ${lon.toFixed(4)}) `
            + `in ${(performance.now() - t0).toFixed(1)} ms`);
    }

    /** How many times this session's origin has moved; a dev aid, see __rebases. */
    private rebaseCount = 0;

    /** Stream in airfields the aircraft has come within range of; throttled. */
    private streamAirfields(): void {
        if (this.areaAirfields.length === 0 || this.airfieldStreamBusy) {
            return;
        }
        const now = performance.now();
        if (now - this.lastAirfieldStreamMs < AIRFIELD_STREAM_INTERVAL_MS) {
            return;
        }
        this.lastAirfieldStreamMs = now;
        // The map and a camera placed from the URL have no aircraft flying:
        // their airfields come in around the camera.
        const p = this.state === GameState.FIXED_CAMERA
            ? this.fixedCameraUpdater.getPosition(this._fixedCameraPos) : this.player.position;
        this.airfieldStreamBusy = true;
        void this.buildAirfieldsNear(p.x, p.z)
            .catch(err => console.warn('airfield streaming failed', err))
            .finally(() => { this.airfieldStreamBusy = false; });
    }

    /**
     * Base the next flight at another airfield.
     *
     * Only the choice is recorded here. Everything derived from it — the
     * spawns, the hangars, the ILS, where the AI comes home to — is rebuilt on
     * the next `beginFlight`, because moving them under an aircraft that is
     * already flying would teleport the world around it.
     */
    private selectAirfield(icao: string): void {
        if (this.preferredIcao === icao) {
            return;
        }
        this.preferredIcao = icao;
        const picked = pickStartRunway(this.sceneRunways, icao);
        if (picked !== undefined) {
            this.activeRunway = picked;
        }
    }

    /**
     * Go to a spawn search result.
     *
     * In another area that means rebooting into it, the same way the World
     * tab's "Fly here" does, with the result carried over the reload. Here,
     * an airfield becomes the base the start buttons use, and a place or a
     * coordinate starts an airborne flight over it straight away.
     */
    private goToDestination(destination: SpawnDestination): void {
        if (destination.area === undefined) {
            return;
        }
        if (destination.area !== this.playArea.area.name) {
            savePendingDestination(destination);
            updateSettings({ terrainArea: destination.area });
            clearCameraRouteFromLocation();
            clearMissionFromLocation();
            window.location.reload();
            return;
        }
        if (destination.kind === 'airfield' && destination.airfieldKey !== undefined) {
            this.selectAirfield(destination.airfieldKey);
            const active = this.activeRunway;
            this.spawnPanel.setAirfields(
                airfieldChoices(this.sceneRunways),
                active ? runwayKey(active) : undefined);
            return;
        }
        if (this.state !== GameState.SPAWN_MENU) {
            this.enterSpawnMenu();
        }
        void this.beginFlight(loadSettings().spawnMode, destination);
    }

    /** Airborne over a geodetic point, LOCATION_SPAWN_AGL_M above the ground, heading north. */
    private locationSpawnPosition(at: { lat: number; lon: number }): THREE.Vector3 {
        const p = geodeticToWorld(this.planetTerrain.basis, at.lat, at.lon, 0);
        return new THREE.Vector3(p.x, this.groundHeightAt(p.x, p.z) + LOCATION_SPAWN_AGL_M, p.z);
    }

    /**
     * One airport building: solid ground on its roof, and an obstacle round it.
     *
     * A box is an oriented rectangle at a height, which is exactly what a
     * surface pad already is - so a building needs no triangle soup at all.
     * That matters: a ground query walks every collider on every contact test
     * of every frame, and two hundred boxes of soup in that loop would be paid
     * for continuously, where two hundred analytic rectangles are a few
     * multiply-adds each.
     *
     * Being a *top* surface is what makes it solid from the side too. Fly into
     * a hangar below roof height and the ground under you is suddenly the
     * roof, so you are underground - which is the same test that decides every
     * other crash into terrain.
     */
    private buildingCollider(b: AirfieldBuilding): {
        pad: SurfacePadCollider;
        obstacle: { x: number; z: number; radius: number; height: number };
    } | undefined {
        const toWorld = (lat: number, lon: number) => sceneFromEnu(
            ecefToEnu(this.planetTerrain.basis, geodeticToEcef(lat, lon, 0)));
        const perDegLat = 110540;
        const perDegLon = Math.max(1, 111320 * Math.cos(b.lat * Math.PI / 180));
        const r = b.headingDeg * Math.PI / 180;
        // Along the footprint's long axis, and across it.
        const at = (along: number, across: number) => toWorld(
            b.lat + (along * Math.cos(r) - across * Math.sin(r)) / perDegLat,
            b.lon + (along * Math.sin(r) + across * Math.cos(r)) / perDegLon,
        );
        const centre = at(0, 0);
        const halfDepth = b.depthM / 2;
        const halfWidth = b.widthM / 2;
        const corners = [
            at(-halfDepth, -halfWidth), at(-halfDepth, halfWidth),
            at(halfDepth, halfWidth), at(halfDepth, -halfWidth),
        ];
        // The lowest corner, so a building on a slope is not floating - the
        // same rule the drawn box uses for its base.
        let baseY = Infinity;
        for (const c of corners) {
            baseY = Math.min(baseY, this.planetTerrain.heightAtWorld(c.x, c.z));
        }
        if (!Number.isFinite(baseY)) {
            return undefined;
        }
        const height = buildingHeightM(b);
        const ahead = at(halfDepth, 0);
        const pad: SurfacePadCollider = {
            centerX: centre.x,
            centerZ: centre.z,
            heading: Math.atan2(ahead.x - centre.x, ahead.z - centre.z),
            halfLength: halfDepth,
            halfWidth,
            surfaceY: baseY + height,
            baseY,
            // A wall is a step, not a ramp. Just enough that the edge is not a
            // mathematical discontinuity for the gear springs to land on.
            feather: BUILDING_PAD_FEATHER_M,
        };
        return {
            pad,
            obstacle: {
                x: centre.x, z: centre.z,
                radius: Math.hypot(b.widthM, b.depthM) / 2,
                height,
            },
        };
    }

    /**
     * Make an airfield's buildings solid. Before setupCombat they simply join
     * the world it sends; after it - an airfield streamed in mid-flight - they
     * go to the sim worker on their own, into the world it already holds.
     */
    private addBuildingColliders(airfield: Airfield): void {
        const pads: SurfacePadCollider[] = [];
        const obstacles: Obstacle[] = [];
        for (const b of airfield.buildings) {
            const collider = this.buildingCollider(b);
            if (collider === undefined) {
                continue;
            }
            // A roof appearing around an aircraft below it would put that
            // aircraft underground, which is a crash. Streaming builds fields
            // tens of km ahead, so this only happens after a teleport; that
            // building is left hollow rather than killing anyone.
            if (this.worldSent && this.aircraftUnder(collider.pad)) {
                console.warn(`airfield ${airfield.icao || airfield.name}: building left without `
                    + 'a collider, an aircraft is inside it');
                continue;
            }
            this.surfacePads.push(collider.pad);
            this.osmBuildings.push(collider.obstacle);
            this.buildingPads.push(collider.pad);
            pads.push(collider.pad);
            const o = collider.obstacle;
            obstacles.push({
                position: new THREE.Vector3(o.x, this.obstacleBaseY(o.x, o.z), o.z),
                radius: o.radius,
                height: o.height,
            });
        }
        if (!this.worldSent || pads.length === 0) {
            // setupCombat builds the obstacles from osmBuildings and sends it all.
            return;
        }
        this.obstacles.push(...obstacles);
        this.combatSim.addStaticColliders(serializeStaticColliders(pads, obstacles));
        this.planetTerrain.setSurfaceExclusion(buildSurfaceExclusion(this.surfacePads.pads));
    }

    /** True when any live aircraft is over `pad` and below its roof. */
    private aircraftUnder(pad: SurfacePadCollider): boolean {
        const positions: THREE.Vector3[] = [this.player.position];
        for (const ai of this.aiOpponents) {
            if (ai.isAlive()) {
                positions.push(ai.position);
            }
        }
        if (this.wingman?.isAlive()) {
            positions.push(this.wingman.position);
        }
        return positions.some(p => p.y < pad.surfaceY + BUILDING_STREAM_CLEARANCE_M
            && sampleSurfacePadY(p.x, p.z, pad) > -Infinity);
    }


    /**
     * Solid, sloping ground over one runway's pavement.
     *
     * The collider comes from the same three sampled points the drawn pavement
     * and the scene heading do, so the gear rests on the surface that is
     * visible rather than on a plane fitted separately to the same idea.
     */
    private addRunwayPad(runway: SceneRunway): void {
        this.surfacePads.push({
            centerX: runway.center.x,
            centerZ: runway.center.z,
            heading: runway.heading,
            halfLength: runway.halfLength,
            halfWidth: runway.halfWidth,
            surfaceY: runway.center.y,
            baseY: runway.center.y - AIRFIELD_SURFACE_EPS_M,
            feather: SURFACE_PAD_FEATHER_M,
            slope: runway.slope,
            profile: runway.profile,
        });
    }

    /** Register a flat lifted pavement as solid ground with a feathered edge skirt. */
    private addSurfacePad(
        centerX: number, centerZ: number, heading: number,
        halfLength: number, halfWidth: number,
        surfaceY: number, baseY: number,
    ): void {
        this.surfacePads.push({
            centerX, centerZ, heading, halfLength, halfWidth,
            surfaceY, baseY, feather: SURFACE_PAD_FEATHER_M,
        });
    }

    /**
     * The furniture around the session's runway: the fallback runway, the
     * carrier and its wires.
     *
     * The collider lists are cleared by the caller rather than here, because
     * the airfields are placed first and their runway pads must survive.
     */
    private async addAirBase(scene: Scene, models: ModelManager) {
        const yAt = (px: number, pz: number, halfW = 40, halfD = 40) =>
            this.groundHeightMaxUnder(px, pz, halfW, halfD);

        // The authored runway model, only where the bake found no real one.
        //
        // It is a 3 km strip of pavement at the ENU origin with no relation to
        // anything on the ground, which is exactly what it was for while the
        // world had one invented airbase in it. Draw it beside a real GCLP and
        // it is a second airport in a field eight kilometres north.
        if (this.homeRunway === undefined) {
            const runway = new GroundTargetEntity(
                models.getModel('assets/runway01.gltf'), 0, 'Airbase', 'Stosneehar');
            runway.position.copy(AIRBASE_RUNWAY);
            const runwayPadY = yAt(AIRBASE_RUNWAY.x, AIRBASE_RUNWAY.z, 80, 900);
            runway.position.y = runwayPadY + SCENERY_SURFACE_EPS_M;
            scene.add(runway);
            // The pavement is solid ground: gear rests on its top, not the pad below.
            this.addSurfacePad(
                AIRBASE_RUNWAY.x, AIRBASE_RUNWAY.z, PLAYER_STARTING_HEADING,
                RUNWAY_HALF_LENGTH_M, RUNWAY_PAVEMENT_HALF_WIDTH,
                runway.position.y, runwayPadY,
            );
        }

        // Kuznetsov carrier from data/kuz.blend (exported via tools/export_kuz.py).
        // Collision soup is baked from the same GLB used for rendering.
        // Or the Ulyanovsk (tools/build_ulyanovsk.py), as the settings choose.
        await this.models.waitForModel(CARRIER_MODEL_URL);
        const kuzModel = models.getModel(CARRIER_MODEL_URL);

        // At home the ship has its old berth ten kilometres off the coast. In
        // any other area it takes open water if there is some within reach and
        // otherwise level ground, where it stays moored.
        let atSea = true;
        if (!this.playArea.isHome) {
            const area = this.playArea.area;
            const basis = this.planetTerrain.basis;
            const f = this.baseFrame;
            const site = chooseCarrierSite({ x: f.centerX, z: f.centerZ }, f.halfLength + 800, {
                groundAt: (x, z) => this.planetTerrain.heightAtWorld(x, z),
                isLand: (x, z) => this.planetTerrain.isLandAtWorld(x, z),
                usable: (x, z) => {
                    if (this.surfacePads.sampleYMax(x, z) !== -Infinity) {
                        return false;
                    }
                    const g = worldToGeodetic(basis, x, 0, z);
                    return areaContains(area, g.lat, g.lon);
                },
            });
            KUZ_POSITION.x = site.x;
            KUZ_POSITION.z = site.z;
            atSea = site.atSea;
            // The search ran on whatever tier was resident; seat the hull on the fine one.
            await this.planetTerrain.pinArea(
                site.x, site.z, 1500, this.planetTerrain.maxZoom ?? 0);
        }
        this.carrierSpeedMps = atSea ? CARRIER_SPEED_MPS : 0;
        // The carrier is authored at scene y = 0, but ten km from the play
        // origin the sea is drawn ~8 m lower (the earth curves away from the
        // tangent plane), which left the ship hovering over the water. Sit it
        // on the drawn sea surface and move the hull's waterline clip with it.
        // Moored on land, the highest ground under the hull is that surface.
        const seaY = atSea
            ? this.planetTerrain.heightAtWorld(KUZ_POSITION.x, KUZ_POSITION.z)
            : carrierSurfaceY(KUZ_POSITION.x, KUZ_POSITION.z,
                (x, z) => this.planetTerrain.heightAtWorld(x, z));
        // The hull mesh runs 15 m below its origin; the real ship draws ~10 m,
        // so ride the model that much higher. The clip stays at the sea.
        KUZ_POSITION.y = ARRESTOR_CARRIER_ORIGIN.y + seaY + KUZ_HULL_RAISE_M;
        // Level on the sea where she floats, not where the scene's origin is.
        carrierRestRotation(this.planetTerrain.basis, KUZ_POSITION.x, KUZ_POSITION.z, this.carrierRestQuat);
        const clipData: { clipBelowYAbs?: number }[] = [];
        for (const level of kuzModel.lod) {
            for (const root of [...level.flats, ...level.volumes]) {
                root.traverse(obj => {
                    const mats = (obj as THREE.Mesh).material;
                    for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
                        const d = m.userData as { clipBelowYAbs?: number } | undefined;
                        if (d && typeof d.clipBelowYAbs === 'number' && d.clipBelowYAbs > -1e20) {
                            d.clipBelowYAbs = seaY + 0.05;
                            clipData.push(d);
                        }
                    }
                });
            }
        }
        this.carrierClipData = clipData;
        this.carrierAtSea = atSea;
        this.carrierMeshes.length = 0;
        // Carrier-local, for everything that goes through the carrier's pose (deck
        // paint, walking, the hangar spawn); and for the physics, which only
        // moves its colliders, turned by the carrier's rest rotation as drawn.
        const kuzCollision = bakeCollisionMeshFromModel(kuzModel);
        const restRotation = new THREE.Matrix4().makeRotationFromQuaternion(this.carrierRestQuat);
        const kuzLevelled = kuzCollision
            && bakeCollisionMeshFromModel(kuzModel, restRotation, Infinity, name => !name.startsWith('lift_'));
        if (kuzLevelled) {
            // The lifts apart, solid wherever they are (syncCarrierLifts).
            this.carrierMeshes.push({
                ...createCarrierMeshCollider(KUZ_POSITION.x, KUZ_POSITION.y, KUZ_POSITION.z, kuzLevelled),
                lifts: bakeLiftColliders(kuzModel, restRotation),
                hangarFloor: hangarFloorSoup(restRotation),
            });
        }
        const kuz = new GroundTargetEntity(kuzModel, 0, 'Carrier', 'Stosneehar');
        kuz.position.copy(KUZ_POSITION);
        kuz.quaternion.copy(this.carrierRestQuat);
        this.kuz = kuz;
        const carrierUpdater = this.cameraUpdaters.get(PlayerViewState.CARRIER_OVER_STERN);
        if (carrierUpdater instanceof CarrierOverSternCameraUpdater) {
            carrierUpdater.setCarrier(kuz);
        }
        scene.add(kuz);
        // Deck paint, lights and the Luna landing sight, laid on the hull's own deck.
        if (kuzCollision) {
            scene.add(new CarrierDeckEntity(this.materials, () => this.carrierPose(), kuzCollision.triangles));
        }
        // Su-33s and Yak-44s parked in the hangar, wings folded (built as their packs load).
        const parked = new CarrierParkedAircraftEntity(this.models, () => this.carrierPose(),
            id => this.aircraftRegistry.get(id));
        this.parkedAircraft = parked;
        this.hangarEntities.add(parked);
        scene.add(parked);
        if (kuzCollision) {
            // The lifts and lift doors, their own nodes in kuz.glb: moved by a click or the hangar spawn.
            this.carrierNodes = kuzModel.lod.flatMap(level => [...level.flats, ...level.volumes]);
            const machinery = new CarrierMachinery(this.carrierNodes, simStepFor);
            machinery.doorBlocked = door => this.playerInDoorway(door);
            this.carrierMachinery = machinery;
            scene.add(machinery);
            // Walking: the fixed ship, and each moving part apart, where it is now.
            const fixed = bakeCollisionMeshFromModel(kuzModel, undefined, Infinity, name => !isCarrierMovingNode(name));
            const walk = new CarrierWalkSurface(fixed ? fixed.triangles : kuzCollision.triangles);
            for (const { prefix, offset } of machinery.walkParts()) {
                const part = bakeCollisionMeshFromModel(kuzModel, undefined, Infinity, name => name.startsWith(prefix));
                if (part) walk.addMovingPart(part.triangles, offset);
            }
            this.carrierWalk = walk;
            // The hangar spawn's taxi, turntable and lift run are laid out on the Kuznetsov.
            if (CARRIER_HAS_HANGAR_RUN) this.hangarSpawn = new CarrierHangarSpawnEntity(
                this.models, () => this.carrierPose(), new CarrierDeckSurface(kuzCollision.triangles),
                rise => machinery.holdLift('lift_fwd', rise), (i, hidden) => parked.setSlotHidden(i, hidden));
            if (this.hangarSpawn) scene.add(this.hangarSpawn);
        }

        const arrestorCables = new ArrestorCablesEntity(
            this.materials,
            () => this.carrierPose(),
            () => this.player,
            (x, z) => this.groundHeightAt(x, z),
        );
        scene.add(arrestorCables);
        this.player.setArrestorCarrierPoseProvider(() => this.carrierPose());
        this.player.setCarrierLiftProbe((x, z) => this.carrierMeshes.some(c => Number.isFinite(sampleCarrierLiftY(x, z, c))));
        scene.add(new LandArrestorWiresEntity(this.materials, () => this.landWires, () => this.player));
        this.player.setLandWireProvider(id => landWireById(this.landWires, id));

        const barricade = new BarricadeEntity(
            this.materials,
            () => this.barricadePose(),
            () => {
                const w = this.combatSim.getBarricadeWeb();
                return w && { ...w, drawn: this.playerAsDrawn() };
            },
            () => this.barricadeDeckMap(),
        );
        this.barricade = barricade;
        // Debug: the sim's barricade webbing (particle count, solver ms of the last step).
        (globalThis as Record<string, unknown>).__barricadeWeb = (full = false) => {
            const w = this.combatSim.getBarricadeWeb();
            if (!w) return undefined;
            const layout = (barricade as unknown as { webLayout?: { upperBelt: number[]; lowerBelt: number[]; straps: number[][] } }).webLayout;
            return {
                generation: w.generation, particles: w.positions.length / 3, stepMs: w.stepMs,
                tetherKN: w.tetherForce?.map(f => +(f / 1e3).toFixed(0)), payout: w.payout?.map(p => +p.toFixed(1)),
                contacts: w.contacts, substeps: w.substeps, reactionKN: w.reaction?.map(r => +(r * 60 / 1e3).toFixed(0)),
                positions: full ? Array.from(w.positions) : undefined,
                drawnPositions: full && barricade.lastWebDrawn ? Array.from(barricade.lastWebDrawn) : undefined,
                warm: w.warm,
                // The dearest web step since the last call, every sim step counted.
                peakMs: this.combatSim.takeBarricadeWebPeakMs(),
                body: w.body,
                chains: full && layout ? [layout.upperBelt, layout.lowerBelt, ...layout.straps] : undefined,
            };
        };
        // Debug: the webbing against the carrier's real deck (its mesh, as the gear meets it), not the
        // flat plane the solver floors it on: the lowest gap, sim and drawn, and the jet's height.
        (globalThis as Record<string, unknown>).__barricadeDeckGap = () => {
            const w = this.combatSim.getBarricadeWeb();
            if (!w) return undefined;
            const pose = this.barricadePose();
            const cq = pose.quaternion;
            const p = new THREE.Vector3();
            const gaps = (pos: ArrayLike<number>) => {
                let worst = Infinity, at = -1, deck = NaN, local: number[] = [];
                for (let i = 0; i < pos.length; i += 3) {
                    p.set(pos[i], pos[i + 1], pos[i + 2]).applyQuaternion(cq).add(pose.position as THREE.Vector3);
                    const y = sampleCarrierMeshSurfaceYMax(p.x, p.z, this.carrierMeshes);
                    if (!(y > 0)) continue;
                    if (p.y - y < worst) { worst = p.y - y; at = i / 3; deck = y; local = [pos[i], pos[i + 1], pos[i + 2]]; }
                }
                return { gap: +worst.toFixed(3), particle: at, deckWorldY: +deck.toFixed(2), local: local.map(v => +v.toFixed(2)) };
            };
            const jet = this.player.getDisplayPosition();
            const under = sampleCarrierMeshSurfaceYMax(jet.x, jet.z, this.carrierMeshes);
            const flat = new THREE.Vector3(0, BARRICADE_DECK_Y, 0).applyQuaternion(cq).add(pose.position as THREE.Vector3).y;
            return {
                sim: gaps(w.positions), drawn: barricade.lastWebDrawn ? gaps(barricade.lastWebDrawn) : undefined,
                jetAboveDeck: +(jet.y - under).toFixed(2), flatDeckWorldY: +flat.toFixed(2),
            };
        };
        scene.add(barricade);
        this.player.setBarricadeStatusProvider(() =>
            barricade.status(this.playerBarricadeEngagement() !== BarricadeEngagement.NONE));

        if (atSea) {
            const shipWake = new ShipWakeEntity(this.materials, () => this.carrierPose());
            scene.add(shipWake);
            this.outdoorEntities.add(shipWake);
        }

        // Only the ski-jumps OSM maps (Saki's T2); the authored ramp down the
        // home runway went with the rest of the original airbase.
        this.skiJumps.length = 0;
        this.skiJumps.push(...this.osmSkiJumps);
    }


    private getPalette(): Palette {
        return this.palette;
    }

    /**
     * Rebuilds the active palette from the current sun position and pushes it to
     * the renderer and the materials.
     */
    /**
     * Points the sun disc down {@link SUN_DIRECTION}. Only called when the sun
     * actually moves - the time of day is a setting here, not a running clock.
     *
     * The disc is hidden once it is wholly under the geometric horizon. Terrain
     * covers it before that, so the two hand over without a visible pop; what
     * this does not model is the horizon dipping at altitude, where a real sun
     * stays up a few degrees longer than it does at sea level.
     */
    private updateSunEntity() {
        if (!this.sunEntity) {
            return;
        }
        this.sunEntity.enabled = SUN_STATE.elevationDeg > SUN_SET_ELEVATION_DEG;
        if (!this.sunEntity.enabled) {
            return;
        }
        placeSun(SUN_DIRECTION, this.sunEntity.position, SUN_FACING);
        this.sunEntity.quaternion = SUN_FACING;
    }

    private refreshDaytimePalette() {
        this.palette = daytimePalette(this.noonPalette, this.midnightPalette);
        // The ship's lamps light its interiors as the noon sun would.
        this.materials.setInteriorPalette(this.noonPalette);
        // Forwards to the material manager too, so every live material picks up
        // the new colours without a rebuild.
        this.renderer.setPalette(this.palette);
        this.repaintSkyDome();
    }

    /**
     * Rebakes the sky dome's vertex colours for the current sun and palette.
     *
     * Only when one of the two actually changes: the atmosphere is CPU code and
     * the time of day is a setting here, not a running clock, so a few hundred
     * vertices at that rate costs nothing. Both a new time of day and a new
     * tech profile land here, since either changes what the dome should hold.
     */
    private repaintSkyDome() {
        if (this.skyDome) {
            paintSkyDome(this.skyDome, this.noonPalette, this.midnightPalette,
                SUN_STATE.nightMix, SUN_DIRECTION);
        }
        // The air's scattering, calibrated to the dome's horizon from the same painter.
        const sky = makeSkyPainter(this.noonPalette, this.midnightPalette, SUN_STATE.nightMix, SUN_DIRECTION);
        setScatterSun((x, y, z, out) => {
            sky(x, y, z, out);
            fitToGamut(out);
        }, SUN_DIRECTION, SUN_STATE.nightMix);
        // The bloom shares the dome's painter, so the two agree by construction
        // rather than by two sets of constants being kept in step by hand.
        if (this.sunModel) {
            paintSunBloom(this.sunModel, this.noonPalette, this.midnightPalette,
                SUN_STATE.nightMix, SUN_DIRECTION, this.palette);
        }
        // Dev aids, alongside __terrain. The sun is worth
        // reaching for because its two halves are drawn in different passes,
        // and the only way to see that from outside is to walk their parents.
        (globalThis as Record<string, unknown>).__probe =
            (at?: { x: number; z: number }) => this.groundProbe(at);
        (globalThis as Record<string, unknown>).__skyDome = this.skyDome;
        (globalThis as Record<string, unknown>).__shell = ATMOSPHERE_SHELL_UNIFORMS;
        (globalThis as Record<string, unknown>).__player = this.player;
        (globalThis as Record<string, unknown>).__carrierNudge = (dz: number) => { this.kuz?.position.addScaledVector(this.carrierBowDir, dz); };
        (globalThis as Record<string, unknown>).__terrainProbe = (x: number, z: number) => ({
            land: this.planetTerrain.isLandAtWorld(x, z), dem: this.planetTerrain.heightAtWorld(x, z),
            drawn: this.planetTerrain.drawnHeightAtWorld(x, z),
        });
        // The on-foot camera's cost: ms per update, over `n` updates where it stands now.
        // Debug: where your seated pilot's eye is on the page (px), if they are in the seat.
        (globalThis as Record<string, unknown>).__seatPage = () => {
            const seat = this.player.getSeatedPilotWorld(new THREE.Vector3());
            if (!seat) return undefined;
            const r = document.getElementById('container')!.getBoundingClientRect();
            const p = seat.project(this.playerCamera.main);
            return [r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height].map(Math.round);
        };
        // Debug: the pilots aboard, each with where their chest is on the page (px), and whether shown.
        (globalThis as Record<string, unknown>).__crew = () => {
            const container = document.getElementById('container')!.getBoundingClientRect();
            return this.crew.map(({ walker, spot }) => {
                const p = walker.position.clone().add(new THREE.Vector3(0, 1.2, 0)).project(this.playerCamera.main);
                return {
                    spot: [spot.x, spot.y, spot.z].map(n => +n.toFixed(2)), shown: walker.enabled, helmet: walker.helmet,
                    page: [container.left + (p.x + 1) / 2 * container.width, container.top + (1 - p.y) / 2 * container.height].map(Math.round),
                    ahead: p.z < 1,
                };
            });
        };
        // Debug: stand pilot `i` aboard at (x, y, z) carrier-local, facing `heading`, helmet on or off (to see them side by side).
        (globalThis as Record<string, unknown>).__crewAt = (i: number, x: number, y: number, z: number, heading = 0, helmet?: boolean) => {
            const member = this.crew[i];
            if (member) member.spot = { x, y, z, heading };
            if (member && helmet !== undefined) member.walker.helmet = helmet;
            return member?.walker.look;
        };
        (globalThis as Record<string, unknown>).__onFootCameraMs = (n = 200) => {
            const u = this.onFootCameraUpdater;
            if (!u) return undefined;
            const t0 = performance.now();
            for (let i = 0; i < n; i++) u.update(1 / 60);
            return (performance.now() - t0) / n;
        };
        // The pilot on foot: carrier-local or scene position, the drawn walker, the floor under them.
        // With arguments, stand them at (x, z) in their frame, facing `heading`, on the level at `y`.
        (globalThis as Record<string, unknown>).__onFoot = (x?: number, y?: number, z?: number, heading?: number) => {
            const f = this.onFoot;
            if (!f) return undefined;
            const c = f.controller;
            if (x !== undefined && z !== undefined) c.place(x, z, heading ?? c.heading, y);
            return {
                onCarrier: f.frame.onCarrier, local: [c.x, c.y, c.z], heading: c.heading, blocked: c.blocked,
                indoors: this.onFootWalker?.indoors, cutOpen: this.cutOpen, cutBack: this.cutBack,
                limbs: this.onFootWalker?.debugLimbs(),
                bodyY: this.onFootWalker?.debugFeet().bodyY,
                feet: this.onFootWalker?.debugFeet().ankles.map(a => [a[1], this.onFootFloorAt(a[0], a[2], a[1] + 0.3)]),
                walker: this.onFootWalker?.position.toArray(), obstacles: f.obstacles.length,
                board: f.toHangarRun && this.hangarBoardingPoint(this._ladder) ? this._ladder.toArray() : undefined,
                camera: this.playerCamera.main.position.toArray(),
            };
        };
        // The crew who walk: where each is, on their way or not, and drawn or not.
        (globalThis as Record<string, unknown>).__crewWalk = () => this.shipCrew.filter(m => m.walk).map(m => ({
            room: m.post.room, at: [m.post.x, m.post.y, m.post.z], heading: m.post.heading, speed: m.walk?.speed, shown: m.walker?.enabled,
        }));
        (globalThis as Record<string, unknown>).__carrier = () => ({
            position: this.kuz?.position.toArray(), speed: this.carrierSpeedMps,
            meshes: this.carrierMeshes.length,
            groundUnder: this.kuz ? this.groundHeightAt(this.kuz.position.x, this.kuz.position.z) : undefined,
            demAt: this.kuz ? this.planetTerrain.heightAtWorld(this.kuz.position.x, this.kuz.position.z) : undefined,
            drawnAt: this.kuz ? this.planetTerrain.drawnHeightAtWorld(this.kuz.position.x, this.kuz.position.z) : undefined,
            rebases: this.rebaseCount,
            quat: this.kuz?.quaternion.toArray(),
        });
        // Re-base now - under the aircraft, or onto a given origin - and how
        // many have happened.
        (globalThis as Record<string, unknown>).__rebaseNow = (lat?: number, lon?: number) => {
            const p = this.player.position;
            const under = worldToGeodetic(this.planetTerrain.basis, p.x, p.y, p.z);
            this.rebaseWorld(lat ?? under.lat, lon ?? under.lon);
        };
        (globalThis as Record<string, unknown>).__rebases = () => this.rebaseCount;
        (globalThis as Record<string, unknown>).__setSunHours = (hours: number) => {
            setSunTime(hours);
            this.refreshDaytimePalette();
            this.updateSunEntity();
        };
        (globalThis as Record<string, unknown>).__season = (day?: number, more: Partial<Season> = {}) => {
            const season = this.configService.season.getActive();
            this.configService.season.setActive(day === undefined ? { ...season, on: false } : { ...season, on: true, day, ...more });
        };
        (globalThis as Record<string, unknown>).__snow = () => this.snow;
        (globalThis as Record<string, unknown>).__globeSnow = () => this.globeSnow;
        (globalThis as Record<string, unknown>).__snowfall = SNOWFALL_UNIFORMS;
        (globalThis as Record<string, unknown>).__overcast = () => ({
            ...overcastDebug(), enabled: this.overcast?.enabled,
            camY: OVERCAST_UNIFORMS.uCamPos.value.y, originAlt: OVERCAST_UNIFORMS.uOriginAlt.value,
        });
        (globalThis as Record<string, unknown>).__setOvercast = (cover: number, quality: number) => {
            this.configService.overcast.setActive(cover);
            this.configService.overcastQuality.setActive(quality);
        };
        (globalThis as Record<string, unknown>).__impostors = impostorStats;
        (globalThis as Record<string, unknown>).__cloudBlur = CLOUD_BLUR;
        // Free camera straight up or down to a height (m), for looking at the clouds' levels of detail.
        (globalThis as Record<string, unknown>).__cloudCam = (y: number, heading: number, pitch: number) => {
            this.setFreeCameraView();
            const at = this.playerCamera.main.getWorldPosition(new THREE.Vector3());
            this.fixedCameraUpdater.setPose(at.setY(y), heading, pitch);
        };
        (globalThis as Record<string, unknown>).__setClouds = (patch: Partial<CloudSettings>) => {
            this.configService.clouds.setActive({ ...this.configService.clouds.getActive(), ...patch });
            return this.configService.clouds.getActive();
        };
        (globalThis as Record<string, unknown>).__sunVisibility = () => SUN_VISIBILITY.value;
        (globalThis as Record<string, unknown>).__sunModel = this.sunModel;
        // Unpaved strips still in their stand-in tone: empty once every one
        // has been drawn over ground that is on screen.
        (globalThis as Record<string, unknown>).__groundStripsPending =
            () => this.pendingGroundStrips;
    }
}

/** `?overcast` -> 0.9 coverage, `?overcast=0.8` -> 0.8; absent -> undefined (off). */
function overcastFromUrl(): number | undefined {
    if (typeof location === 'undefined') {
        return undefined;
    }
    const v = new URLSearchParams(location.search).get('overcast');
    if (v === null) {
        return undefined;
    }
    const n = parseFloat(v);
    return Number.isFinite(n) ? THREE.MathUtils.clamp(n, 0, 1) : 0.9;
}
