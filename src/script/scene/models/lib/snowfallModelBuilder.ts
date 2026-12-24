import * as THREE from 'three';
import { WGS84_A } from '../../../terrain/geodesy';
import { HAZE_PARS_FRAGMENT, HAZE_UNIFORMS } from '../../materials/shaders/haze';
import { SCENE_DEPTH_PARS_FRAGMENT, SCENE_DEPTH_SKY_CUT, SCENE_DEPTH_UNIFORMS } from '../../materials/shaders/sceneDepth';
import { SNOW_UNIFORMS } from '../../materials/shaders/snow';
import { OVERCAST_UNIFORMS, OvercastCompany } from './overcastModelBuilder';

/**
 * Falling snow, in two parts. The curtains: the air under a snowing cloud,
 * marched through the snowfall map (snow/snowfall.ts), which hides what is
 * far off when in it and shows as a veil under the cloud from outside. And
 * the flakes round the camera, streaking past in flight.
 */

/** Light lost per metre in the hardest snow: about 9 km of sight. */
const EXTINCTION = 3.3e-4;
const CURTAIN_STEPS = 16;
/** The curtains are looked for this far out, metres. */
const CURTAIN_FAR_M = 60_000;
/** Snow is seen from this far into the cloud layer down, as a share of the layer. */
const CLOUD_SHARE = 0.3;

/** The flakes: cubes of them about the camera that wrap round, a side in metres, each flake's size and how many. */
const SHELLS = [
    { side: 26, size: 0.022, count: 4000 },
    { side: 80, size: 0.05, count: 6000 },
    { side: 240, size: 0.14, count: 7000 },
] as const;
/** A flake is drawn as long as it moves in this time, seconds, and no longer than this share of its cube. */
const STREAK_S = 0.018;
const STREAK_MOST = 0.12;
/** None nearer than this, metres: the cockpit is there. */
const NEAR_M = 2.5;
/** Nor nearer than this many times its size: a big flake close by streaks past as a fat wedge. */
const NEAR_SIZES = 80;

/**
 * Snow in the air is white to light grey, brighter than the haze and with none
 * of its hue, in the light the clouds and the ground stand in: a violet evening
 * makes plain grey look olive. Never yellow, though, whatever the sun does.
 */
const SNOW_GREY = `
  uniform vec3 uHazeColour;
  uniform vec3 uSnowHue;
  vec3 noYellow(vec3 c) {
    float most = max(c.r, c.g);
    return vec3(c.rg, max(c.b, most * 1.02));
  }
  vec3 snowGrey() {
    float grey = dot(uHazeColour, vec3(0.2126, 0.7152, 0.0722)) * 1.22;
    return min(noYellow(grey * vec3(1.0, 0.995, 1.04) * uSnowHue), vec3(1.0));
  }
`;

/** From where the curtains are seen: not at all, from over the clouds or from under them. */
export enum SnowSide { NONE, ABOVE, BELOW }

export const SNOWFALL_UNIFORMS = {
    uSnowSide: { value: SnowSide.NONE },
    /** How much of the flakes is out, 0..1: how hard it snows at the camera. */
    uFlakes: { value: 0 },
    /** Where each cube stands in its wrap, in cubes. */
    uFlakeAt: { value: SHELLS.map(() => new THREE.Vector3()) },
    /** The flakes' velocity past the camera, m/s, scene axes. */
    uFlakeV: { value: new THREE.Vector3() },
    /** The hue of the light on the scene, white in full day. */
    uSnowHue: { value: new THREE.Vector3(1, 1, 1) },
    /** Altitude (m) where snow turns to rain: half and half there. */
    uSnowLine: { value: 0 },
    /** Radians a pixel. */
    uPixel: { value: 0.001 },
};

