import * as THREE from 'three';

/**
 * The ship's lamps as light sources.
 *
 * The Kuznetsov's hangar is lit by rows of light panels under its ceiling
 * (tools/build_kuz_hangar.py LIGHT_ROWS_X, LIGHT_SPACING_Z): five rows across,
 * one panel every 4.3 m along, 175 in all. A model under them is lit by the
 * panels themselves rather than by one fixed lamp direction: each panel near
 * a vertex adds its light by the inverse square of the distance, as a panel
 * facing down sends it (most straight down, none sideways) and as the
 * surface faces it. Faces turned up catch the most, sides less, undersides
 * only the light bounced about the hangar; and the light thins out towards
 * the walls and out through the lift doors, where the sun takes over.
 *
 * Elsewhere under the ship's lamps (the ready room, the gangways, the
 * island's vestibule) there are no panels modelled, and the light is the one
 * fixed lamp direction it always was: LAMP_FIXED_*.
 *
 * Everything here is carrier-local metres (+X starboard, +Y up, +Z stern).
 * The shaders see camera-relative world positions, so the frame between the
 * two (LAMP_UNIFORMS.uLampFrame) is put together from the carrier's pose
 * (setLampCarrier) and the origin of each GPU submit (setLampOrigin).
 */

/** The panel rows across the hangar (x), the panels' height and the panels along it (z). */
export const HANGAR_LAMPS = {
    /** x of the portmost row, and between rows: X_PORT + 26 * (i + 0.5) / 5. */
    x0: -7.7 + 26.0 * 0.5 / 5,
    dx: 26.0 / 5,
    rows: 5,
    /** Just under the ceiling (Y_CEIL - 0.03). */
    y: 4.2 + 7.2 - 0.03,
    /** The foremost panel (Z_FWD + LIGHT_SPACING_Z / 2), the spacing, and how many to the aftmost. */
    z0: -55.0 + 4.3 / 2,
    dz: 4.3,
    count: 35,
} as const;

/** Panels this many along either side of the nearest one are summed; past that they add little. */
const LAMP_WINDOW = 3;
/** Added to a squared distance (m²): a panel is 1.4 x 0.5 m, not a point, and lights a face touching it finitely. */
const LAMP_SOFT_M2 = 0.5;

/**
 * Where the panels' light reaches (carrier-local): the hangar, and out from
 * each lift door across its recess onto the lift (the recess z, up to the
 * lift's outboard edge). Outside, the fixed lamp; across a band LAMP_EDGE_M
 * wide the one gives way to the other.
 */
const HANGAR_BOX = { x0: -7.7, x1: 18.3, y0: 4.2, y1: 11.4, z0: -55.0, z1: 98.0 } as const;
const LIFT_DOORWAYS = [{ z0: -51.0, z1: -35.1 }, { z0: 45.8, z1: 61.7 }] as const;
const LIFT_OUTER_X = 39.8;
const LAMP_EDGE_M = 0.5;

/** The ambient and direct weights under the lamps: the noon sun's, which the interior palette is. */
const LAMP_AMBIENT = 0.55;
const LAMP_DIRECT = 1 - LAMP_AMBIENT;
/** The panels' light as a share of what the reference point gets (see LAMP_REF) is held under these. */
const LAMP_AMBIENT_MAX = 1.25;
const LAMP_DIRECT_MAX = 1.5;

/** Where the light is 1: an upward face 1.5 m above the floor, mid-hangar, at the height of a parked jet's back. */
const LAMP_REF_POINT = new THREE.Vector3(HANGAR_LAMPS.x0 + 2 * HANGAR_LAMPS.dx, 4.2 + 1.5, HANGAR_LAMPS.z0 + 17.25 * HANGAR_LAMPS.dz);

/** The fixed lamp, where there are no panels: overhead, a little off vertical so walls facing different ways still read apart. */
const LAMP_FIXED_DIR = new THREE.Vector3(0.3, 0.9, 0.35).normalize();

