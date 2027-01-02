/**
 * The title screen's view, drawn live by the game's own engine: its sky dome,
 * sun and glare, its aerial perspective and impostor clouds at sunset, over a
 * sea on the round earth, with jets flying (titleSky.ts). It needs no terrain
 * or other data, so it is up while the game still loads.
 *
 * Sky, sea and clouds barely move: they are drawn into a picture a few times a
 * second, and each display frame draws that and the jets, hidden by its depth.
 */

import * as THREE from 'three';
import { CloudSettings, DEFAULT_CLOUD_SETTINGS } from '../config/cloudSettings';
import { daytimePalette } from '../config/palettes/daytimePalette';
import { HDMidnightPalette } from '../config/palettes/hd-midnight';
import { HDNoonPalette } from '../config/palettes/hd-noon';
import { PaletteCategory, PaletteColor } from '../config/palettes/palette';
import { HAZE_HORIZON_SAMPLES, HAZE_PARS_FRAGMENT, HAZE_UNIFORMS, setScatterSun } from '../scene/materials/shaders/haze';
import { SCENE_DEPTH_UNIFORMS } from '../scene/materials/shaders/sceneDepth';
import { SUN_DIRECTION, SUN_STATE, setSunTime } from '../scene/materials/shaders/sun';
import { SceneMaterialManager } from '../scene/materials/materials';
import { OvercastImpostorModelLibBuilder, setImpostorBlur, updateImpostorLayout } from '../scene/models/lib/overcastImpostorModelBuilder';
import { OVERCAST_UNIFORMS, overcastNoiseData, setOvercastFrame } from '../scene/models/lib/overcastModelBuilder';
import { SkyPainter, createSkyMaterial, fitToGamut, makeSkyPainter, paintDirections } from '../scene/models/lib/skyDomeModelBuilder';
import { SUN_DISTANCE, SunModelLibBuilder, paintSunBloom, placeSun } from '../scene/models/lib/sunModelBuilder';
import { WGS84_A, makeEnuBasis } from '../terrain/geodesy';
import { TITLE_CAMERA_M, TITLE_DIP, TITLE_EARTH_DIP, TITLE_PLANET_R, viewSlopes } from './titleCamera';
import { JET_COLOUR, TitleSkyGeometry, TitleSkySim, jetTriangles, trailStrip } from './titleSky';

/** What is in view, and from where. */
export const TITLE_VIEW = {
    /** Local solar time: the sun just over the horizon. */
    hours: 17.85,
    /** How far left of the middle the sun stands, degrees. */
    sunLeftDeg: 25,
    /** The clouds' flat base and highest tops, m: well below the camera, so the horizon's curve stays in sight. */
    baseM: 1200,
    topM: 4500,
    coverage: 0.25,
    /** Distance at which the haze has taken two thirds of a thing's own colour, m; the horizon is 66 km off. */
    hazeM: 48_000,
    /** Which stretch of the endless cloud field to look at, m east and south. */
    place: [155_000, 35_000] as readonly [number, number],
};

/**
 * The light on the clouds, before the camera: x right, y up, z ahead. Further round to the
 * left and higher than the sun in view, or they would all show only their dark side.
 */
const CLOUD_SUN = new THREE.Vector3(-0.8, 0.3, 0.42).normalize();
const CLOUD_SUN_COLOUR = [1.6, 0.66, 0.2] as const;
const CLOUD_SKY_COLOUR = [0.085, 0.11, 0.24] as const;

/** Wind across the view, m/s: brisk, as the jets are. */
const WIND = 45;
const NEAR_M = 2000;
const FAR_M = 700_000;
/** Where the sky's far things stand, m: behind everything else. */
const SKY_M = 600_000;
/** Time between redraws of sky, sea and clouds, s. */
const BACKDROP_EVERY_S = 0.1;
/** Most px the backdrop is drawn at. */
const BACKDROP_MAX_PX = 1920 * 1080;
const STEP_S = 1 / 60;
/** A frame gap longer than this is not made up. */
const MAX_FRAME_S = 0.1;