/** Moves the flakes: `flake` is how far the air has carried them, both in scene metres. */
export function placeFlakes(camera: THREE.Vector3, flake: THREE.Vector3): void {
    SHELLS.forEach(({ side }, k) => {
        const wrap = (v: number) => v / side - Math.floor(v / side);
        SNOWFALL_UNIFORMS.uFlakeAt.value[k].set(wrap(flake.x - camera.x), wrap(flake.y - camera.y), wrap(flake.z - camera.z));
    });
}

const CURTAIN_FRAGMENT = `
  precision highp float;
  const float EXTINCTION = ${EXTINCTION.toExponential(3)};
  uniform mat3 uCamRot;
  uniform mat4 uProjInv;
  uniform vec4 uViewport;
  uniform vec3 uCamPos;
  uniform float uOriginAlt;
  uniform float uBase;
  uniform float uTop;
${SNOW_GREY}
  uniform highp sampler2D uFallMap;
  uniform vec4 uFallAt;
  uniform float uSnowLine;
${SCENE_DEPTH_PARS_FRAGMENT}
${HAZE_PARS_FRAGMENT}
  void main() {
    vec2 uv = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw;
    vec4 nearPoint = uProjInv * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec3 view = normalize(nearPoint.xyz / nearPoint.w);
    vec3 dir = uCamRot * view;
    float sceneW = sceneDistance(gl_FragCoord.xy);
    float t1 = sceneW < uSceneFar * float(${SCENE_DEPTH_SKY_CUT}) ? sceneW / max(1e-4, -view.z) : ${CURTAIN_FAR_M.toFixed(1)};
    t1 = min(t1, ${CURTAIN_FAR_M.toFixed(1)});
    float from = mix(uBase, uTop, ${CLOUD_SHARE.toFixed(2)});
    float y = uCamPos.y + uOriginAlt + dot(uCamPos.xz, uCamPos.xz) * ${(0.5 / WGS84_A).toExponential(6)};
    float t0 = 0.0;
    // Into the snow from above the clouds, out of it from below.
    if (y > from) {
      if (dir.y >= 0.0) discard;
      t0 = (y - from) / -dir.y;
    } else if (dir.y > 1e-4) {
      t1 = min(t1, (from - y) / dir.y);
    }
    if (t1 <= t0) discard;
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float sum = 0.0;
    float far = 0.0;
    float seen = 1e-4;
    float before = 0.0;
    for (int i = 0; i < ${CURTAIN_STEPS}; i++) {
      // Longer steps further out.
      float s = float(i + 1) / ${CURTAIN_STEPS.toFixed(1)};
      float after = s * s;
      float t = t0 + (t1 - t0) * mix(before, after, jitter);
      vec3 p = uCamPos + dir * t;
      float h = p.y + uOriginAlt + dot(p.xz, p.xz) * ${(0.5 / WGS84_A).toExponential(6)};
      float rate = textureLod(uFallMap, (p.xz - uFallAt.xy) / uFallAt.z + 0.5, 0.0).g;
      float snow = rate * smoothstep(uSnowLine - 200.0, uSnowLine + 200.0, h) * (after - before) * (t1 - t0);
      // Where the snow that is seen hangs: the near of it hides the rest.
      far += t * snow * exp(-EXTINCTION * sum);
      seen += snow * exp(-EXTINCTION * sum);
      sum += snow;
      before = after;
    }
    float veil = 1.0 - exp(-EXTINCTION * sum);
    // Seen through the same air as the clouds and the ground, or it stands
    // out of a blue evening as a drab wall; but never yellow.
    vec3 colour = noYellow(applyHaze(snowGrey(), dir * (far / seen), 0.0));
    gl_FragColor = vec4(colour * veil, veil);
  }
`;