/** What hangarLampField() adds up at a point: all the panels' light on a face turned `n`, and how bright the place is. */
export interface HangarLampLight {
    /** On the face: each panel's light by the cosine at the face. */
    facing: number;
    /**
     * Each panel's light taken face-on, at working height under the point
     * (LAMP_AROUND_MAX_Y): the light bounced back off the floor and walls,
     * which is what lights the ceiling and the undersides. Measured at the
     * point itself it would go out under the ceiling, level with the panels.
     */
    around: number;
}

/** Bounced light is measured no higher than this (m): 1.5 m over the hangar floor. */
const LAMP_AROUND_MAX_Y = 4.2 + 1.5;

/**
 * The panels' light at `p` on a face with normal `n`, both carrier-local, in
 * the units of its sum (see LAMP_REF for the light it is measured against).
 * The shader's lampField() works it out the same way; this one is for the
 * reference and the tests.
 */
export function hangarLampField(p: THREE.Vector3, n: THREE.Vector3): HangarLampLight {
    const L = HANGAR_LAMPS;
    const kc = Math.floor((p.z - L.z0) / L.dz + 0.5);
    let facing = 0, around = 0;
    for (let dk = -LAMP_WINDOW; dk <= LAMP_WINDOW; dk++) {
        const k = kc + dk;
        if (k < 0 || k > L.count - 1) continue;
        const dz = L.z0 + L.dz * k - p.z;
        for (let i = 0; i < L.rows; i++) {
            const dx = L.x0 + L.dx * i - p.x;
            const dy = L.y - p.y;
            const d2 = dx * dx + dy * dy + dz * dz + LAMP_SOFT_M2;
            const inv = 1 / Math.sqrt(d2);
            const onFace = Math.max((n.x * dx + n.y * dy + n.z * dz) * inv, 0);
            facing += Math.max(dy * inv, 0) * onFace / d2;
            const dyLow = L.y - Math.min(p.y, LAMP_AROUND_MAX_Y);
            const d2Low = dx * dx + dyLow * dyLow + dz * dz + LAMP_SOFT_M2;
            around += Math.max(dyLow / Math.sqrt(d2Low), 0) / d2Low;
        }
    }
    return { facing, around };
}

/** The reference light: hangarLampField at LAMP_REF_POINT, face up; each sum is measured against its own. */
export const LAMP_REF: HangarLampLight = hangarLampField(LAMP_REF_POINT, new THREE.Vector3(0, 1, 0));

/** 1 where the panels light `p` (carrier-local), 0 where the fixed lamp does, smooth between. */
export function hangarLampReach(p: THREE.Vector3): number {
    const edge = (v: number, lo: number, hi: number) =>
        THREE.MathUtils.smoothstep(v, lo - LAMP_EDGE_M, lo) * (1 - THREE.MathUtils.smoothstep(v, hi, hi + LAMP_EDGE_M));
    const height = edge(p.y, HANGAR_BOX.y0, HANGAR_BOX.y1);
    const hangar = edge(p.x, HANGAR_BOX.x0, HANGAR_BOX.x1) * edge(p.z, HANGAR_BOX.z0, HANGAR_BOX.z1);
    let doorway = 0;
    for (const d of LIFT_DOORWAYS) {
        doorway = Math.max(doorway, edge(p.x, HANGAR_BOX.x1, LIFT_OUTER_X) * edge(p.z, d.z0, d.z1));
    }
    return height * Math.max(hangar, doorway);
}

/**
 * Shared by reference with every shaded material: camera-relative world to
 * carrier-local, for the GPU submit under way.
 */
export const LAMP_UNIFORMS = {
    uLampFrame: { value: new THREE.Matrix4() },
};

const carrierFromWorld = new THREE.Matrix4();
const _origin = new THREE.Vector3();
const _shift = new THREE.Matrix4();
const _level = new THREE.Quaternion();
const _unit = new THREE.Vector3(1, 1, 1);

/** The carrier's pose this frame (scene frame); its lamps move with it. */
export function setLampCarrier(position: THREE.Vector3, quaternion: THREE.Quaternion | undefined): void {
    carrierFromWorld.compose(position, quaternion ?? _level, _unit).invert();
    setLampOrigin(_origin);
}

/** The origin of the GPU submit under way (renderOrigin.ts): what the shaders' positions are relative to. */
export function setLampOrigin(origin: THREE.Vector3): void {
    _origin.copy(origin);
    LAMP_UNIFORMS.uLampFrame.value.multiplyMatrices(carrierFromWorld, _shift.makeTranslation(origin.x, origin.y, origin.z));
}

