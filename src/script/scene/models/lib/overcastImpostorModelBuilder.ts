import * as THREE from 'three';
import { CloudSettings } from '../../../config/cloudSettings';
import { WGS84_A } from '../../../terrain/geodesy';
import { HAZE_PARS_FRAGMENT, HAZE_UNIFORMS } from '../../materials/shaders/haze';
import { Model, ModelLibBuilder } from '../models';
import { COLUMN_SHADE_FLOOR, COLUMN_SHADE_FROM_M, COLUMN_SHADE_LENGTH_M, OVERCAST_UNIFORMS, IMPOSTOR_CELL_M, TYPE_MIN_TOP, cloudShape, cloudWeather, ecefOfScene } from './overcastModelBuilder';

/**
 * The cloud lab's impostor clouds (style D) and their fluff, which style C can
 * also draw round its volumetric clouds.
 *
 * Each cloud is a cluster of balls laid out on the CPU from the same weather
 * map and shape field as the volumetric clouds. A ball is a camera-facing quad
 * whose fragment hits the real sphere along its view ray (and writes that
 * depth), so overlapping lobes meet in round seams; under the cloud base the
 * sphere is cut flat, which gives every cluster a flat, darker underside. The
 * upper side gets bumped by noise. Fluff is a second mesh of quads read as
 * soft noise balls and cut to pixels by the Bayer dither.
 *
 * Positions are kept in cloud space (the noise's frame: scene minus the
 * anchor, plus the wind drift); the vertex shader moves them into the scene
 * and lets them drop with the earth's curvature, as heightOf() does.
 */

const IMPOSTOR_RANGE_M = 168000;
/** The layout is rebuilt once the camera has moved this far in cloud space (m). */
const RELAYOUT_M = 10000;
/** Clouds farther than this from the layout's centre lose their small puffs: a few pixels each there. */
const PUFF_LOD_M = 20000;
/** ...farther than this their fluff... */
const FLUFF_LOD_M = 30000;
/** ...and farther than this half their lobes, the rest grown to keep the cloud's size. */
const LOBE_LOD_M = 40000;
/** Past this only a third of them. */
const FAR_LOBE_LOD_M = 80000;
const SHAPE_CELL_M = [5200, 1900] as const;
/** Spacing (m) of the grid the clouds' heights are blended on, for the light under them. */
const COLUMN_GRID_M = IMPOSTOR_CELL_M / 2;
/** How far (m, one sigma) a cloud's height blends into its neighbours'. */
const COLUMN_BLEND_M = 1500;
/** Grid steps past which a cloud no longer counts (4 sigma). */
const COLUMN_REACH = Math.ceil(4 * COLUMN_BLEND_M / COLUMN_GRID_M);
/** Grid points from the layout's centre to its edge, and across. */
const COLUMN_HALF = Math.ceil(IMPOSTOR_RANGE_M / COLUMN_GRID_M) + COLUMN_REACH;
const COLUMN_SIZE = 2 * COLUMN_HALF + 1;
const WEATHER_CELL_M = 14000;
const TYPE_CELL_M = 23000;
const WEATHER_PLANE = [3.7, 11.3] as const;
const WEATHER_SPREAD = 1.6;

/** Blended height (m) of the clouds over the base, on a grid round the layout's centre. */
const columnTexture = new THREE.DataTexture(new Uint16Array(COLUMN_SIZE * COLUMN_SIZE), COLUMN_SIZE, COLUMN_SIZE,
    THREE.RedFormat, THREE.HalfFloatType);
columnTexture.magFilter = THREE.LinearFilter;
columnTexture.minFilter = THREE.LinearFilter;

/** Rewritten with each layout. */
const COLUMN_UNIFORMS = {
    uColumnHeight: { value: columnTexture },
    /** Cloud-space x and z of the grid's centre. */
    uColumnCentre: { value: new THREE.Vector2() },
};

/** Written once per frame by the game; shared by reference with both materials. */
export const IMPOSTOR_UNIFORMS = {
    uBump: { value: 0.7 },
    uSoft: { value: 0.6 },
    uLowDetail: { value: 0.5 },
    uEdgeSharp: { value: 0 },
    uFluffDensity: { value: 0.5 },
    uFluffSharp: { value: 0 },
};