const FLAKE_VERTEX = `
  precision highp float;
  attribute vec4 seed;
  attribute vec3 corner;
  uniform float uFlakes;
  uniform vec3 uFlakeAt[${SHELLS.length}];
  uniform vec3 uFlakeV;
  uniform float uPixel;
  varying float vAlpha;
  varying float vDistance;
  /** Across and along the flake, in half widths, and how far its middle part reaches along. */
  varying vec3 vShape;
  const vec2 SHELL[${SHELLS.length}] = vec2[${SHELLS.length}](${SHELLS.map(s => `vec2(${s.side.toFixed(1)}, ${s.size.toFixed(3)})`).join(', ')});

  void main() {
    int k = int(corner.z + 0.5);
    float side = SHELL[k].x;
    vec3 p = (fract(seed.xyz + uFlakeAt[k]) - 0.5) * side;
    float d = length(p);
    // Gone before the cube's side, where it would jump across.
    float near = max(${NEAR_M.toFixed(1)}, SHELL[k].y * ${NEAR_SIZES.toFixed(1)});
    vAlpha = smoothstep(near, near * 1.6, d) * (1.0 - smoothstep(side * 0.35, side * 0.5, d));
    if (seed.w >= uFlakes || vAlpha <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    // Never thinner than a pixel, but fainter.
    float size = SHELL[k].y * (0.6 + 0.8 * fract(seed.w * 91.7));
    float drawn = max(size, d * uPixel * 1.2);
    vAlpha *= clamp(size / drawn, 0.4, 1.0);
    // Hardly any when it only drifts: the eye follows a slow flake.
    vec3 streak = uFlakeV * ${STREAK_S} * smoothstep(5.0, 40.0, length(uFlakeV));
    float stretch = length(streak);
    streak *= min(1.0, side * ${STREAK_MOST} / max(stretch, 1e-4));
    vec3 a = mat3(viewMatrix) * p;
    vec3 b = mat3(viewMatrix) * (p - streak);
    vec3 along = a - b;
    // Seen end on or slow it is a dot.
    vec2 across = length(along.xy) > drawn * 0.1 ? normalize(vec2(-along.y, along.x)) : vec2(1.0, 0.0);
    float reach = length(along.xy) / drawn;
    vShape = vec3(corner.x * 2.0, (corner.y * 2.0 - 1.0) * (reach + 1.0), reach);
    vec2 forward = vec2(across.y, -across.x);
    vec3 q = mix(b, a, corner.y);
    q.xy += (across * corner.x + forward * (corner.y - 0.5)) * drawn;
    // A long streak spreads the same flake thinner.
    vAlpha *= mix(1.0, 0.55, smoothstep(0.0, side * ${STREAK_MOST}, stretch));
    vDistance = -q.z;
    gl_Position = projectionMatrix * vec4(q, 1.0);
    gl_Position.z = 0.0;
  }
`;

const FLAKE_FRAGMENT = `
  precision highp float;
${SNOW_GREY}
  varying float vAlpha;
  varying float vDistance;
  /** Across and along the flake, in half widths, and how far its middle part reaches along. */
  varying vec3 vShape;
${SCENE_DEPTH_PARS_FRAGMENT}
  void main() {
    if (length(vec2(vShape.x, max(abs(vShape.y) - vShape.z, 0.0))) > 1.0) discard;
    if (sceneDistance(gl_FragCoord.xy) < vDistance) discard;
    gl_FragColor = vec4(min(snowGrey() * 1.25, vec3(1.0)) * vAlpha, vAlpha);
  }
`;

const BLEND = {
    depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
} as const;

const rotation = new THREE.Matrix4();

/** Before a curtain is drawn: this draw's camera. */
const aimCurtain = Object.assign(function (this: THREE.Object3D, renderer: THREE.WebGLRenderer, _scene: THREE.Scene,
    camera: THREE.Camera, _geometry: THREE.BufferGeometry, material: THREE.Material): void {
    const u = OVERCAST_UNIFORMS;
    u.uCamRot.value.setFromMatrix4(rotation.extractRotation(camera.matrixWorld));
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    renderer.getCurrentViewport(u.uViewport.value);
    (material as THREE.ShaderMaterial).uniformsNeedUpdate = true;
}, { keepOnClone: true });