/** The way out of the game's applyHaze (haze.ts) when its air is switched off. */
const NO_HAZE = 'if (uHazeStrength <= 0.0) {\n      return colour;';

/**
 * A shader with the title's air in place of none: things fade with distance into
 * the sky right behind them. The game's air is made for the earth's distances and
 * heights; thick enough for this small planet, its sunset turns green.
 */
export function titleAir(shader: string, hazeM: number): string {
    if (!shader.includes(NO_HAZE)) {
        throw new Error('Title scene: applyHaze has changed');
    }
    return shader.replace(NO_HAZE, `if (uHazeStrength <= 0.0) {
      float airBearing = scatterBearing(ray);
      int airAt = int(min(floor(airBearing), ${(HAZE_HORIZON_SAMPLES - 2).toFixed(1)}));
      vec3 air = mix(uHazeHorizon[airAt], uHazeHorizon[airAt + 1], airBearing - float(airAt));
      return mix(colour, air, 1.0 - exp(-pow(length(ray) / ${hazeM.toFixed(1)}, 1.5)));`);
}

/** The sea on the round earth, found per pixel along its ray, mirroring the sky and the low sun. */
const SEA_FRAGMENT = /* glsl */`
  precision highp float;
  precision highp sampler3D;
  uniform mat4 projectionMatrix;
  uniform sampler3D uNoise;
  uniform vec3 uWater;
  uniform vec3 uSunGlint;
  uniform float uCamHeight;
  uniform vec3 uSunSeen;
  varying vec3 vRay;
${HAZE_PARS_FRAGMENT}
  void main() {
    vec3 d = normalize(vRay);
    const float R = ${TITLE_PLANET_R.toFixed(1)};
    float b = (R + uCamHeight) * d.y;
    float h = b * b - uCamHeight * (2.0 * R + uCamHeight);
    if (b >= 0.0 || h < 0.0) discard;
    float t = uCamHeight * (2.0 * R + uCamHeight) / (sqrt(h) - b);
    vec3 ray = d * t;
    vec3 up = normalize(ray + vec3(0.0, R + uCamHeight, 0.0));

    // Swell, seen only near; far off it is averaged into the glint's width.
    vec2 q = ray.xz / 900.0;
    vec2 swell = vec2(texture(uNoise, vec3(q * 0.0625, 0.21)).r, texture(uNoise, vec3(q.yx * 0.0625, 0.63)).r)
        + 0.5 * vec2(texture(uNoise, vec3(q * 0.21, 0.37)).r, texture(uNoise, vec3(q.yx * 0.21, 0.83)).r) - 0.75;
    vec3 n = normalize(up + vec3(swell.x, 0.0, swell.y) * 0.05);

    float facing = max(-dot(d, n), 0.02);
    float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
    // Waves turn up to the viewer: even at the horizon the sea is no full mirror.
    fresnel = min(fresnel, 0.6);
    float bearing = scatterBearing(d);
    int i = int(min(floor(bearing), ${(HAZE_HORIZON_SAMPLES - 2).toFixed(1)}));
    vec3 sky = mix(uHazeHorizon[i], uHazeHorizon[i + 1], bearing - float(i));
    vec3 colour = mix(uWater, sky, fresnel);

    // The sun's glitter: as many facets as lean the right way, by wave slope.
    vec3 m = normalize(uSunSeen - d);
    float c = max(dot(m, n), 0.01);
    float slope2 = (1.0 - c * c) / (c * c);
    colour += uSunGlint * exp(-slope2 / 0.012) * (0.25 + fresnel);

    gl_FragColor = vec4(applyHaze(colour, ray, 0.0), 1.0);
    vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + ray, 1.0);
    gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
  }
`;

const SCREEN_VERTEX = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/**
 * The game's sky as this view wants it: deep blue overhead as from high up, gold
 * low down round the sun. The haze and the sea's mirroring follow it.
 */
