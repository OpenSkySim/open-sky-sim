import { Fm2AircraftConfig } from '../../physics/fm2/fm2AircraftConfig';

/**
 * How a control surface's deflection is driven from the pilot's inputs.
 *   pitch/roll/yaw : signed stick/pedal input.
 *   flaps          : flap deployment progress [0,1].
 *   slats          : leading-edge slats — follow flaps and high AoA.
 *   airbrake       : speedbrake / airbrake deployment progress [0,1].
 *   sweep          : variable-geometry wing sweep [0,1] (0 spread, 1 swept).
 *   fold           : carrier wing / stabilator fold for parking [0,1] (R key).
 *   doors          : canopy and cabin / cargo doors [0,1] (Shift+C, standing still).
 *   flaperonLeft/Right : the F-22's combined flap + roll blend (kept so the
 *                        default aircraft animates exactly as before).
 *   nozzleLeft/Right     : a vectoring nozzle: pitch, with a little differential roll
 *   stabilatorLeft/Right : an all-moving tail that combines pitch with a
 *                        differential (taileron) roll deflection, so the roll
 *                        the tail actually flies is visible on the model.
 *   spin           : a propeller turning about its axis while the aircraft
 *                    flies; sign is the turn direction, rangeRad the rate
 *                    (rad/s). Visual only.
 */
export type ControlAxis = 'pitch' | 'roll' | 'yaw' | 'flaps' | 'slats' | 'airbrake' | 'sweep' | 'fold' | 'doors'
    | 'flaperonLeft' | 'flaperonRight' | 'stabilatorLeft' | 'stabilatorRight'
    | 'nozzleLeft' | 'nozzleRight' | 'spin';

/**
 * An aircraft's own arrestor hook (body frame, m). The model is drawn about the
 * hinge with the arm along its +Z; the player swings it from `stowedDir` down to
 * the hinge -> tip line, and the tip is the arrest point.
 */
export interface AircraftTailhookConfig {
    /** glTF/GLB path of the hook model; the shared procedural hook when absent. */
    model?: string;
    hinge: [number, number, number];
    /** Hook shoe with the hook down. */
    tip: [number, number, number];
    /** Arm direction when stowed; straight aft when absent. */
    stowedDir?: [number, number, number];
}

/** A single animated control surface loaded as its own hinge-pivoted model. */
export interface ControlSurfaceConfig {
    role: string;
    /** glTF/GLB path of the hinge-pivoted surface model. */
    model: string;
    /** Hinge pivot in the aircraft body frame (m). */
    pivot: [number, number, number];
    /** Hinge axis (body frame unit vector). */
    axis: [number, number, number];
    control: ControlAxis;
    /**
     * Role of the `sweep` surface this one is mounted on (flaps and spoilers on a
     * swing wing). It is carried along the sweep arc about the parent's pivot.
     */
    sweepParent?: string;
    /** Deflection sign multiplier. */
    sign: number;
    /** Maximum deflection scale (rad) applied to the control value. */
    rangeRad: number;
    /**
     * How the part moves over its control's travel: the share of its full
     * deflection at evenly spaced control values from 0 to 1 (a jack that turns
     * unevenly while it pushes a panel open). Straight when absent.
     */
    curve?: number[];
    /**
     * Body-frame offset (m) at full deflection for a part that slides instead of
     * turning (a rotodome lowered for parking); it moves by slide * deflection.
     */
    slide?: [number, number, number];
    /** Not drawn while undeflected: an airbrake whose closed panel is part of the body's skin. */
    hideAtRest?: boolean;
}

/** One shock strut of the landing gear, as the model shows it under load (body frame, gear down). */
export interface GearStrutConfig {
    leg: 'nose' | 'left' | 'right';
    /** Compression (m) at which the parts have made their full travel. */
    stroke: number;
    parts: {
        /** Node of the gear model. */
        node: string;
        /** Movement (m) at full stroke. */
        travel: [number, number, number];
        /** A scissor link also turns about its pin: angles (rad) at even steps of the stroke. */
        pin?: [number, number, number];
        axis?: [number, number, number];
        angles?: number[];
    }[];
}

