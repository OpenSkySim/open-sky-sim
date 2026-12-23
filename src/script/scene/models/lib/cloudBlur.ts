import * as THREE from 'three';
import { SCENE_DEPTH_PARS_FRAGMENT, SCENE_DEPTH_SKY_CUT, SCENE_DEPTH_UNIFORMS } from '../../materials/shaders/sceneDepth';

/**
 * Softens far clouds seen at a shallow angle, whichever way they were drawn
 * (volumetric, impostors, the globe's layer): there they crowd into rows of
 * hard, dithered edges. A blur of the finished picture, its radius growing
 * with the distance at which the pixel's ray meets the cloud layer: across at
 * half size into a target of its own, then down back onto the frame. Ground,
 * aircraft and near clouds take no part, neither blurred nor smeared in.
 */

/** Distance (m) at which the blur sets in, and at which it is full, growing linearly between, seen from high up. */
const BLUR_FROM_M = 12_000;
const BLUR_FULL_M = 90_000;
/** The same from low down, where the clouds are seen side-on, and the share of the radius used there. */
const BLUR_LOW_FROM_M = 40_000;
const BLUR_LOW_FULL_M = 160_000;
const BLUR_LOW_STRENGTH = 0.6;
/** Camera heights (m) between which low turns into high. */
const BLUR_LOW_M = 10_000;
const BLUR_HIGH_M = 35_000;
/** Sine of the angle between view ray and layer: full blur below the first, none past the second. */
const BLUR_SHALLOW = 0.2;
const BLUR_STEEP = 0.45;
/** Full radius (two sigma), as a share of the view's height. */
const BLUR_RADIUS = 0.0014;
/** Taps to each side. */
const BLUR_TAPS = 5;

/** Strength, 0 to 1; 0 skips it (globalThis.__cloudBlur, a dev aid). */
export const CLOUD_BLUR = { value: 1 };

/** Distance (km) of the cloud in each pixel of the volumetric march, 0 for none; set by the march before each blur, null while it is off. */
export const CLOUD_DISTANCE = { value: null as THREE.Texture | null };

/** Uniforms of the overcast the blur shares. */
type SharedUniforms = Record<'uCamPos' | 'uCamRot' | 'uProjInv' | 'uViewport' | 'uBase' | 'uTop' | 'uOriginAlt' | 'uMode', THREE.IUniform>;

