import { CarrierId, isCarrierId } from '../state/activeCarrier';
import { AiPersonality, clampAiPersonality } from "../ai/tunable/aiPersonality";
import { KeyboardControlLayoutId } from "../input/devices/keyboardControlDevice";
import { KeyboardPitchStickMode } from "../input/keyboardLayouts";
import { ColourAdjust, clampColourAdjust } from "../scene/materials/shaders/colourAdjust";
import { CloudSettings, DEFAULT_CLOUD_SETTINGS, sanitizeCloudSettings } from "./cloudSettings";
import { AiPilotModels, FlightModels, RoadsMode, TechProfiles, TerrainColours, TerrainShading, UnitSystems } from "../state/gameDefs";
import {
    LANDUSE_REVEAL_MIN_PX_MAX, LANDUSE_REVEAL_MIN_PX_MIN,
    LEAF_REFINE_DISTANCE_SCALE_MAX, LEAF_REFINE_DISTANCE_SCALE_MIN,
    TERRAIN_TRIANGLE_BUDGET_MAX,
    TERRAIN_TRIANGLE_BUDGET_MIN, TERRAIN_VISIBLE_ZOOM_MAX, TERRAIN_VISIBLE_ZOOM_MIN,
} from "../terrain/lod";
import { TREE_DENSITY_MULTIPLIER_MAX, TREE_DENSITY_MULTIPLIER_MIN } from "../terrain/treeBillboards";
import { Foveation, RENDER_SCALES, sanitizeFoveation } from "./configService";
import { DEFAULT_SEASON, Season, sanitizeSeason } from "./season";
import { ViewRanges, sanitizeViewRanges } from "./viewRanges";

const STORAGE_KEY = 'retroflightsim.settings';

/**
 * Settings JSON a build ships as the first-run choice (webpack's
 * DEFAULT_SETTINGS, see tools/deploy-pages.mjs --settings); read as if it had
 * been saved, so a bad or stale field falls back like any other.
 */
declare const __DEFAULT_SETTINGS__: string | undefined;
const BUILD_DEFAULTS = typeof __DEFAULT_SETTINGS__ === 'string' ? __DEFAULT_SETTINGS__ : '';

/** Spawn menu start modes (approach / runway / merge / carrier / highAlt / space). */
export type SpawnMode = 'approach' | 'runway' | 'headon' | 'carrier' | 'carrierBarricade' | 'carrierTakeoff' | 'carrierHangar' | 'carrierReadyRoom' | 'highAlt' | 'space' | 'closeWing';

/** On-screen touch flight controls: shown on touch screens, always, or never. */
export type TouchControlsMode = 'auto' | 'on' | 'off';