function sunsetPainter(paint: SkyPainter, sun: THREE.Vector3): SkyPainter {
    const sample: [number, number, number] = [0, 0, 0];
    return (x, y, z, out) => {
        // Averaged over a few bearings: the game's table of them is coarse enough to show as creases here.
        out[0] = out[1] = out[2] = 0;
        for (let i = -3; i <= 3; i++) {
            const a = i * 5 * THREE.MathUtils.DEG2RAD;
            paint(x * Math.cos(a) + z * Math.sin(a), y, z * Math.cos(a) - x * Math.sin(a), sample);
            for (let c = 0; c < 3; c++) {
                out[c] += sample[c] / 7;
            }
        }
        const high = THREE.MathUtils.smoothstep(y, -0.06, 0.26);
        const flat = Math.hypot(x, z) * Math.hypot(sun.x, sun.z);
        const towards = flat > 0 ? (x * sun.x + z * sun.z) / flat : 0;
        const gold = THREE.MathUtils.smoothstep(towards, 0.68, 1) * (1 - THREE.MathUtils.smoothstep(y, 0, 0.2));
        const rim = 1 - THREE.MathUtils.smoothstep(y, -0.05, 0.1);
        const light = (out[0] + out[1] + out[2]) / 3;
        const low = [0.3, 0.42, 0.72], deep = [0.005, 0.03, 0.12], warm = [1.25, 0.62, 0.2];
        for (let c = 0; c < 3; c++) {
            // A bright rim of air along the horizon sets the sea's curve off.
            const blue = light * (low[c] * (1 + 0.9 * rim) + (deep[c] / 0.3 - low[c]) * high);
            out[c] = THREE.MathUtils.lerp(blue, light * 1.5 * warm[c], gold);
        }
    };
}

/** A direction turned up by `angle`, no further than straight up or down. */
function raised(dir: THREE.Vector3, angle: number, out = new THREE.Vector3()): THREE.Vector3 {
    const bearing = Math.atan2(dir.x, dir.z);
    const up = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)) + angle, -Math.PI / 2, Math.PI / 2);
    return out.set(Math.cos(up) * Math.sin(bearing), Math.sin(up), Math.cos(up) * Math.cos(bearing));
}

/** What the game's cloud shaders drop a point by for the earth's curve, per metre squared. */
const EARTH_CURVE = (0.5 / WGS84_A).toExponential(8);

/** A cloud shader bent round the title's planet in place of the earth. */
export function onTitlePlanet(shader: string): string {
    if (!shader.includes(EARTH_CURVE)) {
        throw new Error('Title clouds: the curvature in the cloud shaders has changed');
    }
    return shader.replaceAll(EARTH_CURVE, (0.5 / TITLE_PLANET_R).toExponential(8));
}

/** The game's sky dome, finer: its rings show in a view that is still and mostly sky. */
function buildSky(paint: SkyPainter): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(1, 64, 128);
    const directions = new Float32Array(geometry.getAttribute('position').array);
    geometry.setAttribute('skyColor', new THREE.BufferAttribute(new Float32Array(directions.length), 3));
    geometry.setAttribute('skyFalloff', new THREE.BufferAttribute(new Float32Array(directions.length / 3).fill(1), 1));
    const mesh = new THREE.Mesh(geometry, createSkyMaterial(1, THREE.BackSide));
    paintDirections(mesh, directions, paint);
    mesh.scale.setScalar(SKY_M);
    mesh.renderOrder = -2;
    return mesh;
}

/** The title scene's sea: a screen's worth of rays from the camera. */
function buildSea(camera: THREE.PerspectiveCamera, glint: THREE.Vector3, sun: THREE.Vector3, heightM: number, water: string, hazeM: number): THREE.Mesh {
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
        vertexShader: /* glsl */`
          uniform mat4 uUnproject;
          uniform mat4 uTurn;
          varying vec3 vRay;
          void main() {
            vec4 far = uUnproject * vec4(position.xy, 1.0, 1.0);
            vRay = mat3(uTurn) * (far.xyz / far.w);
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }`,
        fragmentShader: titleAir(SEA_FRAGMENT, hazeM),
        uniforms: {
            ...HAZE_UNIFORMS,
            uNoise: OVERCAST_UNIFORMS.uNoise,
            uWater: { value: new THREE.Color(water) },
            uSunGlint: { value: glint },
            uCamHeight: { value: heightM },
            uSunSeen: { value: sun },
            uUnproject: { value: camera.projectionMatrixInverse },
            uTurn: { value: camera.matrixWorld },
        },
    }));
    sea.frustumCulled = false;
    return sea;
}