/** When and how fast a variable-geometry wing sweeps (from the mod's SwingWings). */
export interface SwingWingsConfig {
    /** Spread below this speed (knots), fully swept above `maxKias`. */
    minKias: number;
    maxKias: number;
    /** Seconds for a full spread <-> swept transit. */
    travelSeconds: number;
}

/** TCA hardpoint / loadout attachment empty (body frame). */
interface AircraftAttachmentConfig {
    name: string;
    position: [number, number, number];
    /** Local +Z forward axis in body frame. */
    forward: [number, number, number];
    /** The airframe's own empty, not one its mod's shared prefab carries for another (importer). */
    own?: boolean;
}

/** Optional visual effects; omit fields to use auto-derived defaults. */
interface AircraftFxConfig {
    /** Wingtip vortex trail origins [left, right] (body frame); null/omit auto-derives. */
    wingtips?: [[number, number, number], [number, number, number]] | null;
    /** Afterburner nozzle exit origins (body frame); null uses the twin default. */
    nozzles?: [number, number, number][] | null;
    /** Representative nozzle radius (m) for sizing the plume/interior; null uses default. */
    nozzleRadius?: number | null;
}

/** Optional spawn metadata from TCA Aircraft2 JSON. */
interface AircraftSpawnConfig {
    /** Ground-contact tweak from TCA SpawnOffset (metres). Not applied to FM2 runway spawn Y — see game.runwaySpawnPosition. */
    offset?: number;
    /** Ramp heading offset from TCA SpawnRotation (degrees). */
    rotation?: number;
    /** Map/radar blip RGB from TCA DotColors. */
    dotColors?: [number, number, number];
}

/** Baked TCA collider geometry in the aircraft body frame (same as body glTF). */
export interface AircraftCollisionMesh {
    /** Flat triangle soup: 9 floats per triangle (v0xyz, v1xyz, v2xyz). */
    triangles: number[];
    aabb: { min: [number, number, number]; max: [number, number, number] };
}

/** Everything needed to build and fly a player aircraft. */
export interface FlyableAircraftDef {
    id: string;
    name: string;
    /** Exterior body model path. */
    body: string;
    /** Flattened shadow silhouette model path. */
    shadow: string;
    /** Invisible TCA collider / hitbox mesh (optional). */
    collision?: string;
    /** Baked body-frame collision triangles + AABB for the combat worker. */
    collisionMesh?: AircraftCollisionMesh;
    /** Landing-gear model path (optional). */
    gear?: string;
    /** True when the gear model carries a retract/extend animation clip. */
    gearAnimated?: boolean;
    /** Shock struts the gear model can show pressed together. */
    gearStruts?: GearStrutConfig[];
    surfaces: ControlSurfaceConfig[];
    /** Present on swing-wing aircraft that have `sweep` surfaces. */
    swingWings?: SwingWingsConfig;
    fx?: AircraftFxConfig;
    /** Hardpoint/loadout attachment empties from the source mod (optional). */
    attachments?: AircraftAttachmentConfig[] | null;
    /** Cockpit eye offset from the aircraft origin (body frame, m): [x, y, z]. */
    cockpitOffset: [number, number, number];
    /** Eye points of every crew seat with a pilot figure (body frame, m); absent: one at the cockpit. */
    pilotSeats?: [number, number, number][];
    /** How far the ejection seats lean back (degrees): the pilots and their seats drawn so. Absent: as the Sit clip has them. */
    pilotRecline?: number;
    /** Optional spawn metadata from the source mod. */
    spawn?: AircraftSpawnConfig;
    /** FM2 flight-dynamics config; when set, the FM2 model flies this aircraft. */
    flight?: Fm2AircraftConfig;
    /** The aircraft's own arrestor hook; the shared procedural hook when absent. */
    tailhook?: AircraftTailhookConfig;
    /** TCA / mod canonical type name (groups liveries of the same airframe). */
    canonicalName?: string;
    /** Spawn-menu aircraft label without livery suffix. */
    modelName?: string;
    /** Livery / material label when multiple variants exist. */
    liveryName?: string;
}