/** A number as a GLSL float literal, a negative one bracketed so it can follow a minus. */
const glsl = (v: number) => {
    const s = Number.isInteger(v) ? v.toFixed(1) : String(v);
    return v < 0 ? `(${s})` : s;
};

/** uLamp.y: how a material is lit where the panels reach. */
export const LampMode = {
    /** The fixed lamp, as everywhere else. */
    FIXED: 0,
    /** The panels, at each vertex: a model, finely enough made for it. */
    PANELS: 1,
    /**
     * The panels, at each pixel: the hangar itself, whose floor, walls and
     * ceiling are a few faces tens of metres across, and lit at their
     * corners alone would be as dark as those corners all over.
     */
    PANELS_PER_PIXEL: 2,
} as const;

/**
 * Declarations for both shader stages, carrier-local: lampReach(p), and
 * lampShadeLocal(p, n, ramp), the light under the ship's lamps as a weight on
 * the palette colour (1 is full light). `ramp` is the material's own shading
 * ramp as the sun's light uses it (shadedVP): (sky floor, ambient kept facing
 * away, direct gain).
 */
const LAMP_PARS = `
  uniform mat4 uLampFrame;
  /** (share of the lamps' light 0..1, LampMode). */
  uniform vec2 uLamp;

  const vec3 LAMP_FIXED_DIR = vec3(${glsl(LAMP_FIXED_DIR.x)}, ${glsl(LAMP_FIXED_DIR.y)}, ${glsl(LAMP_FIXED_DIR.z)});

  float lampEdge(float v, float lo, float hi) {
    return smoothstep(lo - ${glsl(LAMP_EDGE_M)}, lo, v) * (1.0 - smoothstep(hi, hi + ${glsl(LAMP_EDGE_M)}, v));
  }

  /** See hangarLampReach in lamps.ts. */
  float lampReach(vec3 p) {
    float height = lampEdge(p.y, ${glsl(HANGAR_BOX.y0)}, ${glsl(HANGAR_BOX.y1)});
    float hangar = lampEdge(p.x, ${glsl(HANGAR_BOX.x0)}, ${glsl(HANGAR_BOX.x1)}) * lampEdge(p.z, ${glsl(HANGAR_BOX.z0)}, ${glsl(HANGAR_BOX.z1)});
    float doorway = lampEdge(p.x, ${glsl(HANGAR_BOX.x1)}, ${glsl(LIFT_OUTER_X)}) * max(
      lampEdge(p.z, ${glsl(LIFT_DOORWAYS[0].z0)}, ${glsl(LIFT_DOORWAYS[0].z1)}),
      lampEdge(p.z, ${glsl(LIFT_DOORWAYS[1].z0)}, ${glsl(LIFT_DOORWAYS[1].z1)}));
    return height * max(hangar, doorway);
  }

  /** See hangarLampField in lamps.ts: (on the face, face-on). */
  vec2 lampField(vec3 p, vec3 n) {
    float kc = floor((p.z - ${glsl(HANGAR_LAMPS.z0)}) / ${glsl(HANGAR_LAMPS.dz)} + 0.5);
    vec2 sum = vec2(0.0);
    for (int dk = -${LAMP_WINDOW}; dk <= ${LAMP_WINDOW}; dk++) {
      float k = kc + float(dk);
      if (k < 0.0 || k > ${glsl(HANGAR_LAMPS.count - 1)}) continue;
      for (int i = 0; i < ${HANGAR_LAMPS.rows}; i++) {
        vec3 d = vec3(${glsl(HANGAR_LAMPS.x0)} + ${glsl(HANGAR_LAMPS.dx)} * float(i), ${glsl(HANGAR_LAMPS.y)}, ${glsl(HANGAR_LAMPS.z0)} + ${glsl(HANGAR_LAMPS.dz)} * k) - p;
        float d2 = dot(d, d) + ${glsl(LAMP_SOFT_M2)};
        float inv = inversesqrt(d2);
        float facing = max(d.y * inv, 0.0) * max(dot(n, d) * inv, 0.0) / d2;
        // The bounced light, at working height under the point.
        float dyLow = d.y + p.y - min(p.y, ${glsl(LAMP_AROUND_MAX_Y)});
        float d2Low = d2 - d.y * d.y + dyLow * dyLow;
        float around = max(dyLow * inversesqrt(d2Low), 0.0) / d2Low;
        sum += vec2(facing, around);
      }
    }
    return sum;
  }

  float lampShadeLocal(vec3 p, vec3 n, vec3 ramp) {
    float skyView = mix(ramp.x, 1.0, 0.5 + 0.5 * n.y);

    // The fixed lamp: the sun's ramp with the lamp's weights.
    float ndl = max(dot(n, LAMP_FIXED_DIR), 0.0);
    float fixedShade = ${glsl(LAMP_AMBIENT)} * skyView * mix(ramp.y, 1.0, ndl) + ${glsl(LAMP_DIRECT)} * ndl * ramp.z;

    float reach = uLamp.y > 0.5 ? lampReach(p) : 0.0;
    if (reach <= 0.0) return fixedShade;
    // The panels: the light bounced about the place, and what reaches the face straight from them.
    vec2 field = lampField(p, n);
    float around = min(field.y / ${glsl(LAMP_REF.around)}, ${glsl(LAMP_AMBIENT_MAX)});
    float facing = min(field.x / ${glsl(LAMP_REF.facing)}, ${glsl(LAMP_DIRECT_MAX)});
    float turned = min(field.x / max(field.y, 0.000001), 1.0);
    float panelShade = ${glsl(LAMP_AMBIENT)} * skyView * mix(ramp.y, 1.0, turned) * around + ${glsl(LAMP_DIRECT)} * facing * ramp.z;
    return mix(fixedShade, panelShade, reach);
  }

  // For a pixel lit by the panels: where it is and which way it faces,
  // carrier-local, and the material's ramp.
  varying vec3 vLampPos;
  varying vec3 vLampNormal;
  varying vec3 vLampRamp;
`;