const VERTEX_PROGRAM = /* glsl */`
  attribute vec2 corner;
  attribute float radius;
  attribute vec4 cluster;
  uniform vec3 uAnchor;
  uniform vec3 uDrift;
  uniform float uOriginAlt;
  varying vec3 vQuadWorld;
  varying vec3 vCentre;
  varying float vRadius;
  varying vec4 vCluster;
  // The render's shift: the main pass draws camera-relative, with the camera
  // at the origin and the scene moved by modelMatrix (see
  // Renderer.submitCameraRelative). Scene point p is drawn at p + vOffset.
  varying vec3 vOffset;

  // Cloud space to scene: the anchor's frame, less the drift, dropped with
  // the earth's curvature as heightOf() raises it.
  vec3 toScene(vec3 q) {
    // Cloud-space y is the height above the ellipsoid; scene y counts from
    // the frame's origin.
    vec3 p = vec3(q.x + uAnchor.x - uDrift.x, q.y - uOriginAlt, q.z + uAnchor.z - uDrift.z);
    p.y -= dot(p.xz, p.xz) * ${(0.5 / WGS84_A).toExponential(8)};
    return p;
  }

  void main() {
    vec3 centre = toScene(position);
    vOffset = modelMatrix[3].xyz;
    vec4 mv = viewMatrix * vec4(centre + vOffset, 1.0);
    // Big enough for the sphere's outline in perspective, also up close (the
    // fragment writes the real depth, so the quad's own depth does not matter).
    float dist = length(mv.xyz);
    float grow = dist / sqrt(max(dist * dist - radius * radius, radius * radius * 0.0625));
    mv.xy += corner * radius * 1.2 * min(grow, 4.0);
    gl_Position = projectionMatrix * mv;
    vQuadWorld = (inverse(viewMatrix) * mv).xyz - vOffset;
    vCentre = centre;
    vRadius = radius;
    vCluster = vec4(toScene(cluster.xyz), cluster.w);
  }
`;

