import * as THREE from 'three';
import { GLOBE_BANDS, GLOBE_BAND_M, GLOBE_COLS, GLOBE_FULL_M, GLOBE_ROWS, mergeGlobePart } from '../snow/globeSnow';
import type { GlobeSnowReply, GlobeSnowRequest } from '../snow/globeSnowWorker';
import { decodeImage } from './earthMap';
import { WINTER_COLOUR_PARS } from './materials/shaders/snow';

/**
 * Snow and winter colours on the globe map (scene/earthMap.ts). The map is a
 * photo taken in June: this turns its greens brown, freezes its lakes and
 * lays the day's snow on it, by climate and by the height of the ground.
 */

const RELIEF_URL = 'assets/earth/relief.png';
const RELIEF_SIZE = { width: 4096, height: 2048 };
/** Height a full byte of the relief stands for; must match tools/prep_earth_relief.py. */
const EARTH_RELIEF_TOP_M = 9000;

/** Workers that share a day's table: it is some seconds' work. */
const WORKERS = 3;

export const GLOBE_SNOW_UNIFORMS = {
    /** 1 while a date is set and the planet's snow for one is there. */
    uGlobeSnow: { value: 0 },
    /** snow/globeSnow.ts: longitude, latitude from the south, altitude band. */
    uGlobeWinter: { value: null as THREE.Data3DTexture | null },
    /** Height, lake or sea, roughness; see tools/prep_earth_relief.py. */
    uGlobeRelief: { value: null as THREE.DataTexture | null },
};

const f = (v: number) => v.toFixed(4);

/**
 * `globeWinter(latLon, footprint, albedo, water)`: puts the winter on what
 * `earthAlbedo` gave for the same place. Ice makes land of a lake's water.
 * Returns how much of the place is white. Needs PI and A defined.
 */
export const GLOBE_SNOW_PARS_FRAGMENT = `
  precision highp sampler3D;
  uniform float uGlobeSnow;
  uniform sampler3D uGlobeWinter;
  uniform sampler2D uGlobeRelief;
${WINTER_COLOUR_PARS}
  /** Lying snow, linear, a little darker than fresh: no wide stretch of it is spotless. */
  const vec3 GLOBE_SNOW = vec3(0.78, 0.80, 0.84);

  vec4 globeWinterAt(vec2 uv, float height) {
    return textureLod(uGlobeWinter, vec3(uv.x, 1.0 - uv.y, (height / ${f(GLOBE_BAND_M)} + 0.5) / ${f(GLOBE_BANDS)}), 0.0);
  }

  float globeWinter(vec2 ll, float footprint, inout vec3 albedo, inout float water) {
    vec2 uv = vec2(ll.y / (2.0 * PI) + 0.5, 0.5 - ll.x / PI);
    float lod = max(0.0, log2(max(footprint * ${f(RELIEF_SIZE.height)} / (PI * A), 1e-6)));
    vec3 relief = textureLod(uGlobeRelief, uv, lod).rgb;
    float height = relief.r * relief.r * ${f(EARTH_RELIEF_TOP_M)};
    // A pixel of relief holds whole valleys: the snow of their floors, of
    // their middle and of their tops together say how white it is.
    float spread = relief.b * relief.b * ${f(EARTH_RELIEF_TOP_M * 1.2)};
    vec4 mid = globeWinterAt(uv, height);
    vec3 depth = vec3(globeWinterAt(uv, max(0.0, height - spread)).r, mid.r,
        globeWinterAt(uv, height + spread).r) * ${f(GLOBE_FULL_M)};

    // What grows there, by the photo's colour: green at all, and dark as woods are.
    float light = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
    float green = smoothstep(0.85, 1.1, albedo.g / max(albedo.r, 1e-4)) * (1.0 - smoothstep(0.15, 0.3, light));
    float wood = green * smoothstep(0.042, 0.018, light);
    // Between the land shader's grass, fields and woods (WINTER_TAKE).
    vec2 amount = green * mix(vec2(0.45 * mid.g, 0.4 * mid.b), vec2(0.0, 0.45 * mid.b), wood);
    albedo = winterColour(albedo, amount);

    // As the land shader's open ground and woods take snow (SNOW_TAKE).
    float cover = dot(smoothstep(vec3(0.0), vec3(mix(0.03, 0.06, wood)), depth), vec3(0.25, 0.5, 0.25));
    float white = cover * mix(1.0, 0.4, wood);
    // The photo's light and dark show through a little: slopes, valleys, hedges.
    albedo = mix(albedo, GLOBE_SNOW * mix(0.86, 1.0, smoothstep(0.01, 0.08, light)), white);

    float frozen = water * smoothstep(0.4, 0.6, relief.g) * iceShare(mid.a * ${f(GLOBE_FULL_M)});
    if (frozen > 0.0) {
      vec3 ice = GLOBE_SNOW * mix(LAKE_ICE_TINT, vec3(1.0), 0.9 * smoothstep(0.0, 0.06, depth.y));
      albedo = mix(albedo, ice, frozen / (1.0 - water + frozen));
      white = mix(white, 1.0, frozen);
      water -= frozen;
    }
    return white;
  }
`;

