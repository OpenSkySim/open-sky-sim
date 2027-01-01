/**
 * Registry of flyable player aircraft.
 *
 * The F-22 is built in code from the values that used to be hard-wired into
 * PlayerEntity (regression guard — it flies and animates identically). Imported
 * mods are shipped as `.aircraft.pack` archives built by
 * tools/pack_aircraft_mods.py and loaded at runtime into the same
 * {@link FlyableAircraftDef} shape.
 */
import type { ControlAxis } from '../scene/entities/aircraftDef';
import { Fm2AircraftConfig, configOnLegs, defaultFm2Config, fm2GroundRestHeight } from '../physics/fm2/fm2AircraftConfig';
import { AircraftTailhookConfig, ControlSurfaceConfig, FlyableAircraftDef, GearStrutConfig, AircraftCollisionMesh, SwingWingsConfig } from '../scene/entities/aircraftDef';
import { aircraftPackStore, toPackUrl } from './aircraftPack';
import { BUILTIN_PACKS } from './builtinPacks';

const HINGE_RANGE = Math.PI / 6;

export function buildF22Def(): FlyableAircraftDef {
    return {
        id: 'f22',
        name: 'F-22',
        body: 'assets/f22.glb',
        shadow: 'assets/f22_shadow.glb',
        gear: 'assets/f22_landinggear.glb',
        gearAnimated: true,
        cockpitOffset: [0, 1.0, 8.0],
        fx: { wingtips: null, nozzles: null },
        flight: defaultFm2Config,
        surfaces: [
            {
                role: 'flaperonLeft', model: 'assets/f22_flaperon_left.glb',
                pivot: [4.5, -0.21, -3], axis: [1.681781, -0.152682, 0.57654],
                control: 'flaperonLeft', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'flaperonRight', model: 'assets/f22_flaperon_right.glb',
                pivot: [-4.5, -0.21, -3], axis: [-1.681781, -0.152682, 0.57654],
                control: 'flaperonRight', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'elevatorLeft', model: 'assets/f22_elevator_left.glb',
                pivot: [0, 0, -6], axis: [1, 0, 0],
                control: 'stabilatorLeft', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'elevatorRight', model: 'assets/f22_elevator_right.glb',
                pivot: [0, 0, -6], axis: [1, 0, 0],
                control: 'stabilatorRight', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'rudderLeft', model: 'assets/f22_rudder_left.glb',
                pivot: [2.34, 1.8, -4.05], axis: [0.383502, 0.802989, 0.456217],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'rudderRight', model: 'assets/f22_rudder_right.glb',
                pivot: [-2.34, 1.8, -4.05], axis: [-0.383502, 0.802989, 0.456217],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
        ],
    };
}

/**
 * The F-22M1: data/f22M1.blend, the F-22 with a more detailed canopy. Only the
 * body differs (exported by tools/export_f22m1.py); gear, shadow, control
 * surfaces and flight model are the F-22's.
 */
export function buildF22M1Def(): FlyableAircraftDef {
    return { ...buildF22Def(), id: 'f22m1', name: 'F-22M1', body: 'assets/f22m1.glb' };
}

/** F-14 wing sweep travel. */
const F14_SWEEP_RAD = 0.8378; // 20 deg spread -> 68 deg swept

/**
 * The F-14: an original model built in Blender by tools/build_f14_blender.py
 * (data/f14.blend; pivots and axes below are the ones it prints). Swing wings with flaps
 * riding on them, rolling all-moving tail, twin rudders, upper speedbrake.
 * It flies the default FM2 airframe on its own gear layout.
 */
export function buildF14Def(): FlyableAircraftDef {
    const gearPoints: [number, number, number][] = [
        [0, -2, 6.42], [2.5, -2, -0.6], [-2.5, -2, -0.6],
    ];
    return {
        id: 'f14',
        name: 'F-14',
        body: 'assets/f14.glb',
        shadow: 'assets/f14_shadow.glb',
        gear: 'assets/f14_gear.glb',
        gearAnimated: true,
        cockpitOffset: [0, 1.37, 6.97],
        fx: {
            wingtips: [[9.43, 0.65, -1.5429], [-9.43, 0.65, -1.5429]],
            nozzles: [[1.437, -0.2, -7.042], [-1.437, -0.2, -7.042]],
            nozzleRadius: 0.45,
        },
        flight: { ...defaultFm2Config, gear: { ...defaultFm2Config.gear, points: gearPoints } },
        // Spread for the approach, fully swept by the high subsonic cruise.
        swingWings: { minKias: 300, maxKias: 550, travelSeconds: 7 },
        surfaces: [
            {
                role: 'wingLeft', model: 'assets/f14_wing_left.glb',
                pivot: [2.72, 0.59, 0.91], axis: [0, 1, 0],
                control: 'sweep', sign: 1, rangeRad: F14_SWEEP_RAD,
            },
            {
                role: 'wingRight', model: 'assets/f14_wing_right.glb',
                pivot: [-2.72, 0.59, 0.91], axis: [0, -1, 0],
                control: 'sweep', sign: 1, rangeRad: F14_SWEEP_RAD,
            },
            {
                role: 'flapLeft', model: 'assets/f14_flap_left.glb',
                pivot: [3.6, 0.5963, -1.491], axis: [0.9987, 0.0093, -0.0499],
                control: 'flaps', sign: -1, rangeRad: 0.61, sweepParent: 'wingLeft',
            },
            {
                role: 'flapRight', model: 'assets/f14_flap_right.glb',
                pivot: [-3.6, 0.5963, -1.491], axis: [0.9987, -0.0093, 0.0499],
                control: 'flaps', sign: -1, rangeRad: 0.61, sweepParent: 'wingRight',
            },
            {
                role: 'elevatorLeft', model: 'assets/f14_stab_left.glb',
                pivot: [0, 0, -5.43], axis: [1, 0, 0],
                control: 'stabilatorLeft', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'elevatorRight', model: 'assets/f14_stab_right.glb',
                pivot: [0, 0, -5.43], axis: [1, 0, 0],
                control: 'stabilatorRight', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'rudderLeft', model: 'assets/f14_rudder_left.glb',
                pivot: [1.4477, 0.8, -6.546], axis: [0.0899, 0.9727, -0.214],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'rudderRight', model: 'assets/f14_rudder_right.glb',
                pivot: [-1.4477, 0.8, -6.546], axis: [-0.0899, 0.9727, -0.214],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'speedbrake', model: 'assets/f14_speedbrake.glb',
                pivot: [0, 0.24, -5.03], axis: [1, 0, 0],
                control: 'airbrake', sign: 1, rangeRad: 0.9,
            },
        ],
    };
}

/** Su-33 outer wing fold: up and over to lean inboard (published folded span 7.4 m). */
const SU33_WING_FOLD_RAD = 126 * Math.PI / 180;

/**
 * The Su-33 (Flanker-D): an original model built in Blender by
 * tools/build_su33_blender.py (data/su33d.blend; pivots and axes below are the
 * ones it prints), then reshaped vertex by vertex to a high-detail Su-33 used as a
 * shape reference (same triangles and parts; average gap 7.7 -> 4.5 cm); nacelles
 * refitted closer, nozzles 0.47 m longer, canards moved aft to the reference
 * planform with their spindle at z 0.958 m. All-moving canards and tailerons, split flaps and
 * flaperons, leading-edge flaps, twin rudders, dorsal airbrake; the outer wings
 * fold at x 3.55 m and the stabilator tips at x 3.29 m (R key), with the
 * flaperons and outer leading-edge flaps riding the folding panels. It flies
 * the default FM2 airframe on its own gear layout.
 */
export function buildSu33Def(): FlyableAircraftDef {
    const gearPoints: [number, number, number][] = [
        [0, -2, 2.44], [2.135, -2, -3.37], [-2.135, -2, -3.37],
    ];
    return {
        id: 'su33d',
        name: '*Su-33',
        body: 'assets/su33d.glb',
        shadow: 'assets/su33d_shadow.glb',
        gear: 'assets/su33d_gear.glb',
        gearAnimated: true,
        cockpitOffset: [0, 1.38, 5.1],
        fx: {
            wingtips: [[7.15, 0.224, -6.3], [-7.15, 0.224, -6.3]],
            nozzles: [[1.16, -0.13, -10.0], [-1.16, -0.13, -10.0]],
            nozzleRadius: 0.42,
        },
        flight: { ...defaultFm2Config, gear: { ...defaultFm2Config.gear, points: gearPoints } },
        surfaces: [
            // Folding outer wings first: the flaperons and LE flaps below ride them.
            {
                role: 'wingFoldLeft', model: 'assets/su33d_wing_fold_left.glb',
                pivot: [3.5473, 0.3628, -3.9716], axis: [0, 0, -1],
                control: 'fold', sign: -1, rangeRad: SU33_WING_FOLD_RAD,
            },
            {
                role: 'wingFoldRight', model: 'assets/su33d_wing_fold_right.glb',
                pivot: [-3.5473, 0.3628, -3.9716], axis: [0, 0, 1],
                control: 'fold', sign: -1, rangeRad: SU33_WING_FOLD_RAD,
            },
            {
                role: 'flapInnerLeft', model: 'assets/su33d_flap_inner_left.glb',
                pivot: [2.2, 0.356, -5.2549], axis: [0.9536, -0.0158, -0.3007],
                control: 'flaps', sign: -1, rangeRad: 0.6,
            },
            {
                role: 'flapInnerRight', model: 'assets/su33d_flap_inner_right.glb',
                pivot: [-2.2, 0.356, -5.2549], axis: [0.9536, 0.0158, 0.3007],
                control: 'flaps', sign: -1, rangeRad: 0.6,
            },
            {
                role: 'flapLeft', model: 'assets/su33d_flap_left.glb',
                pivot: [3.5723, 0.3331, -5.6874], axis: [0.9558, -0.0175, -0.2937],
                control: 'flaps', sign: -1, rangeRad: 0.5, sweepParent: 'wingFoldLeft',
            },
            {
                role: 'flapRight', model: 'assets/su33d_flap_right.glb',
                pivot: [-3.5723, 0.3331, -5.6874], axis: [0.9558, 0.0175, 0.2937],
                control: 'flaps', sign: -1, rangeRad: 0.5, sweepParent: 'wingFoldRight',
            },
            {
                role: 'aileronLeft', model: 'assets/su33d_aileron_left.glb',
                // Right roll (+) lowers the left trailing edge, as the taileron does.
                pivot: [5.0943, 0.3053, -6.1574], axis: [0.9595, -0.0201, -0.2811],
                control: 'roll', sign: -1, rangeRad: 0.35, sweepParent: 'wingFoldLeft',
            },
            {
                role: 'aileronRight', model: 'assets/su33d_aileron_right.glb',
                pivot: [-5.0943, 0.3053, -6.1574], axis: [0.9595, 0.0201, 0.2811],
                control: 'roll', sign: 1, rangeRad: 0.35, sweepParent: 'wingFoldRight',
            },
            {
                role: 'slatInnerLeft', model: 'assets/su33d_slat_inner_left.glb',
                pivot: [2.1501, 0.4658, -1.2026], axis: [0.7782, -0.0234, -0.6276],
                control: 'slats', sign: 1, rangeRad: 0.52,
            },
            {
                role: 'slatInnerRight', model: 'assets/su33d_slat_inner_right.glb',
                pivot: [-2.1501, 0.4658, -1.2026], axis: [0.7782, 0.0234, 0.6276],
                control: 'slats', sign: 1, rangeRad: 0.52,
            },
            {
                role: 'slatLeft', model: 'assets/su33d_slat_left.glb',
                pivot: [3.5723, 0.423, -2.3766], axis: [0.7637, -0.0248, -0.6452],
                control: 'slats', sign: 1, rangeRad: 0.52, sweepParent: 'wingFoldLeft',
            },
            {
                role: 'slatRight', model: 'assets/su33d_slat_right.glb',
                pivot: [-3.5723, 0.423, -2.3766], axis: [0.7637, 0.0248, 0.6452],
                control: 'slats', sign: 1, rangeRad: 0.52, sweepParent: 'wingFoldRight',
            },
            {
                // Nose up: canard leading edge up, against the tail.
                role: 'canardLeft', model: 'assets/su33d_canard_left.glb',
                pivot: [1.8544, 0.3449, 0.958], axis: [1, 0, 0],
                control: 'pitch', sign: -1, rangeRad: 0.35,
            },
            {
                role: 'canardRight', model: 'assets/su33d_canard_right.glb',
                pivot: [-1.8544, 0.3449, 0.958], axis: [1, 0, 0],
                control: 'pitch', sign: -1, rangeRad: 0.35,
            },
            {
                role: 'elevatorLeft', model: 'assets/su33d_stab_left.glb',
                pivot: [0, -0.08, -8.3195], axis: [1, 0, 0],
                control: 'stabilatorLeft', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'elevatorRight', model: 'assets/su33d_stab_right.glb',
                pivot: [0, -0.08, -8.3195], axis: [1, 0, 0],
                control: 'stabilatorRight', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'stabFoldLeft', model: 'assets/su33d_stab_fold_left.glb',
                pivot: [2.7707, -0.08, -8.6249], axis: [0, 0, -1],
                control: 'fold', sign: -1, rangeRad: Math.PI / 2, sweepParent: 'elevatorLeft',
            },
            {
                role: 'stabFoldRight', model: 'assets/su33d_stab_fold_right.glb',
                pivot: [-2.7707, -0.08, -8.6249], axis: [0, 0, 1],
                control: 'fold', sign: -1, rangeRad: Math.PI / 2, sweepParent: 'elevatorRight',
            },
            {
                role: 'rudderLeft', model: 'assets/su33d_rudder_left.glb',
                pivot: [2.0124, 0.949, -7.65], axis: [0.0019, 0.9955, -0.0946],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'rudderRight', model: 'assets/su33d_rudder_right.glb',
                pivot: [-2.0124, 0.949, -7.65], axis: [-0.0019, 0.9955, -0.0946],
                control: 'yaw', sign: 1, rangeRad: HINGE_RANGE,
            },
            {
                role: 'speedbrake', model: 'assets/su33d_speedbrake.glb',
                pivot: [0, 1.4537, 2.6], axis: [1, 0, 0],
                control: 'airbrake', sign: 1, rangeRad: 0.9,
            },
        ],
    };
}

/**
 * Su-33 v2: the Su-33 OBJ import (data/Su-33_clean.blend) with a low-poly fuselage of long
 * quads (blender/lowpoly_aircraft/examples/su33_v2/retopo_fuselage.py -> data/su33_v2.blend),
 * exported by tools/export_su33v2.py. Control surfaces are fixed in place in the body and
 * the gear is static for now; gear points are the wheel contacts that script prints.
 */
export function buildSu33V2Def(): FlyableAircraftDef {
    const base = buildSu33Def();
    const gearPoints: [number, number, number][] = [
        [0, -1.974, 2.022], [1.91, -2, -3.365], [-1.91, -2, -3.365],
    ];
    return {
        ...base,
        id: 'su33d_v2',
        name: '*Su-33 v2',
        body: 'assets/su33d_v2.glb',
        gear: 'assets/su33d_v2_gear.glb',
        gearAnimated: false,
        flight: { ...defaultFm2Config, gear: { ...defaultFm2Config.gear, points: gearPoints } },
        surfaces: [],
    };
}

/** Raw shape of a packed `manifest.json` (subset the sim consumes). */
interface AircraftManifest {
    id?: string;
    name?: string;
    displayName?: string;
    canonicalName?: string;
    category?: string;
    description?: string;
    tags?: string[];
    sourceMod?: string;
    sourceModId?: string;
    sourceMaterial?: string;
    importMeta?: { confidence?: number; discoveredFrom?: string | null };
    body: string;
    shadow: string;
    gear?: string | null;
    gearAnimated?: boolean;
    gearStruts?: GearStrutConfig[] | null;
    static?: string | null;
    collision?: string | null;
    collisionMesh?: AircraftCollisionMesh | null;
    surfaces: {
        role: string; path: string;
        pivot: [number, number, number]; axis: [number, number, number];
        control: string; sign: number; rangeRad: number; sweepParent?: string;
        slide?: [number, number, number]; curve?: number[];
        hideAtRest?: boolean;
    }[];
    swingWings?: SwingWingsConfig | null;
    tailhook?: AircraftTailhookConfig | null;
    fx?: { wingtips?: [[number, number, number], [number, number, number]] | null; nozzles?: [number, number, number][] | null; nozzleRadius?: number | null };
    attachments?: { name: string; position: [number, number, number]; forward: [number, number, number]; own?: boolean }[] | null;
    cockpitOffset?: [number, number, number];
    pilotSeats?: [number, number, number][] | null;
    pilotRecline?: number | null;
    spawn?: { offset?: number; rotation?: number; dotColors?: [number, number, number] };
    groundOffsetY?: number;
    /** Height (m) of the model's origin over the runway on its drawn wheels; the default legs' without it. */
    groundRestHeightM?: number;
    /** How far the struts sink under the parked aircraft (m); the default stiff legs without it. */
    gearSagM?: number;
    /** The wheels stand at different heights as drawn (the legs of `groundRestHeightM` are the mains). */
    gearDrawnHeights?: boolean;
    /** The `nozzle` surfaces turn the thrust as they are drawn to. */
    thrustVectoring?: boolean;
    flight?: Fm2AircraftConfig | null;
    /**
     * Skins of a lowpoly-builder pack: the first is the pack's own body, every
     * other one names a body model of its own (same airframe, other paint).
     */
    liveries?: {
        id: string; name: string; body?: string;
        /** Surface models painted in this livery, by role (the pack's own ones otherwise). */
        surfaces?: Record<string, string>;
        /** Gear model painted in this livery (its gear doors). */
        gear?: string;
    }[] | null;
}

/** The shipped aircraft the spawn menu and the mission editor offer; the other shipped ones stay loadable by id. */
export const OFFERED_AIRCRAFT: readonly string[] = ['f22', 'su25utg_v2', 'su27kub', 'su33_v4', 'mig35', 'lp_ka29', 'lp_yak44'];

/** The aircraft flown when the saved choice is not offered. */
export const DEFAULT_AIRCRAFT_ID = 'su33_v4';

const SHIPPED_AIRCRAFT = new Set([
    ...BUILTIN_PACKS.map(p => p.id), 'f22', 'f22m1', 'f14', 'su33d', 'su33d_v2',
]);

/** Whether the menus offer `id` (a pack or livery id): the chosen shipped ones, and any pack the player brought. */
export function isOffered(id: string): boolean {
    const packId = id.split('~')[0];
    return OFFERED_AIRCRAFT.includes(packId) || !SHIPPED_AIRCRAFT.has(packId);
}

/** Spawn-menu id of a pack's extra livery (the first livery keeps the pack id). */
export function liveryAircraftId(packId: string, liveryId: string): string {
    return `${packId}~${liveryId}`;
}

/**
 * One manifest per livery: the pack's own manifest first (named after its first
 * livery), then a copy per other livery with that livery's body model. All
 * share the canonical name, so the spawn menu offers them as liveries of one
 * aircraft. A pack without liveries yields its manifest unchanged.
 */
export function expandLiveries(id: string, manifest: AircraftManifest): { id: string; manifest: AircraftManifest }[] {
    const liveries = manifest.liveries ?? [];
    if (liveries.length < 2) {
        return [{ id, manifest }];
    }
    const model = manifest.canonicalName ?? manifest.displayName ?? manifest.name ?? id;
    const base = modelDisplayName(manifest) || model;
    return liveries
        .filter((livery, i) => i === 0 || !!livery.body)
        .map((livery, i) => ({
            id: i === 0 ? id : liveryAircraftId(id, livery.id),
            manifest: {
                ...manifest,
                id: i === 0 ? (manifest.id ?? id) : liveryAircraftId(manifest.id ?? id, livery.id),
                canonicalName: model,
                displayName: `${base} (${livery.name})`,
                name: `${base} (${livery.name})`,
                sourceMaterial: livery.name,
                body: i === 0 ? manifest.body : livery.body!,
                surfaces: i === 0 || !livery.surfaces ? manifest.surfaces
                    : manifest.surfaces.map(s => (livery.surfaces![s.role] ? { ...s, path: livery.surfaces![s.role] } : s)),
                gear: i > 0 && livery.gear ? livery.gear : manifest.gear,
            },
        }));
}

function rewriteManifestForPack(id: string, manifest: AircraftManifest): AircraftManifest {
    // Packs store assets by basename. Tolerate legacy manifests that still list
    // import-relative paths (e.g. tools/mods/imports/…_collision.gltf).
    const packEntry = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? path;
    const packPath = (path: string) => toPackUrl(id, packEntry(path));
    return {
        ...manifest,
        body: packPath(manifest.body),
        shadow: packPath(manifest.shadow),
        gear: manifest.gear ? packPath(manifest.gear) : manifest.gear,
        static: manifest.static ? packPath(manifest.static) : manifest.static,
        collision: manifest.collision ? packPath(manifest.collision) : manifest.collision,
        surfaces: manifest.surfaces.map(surface => ({
            ...surface,
            path: packPath(surface.path),
        })),
        tailhook: manifest.tailhook?.model
            ? { ...manifest.tailhook, model: packPath(manifest.tailhook.model) }
            : manifest.tailhook,
    };
}

function modelDisplayName(m: AircraftManifest): string {
    const full = m.displayName ?? m.name ?? '';
    const paren = full.lastIndexOf(' (');
    if (paren > 0) {
        return full.slice(0, paren);
    }
    return m.canonicalName ?? full;
}

function liveryDisplayName(m: AircraftManifest): string | undefined {
    if (m.sourceMaterial) {
        return m.sourceMaterial;
    }
    const full = m.displayName ?? m.name ?? '';
    const paren = full.lastIndexOf(' (');
    if (paren > 0 && full.endsWith(')')) {
        return full.slice(paren + 2, -1);
    }
    return undefined;
}

export interface AircraftModelGroup {
    key: string;
    label: string;
    variants: FlyableAircraftDef[];
}

/** Group flyable defs by airframe type for model + livery spawn selection. */
export function groupAircraftByModel(defs: FlyableAircraftDef[]): AircraftModelGroup[] {
    const groups = new Map<string, AircraftModelGroup>();
    for (const def of defs) {
        const key = def.canonicalName ?? def.id;
        const label = def.modelName ?? def.name;
        let group = groups.get(key);
        if (!group) {
            group = { key, label, variants: [] };
            groups.set(key, group);
        }
        group.variants.push(def);
    }
    for (const group of groups.values()) {
        group.variants.sort((a, b) =>
            (a.liveryName ?? a.name).localeCompare(b.liveryName ?? b.name),
        );
    }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** Flight config of a pack that says only how it stands on its legs; none when that is as the default does. */
export function ownLegs(
    restHeightM: number | undefined, sagM?: number, struts?: readonly GearStrutConfig[] | null,
    drawnHeights?: boolean,
): Fm2AircraftConfig | undefined {
    const usual = fm2GroundRestHeight(defaultFm2Config);
    const height = restHeightM || usual;
    if (Math.abs(height - usual) < 0.01 && !sagM && !drawnHeights) return undefined;
    // No leg gives further than its strut is drawn to.
    const stroke = struts?.length ? Math.min(...struts.map(s => s.stroke)) : undefined;
    return configOnLegs(height, sagM, stroke, drawnHeights);
}

/** The pack's own flight config, with its vectoring nozzles when it has them. */
export function flightConfig(m: AircraftManifest): Fm2AircraftConfig | undefined {
    const own = m.flight ?? ownLegs(m.groundRestHeightM, m.gearSagM, m.gearStruts, m.gearDrawnHeights);
    if (!m.thrustVectoring) return own;
    const vectoring = m.surfaces
        .filter(s => s.role.startsWith('nozzle'))
        .map(({ pivot, axis, control, sign, rangeRad, curve }) =>
            ({ pivot, axis, control: control as ControlAxis, sign, rangeRad, curve }));
    return { ...(own ?? defaultFm2Config), vectoring };
}

function manifestToDef(id: string, m: AircraftManifest): FlyableAircraftDef {
    return {
        id: m.id ?? id,
        name: m.displayName ?? m.name ?? id,
        canonicalName: m.canonicalName,
        modelName: modelDisplayName(m),
        liveryName: liveryDisplayName(m),
        body: m.body,
        shadow: m.shadow,
        gear: m.gear ?? undefined,
        gearAnimated: m.gearAnimated ?? false,
        gearStruts: m.gearStruts ?? undefined,
        collision: m.collision ?? undefined,
        collisionMesh: m.collisionMesh ?? undefined,
        cockpitOffset: m.cockpitOffset ?? [0, 1.0, 6.0],
        pilotSeats: m.pilotSeats ?? undefined,
        pilotRecline: m.pilotRecline ?? undefined,
        spawn: m.spawn ?? undefined,
        attachments: m.attachments ?? undefined,
        fx: { wingtips: m.fx?.wingtips ?? null, nozzles: m.fx?.nozzles ?? null, nozzleRadius: m.fx?.nozzleRadius ?? null },
        flight: flightConfig(m),
        swingWings: m.swingWings ?? undefined,
        tailhook: m.tailhook ?? undefined,
        surfaces: m.surfaces.map((s): ControlSurfaceConfig => {
            const role = s.role;
            // Older packs mapped speedbrakes to the flaps axis; drive them from airbrake.
            const control = (role.startsWith('speedbrake') && s.control === 'flaps')
                ? 'airbrake'
                : s.control as ControlSurfaceConfig['control'];
            return {
                role,
                model: s.path,
                pivot: s.pivot,
                axis: s.axis,
                control,
                sign: s.sign,
                rangeRad: s.rangeRad,
                sweepParent: s.sweepParent,
                slide: s.slide,
                curve: s.curve,
                hideAtRest: s.hideAtRest,
            };
        }),
    };
}

export class AircraftRegistry {
    private defs = new Map<string, FlyableAircraftDef>();
    private order: string[] = [];

    constructor() {
        this.register(buildF22Def());
        this.register(buildF22M1Def());
        this.register(buildF14Def());
        this.register(buildSu33Def());
        this.register(buildSu33V2Def());
    }

    private register(def: FlyableAircraftDef): void {
        if (!this.defs.has(def.id)) {
            this.order.push(def.id);
        }
        this.defs.set(def.id, def);
    }

    get(id: string): FlyableAircraftDef | undefined {
        return this.defs.get(id);
    }

    list(): FlyableAircraftDef[] {
        return this.order.map(id => this.defs.get(id)!).filter(Boolean);
    }

    /** What the menus list (isOffered). */
    offered(): FlyableAircraftDef[] {
        return this.list().filter(def => isOffered(def.id));
    }

    /** Fetch, unpack, and register a mod pack; resolves to its id (or undefined on failure). */
    async loadPack(id: string, url: string): Promise<string | undefined> {
        try {
            const pack = await aircraftPackStore.loadFromUrl(id, url);
            const manifest = JSON.parse(pack.getText('manifest.json')) as AircraftManifest;
            // Every livery's body comes from this pack, so URLs keep the pack id.
            for (const each of expandLiveries(id, manifest)) {
                this.register(manifestToDef(each.id, rewriteManifestForPack(id, each.manifest)));
            }
            return id;
        } catch (err) {
            console.warn(`[aircraftRegistry] failed to load ${url}`, err);
            return undefined;
        }
    }
}