const COMMON_PARS = /* glsl */`
  uniform mat4 projectionMatrix;
  uniform highp sampler3D uNoise;
  uniform vec3 uAnchor;
  uniform vec3 uDrift;
  uniform sampler2D uColumnHeight;
  uniform vec2 uColumnCentre;
  uniform vec3 uSun;
  uniform vec3 uSunColour;
  uniform vec3 uAmbientTop;
  uniform float uBase;
  uniform float uOriginAlt;
  uniform float uStipple;
  uniform float uNoiseDither;
  uniform float uRimPass;
  uniform vec2 uHandover;
  varying vec3 vQuadWorld;
  varying vec3 vCentre;
  varying float vRadius;
  varying vec4 vCluster;
  // The render's shift: the main pass draws camera-relative, with the camera
  // at the origin and the scene moved by modelMatrix (see
  // Renderer.submitCameraRelative). Scene point p is drawn at p + vOffset.
  varying vec3 vOffset;
  // The camera in scene coordinates (three's cameraPosition is the render's).
  vec3 camScene() { return cameraPosition - vOffset; }
  out vec4 cloudColour;
${HAZE_PARS_FRAGMENT}

  float n3(vec3 c) {
    return texture(uNoise, c * ${(1 / 16).toFixed(6)} + ${(0.5 / 64).toFixed(6)}).r;
  }

  float heightOf(vec3 p) {
    return p.y + uOriginAlt + dot(p.xz, p.xz) * ${(0.5 / WGS84_A).toExponential(8)};
  }

  float bayer4() {
    if (uNoiseDither > 0.5) {
      // Random noise instead of the ordered pattern: a fixed white-noise
      // threshold per screen pixel, so edges grain without a grid.
      vec3 q = fract(vec3(gl_FragCoord.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }
    ivec2 b = ivec2(mod(gl_FragCoord.xy, 4.0));
    int index = b.x + b.y * 4;
    float threshold = 0.0;
    ${[0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
        .map((v, i) => `if (index == ${i}) threshold = ${((v + 0.5) / 16).toFixed(5)};`).join('\n    ')}
    return threshold;
  }

  // Thins out, dithered, where the globe's cloud layer takes over.
  bool handedOver(float t) {
    float keep = 1.0 - smoothstep(mix(uHandover.x, uHandover.y, 0.5), uHandover.y, t);
    return keep < 1.0 && keep <= bayer4();
  }

  #if defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  uniform float logDepthBufFC;
  #endif

  // The depth the rest of the scene writes for a point, in whichever depth
  // mode the renderer runs (see Renderer: reversed, else logarithmic).
  void writeDepth(vec3 p) {
    vec4 clip = projectionMatrix * viewMatrix * vec4(p + vOffset, 1.0);
  #if defined(USE_LOGARITHMIC_DEPTH_BUFFER)
    gl_FragDepth = log2(1.0 + clip.w) * logDepthBufFC * 0.5;
  #elif defined(USE_REVERSED_DEPTH_BUFFER)
    gl_FragDepth = clip.z / clip.w;
  #else
    gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
  #endif
  }

  // Sky light, as bright as the lab's: the overcast's top ambient is dimmer.
  vec3 skyAmbient() { return uAmbientTop * 1.5; }

  // One underside colour, from world-space noise only: the flat base and the
  // sides where they meet it get the very same colour, so no edge shows.
  // Cloud standing above a point dims all its light: the sun and the sky
  // reach it only through that cloud. A thin cloud keeps its base light; a
  // tall tower goes dark underneath.
  float columnShade(float aboveM) {
    return clamp(exp(-max(aboveM - ${COLUMN_SHADE_FROM_M.toFixed(1)}, 0.0) / ${COLUMN_SHADE_LENGTH_M.toFixed(1)}), ${COLUMN_SHADE_FLOOR.toFixed(2)}, 1.0);
  }
  // The height of the clouds round a point, blended from one to the next. Not
  // the ball's own cloud's: the flat undersides of overlapping clouds lie in
  // one plane, so a shade per cloud showed as a dark disc with a ragged edge.
  float columnHeight(vec3 p) {
    vec2 q = p.xz - uAnchor.xz + uDrift.xz - uColumnCentre;
    return texture(uColumnHeight, q / ${(COLUMN_SIZE * COLUMN_GRID_M).toFixed(1)} + 0.5).r;
  }
  float shadeAt(vec3 p) { return columnShade(columnHeight(p) - (heightOf(p) - uBase)); }

  vec3 baseColour(vec3 p) {
    return skyAmbient() * mix(0.42, 0.52, n3((p - uAnchor) / 400.0 + vec3(0.4, 6.6, 2.8)));
  }
`;