const PARS = (earthRadius: number) => `
  precision highp float;
  uniform vec3 uCamPos;
  uniform mat3 uCamRot;
  uniform mat4 uProjInv;
  uniform vec4 uViewport;
  uniform float uBase;
  uniform float uTop;
  uniform float uOriginAlt;
  uniform float uMode;
  uniform float uBlur;
  uniform highp sampler2D uCloudDistance;
${SCENE_DEPTH_PARS_FRAGMENT}
  const float A = ${earthRadius.toFixed(1)};

  // Where a ray from over (m) above a level meets its sphere, first or last;
  // -1 for never. b: the ray's rise at the camera, times the camera's radius.
  float crossing(float over, float level, float b, bool last) {
    float c = over * (2.0 * (A + level) + over);
    float disc = b * b - c;
    if (disc <= 0.0) return -1.0;
    float sq = sqrt(disc);
    if (last) return b > 0.0 ? -c / (b + sq) : sq - b;
    return b < 0.0 ? c / (sq - b) : -1.0;
  }

  // How much a pixel is blurred, 0 to 1; uv within the view.
  float blurAt(vec2 uv) {
    if (uBlur <= 0.0) return 0.0;
    vec4 nearPoint = uProjInv * vec4(uv * 2.0 - 1.0, -1.0, 1.0);
    vec3 view = normalize(nearPoint.xyz / nearPoint.w);
    vec3 dir = uCamRot * view;
    float sceneW = sceneDistance(uViewport.xy + uv * uViewport.zw);
    float sceneT = sceneW < uSceneFar * float(${SCENE_DEPTH_SKY_CUT}) ? sceneW / max(1e-4, -view.z) : 1e9;
    float y = uCamPos.y + uOriginAlt + dot(uCamPos.xz, uCamPos.xz) * (0.5 / A);
    float b = dot(uCamPos.xz, dir.xz) + (A + uCamPos.y + uOriginAlt) * dir.y;
    // A little sky round the layer too, or its rim stays hard on that side.
    float lo = uBase - 300.0;
    float hi = uTop + 1000.0;
    // Where the ray enters the layer and leaves it again.
    float enter = y < lo ? crossing(y - lo, lo, b, true) : y > hi ? crossing(y - hi, hi, b, false) : 0.0;
    // Nothing of the layer in this pixel, or something stands in front of it.
    if (enter < 0.0 || sceneT < enter) return 0.0;
    float down = y < lo ? -1.0 : crossing(y - lo, lo, b, false);
    float leave = down > 0.0 ? down : crossing(y - hi, hi, b, true);
    // The cloud's own distance where it is known, else the way out of the layer.
    // Not the way in: just over the layer that is right ahead on every ray,
    // however far the clouds are.
    float t = min(sceneT, leave);
    if (uMode > 1.5 && uMode < 2.5) {
      // The march notes its clouds' distances (km, 0 for none). The nearest of
      // the four round the pixel, so a near cloud's rim stays sharp with it.
      ivec2 size = textureSize(uCloudDistance, 0);
      ivec2 corner = ivec2(floor(uv * vec2(size) - 0.5));
      vec4 km = vec4(
        texelFetch(uCloudDistance, clamp(corner, ivec2(0), size - 1), 0).r,
        texelFetch(uCloudDistance, clamp(corner + ivec2(1, 0), ivec2(0), size - 1), 0).r,
        texelFetch(uCloudDistance, clamp(corner + ivec2(0, 1), ivec2(0), size - 1), 0).r,
        texelFetch(uCloudDistance, clamp(corner + ivec2(1, 1), ivec2(0), size - 1), 0).r);
      km = mix(km, vec4(1e6), lessThanEqual(km, vec4(0.0)));
      t = min(t, min(min(km.x, km.y), min(km.z, km.w)) * 1000.0);
    } else if (uMode > 0.5 && uMode < 1.5 && y < uBase) {
      // The stratus sheet, from below: it lies at the base.
      t = min(t, crossing(y - uBase, uBase, b, true));
    }
    if (t <= 0.0) return 0.0;
    float slope = abs(b + t) / A;
    float high = smoothstep(${BLUR_LOW_M.toFixed(1)}, ${BLUR_HIGH_M.toFixed(1)}, y);
    float from = mix(${BLUR_LOW_FROM_M.toFixed(1)}, ${BLUR_FROM_M.toFixed(1)}, high);
    float full = mix(${BLUR_LOW_FULL_M.toFixed(1)}, ${BLUR_FULL_M.toFixed(1)}, high);
    return uBlur * mix(${BLUR_LOW_STRENGTH.toFixed(2)}, 1.0, high)
      * clamp((t - from) / (full - from), 0.0, 1.0)
      * (1.0 - smoothstep(${BLUR_SHALLOW.toFixed(2)}, ${BLUR_STEEP.toFixed(2)}, slope));
  }

  float tapWeight(int i) {
    float x = float(i) / ${BLUR_TAPS.toFixed(1)};
    return exp(-2.0 * x * x);
  }
`;

const ACROSS = (earthRadius: number) => `
${PARS(earthRadius)}
  uniform sampler2D uScene;
  uniform vec2 uSceneSize;
  uniform vec2 uHalfSize;

  void main() {
    vec2 uv = gl_FragCoord.xy / uHalfSize;
    float blur = blurAt(uv);
    if (blur <= 0.0) {
      gl_FragColor = vec4(0.0);
      return;
    }
    float stepUv = blur * ${(BLUR_RADIUS / BLUR_TAPS).toExponential(6)} * uViewport.w / uViewport.z;
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = -${BLUR_TAPS}; i <= ${BLUR_TAPS}; i++) {
      vec2 at = vec2(clamp(uv.x + float(i) * stepUv, 0.0, 1.0), uv.y);
      if (i != 0 && blurAt(at) <= 0.0) continue;
      float w = tapWeight(i);
      // The level just over 0 picks the filter that averages the 2x2 block.
      sum += textureLod(uScene, (uViewport.xy + at * uViewport.zw) / uSceneSize, 0.01).rgb * w;
      total += w;
    }
    gl_FragColor = vec4(sum / total, blur);
  }
`;

const DOWN = (earthRadius: number) => `
${PARS(earthRadius)}
  uniform sampler2D uAcross;

  void main() {
    vec2 uv = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw;
    float blur = blurAt(uv);
    float radiusPx = blur * ${BLUR_RADIUS.toFixed(4)} * uViewport.w;
    // Under a pixel the half-size picture is the coarser one: fade it in.
    float alpha = smoothstep(0.2, 1.5, radiusPx);
    if (alpha <= 0.0) discard;
    float stepUv = blur * ${(BLUR_RADIUS / BLUR_TAPS).toExponential(6)};
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = -${BLUR_TAPS}; i <= ${BLUR_TAPS}; i++) {
      vec4 c = texture2D(uAcross, vec2(uv.x, clamp(uv.y + float(i) * stepUv, 0.0, 1.0)));
      // Alpha 0 is what took no part: ground, aircraft, near clouds.
      float w = c.a > 0.0 ? tapWeight(i) : 0.0;
      sum += c.rgb * w;
      total += w;
    }
    if (total <= 0.0) discard;
    gl_FragColor = vec4(sum / total, alpha);
  }
`;