export interface AppSettings {
    techProfile: string;
    flightModel: string;
    keyboardLayout: KeyboardControlLayoutId;
    keyboardPitchStickMode: KeyboardPitchStickMode;
    /** Metric or imperial units on the HUD and in the dialogs. */
    unitSystem: UnitSystems;
    touchControls: TouchControlsMode;
    aiPilotModel: AiPilotModels;
    /** The TUNABLE pilot model's knobs (aggression, defensiveness, skill, ...). */
    aiPersonality: AiPersonality;
    /** How baked terrain cover turns into colour on screen. */
    terrainColour: TerrainColours;
    /** Flat per-facet colour, or smooth (Gouraud) interpolation across it. */
    terrainShading: TerrainShading;
    /**
     * Share of a land-use facet's colour taken from its land type's palette
     * tone rather than the sampled terrain colour, 0..1.
     */
    landuseBlend: number;
    /** Overall tree density multiplier, 0..20; 1 is the baked-in default. */
    treeDensity: number;
    /** Hue (degrees), saturation and brightness (0..2) per scenery group; 0/1/1 is as authored. */
    colourAdjust: ColourAdjust;
    /** Last aircraft (+ livery) id chosen in the spawn menu. */
    aircraftId: string;
    /** Last spawn mode used to start a flight. */
    spawnMode: SpawnMode;
    /** Which carrier sails (state/activeCarrier.ts reads it once, on boot). */
    carrier: CarrierId;
    /** The pilot on foot wears the helmet and mask (false: bare-headed); chosen from the right-click menu on foot. */
    pilotHelmet: boolean;
    /** Local solar time of day in hours (0..24); drives sun, palette and planform silhouettes. */
    daytime: number;
    /** The date, when one is set: moves the sun with the place and lays the snow. */
    season: Season;
    /**
     * Name of the baked terrain area to fly in, from the terrain manifest's
     * `areas` list. Empty means the area holding the authored scenery.
     *
     * Not validated against a fixed set the way the others are: what is baked
     * differs per clone, and the terrain manifest is the only authority. An
     * unknown name falls back to home when the world is built.
     */
    terrainArea: string;
    /**
     * Baked terrain tree to load: '' for assets/terrain, or the name of a
     * folder beside it ("terrain-z12"), the same areas baked another way. A
     * name whose folder is gone fails the boot, so the dialog only offers the
     * trees the dev server finds.
     */
    terrainTree: string;
    /**
     * Metres out to which terrain keeps full detail; past it the far field
     * coarsens faster. `null` is the top of the slider, meaning no falloff.
     *
     * Stored rather than derived because it is a frame-rate trade the player
     * makes for their own machine, and the frame-time governor cannot make it
     * for them: the governor coarsens *everything* when it backs off, which
     * costs the ground under the aircraft first.
     */
    terrainDetailDistanceM: number | null;
    /**
     * Multiplier on the distance at which leaf tiles, and with them the exact
     * land-use fills, replace their parent. 1 is no bias.
     */
    landuseReach: number;
    /** Deepest terrain zoom level drawn; the baked leaf (12) is no cap. */
    visibleZoom: number;
    /** Pixels of width a land-use region must reach on screen before it is drawn. */
    landuseRevealPx: number;
    /** Hard ceiling on terrain triangles drawn per frame. */
    terrainTriangleBudget: number;
    /** Paint far tiles with the leaf-level cover texture the bake shipped, where it did. */
    farTileTextures: boolean;
    /** Let the frame-time governor cut terrain detail when frames run slow. Off holds full detail. */
    adaptiveDetail: boolean;
    /** Draw the OSM buildings the bake shipped. */
    buildings: boolean;
    /** Overcast cover, percent: a volumetric cloud deck in place of the scattered cumulus. 0 is off. */
    overcast: number;
    /** Resolution the overcast is marched at, per axis: 1, 0.5 or 0.25. */
    overcastQuality: number;
    /** The cloud options (style, layer height, detail, fluff); see cloudSettings.ts. */
    clouds: CloudSettings;
    /** Opponents take off from another airfield instead of appearing in the air. */
    opponentsScramble: boolean;
    /** Which baked roads are stroked over the terrain: none, major only, or all. */
    roads: RoadsMode;
    /** Fraction of the screen the 3D view is rendered at (see RENDER_SCALES); 1 is off. */
    renderScale: number;
    /** Supersample (SSAA) the 3D view where the resolution affords it. */
    supersampling: boolean;
    /** Sharp centre over a coarser rest of the 3D view; outerScale 0 is off. */
    foveation: Foveation;
    /** Where the far textures and the Blue Marble take over, and how far roads, buildings, airfields and trees reach. */
    viewRanges: ViewRanges;
    /** Gouraud-shade aircraft (smoothed vertex normals) instead of flat faces. */
    aircraftSmoothShading: boolean;
    /** Master audio volume level (0.0 to 1.0). */
    volume: number;
}

/**
 * First-run settings: what a player gets before they change anything, and
 * what a missing or invalid stored field falls back to. These are a chosen
 * client setup, deliberately not the engine constants (TERRAIN_TRIANGLE_BUDGET,
 * LANDUSE_REVEAL_MIN_PX, ...), which other code and tests rely on.
 */