const IMPOSTOR_FRAGMENT = /* glsl */`
  uniform float uBump;
  uniform float uSoft;
  uniform float uLowDetail;
  uniform float uEdgeSharp;
${COMMON_PARS}

  void main() {
    vec3 d = normalize(vQuadWorld - camScene());
    vec3 oc = camScene() - vCentre;
    float b = dot(oc, d);
    float c = dot(oc, oc) - vRadius * vRadius;
    float h = b * b - c;
    // How near the ray passes the centre (0) or the rim (1), wobbled by noise
    // so the outline is lumpy, not a circle.
    float miss = sqrt(max(dot(oc, oc) - b * b, 0.0)) / vRadius;
    // The wobble moves the rim by 0.11 at most: past that, nothing is drawn
    // whatever the noise says, so skip reading it (half of each quad).
    if (miss >= 1.11) discard;
    vec3 near = camScene() + d * max(-b, 0.0);
    float wobble = (n3((near - uAnchor) / 160.0 + vec3(1.7, 4.2, 0.3)) - 0.5) * 0.22;
    // Sharpness narrows the dithered band at the rim, down to a hard cut.
    float rim = smoothstep(1.0, 1.0 - mix(0.4, 0.01, uEdgeSharp), miss + wobble);
    if (h < 0.0 && rim <= 0.0) discard;
    // Dithered: a pixel is cloud or not. Blurred: an opaque core that writes
    // depth, then a second, blended pass for the soft rim alone that writes
    // none, so a half-clear rim never hides the lobes behind it.
    float edgeAlpha = 1.0;
    if (uStipple > 0.5) {
      if (rim <= bayer4()) discard;
    } else if (uRimPass > 0.5) {
      if (rim <= 0.02 || rim >= 0.5) discard;
      edgeAlpha = rim * 2.0;
    } else if (rim < 0.5) {
      discard;
    }

    float t = -b - sqrt(max(h, 0.0));
    vec3 hit = camScene() + d * t;
    vec3 n = normalize(hit - vCentre);
    bool base = false;
    float camH = heightOf(camScene());
    if (heightOf(hit) < uBase) {
      // Under the base: only the flat underside is seen, and only from below.
      if (camH >= uBase || d.y <= 0.0) discard;
      hit = camScene() + d * ((uBase - camH) / d.y);
      if (length(hit - vCentre) > vRadius) discard;
      t = length(hit - camScene());
      n = vec3(0.0, -1.0, 0.0);
      base = true;
    }
    if (handedOver(t)) discard;
    writeDepth(hit);

    // Seams: two puffs meeting have different sphere normals, but share
    // their cloud's. Shading by a blend of both makes the light run on across
    // the seam; the puff keeps some of its own roundness.
    if (!base && uSoft > 0.0) {
      vec3 nc = normalize((hit - vCluster.xyz) * vec3(1.0, 1.5, 1.0));
      n = normalize(mix(n, nc, uSoft));
    }
    float crease = 1.0;
    vec3 hq = hit - uAnchor;
    // Cauliflower: two octaves of bumps, full on top, uLowDetail of it down
    // the sides towards the base. Reads whose weight is zero are skipped.
    float up = mix(uLowDetail, 1.0, smoothstep(-0.2, 0.6, n.y));
    if (!base && uBump > 0.0 && up > 0.0) {
      vec3 q = hq / 220.0;
      vec3 g1 = vec3(n3(q + vec3(3.1, 0.0, 0.0)), n3(q + vec3(0.0, 5.7, 0.0)), n3(q + vec3(0.0, 0.0, 9.3))) - 0.5;
      float nearW = 1.0 - smoothstep(4000.0, 15000.0, t);
      vec3 g2 = vec3(0.0);
      if (nearW > 0.0) {
        vec3 q2 = hq / 70.0;
        g2 = vec3(n3(q2 + vec3(7.1, 0.0, 0.0)), n3(q2 + vec3(0.0, 2.3, 0.0)), n3(q2 + vec3(0.0, 0.0, 4.9))) - 0.5;
      }
      n = normalize(n + (g1 * 1.1 + g2 * 0.6 * nearW) * uBump * up);
      // Creases between lumps stay a little darker.
      crease = mix(1.0, mix(0.86, 1.0, smoothstep(0.3, 0.65, n3(hq / 140.0 + vec3(2.2, 8.8, 1.1)))), up * min(uBump, 1.0));
    }

    float lambert = clamp(dot(n, uSun) * 0.6 + 0.4, 0.0, 1.0);
    // Darker towards the base, so sides run into the flat underside.
    float above = heightOf(hit) - uBase;
    float low = 1.0 - smoothstep(0.0, 700.0, above);
    float under = base ? 1.0 : max(smoothstep(0.1, -0.7, n.y) * 0.6, low * 0.45);
    vec3 lit = uSunColour * 0.8 + skyAmbient() * 0.3;
    vec3 shade = skyAmbient() * 0.72;
    vec3 col = mix(shade, lit, lambert * (1.0 - under)) * crease;
    if (base) {
      col = baseColour(hit);
    } else {
      float toBase = 1.0 - smoothstep(0.0, 450.0, above);
      if (toBase > 0.0) col = mix(col, baseColour(hit), toBase * toBase * (3.0 - 2.0 * toBase));
    }
    // The cloud above dims what faces down; the sides take the sun straight
    // in. Weighted by the whole cloud's facing, not the ball's: per ball it
    // left single dark balls in a lit cloud.
    vec3 cloudN = normalize((hit - vCluster.xyz) * vec3(1.0, 1.5, 1.0));
    // All of it at the base, whatever way the ball faces: the flat underside
    // gets all of it too, and stood out as a dark disc with a hard edge.
    float downward = base ? 1.0 : max(smoothstep(0.25, -0.55, cloudN.y), 1.0 - smoothstep(0.0, 700.0, above));
    col *= mix(1.0, shadeAt(hit), downward);
    cloudColour = vec4(applyHaze(col, hit - camScene(), 0.0), edgeAlpha);
  }
`;