const aimFlakes = Object.assign(function (this: THREE.Object3D, renderer: THREE.WebGLRenderer, _scene: THREE.Scene,
    camera: THREE.Camera, _geometry: THREE.BufferGeometry, material: THREE.Material): void {
    renderer.getCurrentViewport(viewport);
    SNOWFALL_UNIFORMS.uPixel.value = 2 / (camera.projectionMatrix.elements[5] * viewport.w);
    (material as THREE.ShaderMaterial).uniformsNeedUpdate = true;
}, { keepOnClone: true });
const viewport = new THREE.Vector4();

function curtain(name: string, side: SnowSide): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader: `
          uniform int uSnowSide;
          void main() { gl_Position = vec4(uSnowSide == ${side} ? position.xy : vec2(2.0), 0.0, 1.0); }`,
        fragmentShader: CURTAIN_FRAGMENT,
        uniforms: {
            ...SCENE_DEPTH_UNIFORMS, ...HAZE_UNIFORMS, ...SNOWFALL_UNIFORMS,
            uFallMap: SNOW_UNIFORMS.uFallMap, uFallAt: SNOW_UNIFORMS.uFallAt,
            uCamRot: OVERCAST_UNIFORMS.uCamRot, uProjInv: OVERCAST_UNIFORMS.uProjInv, uViewport: OVERCAST_UNIFORMS.uViewport,
            uCamPos: OVERCAST_UNIFORMS.uCamPos, uOriginAlt: OVERCAST_UNIFORMS.uOriginAlt,
            uBase: OVERCAST_UNIFORMS.uBase, uTop: OVERCAST_UNIFORMS.uTop, uHazeColour: OVERCAST_UNIFORMS.uHazeColour,
        },
        ...BLEND,
    }));
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.onBeforeRender = aimCurtain;
    return mesh;
}

function flakes(): THREE.Mesh {
    const total = SHELLS.reduce((n, s) => n + s.count, 0);
    const seed = new Float32Array(total * 16), corner = new Float32Array(total * 12), index: number[] = [];
    // The same flakes each time.
    let state = 12345;
    const random = () => (state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
    let n = 0;
    SHELLS.forEach((shell, k) => {
        for (let i = 0; i < shell.count; i++, n++) {
            const s = [random(), random(), random(), random()];
            for (let v = 0; v < 4; v++) {
                seed.set(s, (n * 4 + v) * 4);
                corner.set([v === 0 || v === 3 ? -0.5 : 0.5, v < 2 ? 0 : 1, k], (n * 4 + v) * 3);
            }
            index.push(n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3);
        }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(total * 12), 3));
    geometry.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
    geometry.setAttribute('corner', new THREE.BufferAttribute(corner, 3));
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader: FLAKE_VERTEX, fragmentShader: FLAKE_FRAGMENT,
        uniforms: { ...SCENE_DEPTH_UNIFORMS, ...SNOWFALL_UNIFORMS, uHazeColour: OVERCAST_UNIFORMS.uHazeColour },
        ...BLEND,
    }));
    mesh.name = 'snowflakes';
    mesh.frustumCulled = false;
    mesh.onBeforeRender = aimFlakes;
    return mesh;
}

/**
 * The falling snow's meshes, to be drawn with the clouds: a pass draws in the
 * order its models came up, so only within one model is the order sure.
 */
export const SNOWFALL_MESHES: OvercastCompany = {
    // From over the clouds, the snow is behind them.
    behind: () => [curtain('snowfallAbove', SnowSide.ABOVE)],
    front: () => [curtain('snowfallBelow', SnowSide.BELOW), flakes()],
};

/** Altitude up to which snow is in the air, metres. */
export function snowTopM(base: number, top: number): number {
    return base + (top - base) * CLOUD_SHARE;
}