/** One half-size target per view size: the main view, its fovea and the MFD differ. */
const targets = new Map<string, THREE.WebGLRenderTarget>();
const MAX_TARGETS = 6;

function targetFor(width: number, height: number): THREE.WebGLRenderTarget {
    const key = `${width}x${height}`;
    let target = targets.get(key);
    if (!target) {
        // A resize leaves the old sizes behind, so start over.
        if (targets.size >= MAX_TARGETS) {
            targets.forEach(t => t.dispose());
            targets.clear();
        }
        target = new THREE.WebGLRenderTarget(width, height, {
            type: THREE.HalfFloatType, format: THREE.RGBAFormat,
            // Nearest: a filtered read would mix in the black of what took no part.
            minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
            depthBuffer: false, generateMipmaps: false,
        });
        targets.set(key, target);
    }
    return target;
}

/**
 * The mesh that blurs the frame's far clouds, drawn after everything that
 * draws clouds. Apart from the overcast, which is off high up, where only the
 * globe's layer is left to blur.
 */
export function makeCloudBlur(geometry: THREE.BufferGeometry, vertexShader: string, shared: SharedUniforms, earthRadius: number): THREE.Mesh {
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const scene = { value: null as THREE.Texture | null };
    const sceneSize = { value: new THREE.Vector2(1, 1) };
    const halfSize = { value: new THREE.Vector2(1, 1) };
    const common = {
        ...SCENE_DEPTH_UNIFORMS,
        uBlur: CLOUD_BLUR,
        uCloudDistance: CLOUD_DISTANCE,
        uCamPos: shared.uCamPos, uCamRot: shared.uCamRot, uProjInv: shared.uProjInv, uViewport: shared.uViewport,
        uBase: shared.uBase, uTop: shared.uTop, uOriginAlt: shared.uOriginAlt, uMode: shared.uMode,
    };
    const across = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader, fragmentShader: ACROSS(earthRadius),
        uniforms: { ...common, uScene: scene, uSceneSize: sceneSize, uHalfSize: halfSize },
        depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide,
    }));
    across.frustumCulled = false;

    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
        vertexShader, fragmentShader: DOWN(earthRadius),
        uniforms: { ...common, uAcross: { value: null as THREE.Texture | null } },
        depthTest: false, depthWrite: false, transparent: true, blending: THREE.NormalBlending, side: THREE.DoubleSide,
    }));
    mesh.name = 'cloudBlur';
    mesh.frustumCulled = false;
    const clear = new THREE.Color();
    const rotation = new THREE.Matrix4();
    const blurAcross = function (this: THREE.Object3D, renderer: THREE.WebGLRenderer, _scene: THREE.Scene, view: THREE.Camera,
        _geometry: THREE.BufferGeometry, material: THREE.Material): void {
        const previous = renderer.getRenderTarget();
        const down = material as THREE.ShaderMaterial;
        if (!previous || CLOUD_BLUR.value <= 0) {
            return;
        }
        const viewport = renderer.getCurrentViewport(shared.uViewport.value as THREE.Vector4);
        (shared.uCamRot.value as THREE.Matrix3).setFromMatrix4(rotation.extractRotation(view.matrixWorld));
        (shared.uProjInv.value as THREE.Matrix4).copy(view.projectionMatrixInverse);
        const width = Math.max(1, Math.round(viewport.z / 2)), height = Math.max(1, Math.round(viewport.w / 2));
        const target = targetFor(width, height);
        scene.value = previous.texture;
        sceneSize.value.set(previous.width, previous.height);
        halfSize.value.set(width, height);
        const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
        const autoClear = renderer.autoClear, clearAlpha = renderer.getClearAlpha();
        renderer.getClearColor(clear);
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(across, camera);
        renderer.setRenderTarget(previous, face, mip);
        renderer.autoClear = autoClear;
        renderer.setClearColor(clear, clearAlpha);
        down.uniforms.uAcross.value = target.texture;
        down.uniformsNeedUpdate = true;
    };
    // Survives ModelManager's per-entity clone (see cloneObj).
    mesh.onBeforeRender = Object.assign(blurAcross, { keepOnClone: true });
    // Over the overcast (10), the last thing to draw clouds.
    mesh.renderOrder = 11;
    return mesh;
}