const FLUFF_FRAGMENT = /* glsl */`
  uniform float uFluffDensity;
  uniform float uFluffSharp;
${COMMON_PARS}

  void main() {
    vec3 d = normalize(vQuadWorld - camScene());
    vec3 oc = camScene() - vCentre;
    float b = dot(oc, d);
    float q2 = max(dot(oc, oc) - b * b, 0.0) / (vRadius * vRadius);
    if (q2 >= 1.0 || -b <= 0.0) discard;
    vec3 p = camScene() + d * (-b);
    float soft = (1.0 - q2) * (1.0 - q2);
    float breakup = smoothstep(0.3, 0.75, n3((p - uAnchor) / max(vRadius * 0.7, 40.0) + vec3(6.1, 2.4, 8.8)));
    float alpha = clamp(uFluffDensity * soft * breakup * 1.8, 0.0, 1.0);
    // Sharpness squeezes the soft fade into a hard edge round each wisp.
    float w = mix(0.5, 0.01, uFluffSharp);
    alpha = smoothstep(0.5 - w, 0.5 + w, alpha);
    if (uStipple > 0.5 ? alpha <= bayer4() : alpha <= 0.02) discard;
    float edgeAlpha = uStipple > 0.5 ? 1.0 : alpha;
    if (handedOver(-b)) discard;
    writeDepth(p);
    // Lit as part of its cloud, so a wisp matches the side it floats by.
    vec3 nc = normalize((p - vCluster.xyz) * vec3(1.0, 1.5, 1.0));
    float lambert = clamp(dot(nc, uSun) * 0.6 + 0.4, 0.0, 1.0);
    vec3 col = mix(skyAmbient() * 0.72, uSunColour * 0.8 + skyAmbient() * 0.3, lambert);
    float toBase = 1.0 - smoothstep(0.0, 450.0, heightOf(p) - uBase);
    col = mix(col, baseColour(p), toBase);
    col *= mix(1.0, shadeAt(p), smoothstep(0.25, -0.55, nc.y));
    cloudColour = vec4(applyHaze(col, p - camScene(), 0.0), edgeAlpha);
  }
`;

function material(fragment: string, rimPass = 0): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: VERTEX_PROGRAM,
        fragmentShader: fragment,
        uniforms: { ...OVERCAST_UNIFORMS, ...HAZE_UNIFORMS, ...IMPOSTOR_UNIFORMS, ...COLUMN_UNIFORMS, uRimPass: { value: rimPass } },
        side: THREE.DoubleSide,
    });
}

/** What blurred edges switch: the blended fluff material and the rim-pass meshes. */
const blurFluff: THREE.ShaderMaterial[] = [];
// Materials, not meshes: entities draw clones of the model's meshes, which share them.
const rimMaterials: THREE.ShaderMaterial[] = [];
let blurOn = false;
/** Blurred edges: blended fluff that writes no depth, and the soft-rim pass shown. */
export function setImpostorBlur(on: boolean): void {
    blurOn = on;
    for (const m of blurFluff) {
        if (m.transparent !== on) {
            m.transparent = on;
            m.depthWrite = !on;
            m.needsUpdate = true;
        }
    }
    for (const m of rimMaterials) {
        m.visible = on;
    }
}

/** Geometry shared by reference with every clone of the model, rewritten in place. */
const impostorGeometry = new THREE.BufferGeometry();
const fluffGeometry = new THREE.BufferGeometry();
let layoutShape = '';
let layoutPlace = '';
let pendingLayout: Generator<void, void> | undefined;
/** Time (ms) a frame gives a layout made for having flown on. */
const LAYOUT_BUDGET_MS = 1.5;
let layoutCount = { puffs: 0, fluffs: 0 };

/** Dev aid: how many balls the last layout made. */
export function impostorStats(): { puffs: number; fluffs: number; yMin: number; yMax: number } {
    const pos = impostorGeometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    let yMin = Infinity, yMax = -Infinity;
    for (let i = 0; pos !== undefined && i < pos.count; i += 4) {
        yMin = Math.min(yMin, pos.getY(i));
        yMax = Math.max(yMax, pos.getY(i));
    }
    return { ...layoutCount, yMin, yMax };
}

function rand(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
        s ^= s >>> 13;
        return ((Math.imul(s, 0x297a2d39) ^ (s >>> 16)) >>> 0) / 4294967296;
    };
}

