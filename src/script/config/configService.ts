import { CloudSettings, sameCloudSettings, sanitizeCloudSettings } from "./cloudSettings";
import { FlightModel } from "../physics/model/flightModel";
import {
    COLOUR_ADJUST_GROUPS, ColourAdjust, ColourAdjustGroup, ColourTweak, clampColourAdjust,
} from "../scene/materials/shaders/colourAdjust";
import { DEFAULT_SUN_HOURS } from "../scene/materials/shaders/sun";
import { AiPersonality, clampAiPersonality } from "../ai/tunable/aiPersonality";
import { AiPilotModels, RoadsMode, TerrainColours, TerrainShading, UnitSystems } from "../state/gameDefs";
import { assertExpr, assertIsDefined } from "../utils/asserts";
import {
    LANDUSE_REVEAL_MIN_PX, LEAF_REFINE_DISTANCE_SCALE, TERRAIN_DETAIL_DISTANCE_DEFAULT_M, TERRAIN_TRIANGLE_BUDGET,
    TERRAIN_VISIBLE_ZOOM_MAX,
    clampDetailDistanceM, clampLanduseRevealPx, clampLeafRefineScale, clampTriangleBudget, clampVisibleZoom,
} from "../terrain/lod";
import { LANDUSE_BLEND_DEFAULT, clampLanduseBlend } from "../terrain/tones";
import { TREE_DENSITY_MULTIPLIER_DEFAULT, clampTreeDensityMultiplier } from "../terrain/treeBillboards";
import { TechProfile } from "./profiles/profile";
import { Season, sanitizeSeason } from "./season";
import { Setting } from "./setting";
import { DEFAULT_VIEW_RANGES, ViewRanges, sameViewRanges, sanitizeViewRanges } from "./viewRanges";

/**
 * Selectable 3D render scales, as fractions of the screen. 1 is off: the
 * scene is drawn at native size (with its supersample where the resolution
 * affords one). Anything below draws the 3D view that much smaller and
 * stretches it to the screen, with the HUD and displays drawn on top at
 * full size.
 */
export const RENDER_SCALES: readonly number[] = [1, 0.9, 0.8, 0.7, 0.6, 0.5];

/**
 * Selectable resolutions for the outside of a foveated view, as fractions of
 * the screen; 0 is off. The centre keeps the full supersample.
 */
export const FOVEATION_OUTER_SCALES: readonly number[] = [0, 1, 0.75, 0.5];
/** Fraction of the screen's width and height the sharp centre covers. */
export const FOVEA_SIZE_MIN = 0.3;
export const FOVEA_SIZE_MAX = 0.8;
export const FOVEA_SIZE_DEFAULT = 0.5;

/** Foveated rendering: a sharp centre over a coarser rest of the view. */
export interface Foveation {
    /** One of {@link FOVEATION_OUTER_SCALES}; 0 is off. */
    outerScale: number;
    /** Centre size, {@link FOVEA_SIZE_MIN} to {@link FOVEA_SIZE_MAX}. */
    size: number;
}

export const DEFAULT_FOVEATION: Foveation = { outerScale: 0, size: FOVEA_SIZE_DEFAULT };

/** A valid Foveation from anything, falling back field by field. */
export function sanitizeFoveation(value: unknown): Foveation {
    const v = (typeof value === 'object' && value !== null ? value : {}) as Partial<Foveation>;
    const outerScale = typeof v.outerScale === 'number' && FOVEATION_OUTER_SCALES.includes(v.outerScale)
        ? v.outerScale : DEFAULT_FOVEATION.outerScale;
    const size = typeof v.size === 'number' && Number.isFinite(v.size)
        ? Math.min(FOVEA_SIZE_MAX, Math.max(FOVEA_SIZE_MIN, v.size)) : DEFAULT_FOVEATION.size;
    return { outerScale, size };
}

export class ConfigService {