const DEFAULT_SETTINGS: AppSettings = {
    techProfile: TechProfiles.HD,
    flightModel: FlightModels.FM2,
    keyboardLayout: KeyboardControlLayoutId.ARROWS,
    keyboardPitchStickMode: KeyboardPitchStickMode.LAYOUT_DEFAULT,
    unitSystem: UnitSystems.METRIC,
    touchControls: 'auto',
    aiPilotModel: AiPilotModels.TUNABLE,
    aiPersonality: { aggression: 0.7, defensiveness: 0.6, skill: 1, energyFighting: 0.3, gunDiscipline: 0.9, gLimit: 9 },
    terrainColour: TerrainColours.IMAGERY,
    terrainShading: TerrainShading.FACETED,
    landuseBlend: 0,
    treeDensity: 10,
    colourAdjust: {
        trees: { hue: 0, saturation: 1, brightness: 1 },
        terrain: { hue: 0, saturation: 1.3, brightness: 0.85 },
        water: { hue: 0, saturation: 1.55, brightness: 0.25 },
        sky: { hue: 5, saturation: 2, brightness: 1 },
    },
    aircraftId: 'f22',
    spawnMode: 'carrierReadyRoom',
    carrier: 'kuznetsov',
    pilotHelmet: true,
    daytime: 14,
    season: DEFAULT_SEASON,
    terrainArea: '',
    terrainTree: '',
    terrainDetailDistanceM: 2000,
    landuseReach: 5.5,
    visibleZoom: TERRAIN_VISIBLE_ZOOM_MAX,
    landuseRevealPx: 1,
    terrainTriangleBudget: TERRAIN_TRIANGLE_BUDGET_MAX,
    farTileTextures: true,
    adaptiveDetail: true,
    buildings: true,
    overcast: 0,
    overcastQuality: 0.5,
    clouds: DEFAULT_CLOUD_SETTINGS,
    opponentsScramble: false,
    roads: RoadsMode.ALL,
    renderScale: 1,
    supersampling: false,
    foveation: { outerScale: 0, size: 0.5 },
    viewRanges: {
        textureFromKm: 5,
        coarseTextureFromKm: 79,
        blueMarbleFromKm: 430,
        roadsKm: 200,
        buildingsKm: 50,
        airfieldsKm: 100,
        treesKm: 50,
    },
    aircraftSmoothShading: false,
    volume: 0.3,
};

const TECH_PROFILES = new Set<string>(Object.values(TechProfiles));
const FLIGHT_MODELS = new Set<string>(Object.values(FlightModels));
const KEYBOARD_LAYOUTS = new Set<number>(Object.values(KeyboardControlLayoutId).filter(v => typeof v === 'number') as number[]);
const PITCH_STICK_MODES = new Set<number>(Object.values(KeyboardPitchStickMode).filter(v => typeof v === 'number') as number[]);
const UNIT_SYSTEMS = new Set<string>(Object.values(UnitSystems));
const AI_PILOT_MODELS = new Set<string>(Object.values(AiPilotModels));
const TERRAIN_COLOURS = new Set<string>(Object.values(TerrainColours));
const TERRAIN_SHADING_VALUES = new Set<string>(Object.values(TerrainShading));
const ROADS_MODES = new Set<string>(Object.values(RoadsMode));
const SPAWN_MODES = new Set<SpawnMode>([
    'approach', 'runway', 'headon', 'carrier', 'carrierBarricade', 'carrierTakeoff', 'carrierHangar', 'carrierReadyRoom', 'highAlt', 'space', 'closeWing',
]);