const smooth = (a: number, b: number, v: number) => {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

/**
 * Lays the clouds out round the camera when it has moved far enough in cloud
 * space or a setting that shapes them changed. `withPuffs` is false when only
 * the fluff is drawn (style C).
 */
export function updateImpostorLayout(clouds: CloudSettings, cover: number, withPuffs: boolean): void {
    const u = OVERCAST_UNIFORMS;
    const c = u.uCamPos.value, a = u.uAnchor.value, dr = u.uDrift.value;
    const qx = c.x - a.x + dr.x, qz = c.z - a.z + dr.z;
    const kx = Math.round(qx / RELAYOUT_M), kz = Math.round(qz / RELAYOUT_M);
    const shape = [cover, withPuffs, clouds.weather, clouds.base, clouds.top, clouds.lowDetail,
        clouds.fluffCount, clouds.fluffSize, clouds.fluffDist].join('|');
    const place = `${kx}|${kz}`;
    if (shape !== layoutShape) {
        // Another look: at once, the old clouds are wrong.
        layoutShape = shape;
        layoutPlace = place;
        pendingLayout = undefined;
        for (const _ of scatter(kx * RELAYOUT_M, kz * RELAYOUT_M, clouds, cover, withPuffs)) { /* run through */ }
        return;
    }
    // Flown on: the old layout still reaches far enough, so the new one is
    // worked out a little per frame rather than in one 40 ms stutter.
    if (!pendingLayout && place !== layoutPlace) {
        layoutPlace = place;
        pendingLayout = scatter(kx * RELAYOUT_M, kz * RELAYOUT_M, clouds, cover, withPuffs);
    }
    if (pendingLayout) {
        const until = performance.now() + LAYOUT_BUDGET_MS;
        do {
            if (pendingLayout.next().done) {
                pendingLayout = undefined;
                break;
            }
        } while (performance.now() < until);
    }
}

/** Layer thickness (top - base) the lobe count is tuned for; thicker layers get more lobes. */
const REFERENCE_DEPTH_M = 2500;

const _q = new Float64Array(3);

/** The clouds' heights, averaged over the grid with a weight that falls off smoothly from each cloud. */
class ColumnField {
    private readonly sum = new Float32Array(COLUMN_SIZE * COLUMN_SIZE);
    private readonly weight = new Float32Array(COLUMN_SIZE * COLUMN_SIZE);
    private readonly wx = new Float32Array(2 * COLUMN_REACH + 1);

    /** (cx, cz): the grid's centre, a multiple of its spacing, so a cloud keeps its shade from layout to layout. */
    constructor(private readonly cx: number, private readonly cz: number) { }

    add(x: number, z: number, height: number): void {
        const gx = (x - this.cx) / COLUMN_GRID_M + COLUMN_HALF, gz = (z - this.cz) / COLUMN_GRID_M + COLUMN_HALF;
        const x0 = Math.round(gx) - COLUMN_REACH, z0 = Math.round(gz) - COLUMN_REACH;
        const fall = -0.5 * (COLUMN_GRID_M / COLUMN_BLEND_M) ** 2;
        for (let i = 0; i < this.wx.length; i++) {
            this.wx[i] = Math.exp(fall * (x0 + i - gx) ** 2);
        }
        for (let j = Math.max(0, z0); j <= Math.min(COLUMN_SIZE - 1, z0 + 2 * COLUMN_REACH); j++) {
            const wz = Math.exp(fall * (j - gz) ** 2);
            for (let i = Math.max(0, x0); i <= Math.min(COLUMN_SIZE - 1, x0 + 2 * COLUMN_REACH); i++) {
                const w = wz * this.wx[i - x0], at = j * COLUMN_SIZE + i;
                this.sum[at] += w * height;
                this.weight[at] += w;
            }
        }
    }

    /** Hands the field to the shaders. */
    publish(): void {
        const data = columnTexture.image.data as Uint16Array;
        for (let i = 0; i < data.length; i++) {
            data[i] = this.weight[i] > 0 ? THREE.DataUtils.toHalfFloat(this.sum[i] / this.weight[i]) : 0;
        }
        columnTexture.needsUpdate = true;
        COLUMN_UNIFORMS.uColumnCentre.value.set(this.cx, this.cz);
    }
}

/** Makes the layout, pausing after every row of cells; the geometry changes only at the end. */
function* scatter(cx: number, cz: number, clouds: CloudSettings, cover: number, withPuffs: boolean): Generator<void, void> {
    const anchor = OVERCAST_UNIFORMS.uAnchor.value, originAlt = OVERCAST_UNIFORMS.uOriginAlt.value;
    const base = clouds.base, depth = clouds.top - clouds.base;
    const centres: number[] = [], radii: number[] = [], clusters: number[] = [];
    const fCentres: number[] = [], fRadii: number[] = [], fClusters: number[] = [];
    const cells = Math.ceil(IMPOSTOR_RANGE_M / IMPOSTOR_CELL_M);
    const gx = Math.round(cx / IMPOSTOR_CELL_M), gz = Math.round(cz / IMPOSTOR_CELL_M);
    const columns = new ColumnField(gx * IMPOSTOR_CELL_M, gz * IMPOSTOR_CELL_M);
    for (let j = -cells; j <= cells; j++) {
        yield;
        for (let i = -cells; i <= cells; i++) {
            if (i * i + j * j > cells * cells) {
                continue;
            }
            const ix = gx + i, iz = gz + j;
            const r = rand(Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663));
            const x = (ix + r() - 0.5) * IMPOSTOR_CELL_M, z = (iz + r() - 0.5) * IMPOSTOR_CELL_M;
            // The weather map and shape, read on the planet as the volumetric
            // clouds read them: cloud space (x, z) is the scene point plus the drift.
            const q = ecefOfScene(x + anchor.x, base + 600 - originAlt, z + anchor.z, _q);
            const [cov, wTop] = cloudWeather(q, cover);
            const top = clouds.weather ? 0.5 + 0.5 * (wTop - TYPE_MIN_TOP) / (1 - TYPE_MIN_TOP) : 1;
            const s = cloudShape(q);
            const margin = s - (1 - cov);
            if (margin <= 0) {
                continue;
            }
            const grow = Math.min(1, margin / 0.12);
            const size = (700 + 1100 * grow) * (0.7 + 0.3 * top);
            const height = depth * top * (0.35 + 0.65 * grow);
            columns.add(x, z, height);
            // A thicker layer stacks more lobes up the cloud, so tall clouds
            // stay as dense as at the default 2500 m layer instead of thinning out.
            const lobes = Math.round((6 + Math.floor(grow * 10)) * Math.max(1, depth / REFERENCE_DEPTH_M));
            const clusterOf = [x, base + height * 0.3, z, size];
            // Fluff: loose wisps on an ellipsoid shell round the cloud.
            const dist = Math.hypot(x - cx, z - cz);
            const fluffN = dist > FLUFF_LOD_M ? 0 : Math.round(clouds.fluffCount * (0.5 + 0.5 * grow));
            for (let f = 0; f < fluffN; f++) {
                const an = r() * Math.PI * 2, el = -0.1 + r();
                const hd = Math.sqrt(Math.max(0, 1 - el * el));
                const out = (0.85 + 0.5 * r()) * (1 + clouds.fluffDist);
                const fy = Math.max(base + 60, base + height * 0.45 + el * height * 0.6 * out);
                fCentres.push(x + Math.cos(an) * hd * size * out, fy, z + Math.sin(an) * hd * size * out);
                fRadii.push(size * clouds.fluffSize * (0.5 + 0.5 * r()));
                fClusters.push(...clusterOf);
            }
            if (!withPuffs) {
                continue;
            }
            const lobeLod = dist > LOBE_LOD_M;
            const farLod = dist > FAR_LOBE_LOD_M;
            const lobeCount = lobeLod ? Math.max(3, Math.ceil(lobes / (farLod ? 3 : 2))) : lobes;
            const withSmall = dist <= PUFF_LOD_M;
            for (let k = 0; k < lobeCount; k++) {
                const an = r() * Math.PI * 2, d = Math.sqrt(r());
                const up = r();
                // Lobes higher up sit nearer the middle: a dome on a flat base.
                const spread = size * d * (1 - 0.6 * up);
                const lr = size * (0.35 + 0.25 * r()) * (1 - 0.35 * up) * (farLod ? 1.45 : lobeLod ? 1.25 : withSmall ? 1 : 1.1);
                const lx = x + Math.cos(an) * spread, lz = z + Math.sin(an) * spread;
                // Low lobes sink below the base, which then cuts them flat.
                const ly = base + lr * 0.35 + up * Math.max(0, height - lr * 1.2);
                centres.push(lx, ly, lz);
                radii.push(lr);
                clusters.push(...clusterOf);
                // Small puffs on the lobe's upper half, and with lower detail on its lower half.
                // The random numbers are drawn either way, so a cloud's lobes stay put
                // when it crosses PUFF_LOD_M.
                const puffs = 2 + Math.floor(r() * 3);
                const lowPuffs = Math.round(clouds.lowDetail * 3 * r());
                for (let p = 0; p < puffs + lowPuffs; p++) {
                    const pa = r() * Math.PI * 2, py = p < puffs ? 0.35 + 0.6 * r() : -0.45 + 0.7 * r();
                    const ph = Math.sqrt(1 - py * py);
                    if (!withSmall) {
                        r();
                        continue;
                    }
                    centres.push(lx + Math.cos(pa) * ph * lr * 0.8, ly + py * lr * 0.8, lz + Math.sin(pa) * ph * lr * 0.8);
                    radii.push(lr * (0.3 + 0.2 * r()));
                    clusters.push(...clusterOf);
                }
            }
        }
    }
    yield;
    fillQuads(impostorGeometry, centres, radii, clusters);
    fillQuads(fluffGeometry, fCentres, fRadii, fClusters);
    columns.publish();
    layoutCount = { puffs: radii.length, fluffs: fRadii.length };
}