/**
 * Vertex shader declarations, and `lampShade(worldPos, worldNormal, ramp)`:
 * lampShadeLocal from camera-relative world in. It also hands the pixel's
 * share of the work to the fragment shader (vLamp*), which a material lit
 * per pixel needs.
 */
export const LAMP_PARS_VERTEX = LAMP_PARS + `
  float lampShade(vec3 worldPos, vec3 worldNormal, vec3 ramp) {
    vLampPos = (uLampFrame * vec4(worldPos, 1.0)).xyz;
    vLampNormal = normalize(mat3(uLampFrame) * worldNormal);
    vLampRamp = ramp;
    return lampShadeLocal(vLampPos, vLampNormal, ramp);
  }
`;

/**
 * Fragment shader declarations, and `lampLight(light)`: `light`, the vertex
 * light, as it is, or for a material lit by the panels per pixel the sun's
 * share of it mixed with the lamps' worked out here.
 */
export const LAMP_PARS_FRAGMENT = LAMP_PARS + `
  vec3 lampLight(vec3 light) {
    if (uLamp.y < ${glsl(LampMode.PANELS_PER_PIXEL - 0.5)} || uLamp.x <= 0.0) return light;
    return mix(light, vec3(lampShadeLocal(vLampPos, normalize(vLampNormal), vLampRamp)), uLamp.x);
  }
`;

/** What the shader makes of hangarLampField, for the tests: the panels' light on a face, 1 at the reference. */
export function hangarLampShade(p: THREE.Vector3, n: THREE.Vector3): number {
    const field = hangarLampField(p, n);
    const skyView = THREE.MathUtils.lerp(0.65, 1, 0.5 + 0.5 * n.y);
    const around = Math.min(field.around / LAMP_REF.around, LAMP_AMBIENT_MAX);
    const facing = Math.min(field.facing / LAMP_REF.facing, LAMP_DIRECT_MAX);
    const turned = Math.min(field.facing / Math.max(field.around, 1e-6), 1);
    return LAMP_AMBIENT * skyView * THREE.MathUtils.lerp(0.95, 1, turned) * around + LAMP_DIRECT * facing;
}