/** Keeps the planet's snow for the day set; made once a date first is. */
export class GlobeSnowMap {
    private readonly workers = Array.from({ length: WORKERS },
        () => new Worker(new URL('../snow/globeSnowWorker.ts', import.meta.url)));
    /** The table being put together, and how many parts it still lacks. */
    private table: Uint8Array | undefined;
    private missing = 0;
    private day: number | undefined;
    private tableDay: number | undefined;
    private reliefReady = false;
    /** How long the last table took, ms; a dev aid. */
    tableMs = 0;

    constructor() {
        for (const worker of this.workers) {
            worker.onmessage = (event: MessageEvent<GlobeSnowReply>) => this.receive(event.data);
        }
        const { width, height } = RELIEF_SIZE;
        void decodeImage(RELIEF_URL, width, height).then(pixels => {
            this.setRelief(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length), width, height);
        }, err => {
            // Snow by climate alone then: the mountains are as bare as the plains round them.
            console.warn('earth map: no relief (tools/prep_earth_relief.py), snow as if all land were low', err);
            this.setRelief(new Uint8Array([0, 0, 0, 255]), 1, 1);
        });
    }

    /** The day of the year, 1..365; undefined for no season. Cheap to call every frame. */
    setDay(day: number | undefined): void {
        this.day = day;
        if (day !== undefined && day !== this.tableDay && this.missing === 0) {
            this.missing = WORKERS;
            this.workers.forEach((worker, part) => {
                const request: GlobeSnowRequest = { dayOfYear: day, part, parts: WORKERS };
                worker.postMessage(request);
            });
        }
        // Another day's snow stands in until the new one is worked out.
        GLOBE_SNOW_UNIFORMS.uGlobeSnow.value = day !== undefined && this.tableDay !== undefined && this.reliefReady ? 1 : 0;
    }

    private receive(reply: GlobeSnowReply): void {
        this.tableMs = Math.max(this.missing === WORKERS ? 0 : this.tableMs, reply.ms);
        if (this.table) {
            mergeGlobePart(this.table, reply.table, reply.part, reply.parts);
        } else {
            this.table = reply.table;
        }
        if (--this.missing > 0) {
            return;
        }
        this.tableDay = reply.dayOfYear;
        const table = this.table;
        this.table = undefined;
        const t = new THREE.Data3DTexture(table as Uint8Array<ArrayBuffer>, GLOBE_COLS, GLOBE_ROWS, GLOBE_BANDS);
        t.format = THREE.RGBAFormat;
        t.type = THREE.UnsignedByteType;
        t.magFilter = t.minFilter = THREE.LinearFilter;
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
        t.unpackAlignment = 1;
        t.needsUpdate = true;
        GLOBE_SNOW_UNIFORMS.uGlobeWinter.value?.dispose();
        GLOBE_SNOW_UNIFORMS.uGlobeWinter.value = t;
        this.setDay(this.day);
    }

    private setRelief(pixels: Uint8Array, width: number, height: number): void {
        const t = new THREE.DataTexture(pixels as Uint8Array<ArrayBuffer>, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.needsUpdate = true;
        GLOBE_SNOW_UNIFORMS.uGlobeRelief.value = t;
        this.reliefReady = true;
    }
}