/** One camera-facing quad per ball: its centre, radius and cloud on all four corners. */
function fillQuads(g: THREE.BufferGeometry, centres: number[], radii: number[], clusters: number[]): void {
    const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const n = radii.length;
    const pos = new Float32Array(n * 12), cor = new Float32Array(n * 8), rad = new Float32Array(n * 4);
    const clu = new Float32Array(n * 16);
    const index = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) {
        for (let k = 0; k < 4; k++) {
            const v = i * 4 + k;
            pos[v * 3] = centres[i * 3];
            pos[v * 3 + 1] = centres[i * 3 + 1];
            pos[v * 3 + 2] = centres[i * 3 + 2];
            cor[v * 2] = quad[k][0];
            cor[v * 2 + 1] = quad[k][1];
            rad[v] = radii[i];
            for (let m = 0; m < 4; m++) clu[v * 4 + m] = clusters[i * 4 + m];
        }
        index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    // New attributes replace the old ones in place: every clone shares this geometry.
    g.dispose();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('corner', new THREE.BufferAttribute(cor, 2));
    g.setAttribute('radius', new THREE.BufferAttribute(rad, 1));
    g.setAttribute('cluster', new THREE.BufferAttribute(clu, 4));
    g.setIndex(new THREE.BufferAttribute(index, 1));
}