/** Flies the jets and draws the whole view, one frame per display frame. */
export class TitleScene {
    private readonly sim = new TitleSkySim();
    private readonly renderer: THREE.WebGLRenderer;
    private readonly camera = new THREE.PerspectiveCamera();
    private readonly backdrop = new THREE.Scene();
    private readonly front = new THREE.Scene();
    private readonly target: THREE.WebGLRenderTarget;
    private readonly jets = new THREE.BufferGeometry();
    private readonly trails = new THREE.BufferGeometry();
    private drawnAt = -Infinity;
    private geom: TitleSkyGeometry | undefined;
    private lastMs: number | undefined;
    private owed = 0;
    private frameId: number | undefined;

    /** Throws where there is no WebGL2. */
    constructor(
        private readonly canvas: OffscreenCanvas,
        private readonly raf: (cb: (now: number) => void) => number,
        private readonly caf: (id: number) => void,
        /** Reduced motion: one still picture. */
        private readonly reduced: boolean,
        private readonly view = TITLE_VIEW,
    ) {
        this.renderer = new THREE.WebGLRenderer({
            canvas, antialias: true,
            // Not on a software renderer: it would take the CPU the load needs.
            failIfMajorPerformanceCaveat: true,
        });
        this.target = new THREE.WebGLRenderTarget(1, 1, {
            type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
        });
        this.buildBackdrop();
        this.buildFront();
    }

    /** The first call starts the animation. */
    setGeometry(geom: TitleSkyGeometry): void {
        this.geom = geom;
        const width = Math.max(1, Math.round(geom.width * geom.dpr));
        const height = Math.max(1, Math.round(geom.height * geom.dpr));
        this.renderer.setSize(width, height, false);
        const scale = Math.min(1, Math.sqrt(BACKDROP_MAX_PX / (width * height)));
        this.target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        const [left, right, top, bottom] = viewSlopes(geom.width, geom.height).map(s => s * NEAR_M);
        this.camera.projectionMatrix.makePerspective(left, right, top, bottom, NEAR_M, FAR_M);
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
        this.drawnAt = -Infinity;
        this.draw();
        if (!this.reduced && this.frameId === undefined) {
            this.frameId = this.raf(this.frame);
        }
    }

    stop(): void {
        if (this.frameId !== undefined) {
            this.caf(this.frameId);
            this.frameId = undefined;
        }
    }

    private readonly frame = (now: number): void => {
        this.owed += Math.min(MAX_FRAME_S, Math.max(0, (now - (this.lastMs ?? now)) / 1000));
        this.lastMs = now;
        while (this.owed >= STEP_S) {
            this.owed -= STEP_S;
            this.sim.step();
        }
        this.draw();
        this.frameId = this.raf(this.frame);
    };

    private draw(): void {
        if (!this.geom || this.renderer.getContext().isContextLost()) {
            return;
        }
        const time = this.sim.time + this.owed;
        if (time - this.drawnAt >= BACKDROP_EVERY_S) {
            this.drawnAt = time;
            this.move(time);
            this.renderer.setRenderTarget(this.target);
            this.renderer.render(this.backdrop, this.camera);
            this.renderer.setRenderTarget(null);
        }
        fill(this.jets, { position: [jetTriangles(this.sim, this.owed), 3] });
        const strip = trailStrip(this.sim, time);
        fill(this.trails, { position: [strip.positions, 3], look: [strip.looks, 3] });
        this.renderer.render(this.front, this.camera);
    }

    private move(time: number): void {
        const along = WIND * time;
        // Blown to the right across the view, whichever way that is.
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        OVERCAST_UNIFORMS.uDrift.value.set(
            this.view.place[0] - right.x * along, 0, this.view.place[1] - right.z * along);
    }