export function loadSettings(): AppSettings {
    try {
        const raw = localStorage.getItem(STORAGE_KEY) || BUILD_DEFAULTS;
        if (!raw) {
            return structuredClone(DEFAULT_SETTINGS);
        }

        const parsed = JSON.parse(raw) as Partial<AppSettings>;
        return {
            techProfile: isValidTechProfile(parsed.techProfile) ? parsed.techProfile : DEFAULT_SETTINGS.techProfile,
            flightModel: isValidFlightModel(parsed.flightModel) ? parsed.flightModel : DEFAULT_SETTINGS.flightModel,
            keyboardLayout: isValidKeyboardLayout(parsed.keyboardLayout) ? parsed.keyboardLayout : DEFAULT_SETTINGS.keyboardLayout,
            keyboardPitchStickMode: isValidPitchStickMode(parsed.keyboardPitchStickMode) ? parsed.keyboardPitchStickMode : DEFAULT_SETTINGS.keyboardPitchStickMode,
            unitSystem: isValidUnitSystem(parsed.unitSystem) ? parsed.unitSystem : DEFAULT_SETTINGS.unitSystem,
            touchControls: parsed.touchControls === 'on' || parsed.touchControls === 'off'
                ? parsed.touchControls : DEFAULT_SETTINGS.touchControls,
            aiPilotModel: isValidAiPilotModel(parsed.aiPilotModel) ? parsed.aiPilotModel : DEFAULT_SETTINGS.aiPilotModel,
            aiPersonality: clampAiPersonality(parsed.aiPersonality ?? DEFAULT_SETTINGS.aiPersonality),
            terrainColour: isValidTerrainColour(parsed.terrainColour) ? parsed.terrainColour : DEFAULT_SETTINGS.terrainColour,
            terrainShading: isValidTerrainShading(parsed.terrainShading) ? parsed.terrainShading : DEFAULT_SETTINGS.terrainShading,
            landuseBlend: isValidLanduseBlend(parsed.landuseBlend) ? parsed.landuseBlend : DEFAULT_SETTINGS.landuseBlend,
            treeDensity: isValidTreeDensity(parsed.treeDensity)
                ? parsed.treeDensity : DEFAULT_SETTINGS.treeDensity,
            colourAdjust: clampColourAdjust(parsed.colourAdjust ?? DEFAULT_SETTINGS.colourAdjust),
            aircraftId: isValidAircraftId(parsed.aircraftId) ? parsed.aircraftId : DEFAULT_SETTINGS.aircraftId,
            spawnMode: isValidSpawnMode(parsed.spawnMode) ? parsed.spawnMode : DEFAULT_SETTINGS.spawnMode,
            carrier: isCarrierId(parsed.carrier) ? parsed.carrier : DEFAULT_SETTINGS.carrier,
            pilotHelmet: typeof parsed.pilotHelmet === 'boolean' ? parsed.pilotHelmet : DEFAULT_SETTINGS.pilotHelmet,
            daytime: isValidDaytime(parsed.daytime) ? parsed.daytime : DEFAULT_SETTINGS.daytime,
            season: sanitizeSeason(parsed.season),
            terrainArea: typeof parsed.terrainArea === 'string'
                ? parsed.terrainArea : DEFAULT_SETTINGS.terrainArea,
            terrainTree: isValidTerrainTree(parsed.terrainTree) ? parsed.terrainTree : DEFAULT_SETTINGS.terrainTree,
            // null is the top of the slider and a real value, so it cannot be
            // told from "absent" by falsiness alone.
            terrainDetailDistanceM: parsed.terrainDetailDistanceM === null
                || typeof parsed.terrainDetailDistanceM === 'number'
                ? parsed.terrainDetailDistanceM
                : DEFAULT_SETTINGS.terrainDetailDistanceM,
            landuseReach: isValidLanduseReach(parsed.landuseReach) ? parsed.landuseReach : DEFAULT_SETTINGS.landuseReach,
            visibleZoom: isValidVisibleZoom(parsed.visibleZoom) ? parsed.visibleZoom : DEFAULT_SETTINGS.visibleZoom,
            landuseRevealPx: isValidLanduseRevealPx(parsed.landuseRevealPx)
                ? parsed.landuseRevealPx : DEFAULT_SETTINGS.landuseRevealPx,
            terrainTriangleBudget: isValidTriangleBudget(parsed.terrainTriangleBudget)
                ? parsed.terrainTriangleBudget : DEFAULT_SETTINGS.terrainTriangleBudget,
            farTileTextures: typeof parsed.farTileTextures === 'boolean'
                ? parsed.farTileTextures : DEFAULT_SETTINGS.farTileTextures,
            adaptiveDetail: typeof parsed.adaptiveDetail === 'boolean'
                ? parsed.adaptiveDetail : DEFAULT_SETTINGS.adaptiveDetail,
            buildings: typeof parsed.buildings === 'boolean' ? parsed.buildings : DEFAULT_SETTINGS.buildings,
            // The first version stored on/off; on was 90 % cover.
            overcast: typeof parsed.overcast === 'number' && Number.isFinite(parsed.overcast)
                ? Math.min(100, Math.max(0, Math.round(parsed.overcast)))
                : (parsed.overcast as unknown) === true ? 90 : DEFAULT_SETTINGS.overcast,
            overcastQuality: [1, 0.5, 0.25].includes(parsed.overcastQuality as number)
                ? parsed.overcastQuality as number : DEFAULT_SETTINGS.overcastQuality,
            clouds: sanitizeCloudSettings(parsed.clouds),
            opponentsScramble: typeof parsed.opponentsScramble === 'boolean'
                ? parsed.opponentsScramble : DEFAULT_SETTINGS.opponentsScramble,
            roads: isValidRoadsMode(parsed.roads) ? parsed.roads : DEFAULT_SETTINGS.roads,
            renderScale: isValidRenderScale(parsed.renderScale) ? parsed.renderScale : DEFAULT_SETTINGS.renderScale,
            supersampling: typeof parsed.supersampling === 'boolean'
                ? parsed.supersampling : DEFAULT_SETTINGS.supersampling,
            foveation: sanitizeFoveation(parsed.foveation ?? DEFAULT_SETTINGS.foveation),
            viewRanges: sanitizeViewRanges(parsed.viewRanges ?? DEFAULT_SETTINGS.viewRanges),
            aircraftSmoothShading: typeof parsed.aircraftSmoothShading === 'boolean'
                ? parsed.aircraftSmoothShading : DEFAULT_SETTINGS.aircraftSmoothShading,
            volume: isValidVolume(parsed.volume) ? parsed.volume : DEFAULT_SETTINGS.volume,
        };
    } catch {
        return structuredClone(DEFAULT_SETTINGS);
    }
}