    readonly techProfiles: ConfigSet<TechProfile>;
    readonly flightModels: ConfigSet<FlightModel>;
    readonly unitSystem: Setting<UnitSystems>;
    readonly aiPilotModels: Setting<AiPilotModels>;
    readonly aiPersonality: AiPersonalitySetting;
    /**
     * Which of the four terrain colour models is on screen.
     *
     * Every one of them is served by the same baked bytes, so this is a uniform
     * write and nothing else - no re-stream, no re-upload, no re-bake.
     */
    readonly terrainColour: Setting<TerrainColours>;
    /**
     * Flat per-facet colour (FACETED) or smooth interpolation across it
     * (SMOOTH). Unlike terrain colour this is not a uniform write: SMOOTH reads
     * a differently-built geometry, so the terrain entity swaps the land mesh
     * per tile on change rather than just updating a shader uniform.
     */
    readonly terrainShading: Setting<TerrainShading>;
    /**
     * How land-use facets mix their two colours, 0..1: the share taken from the
     * land type's palette tone, the rest from the terrain colour sampled from
     * imagery. 0 paints the sampled colour alone, 1 the palette tone alone.
     *
     * Like the colour mode it is one uniform write - the baked bytes already hold
     * both colours - so moving the slider re-streams and re-bakes nothing.
     */
    readonly landuseBlend: Setting<number>;
    /**
     * Overall tree density multiplier, 0..20 (1 = the baked-in default spacing,
     * see TREE_SPACING_M2 in treeBillboards.ts; 0 turns trees off). A change
     * re-scatters every resident tile's trees (see
     * TerrainEntity.rebuildResidentTrees), not just tiles streamed in afterward.
     */
    readonly treeDensity: Setting<number>;
    /**
     * How far out terrain keeps full detail, in metres.
     *
     * Past it the far field is allowed to coarsen faster than screen space alone
     * would coarsen it — see {@link detailFalloff} — which is where most of the
     * triangle count above the horizon goes. The top of the slider is
     * {@link DETAIL_DISTANCE_OFF}: no falloff, the behaviour before this existed.
     */
    readonly terrainDetail: Setting<number>;
    /**
     * How much further out the leaf tiles - the only level carrying the exact
     * land-use fills - come in than screen-space error alone would bring them.
     * 1 is no bias; see {@link LEAF_REFINE_DISTANCE_SCALE}.
     */
    readonly landuseReach: Setting<number>;
    /**
     * The deepest terrain zoom level drawn. The top of the range is the baked
     * leaf, so no cap; lower keeps the whole terrain at that level, trading
     * detail near the aircraft for triangles and tile fetches.
     */
    readonly visibleZoom: Setting<number>;
    /**
     * The smallest a land-use region may be on screen, in pixels of width, before
     * it is drawn; see {@link LANDUSE_REVEAL_MIN_PX}. Lower shows small fields
     * from further away.
     */
    readonly landuseReveal: Setting<number>;
    /**
     * Hard ceiling on terrain triangles drawn per frame; see
     * {@link TERRAIN_TRIANGLE_BUDGET}. The draw list is cut at the far edge once
     * it is reached, so a low cap shows as missing far terrain, not as coarse
     * near terrain.
     */
    readonly triangleBudget: Setting<number>;
    /**
     * Whether far tiles paint the leaf-level cover texture the bake shipped for
     * them (see CoverTextures) or one colour per facet. Off is how a pyramid
     * baked without textures always looks; on costs nothing where there are none.
     */
    readonly farTileTextures: Setting<boolean>;
    /**
     * Whether the terrain's frame-time governor may back detail off while
     * frames run slow (adjustDetailScale). Off holds full detail whatever the
     * frame rate: the far tiles and their textures reach as far as they would
     * on a fast machine.
     */
    readonly adaptiveDetail: Setting<boolean>;
    /**
     * Whether opponents start parked at another airfield and take off to the fight,
     * instead of appearing in the air near the player. Applies on the next spawn.
     */
    readonly opponentsScramble: Setting<boolean>;
    /**
     * Whether the OSM buildings the bake shipped are extruded and drawn on the
     * leaf tiles (see BuildingMeshes). Off stops new fetches and hides the rest.
     */
    readonly buildings: Setting<boolean>;
    /** Overcast cover in percent, the volumetric cloud deck (see overcastModelBuilder.ts); 0 is off. Applies at once. */
    readonly overcast: Setting<number>;
    /** Resolution the overcast is marched at, per axis: 1, 0.5 or 0.25. Applies at once. */
    readonly overcastQuality: Setting<number>;
    /** Cloud style, layer height, detail and fluff (cloudSettings.ts). Applies at once. */
    readonly clouds: Setting<CloudSettings>;
    /**
     * Which baked roads are drawn (see RoadStrokes). Off is how a pyramid baked
     * without roads always looks; on costs nothing where there are none.
     */
    readonly roads: Setting<RoadsMode>;
    /**
     * Fraction of the screen the 3D view is rendered at before being stretched
     * to full size; one of {@link RENDER_SCALES}. 1 is off. A fill-rate trade
     * only: geometry, LOD and the HUD are unaffected.
     */
    readonly renderScale: Setting<number>;
    /**
     * Whether the 3D targets are supersampled (SSAA) where the screen resolution
     * affords it - see hdSupersampleScale in game.ts. Off draws them at native
     * size with no anti-aliasing, for the fill rate. Moot while the render scale
     * is below 1, which already replaces the supersample.
     */
    readonly supersampling: Setting<boolean>;
    /**
     * Foveated rendering: the middle of the 3D view keeps its supersample while
     * the rest is drawn at {@link Foveation.outerScale}, the two faded into each
     * other (Renderer.setFovea). Moot while the render scale is below 1, and
     * wherever the outer scale is not below the centre's.
     */
    readonly foveation: Setting<Foveation>;
    readonly viewRanges: Setting<ViewRanges>;
    /**
     * Gouraud-shade aircraft: light interpolated across faces from vertex normals
     * averaged over neighbouring faces, instead of one flat shade per face. Edges
     * sharper than the crease angle stay hard (see ModelManager.setSmoothShading).
     */
    readonly aircraftSmoothShading: Setting<boolean>;
    /**
     * Local solar time of day, in hours (0..24). Drives the sun direction, the
     * blended sky/terrain palette and the cast shadows; see
     * {@link setSunTime} and {@link daytimePalette}.
     */
    readonly daytime: Setting<number>;
    /** The date, when one is set: the sun follows it and the place, and snow lies as it would. */
    readonly season: Setting<Season>;
    readonly colourAdjust: ColourAdjustSetting;