    private buildBackdrop(): void {
        const { view, camera, backdrop } = this;
        setSunTime(view.hours);
        camera.position.set(0, TITLE_CAMERA_M, 0);
        // At rest it looks along -z; turned until the sun is where it should be.
        camera.rotation.y = Math.atan2(-SUN_DIRECTION.x, -SUN_DIRECTION.z) - view.sunLeftDeg * THREE.MathUtils.DEG2RAD;
        camera.updateMatrixWorld();

        // Sky, sun and air, as Game.repaintSkyDome() sets them.
        const night = SUN_STATE.nightMix;
        const palette = daytimePalette(HDNoonPalette, HDMidnightPalette);
        const paint = sunsetPainter(makeSkyPainter(HDNoonPalette, HDMidnightPalette, night, SUN_DIRECTION), SUN_DIRECTION);
        setScatterSun((x, y, z, out) => {
            paint(x, y, z, out);
            fitToGamut(out);
        }, SUN_DIRECTION, night);
        // The game's own air is off: see titleAir().
        HAZE_UNIFORMS.uHazeStrength.value = 0;
        HAZE_UNIFORMS.uHazeCameraAlt.value = TITLE_CAMERA_M;
        // The model builders ask for palette materials; here the sun's disc is the only one, clipped to white.
        const materials = {
            build: () => new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false }),
        } as unknown as SceneMaterialManager;
        // The title planet's horizon lies lower than the earth's, and the sky and the sun come down with it.
        const lower = TITLE_DIP - TITLE_EARTH_DIP;
        const sunSeen = raised(SUN_DIRECTION, -lower);
        const from = new THREE.Vector3();
        const dome = buildSky((x, y, z, out) => {
            raised(from.set(x, y, z), lower, from);
            paint(from.x, from.y, from.z, out);
        });
        dome.position.copy(camera.position);
        backdrop.add(dome);
        const sun = new SunModelLibBuilder('titleSun').build(materials);
        paintSunBloom(sun, HDNoonPalette, HDMidnightPalette, night, SUN_DIRECTION, palette);
        const disc = sun.lod[0].flats[0] as THREE.Mesh, glare = sun.lod[0].volumes[0] as THREE.Mesh;
        for (const part of [disc, glare]) {
            placeSun(sunSeen, part.position, part.quaternion);
            part.position.multiplyScalar(0.9 * SKY_M / SUN_DISTANCE).add(camera.position);
            part.scale.setScalar(0.9 * SKY_M / SUN_DISTANCE);
            part.onBeforeRender = () => { };
            backdrop.add(part);
        }
        disc.renderOrder = -1;
        glare.renderOrder = 2;
        // In the game the glare asks the finished scene's depth what hides it. Here the depth test does.
        const openSky = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
        openSky.needsUpdate = true;
        SCENE_DEPTH_UNIFORMS.uSceneDepth.value = openSky;
        (glare.material as THREE.ShaderMaterial).depthTest = true;

        const u = OVERCAST_UNIFORMS;
        u.uSun.value.set(CLOUD_SUN.x, CLOUD_SUN.y, -CLOUD_SUN.z).applyQuaternion(camera.quaternion);
        u.uSunColour.value.set(...CLOUD_SUN_COLOUR);
        u.uAmbientTop.value.set(...CLOUD_SKY_COLOUR);
        const clouds: CloudSettings = {
            ...DEFAULT_CLOUD_SETTINGS, mode: 'D', edgeStyle: 'blur', base: view.baseM, top: view.topM, fluffCount: 0,
        };
        setOvercastFrame(makeEnuBasis(45, 0));
        const noise = overcastNoiseData();
        const n = Math.round(Math.cbrt(noise.length));
        const texture = new THREE.Data3DTexture(noise as Uint8Array<ArrayBuffer>, n, n, n);
        texture.format = THREE.RedFormat;
        texture.minFilter = texture.magFilter = THREE.LinearFilter;
        texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
        texture.unpackAlignment = 1;
        texture.needsUpdate = true;
        u.uNoise.value = texture;
        u.uBase.value = clouds.base;
        u.uTop.value = clouds.top;
        u.uCoverage.value = view.coverage;
        u.uCamPos.value.copy(camera.position);
        // Blurred edges: dithered ones would smear when scaled to the screen.
        u.uStipple.value = 0;
        setImpostorBlur(true);
        for (const mesh of new OvercastImpostorModelLibBuilder('titleClouds').build(materials).lod[0].volumes) {
            const material = (mesh as THREE.Mesh).material as THREE.ShaderMaterial;
            material.vertexShader = onTitlePlanet(material.vertexShader);
            material.fragmentShader = titleAir(onTitlePlanet(material.fragmentShader), view.hazeM);
            backdrop.add(mesh);
        }
        this.move(0);
        updateImpostorLayout(clouds, view.coverage, true);

        const glint = new THREE.Vector3(3.2, 1.7, 0.6);
        backdrop.add(buildSea(camera, glint, sunSeen, TITLE_CAMERA_M, PaletteColor(palette, PaletteCategory.TERRAIN_WATER), view.hazeM));
    }

    /** The backdrop's picture and depth, and the jets and trails in front. */
    private buildFront(): void {
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
            vertexShader: SCREEN_VERTEX,
            fragmentShader: /* glsl */`
              uniform sampler2D uPicture;
              uniform highp sampler2D uDepth;
              varying vec2 vUv;
              void main() {
                gl_FragColor = vec4(texture2D(uPicture, vUv).rgb, 1.0);
                gl_FragDepth = texture2D(uDepth, vUv).r;
                #include <colorspace_fragment>
                // Against banding in the smooth sky.
                gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
              }`,
            uniforms: { uPicture: { value: this.target.texture }, uDepth: { value: this.target.depthTexture } },
            depthFunc: THREE.AlwaysDepth,
        }));
        screen.renderOrder = -1;
        const jets = new THREE.Mesh(this.jets, new THREE.MeshBasicMaterial({ color: JET_COLOUR, side: THREE.DoubleSide }));
        const trails = new THREE.Mesh(this.trails, new THREE.ShaderMaterial({
            // look: how far across the trail (-1 to 1), how dense, how warm the light on it.
            vertexShader: /* glsl */`
              attribute vec3 look;
              varying vec3 vLook;
              void main() { vLook = look; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
            fragmentShader: /* glsl */`
              varying vec3 vLook;
              void main() {
                float soft = 1.0 - vLook.x * vLook.x;
                gl_FragColor = vec4(mix(vec3(1.0, 0.94, 0.89), vec3(1.0, 0.82, 0.59), vLook.z), 0.75 * vLook.y * soft * sqrt(soft));
              }`,
            transparent: true, depthWrite: false, side: THREE.DoubleSide,
        }));
        for (const mesh of [screen, jets, trails]) {
            mesh.frustumCulled = false;
            this.front.add(mesh);
        }
        // The jets fly in km before the camera, z ahead.
        for (const mesh of [jets, trails]) {
            mesh.position.copy(this.camera.position);
            mesh.quaternion.copy(this.camera.quaternion);
            mesh.scale.set(1000, 1000, -1000);
        }
    }
}

/** Puts this frame's vertices into a geometry, growing its buffers when they no longer fit. */
function fill(geometry: THREE.BufferGeometry, data: Record<string, [number[], number]>): void {
    let count = 0;
    for (const [name, [values, size]] of Object.entries(data)) {
        let attribute = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
        if (!attribute || attribute.array.length < values.length) {
            attribute = new THREE.BufferAttribute(new Float32Array(Math.ceil(values.length * 1.5)), size);
            attribute.setUsage(THREE.DynamicDrawUsage);
            geometry.setAttribute(name, attribute);
        }
        (attribute.array as Float32Array).set(values);
        attribute.needsUpdate = true;
        count = values.length / size;
    }
    geometry.setDrawRange(0, count);
}
