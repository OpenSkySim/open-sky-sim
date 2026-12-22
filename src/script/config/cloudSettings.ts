/**
 * The cloud options from the cloud lab (src/lab/clouds), as one setting. Cover
 * and march resolution stay their own settings (overcast, overcastQuality).
 *
 *  A  grey sky and fog: no cloud bodies, only a dull, dimmed day
 *  B  stratus shell: one textured layer at the cloud base
 *  C  volumetric: the ray-marched clouds
 *  D  impostors: cloud clusters of sun-shaded sphere billboards
 */
export type CloudMode = 'A' | 'B' | 'C' | 'D';

export type CloudEdgeStyle = 'pattern' | 'noise' | 'blur';

export interface CloudSettings {
    mode: CloudMode;
    /** Cloud layer base and top above the ellipsoid, metres. */
    base: number;
    top: number;
    /** Weather map: clouds gather in fields, and their height varies. */
    weather: boolean;
    /** Clouds drift with the wind. */
    wind: boolean;
    /** Dim the light under the cover. */
    gloom: boolean;
    /** Clouds shade the ground. */
    shadows: boolean;
    /** Cloud edges: ordered (Bayer) dither, random-noise dither, or a soft blur. */
    edgeStyle: CloudEdgeStyle;
    /** C: average the march over frames. */
    temporal: boolean;
    /** C: upscale from a reduced march: soft tent or sharper bilinear. */
    upscale: 'tent' | 'bilinear';
    /** C: how hard the density rises at a cloud's edge. */
    edge: number;
    /** C: how far out the billow detail reaches, km. */
    detailKm: number;
    /** C: how deep the billows carve the shape. */
    detailAmp: number;
    /** C: how hard the clouds' rim is cut, 0 soft to 1 hard. */
    rimSharp: number;
    /** C: draw the impostor fluff over the volumetric clouds. */
    cFluff: boolean;
    /** D: bump strength on the upper side. */
    bump: number;
    /** D: detail on the lower sides, as a share of the top's. */
    lowDetail: number;
    /** D: how far puffs take their cloud's normal: softer seams. */
    soft: number;
    /** D: 0 soft dithered rim, 1 hard cut. */
    cloudSharp: number;
    /** C and D: fluff wisps round each cloud. */
    fluffDensity: number;
    /** Share of the cloud. */
    fluffSize: number;
    /** Per cloud. */
    fluffCount: number;
    /** How far out from its cloud the fluff floats, as a share of the cloud. */
    fluffDist: number;
    fluffSharp: number;
}

export const DEFAULT_CLOUD_SETTINGS: CloudSettings = {
    mode: 'C', base: 2500, top: 5000, weather: true, wind: true, gloom: true, shadows: true, edgeStyle: 'pattern',
    temporal: true, upscale: 'bilinear', edge: 10, detailKm: 25, detailAmp: 0.12, rimSharp: 0.4, cFluff: false,
    bump: 0.7, lowDetail: 0.5, soft: 0.6, cloudSharp: 0,
    fluffDensity: 0.5, fluffSize: 0.25, fluffCount: 12, fluffDist: 0.3, fluffSharp: 0,
};

/** Least height between the layer's base and top, metres. */
export const CLOUD_MIN_DEPTH_M = 300;

const num = (v: unknown, lo: number, hi: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
const bool = (v: unknown, fallback: boolean) => typeof v === 'boolean' ? v : fallback;

/** Clamps every field into its range; unknown or broken fields take the default. */
export function sanitizeCloudSettings(raw: unknown): CloudSettings {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof CloudSettings, unknown>>;
    const d = DEFAULT_CLOUD_SETTINGS;
    const base = num(r.base, 500, 10000 - CLOUD_MIN_DEPTH_M, d.base);
    return {
        mode: (['A', 'B', 'C', 'D'] as const).includes(r.mode as CloudMode) ? r.mode as CloudMode : d.mode,
        base,
        top: num(r.top, base + CLOUD_MIN_DEPTH_M, 10000, Math.max(d.top, base + CLOUD_MIN_DEPTH_M)),
        weather: bool(r.weather, d.weather),
        wind: bool(r.wind, d.wind),
        gloom: bool(r.gloom, d.gloom),
        shadows: bool(r.shadows, d.shadows),
        // Saved before edgeStyle: dithered edges off meant soft ones.
        edgeStyle: r.edgeStyle === 'pattern' || r.edgeStyle === 'noise' || r.edgeStyle === 'blur'
            ? r.edgeStyle : (r as Record<string, unknown>).stipple === false ? 'blur' : d.edgeStyle,
        temporal: bool(r.temporal, d.temporal),
        upscale: r.upscale === 'tent' || r.upscale === 'bilinear' ? r.upscale : d.upscale,
        edge: num(r.edge, 2, 30, d.edge),
        detailKm: num(r.detailKm, 2, 60, d.detailKm),
        detailAmp: num(r.detailAmp, 0, 0.3, d.detailAmp),
        rimSharp: num(r.rimSharp, 0, 1, d.rimSharp),
        cFluff: bool(r.cFluff, d.cFluff),
        bump: num(r.bump, 0, 2, d.bump),
        lowDetail: num(r.lowDetail, 0, 1, d.lowDetail),
        soft: num(r.soft, 0, 1, d.soft),
        cloudSharp: num(r.cloudSharp, 0, 1, d.cloudSharp),
        fluffDensity: num(r.fluffDensity, 0, 1, d.fluffDensity),
        fluffSize: num(r.fluffSize, 0.05, 0.6, d.fluffSize),
        fluffCount: Math.round(num(r.fluffCount, 0, 60, d.fluffCount)),
        fluffDist: num(r.fluffDist, 0, 1, d.fluffDist),
        fluffSharp: num(r.fluffSharp, 0, 1, d.fluffSharp),
    };
}

export function sameCloudSettings(a: CloudSettings, b: CloudSettings): boolean {
    return (Object.keys(a) as Array<keyof CloudSettings>).every(k => a[k] === b[k]);
}