    constructor(
        profiles: { [id: string]: TechProfile },
        flightModels: { [id: string]: FlightModel },
        initialTechProfile?: string,
        initialFlightModel?: string,
        initialAiPilotModel?: AiPilotModels,
        initialDaytime?: number,
        initialTerrainColour?: TerrainColours,
        initialTerrainDetailM?: number,
        initialTerrainShading?: TerrainShading,
        initialLanduseBlend?: number,
        initialLanduseReach?: number,
        initialTriangleBudget?: number,
        initialLanduseRevealPx?: number,
        initialFarTileTextures?: boolean,
        initialRenderScale?: number,
        initialSupersampling?: boolean,
        initialRoads?: RoadsMode,
        initialTreeDensity?: number,
        initialVisibleZoom?: number,
        initialColourAdjust?: ColourAdjust,
        initialBuildings?: boolean,
        initialOpponentsScramble?: boolean,
        initialAircraftSmoothShading?: boolean,
        initialAiPersonality?: AiPersonality,
        initialFoveation?: Foveation,
        initialViewRanges?: ViewRanges,
        initialAdaptiveDetail?: boolean,
        initialOvercast?: number,
        initialOvercastQuality?: number,
        initialClouds?: CloudSettings,
        initialSeason?: Season,
    ) {
        this.techProfiles = new ConfigSet(profiles, initialTechProfile);
        this.flightModels = new ConfigSet(flightModels, initialFlightModel);
        this.unitSystem = new Setting<UnitSystems>(UnitSystems.METRIC);
        this.aiPilotModels = new Setting(initialAiPilotModel ?? AiPilotModels.CLASSIC);
        this.aiPersonality = new AiPersonalitySetting(initialAiPersonality);
        this.terrainColour = new Setting(initialTerrainColour ?? TerrainColours.HYBRID);
        this.terrainShading = new Setting(initialTerrainShading ?? TerrainShading.FACETED);
        this.landuseBlend = new Setting(initialLanduseBlend ?? LANDUSE_BLEND_DEFAULT, { normalize: clampLanduseBlend });
        this.terrainDetail = new Setting(initialTerrainDetailM ?? TERRAIN_DETAIL_DISTANCE_DEFAULT_M, { normalize: clampDetailDistanceM });
        this.landuseReach = new Setting(initialLanduseReach ?? LEAF_REFINE_DISTANCE_SCALE, { normalize: clampLeafRefineScale });
        this.visibleZoom = new Setting(initialVisibleZoom ?? TERRAIN_VISIBLE_ZOOM_MAX, { normalize: clampVisibleZoom });
        this.landuseReveal = new Setting(initialLanduseRevealPx ?? LANDUSE_REVEAL_MIN_PX, { normalize: clampLanduseRevealPx });
        this.triangleBudget = new Setting(initialTriangleBudget ?? TERRAIN_TRIANGLE_BUDGET, { normalize: clampTriangleBudget });
        this.farTileTextures = new Setting(initialFarTileTextures ?? true);
        this.adaptiveDetail = new Setting(initialAdaptiveDetail ?? true);
        this.opponentsScramble = new Setting(initialOpponentsScramble ?? false);
        this.buildings = new Setting(initialBuildings ?? true);
        this.overcast = new Setting(initialOvercast ?? 0,
            { normalize: v => Math.min(100, Math.max(0, Math.round(v))) });
        this.overcastQuality = new Setting(initialOvercastQuality ?? 0.5,
            { accepts: v => [1, 0.5, 0.25].includes(v) });
        this.clouds = new Setting(sanitizeCloudSettings(initialClouds),
            { normalize: sanitizeCloudSettings, same: sameCloudSettings });
        this.roads = new Setting(initialRoads ?? RoadsMode.ALL);
        const renderScale = initialRenderScale ?? 1;
        this.renderScale = new Setting(RENDER_SCALES.includes(renderScale) ? renderScale : 1,
            { accepts: scale => RENDER_SCALES.includes(scale) });
        this.supersampling = new Setting(initialSupersampling ?? false);
        this.foveation = new Setting(initialFoveation ?? DEFAULT_FOVEATION, {
            normalize: sanitizeFoveation,
            same: (a, b) => a.outerScale === b.outerScale && a.size === b.size,
        });
        this.viewRanges = new Setting(initialViewRanges ?? DEFAULT_VIEW_RANGES,
            { normalize: sanitizeViewRanges, same: sameViewRanges });
        this.aircraftSmoothShading = new Setting(initialAircraftSmoothShading ?? false);
        this.treeDensity = new Setting(initialTreeDensity ?? TREE_DENSITY_MULTIPLIER_DEFAULT, { normalize: clampTreeDensityMultiplier });
        this.daytime = new Setting(initialDaytime ?? DEFAULT_SUN_HOURS, { normalize: clampDaytime });
        this.season = new Setting(sanitizeSeason(initialSeason),
            { normalize: sanitizeSeason, same: (a, b) => a.on === b.on && a.day === b.day && a.fall === b.fall && a.pace === b.pace });
        this.colourAdjust = new ColourAdjustSetting(initialColourAdjust);
    }
}