export class OvercastImpostorModelLibBuilder implements ModelLibBuilder {

    constructor(public type: string) { }

    build(_materials: unknown): Model {
        const puffMaterial = material(IMPOSTOR_FRAGMENT), fluffMaterial = material(FLUFF_FRAGMENT);
        // The soft rim of blurred edges: blended over the opaque cores, no depth.
        const rimMaterial = material(IMPOSTOR_FRAGMENT, 1);
        rimMaterial.transparent = true;
        rimMaterial.depthWrite = false;
        const rim = new THREE.Mesh(impostorGeometry, rimMaterial);
        rim.name = 'overcastImpostorRims';
        rim.frustumCulled = false;
        rim.renderOrder = 1;
        blurFluff.push(fluffMaterial);
        rimMaterials.push(rimMaterial);
        setImpostorBlur(blurOn);
        const puffs = new THREE.Mesh(impostorGeometry, puffMaterial);
        puffs.name = 'overcastImpostors';
        puffs.frustumCulled = false;
        const fluff = new THREE.Mesh(fluffGeometry, fluffMaterial);
        fluff.name = 'overcastFluff';
        fluff.frustumCulled = false;
        return {
            lod: [{ flats: [], volumes: [puffs, fluff, rim] }],
            animations: [],
            // No LOD: the layout spans the whole view.
            maxSize: 0,
            center: new THREE.Vector3(),
        };
    }
}