function saveSettings(settings: AppSettings): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
        // Ignore quota / private-mode failures; settings still apply for the session.
    }
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
    const next = { ...loadSettings(), ...partial };
    saveSettings(next);
    return next;
}

/** '' or a bare `terrain-<name>` folder name; never a path. */
export function isValidTerrainTree(value: unknown): value is string {
    return value === '' || (typeof value === 'string' && /^terrain-[a-z0-9-]+$/.test(value));
}

function isValidRoadsMode(value: unknown): value is RoadsMode {
    return typeof value === 'string' && ROADS_MODES.has(value);
}

function isValidTechProfile(value: unknown): value is string {
    return typeof value === 'string' && TECH_PROFILES.has(value);
}

function isValidFlightModel(value: unknown): value is string {
    return typeof value === 'string' && FLIGHT_MODELS.has(value);
}

function isValidKeyboardLayout(value: unknown): value is KeyboardControlLayoutId {
    return typeof value === 'number' && KEYBOARD_LAYOUTS.has(value);
}

function isValidPitchStickMode(value: unknown): value is KeyboardPitchStickMode {
    return typeof value === 'number' && PITCH_STICK_MODES.has(value);
}

function isValidUnitSystem(value: unknown): value is UnitSystems {
    return typeof value === 'string' && UNIT_SYSTEMS.has(value);
}

function isValidAiPilotModel(value: unknown): value is AiPilotModels {
    return typeof value === 'string' && AI_PILOT_MODELS.has(value);
}

function isValidTerrainColour(value: unknown): value is TerrainColours {
    return typeof value === 'string' && TERRAIN_COLOURS.has(value);
}

function isValidTerrainShading(value: unknown): value is TerrainShading {
    return typeof value === 'string' && TERRAIN_SHADING_VALUES.has(value);
}

function isValidLanduseBlend(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isValidTreeDensity(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
        && value >= TREE_DENSITY_MULTIPLIER_MIN && value <= TREE_DENSITY_MULTIPLIER_MAX;
}

function isValidLanduseReach(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
        && value >= LEAF_REFINE_DISTANCE_SCALE_MIN && value <= LEAF_REFINE_DISTANCE_SCALE_MAX;
}

function isValidVisibleZoom(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value)
        && value >= TERRAIN_VISIBLE_ZOOM_MIN && value <= TERRAIN_VISIBLE_ZOOM_MAX;
}

function isValidLanduseRevealPx(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
        && value >= LANDUSE_REVEAL_MIN_PX_MIN && value <= LANDUSE_REVEAL_MIN_PX_MAX;
}

function isValidTriangleBudget(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
        && value >= TERRAIN_TRIANGLE_BUDGET_MIN && value <= TERRAIN_TRIANGLE_BUDGET_MAX;
}

function isValidAircraftId(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length < 200;
}

function isValidSpawnMode(value: unknown): value is SpawnMode {
    return typeof value === 'string' && SPAWN_MODES.has(value as SpawnMode);
}

function isValidDaytime(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 24;
}

function isValidRenderScale(value: unknown): value is number {
    return typeof value === 'number' && RENDER_SCALES.includes(value);
}

function isValidVolume(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}