/** 24:00 wraps to 00:00 so the slider's two ends are the same midnight. */
function clampDaytime(hours: number): number {
    if (!Number.isFinite(hours)) return DEFAULT_SUN_HOURS;
    return ((hours % 24) + 24) % 24;
}

/** The TUNABLE pilot model's personality; applies, like the model, on the next opponent spawn. */
export class AiPersonalitySetting extends Setting<AiPersonality> {
    constructor(initial?: unknown) {
        super(clampAiPersonality(initial), {
            normalize: clampAiPersonality,
            same: (a, b) => (Object.keys(a) as (keyof AiPersonality)[]).every(k => a[k] === b[k]),
        });
    }

    /** A copy: the setting only changes through setActive. */
    override getActive(): AiPersonality {
        return { ...this.active };
    }

    /** Change some of the knobs, keeping the rest. */
    override setActive(personality: Partial<AiPersonality>): void {
        super.setActive({ ...this.active, ...personality });
    }
}

/**
 * Hue, saturation and brightness per kind of scenery (trees, terrain, water,
 * sky); see colourAdjust.ts for the ranges and what each one does. Uniform writes
 * only, so a slider re-streams and re-bakes nothing.
 */
export class ColourAdjustSetting extends Setting<ColourAdjust> {
    constructor(initial?: unknown) {
        super(clampColourAdjust(initial), {
            normalize: clampColourAdjust,
            same: (a, b) => COLOUR_ADJUST_GROUPS.every(g => a[g].hue === b[g].hue
                && a[g].saturation === b[g].saturation && a[g].brightness === b[g].brightness),
        });
    }

    /** A copy: the setting only changes through setTweak. */
    override getActive(): ColourAdjust {
        return clampColourAdjust(this.active);
    }

    setTweak(group: ColourAdjustGroup, tweak: ColourTweak) {
        this.setActive({ ...this.active, [group]: tweak });
    }
}

type ConfigSetChangeListener<T> = (item: T, newId: string, oldId: string) => void;

class ConfigSet<T> {
    private active: string;
    private set: Map<string, T>;
    private listeners: Set<ConfigSetChangeListener<T>> = new Set();

    constructor(obj: { [id: string]: T }, initialActive?: string) {
        this.set = new Map(Object.entries(obj));
        assertExpr(this.set.size > 0);
        this.active = initialActive !== undefined && this.set.has(initialActive) ? initialActive : Object.keys(obj)[0];
    }

    setActive(id: string) {
        if (id === this.active) return;
        assertExpr(this.set.has(id));

        const oldId = this.active;
        this.active = id;
        const set = this.getActive();
        for (const l of this.listeners.values()) {
            l(set, id, oldId);
        }
    }

    /** Apply the current active item to listeners (used once after listeners are registered). */
    notifyActive() {
        const set = this.getActive();
        for (const l of this.listeners.values()) {
            l(set, this.active, this.active);
        }
    }

    getActive(): T {
        const item = this.set.get(this.active);
        assertIsDefined(item);
        return item;
    }

    getActiveKey(): string {
        return this.active;
    }

    addChangeListener(listener: ConfigSetChangeListener<T>) {
        this.listeners.add(listener);
    }
}
