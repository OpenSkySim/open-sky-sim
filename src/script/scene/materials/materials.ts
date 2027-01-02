import * as THREE from 'three';
import { ShaderMaterial } from 'three';
import { PALETTE_FX_PREFIX, Palette, PaletteCategory, PaletteColor, PaletteColorShade } from "../../config/palettes/palette";
import { DisplayShading, FogQuality } from '../../config/profiles/profile';
import { KernelTask } from '../../core/kernel';
import { assertExpr } from '../../utils/asserts';
import { ConstantFragProgram } from './shaders/constantFP';
import { CUTAWAY_UNIFORMS, noCutawayUniforms } from './shaders/cutaway';
import { DepthFragProgram, FlatDepthFragProgram, RailDepthFragProgram, RoadDepthFragProgram } from './shaders/depthFP';
import { FlatVertProgram, HighpFlatVertProgram } from './shaders/flatVP';
import { ImpostorVertProgram } from './shaders/impostorVP';
import { TreeBillboardFragProgram } from './shaders/treeBillboardFP';
import { TreeBillboardVertProgram } from './shaders/treeBillboardVP';
import { atlasGridOf } from '../textures/spriteAtlas';
import { LineVertProgram } from './shaders/lineVP';
import { ParticleMeshFragProgram } from './shaders/particlesMeshFP';
import { ParticleMeshVertProgram } from './shaders/particlesMeshVP';
import { PointVertProgram } from './shaders/pointVP';
import { ShadedVertProgram } from './shaders/shadedVP';
import { RIVER_MAX_STRETCH, RIVER_MIN_HALF_PIXELS, RailVertProgram, RiverVertProgram, RoadVertProgram } from './shaders/riverVP';
import { TerrainFragProgram } from './shaders/terrainFP';
import {
    TERRAIN_CLASS_COUNT, TERRAIN_SWATCH_COUNT, TERRAIN_TONE_COUNT, TerrainVertProgram,
} from './shaders/terrainVP';
import { COLOUR_ADJUST_UNIFORMS, ColourTweak, adjustColourInPlace, defaultColourTweak } from './shaders/colourAdjust';
import { LAMP_UNIFORMS, LampMode } from './shaders/lamps';
import { ObjectSnow, SNOW_BRIGHTNESS, SNOW_UNIFORMS } from './shaders/snow';
import { SUN_UNIFORMS } from './shaders/sun';
import { HAZE_UNIFORMS } from './shaders/haze';
import { LANDUSE_BLEND_DEFAULT } from '../../terrain/tones';
import { VERTEX_TONE_COUNT } from './shaders/shadedVP';
import { makeNoCoverTexture } from '../../terrain/coverTextures';

/**
 * The particle material is a RawShaderMaterial, to which three.js adds none of
 * its defines - not the depth buffer's either. Without USE_LOGARITHMIC_DEPTH_BUFFER
 * the particles wrote plain z/w into a logarithmic depth buffer, where nearly
 * everything already drawn beat them: ship wake foam vanished under the sea.
 * A subclass, so `clone()` keeps the hook.
 */
class ParticleMeshMaterial extends THREE.RawShaderMaterial {
    override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
        const p = shader as unknown as { logarithmicDepthBuffer: boolean; reversedDepthBuffer: boolean };
        const defines = (p.logarithmicDepthBuffer ? '#define USE_LOGARITHMIC_DEPTH_BUFFER\n' : '')
            + (p.reversedDepthBuffer ? '#define USE_REVERSED_DEPTH_BUFFER\n' : '');
        shader.vertexShader = defines + shader.vertexShader;
        shader.fragmentShader = defines + shader.fragmentShader;
    }
}

/** Scratch: a material's tint (paint). */
const _tint = new THREE.Color();

/**
 * The uniforms paint() writes into, per material: a copy of a material (see
 * SceneMaterialManager.lampLit) needs its own of these, and shares the rest.
 */
const PAINTED_UNIFORMS = [
    'color', 'colorSecondary', 'uSecondTone', 'uSecondToneShade', 'uMarkColorA', 'uMarkColorB',
    'uToneColor', 'uRawLight', 'uCoverWater', 'uVertexTone', 'uVertexToneShade', 'uLamp',
] as const;

/** A uniform's value, its own copy: a colour, vector or table, or a plain number as it is. */
function copyUniformValue<T>(value: T): T {
    if (value && typeof (value as { clone?: unknown }).clone === 'function') {
        return (value as unknown as { clone(): T }).clone();
    }
    if (ArrayBuffer.isView(value)) return (value as unknown as Float32Array).slice() as unknown as T;
    if (Array.isArray(value)) return value.map(copyUniformValue) as unknown as T;
    return value;
}

export enum SceneMaterialPrimitiveType {
    MESH,
    LINE,
    POINT,
    PARTICLE_MESH,
    IMPOSTOR,
    TREE_BILLBOARD,
}

export type SceneMaterialProperties = SceneMaterialCommonProperties & (
    SceneMaterialMeshProperties |
    SceneMaterialLineProperties |
    SceneMaterialPointProperties |
    SceneMaterialParticleMeshProperties |
    SceneMaterialImpostorProperties |
    SceneMaterialTreeBillboardProperties
);

interface SceneMaterialCommonProperties {
    category: PaletteCategory;
    depthWrite: boolean;
    /**
     * Literal CSS colour (e.g. '#b5b4ba') that overrides the palette lookup for
     * this material. Used by models that carry their own per-polygon colours
     * (e.g. an imported mod, whose livery comes from a palette-swatch texture)
     * instead of mapping to a PaletteCategory. `category` is still used for fog.
     */
    rawColor?: string;
    /**
     * Linear RGB the palette's colour is multiplied by (one pilot's suit of a
     * different colour): it still follows the time of day and the lamps, as
     * the palette colour does. Not with rawColor.
     */
    tint?: readonly [number, number, number];
    /** true = force dither, false = solid primary, undefined = category default. */
    colorDither?: boolean;
    /**
     * Under artificial light (an interior): a raw colour is not dimmed with the
     * time of day, and a shaded mesh is lit by the ship's lamps (shaders/lamps.ts)
     * instead of the sun.
     */
    interior?: boolean;
    /** Snow lies on it as on the ground beside it (shaders/snow.ts): meshes and trees that belong to the landscape. */
    snow?: ObjectSnow;
    /**
     * With `snow` and `secondTone`: still water, frozen over in a hard
     * winter where its tone attribute says it is a lake (terrain/lakeLevel.ts).
     */
    lakeIce?: boolean;
    /** With `snow`, a tree billboard: its broadleaf kinds stand bare in winter (vegetation/treeSprites.ts). */
    leafFall?: boolean;
}

/**
 * Turns a shaded mesh material into the terrain one: colour comes from the
 * mesh's own baked cover attributes rather than from this material's category.
 *
 * The material still owns everything else a terrain surface needs to match its
 * surroundings - the sun, the fog, the resolution snapping - so this is a
 * variant of the shaded material rather than a separate system.
 */
export interface TerrainMaterialSpec {
    /**
     * Palette category per land tone, index 0 being the first land tone. Read
     * on every palette change, so time of day reaches the LANDCOVER and HYBRID
     * modes the same way it reaches everything else.
     */
    toneCategories: readonly PaletteCategory[];
    /** Land tone index per cover class, in the same 0-based basis as above. */
    classTones: readonly number[];
    /** `#rrggbb` colours the SWATCH mode snaps to, from the bake manifest. */
    swatches: readonly string[];
    /** HYBRID mode: how many shade bands, and how far they reach either way. */
    shadeSteps: number;
    shadeRange: number;
    /** The bake's mean sRGB luminance, and one standard deviation of it. */
    shadeMid: number;
    shadeSpread: number;
}

type SceneMaterialMeshProperties = {
    type: SceneMaterialPrimitiveType.MESH;
    /**
     * Cut away between the camera and the pilot on foot (cutaway.ts): the
     * ship's walls, decks and fittings, lit or flat, never the pilot.
     */
    cutaway?: boolean;
} & (
        {
            shaded: true;
            /** Present on the terrain land material only. */
            terrain?: TerrainMaterialSpec;
            /**
             * Discard fragments with world Y below this (metres). Used to hide
             * ship hull below the waterline. Omit / undefined = no clip.
             */
            clipBelowY?: number;
            /**
             * Colour each vertex from this table by its `tone` attribute
             * instead of from `category`: meshes in many palette colours share
             * one material and one draw, and still follow the palette (time of
             * day, night vision). At most VERTEX_TONE_COUNT entries; `category`
             * still picks the fog.
             */
            vertexTones?: readonly PaletteCategory[];
            /**
             * Hide whole objects too small for their distance, each on its own:
             * every vertex carries its object's centre and size in a `site`
             * attribute (xyz mesh-local metres, w decimetres), and the object is
             * collapsed while w is under uProminencePerM times its camera
             * distance, or it lies past uProminenceRangeM. Buildings.
             */
            prominenceCut?: boolean;
        }
        |
        {
            shaded: false;
            highp?: boolean;
            /**
             * Widen a baked centreline into a ribbon, holding a floor in
             * pixels. Terrain watercourses only — see RiverVertProgram.
             */
            river?: boolean;
            /**
             * With `river`: the stroke is a railway, and draws its sleepers
             * and rails close up. Needs the `riverMeta` and `railAlong`
             * attributes roadStrokes.ts binds - see RailVertProgram.
             */
            rail?: boolean;
            /**
             * With `river`: the stroke is a road, its lane and edge lines
             * painted in this category where its vertices say so (`roadPaint`,
             * roadLayout.ts); a mesh without that attribute is bare asphalt.
             */
            lanePaint?: PaletteCategory;
            /**
             * With `rail`: a detail pass over beds drawn first, as coverage
             * in alpha - 'sleepers' or 'rails' (see RAIL_FRAGMENT). Built
             * transparent.
             */
            railDetail?: 'sleepers' | 'rails';
            /** Screen-space ordered dither opacity (0 = opaque, 0.5 ≈ half transparent). */
            alphaDither?: number;
            /**
             * Take the dither opacity per vertex, from a `ditherLevel` attribute,
             * instead of `alphaDither`: meshes at several dither levels then
             * share one material and one draw. Flat meshes only.
             */
            vertexAlphaDither?: boolean;
            /**
             * Take the two tones per instance, from `toneA` and `toneB`
             * attributes, instead of the palette's: lets an InstancedMesh
             * colour each copy on its own. Flat meshes only.
             */
            instanceTones?: boolean;
            /**
             * A second palette category, taken per vertex where a `secondTone`
             * attribute is 1: the deep and shallow water of a tile, or its
             * major and minor roads, in one draw instead of one each. Flat
             * meshes and strokes; a mesh without the attribute draws in
             * `category` alone.
             */
            secondTone?: PaletteCategory;
            /**
             * Multiplier applied before the tone curve, for surfaces that are
             * brighter than a palette entry can say. Default 1.
             *
             * A palette colour tops out at #ffffff, which is nowhere near
             * enough for a light source: the sun's disc at sunset is a deeply
             * reddened orange whose blue channel is all but zero, so no
             * exposure could ever drive it to white and it read as a dull
             * yellow blob against a paler sky. Scaled up first, it clips the
             * way a light actually does - every channel, white at the core -
             * while the corona around it takes a smaller factor and keeps the
             * colour, which is the same light spread thinner.
             */
            overbright?: number;
            /**
             * Blend toward light grey as the surface turns edge-on to the
             * camera, the way real glass gets more reflective at a grazing
             * angle. Meant for the GLASS fill only - see depthFP.ts.
             */
            grazingHighlight?: boolean;
            /**
             * A runway's paint as a two-channel coverage mask over this
             * pavement (see runwayMarkingTexture.ts): red is drawn in the
             * first category, green over it in the second. Needs UVs.
             */
            markings?: {
                map: THREE.Texture; categories: [PaletteCategory, PaletteCategory];
                /**
                 * Pixel footprints, in metres of ground: the mask is absent
                 * below `fadeOutM`, where the paint is drawn as geometry, and
                 * fades in to full strength at `fadeInM`.
                 */
                fadeOutM: number;
                fadeInM: number;
            };
            /**
             * Concrete plates: their joints, a plate `plateLengthM` along the
             * runway by `plateWidthM` across it, over a pavement `lengthM` by
             * `widthM` that the UVs' 0..1 span. Drawn over everything else
             * this material paints, so the runway's paint shows them too.
             * Needs UVs.
             */
            plates?: {
                plateLengthM: number; plateWidthM: number; lengthM: number; widthM: number;
                /**
                 * The concrete itself, not paint on it: each plate a random
                 * shade darker (see PLATE_SHADE_MAX in depthFP.ts).
                 */
                shade?: boolean;
            };
            /**
             * Discard fragments where one pixel spans more than this many
             * metres of ground. For paint drawn as geometry that is too thin
             * to rasterise cleanly past that point - and that has a texture
             * under it taking over there. 0 or undefined = never.
             */
            maxFootprintM?: number;
            /**
             * With maxFootprintM: judge the footprint across the line of sight
             * only, for paint with no texture under it (a grazing view would
             * otherwise drop it within a few hundred metres).
             */
            footprintAcross?: boolean;
            /**
             * Blended over what is under it at this opacity, 0..1 (runway
             * paint lets a little of the pavement through). 1 or undefined =
             * opaque, as everything else is.
             */
            opacity?: number;
        }
    );

interface SceneMaterialPointProperties {
    type: SceneMaterialPrimitiveType.POINT;
    /** Pixels across; the least, for a light with `sizeM`. Default 1. */
    sizePx?: number;
    /** A light this many metres across, as the camera sees it, between `sizePx` and `maxPx`. */
    sizeM?: number;
    /** The most pixels a `sizeM` light grows to. */
    maxPx?: number;
    /**
     * Metres from the camera over which the point fades out: whole up to the
     * first, gone at the second. Blended, so leave depthWrite off. Default none.
     */
    fadeM?: readonly [number, number];
}

interface SceneMaterialLineProperties {
    type: SceneMaterialPrimitiveType.LINE;
    /**
     * Metres from the camera over which the line fades out: whole up to the
     * first, gone at the second. Blended, so leave depthWrite off. Default none.
     */
    fadeM?: readonly [number, number];
}

interface SceneMaterialParticleMeshProperties {
    type: SceneMaterialPrimitiveType.PARTICLE_MESH;
    /**
     * Minimum projected height in pixels. Distant particles are enlarged to this
     * size so small world-space chips stay visible. 0 = off.
     */
    minPixels?: number;
}

/** Camera-facing billboard used as a distant vegetation impostor. */
interface SceneMaterialImpostorProperties {
    type: SceneMaterialPrimitiveType.IMPOSTOR;
}

/**
 * Camera-facing billboard sampling a species' 5-view sprite atlas (see
 * spriteAtlas.ts) instead of a flat palette colour.
 */
interface SceneMaterialTreeBillboardProperties {
    type: SceneMaterialPrimitiveType.TREE_BILLBOARD;
    map: THREE.Texture;
    /** Foliage brightness gain (treeSprites.ts's TREE_LEAF_GAIN for trees); 1 if omitted, as for stones. */
    leafGain?: number;
}

export type SceneMaterialUniforms = SceneFlatMaterialUniforms | SceneShadedMaterialUniforms;

interface SceneFlatMaterialUniforms {
    overbright: { value: number; };
    halfWidth: { value: number; };
    halfHeight: { value: number; };
    vCameraPos: { value: THREE.Vector3; };
    vCameraNormal: { value: THREE.Vector3; };
    vCameraD: { value: number; };
    shadingType: { value: number; };
    color: { value: THREE.Color; };
    colorSecondary: { value: THREE.Color; };
    fogType: { value: number; };
    alphaDither: { value: number; };
    colorDither: { value: number; };
    [uniform: string]: THREE.IUniform<any>;
}

interface SceneShadedMaterialUniforms {
    halfWidth: { value: number; };
    halfHeight: { value: number; };
    distance: { value: number; };
    shadingType: { value: number; };
    color: { value: THREE.Color; };
    colorSecondary: { value: THREE.Color; };
    normalModelMatrix: { value: THREE.Matrix3; };
    /** World-Y clip; very negative = disabled. */
    clipBelowY: { value: number; };
    /** 0..1: deeper light-to-shadow ramp (see shadedVP); aircraft under Gouraud. */
    uShadeContrast: { value: number; };
    /** (share of the lamps' light, 1 to be lit by the hangar's panels): see shaders/lamps.ts. */
    uLamp: { value: THREE.Vector2; };
    [uniform: string]: THREE.IUniform<any>;
}

export type SceneMaterialData = SceneCommonMaterialData & (SceneFlatMaterialData | SceneShadedMaterialData);

interface SceneCommonMaterialData {
    category: PaletteCategory;
    rawColor?: string;
    tint?: readonly [number, number, number];
    depthWrite: boolean;
    particles: boolean;
    line: boolean;
    point: boolean;
    fog: FogQuality;
    shading: DisplayShading;
    ramp?: THREE.Color[]; // Particle materials only
    /** See SceneMaterialCommonProperties.interior. */
    interior?: boolean;
    /**
     * A lampMixed() copy's share of the lamps' light, 0 (all sun) .. 1 (all
     * lamps); undefined on every other material, whose light is `interior`'s.
     */
    lampMix?: number;
}

interface SceneFlatMaterialData {
    shaded: false;
    highp: boolean;
    /** The two paint categories of a marking mask, re-read on palette changes. */
    markCategories?: [PaletteCategory, PaletteCategory];
    /** See SceneMaterialMeshProperties.secondTone. */
    secondTone?: PaletteCategory;
}

interface SceneShadedMaterialData {
    shaded: true;
    /** Absolute ENU Y waterline clip (metres); adjusted by RENDER_ORIGIN each draw. */
    clipBelowYAbs: number;
    terrain?: TerrainMaterialSpec;
    vertexTones?: readonly PaletteCategory[];
}

export class SceneMaterialManager implements KernelTask {

    private readonly flatProto: THREE.ShaderMaterial;
    private readonly highpFlatProto: THREE.ShaderMaterial;
    private readonly riverProto: THREE.ShaderMaterial;
    private readonly railProto: THREE.ShaderMaterial;
    private readonly roadProto: THREE.ShaderMaterial;
    private readonly lineProto: THREE.ShaderMaterial;
    private readonly shadedProto: THREE.ShaderMaterial;
    private readonly terrainProto: THREE.ShaderMaterial;
    /** Bound to uCoverTex on every terrain draw that has no cover texture. */
    private readonly noCoverTexture = makeNoCoverTexture();
    private readonly pointProto: THREE.ShaderMaterial;
    private readonly particleMeshProto: THREE.ShaderMaterial;
    private readonly impostorProto: THREE.ShaderMaterial;
    private readonly treeBillboardProto: THREE.ShaderMaterial;
    private readonly colorCache: ColorCache = new ColorCache();
    private palette: Palette;
    /**
     * Where an interior's palette colours come from (a pilot's suit indoors):
     * the full-light palette, not the time of day's blend. See setInteriorPalette.
     */
    private interiorPalette: Palette;
    private fog: FogQuality;
    private shading: DisplayShading;
    /** Every live material; a disposed one leaves (see build). */
    private materials = new Set<THREE.ShaderMaterial>();
    private fxFire = new Set<THREE.ShaderMaterial>();
    /**
     * The palette every material in `materials` already shows, bar those in
     * `unpainted`, built since. The renderer sets the palette every frame and
     * per layer; walking every material each time was 2 % of the main thread
     * for a palette that only changes with the time of day.
     */
    private paintedPalette: Palette | undefined;
    private unpainted: THREE.ShaderMaterial[] = [];
    /** lampLit()'s copies by the material they were made from, and back (sunLit). */
    private readonly lampLitCopies = new WeakMap<THREE.Material, THREE.ShaderMaterial>();
    private readonly sunLitOriginals = new WeakMap<THREE.Material, THREE.Material>();
    private waterTweak: ColourTweak = defaultColourTweak();

    constructor(palette: Palette, fog: FogQuality, shading: DisplayShading) {
        this.palette = palette;
        this.interiorPalette = palette;
        this.fog = fog;
        this.shading = shading;

        this.flatProto = new THREE.ShaderMaterial({
            vertexShader: FlatVertProgram,
            fragmentShader: FlatDepthFragProgram,
            side: THREE.FrontSide,
            depthWrite: false,
            userData: {},
            uniforms: {}
        });
        this.highpFlatProto = new THREE.ShaderMaterial({
            vertexShader: HighpFlatVertProgram,
            fragmentShader: FlatDepthFragProgram,
            side: THREE.FrontSide,
            depthWrite: false,
            userData: {},
            uniforms: {}
        });
        this.riverProto = new THREE.ShaderMaterial({
            vertexShader: RiverVertProgram,
            fragmentShader: DepthFragProgram,
            // A stroke has no inside: the ribbon is built from the centreline
            // out, so which way it winds depends on which way the river runs.
            side: THREE.DoubleSide,
            depthWrite: false,
            userData: {},
            uniforms: {}
        });
        this.railProto = new THREE.ShaderMaterial({
            vertexShader: RailVertProgram,
            fragmentShader: RailDepthFragProgram,
            side: THREE.DoubleSide,
            depthWrite: false,
            userData: {},
            uniforms: {}
        });
        this.roadProto = new THREE.ShaderMaterial({
            vertexShader: RoadVertProgram,
            fragmentShader: RoadDepthFragProgram,
            side: THREE.DoubleSide,
            depthWrite: false,
            userData: {},
            uniforms: {}
        });
        this.lineProto = new THREE.ShaderMaterial({
            vertexShader: LineVertProgram,
            fragmentShader: DepthFragProgram,
            side: THREE.FrontSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.shadedProto = new THREE.ShaderMaterial({
            vertexShader: ShadedVertProgram,
            fragmentShader: ConstantFragProgram,
            side: THREE.FrontSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.terrainProto = new THREE.ShaderMaterial({
            vertexShader: TerrainVertProgram,
            fragmentShader: TerrainFragProgram,
            side: THREE.FrontSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.pointProto = new THREE.ShaderMaterial({
            vertexShader: PointVertProgram,
            fragmentShader: DepthFragProgram,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.particleMeshProto = new ParticleMeshMaterial({
            vertexShader: ParticleMeshVertProgram,
            fragmentShader: ParticleMeshFragProgram,
            // ES 3.00 for gl_FragDepth, which the logarithmic depth writes.
            glslVersion: THREE.GLSL3,
            // Discs are billboarded in view-space XY; FrontSide culls them (normal +Z
            // faces away from the camera). DoubleSide keeps smoke/debris visible.
            side: THREE.DoubleSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.impostorProto = new THREE.ShaderMaterial({
            vertexShader: ImpostorVertProgram,
            fragmentShader: DepthFragProgram,
            side: THREE.DoubleSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
        this.treeBillboardProto = new THREE.ShaderMaterial({
            vertexShader: TreeBillboardVertProgram,
            fragmentShader: TreeBillboardFragProgram,
            side: THREE.DoubleSide,
            depthWrite: true,
            userData: {},
            uniforms: {}
        });
    }

    build(properties: SceneMaterialProperties): THREE.Material {
        const p = this.sanitiseProperties(properties);
        const data = this.buildData(p, this.palette);
        const material = this.cloneMaterial(p);
        material.depthWrite = p.depthWrite;
        material.userData = data;
        material.uniforms = this.buildUniforms(p);
        if (p.interior && data.shaded) {
            // The room itself: its faces are too big to be lit at their corners.
            (material.uniforms.uLamp.value as THREE.Vector2).setY(LampMode.PANELS_PER_PIXEL);
        }
        if ((p.type === SceneMaterialPrimitiveType.POINT || p.type === SceneMaterialPrimitiveType.LINE) && p.fadeM) {
            material.defines = { ...material.defines, POINT_FADE: '' };
            material.transparent = true;
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && p.railDetail) {
            material.transparent = true;
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && (p.opacity ?? 1) < 1) {
            material.transparent = true;
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && !p.river && p.vertexAlphaDither) {
            material.defines = { ...material.defines, VERTEX_ALPHA_DITHER: '' };
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && !p.river && p.instanceTones) {
            material.defines = { ...material.defines, INSTANCE_TONES: '' };
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && p.secondTone !== undefined) {
            material.defines = { ...material.defines, SECOND_TONE: '' };
            // A mesh without the attribute reads it as 0, whatever another
            // program left in that attribute slot.
            (material.defaultAttributeValues as Record<string, number[]>).secondTone = [0];
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && !p.shaded && p.lanePaint !== undefined) {
            (material.defaultAttributeValues as Record<string, number[]>).roadPaint = [0];
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && p.shaded && !p.terrain && p.vertexTones) {
            material.defines = { ...material.defines, VERTEX_TONES: '' };
        }
        if (p.type === SceneMaterialPrimitiveType.MESH && p.shaded && p.prominenceCut) {
            material.defines = { ...material.defines, PROMINENCE_CUT: '' };
        }
        if (p.snow) {
            material.defines = {
                ...material.defines, GROUND_SNOW: '',
                ...(p.lakeIce ? { LAKE_ICE: '' } : {}), ...(p.leafFall ? { LEAF_FALL: '' } : {}),
            };
        }
        if (!p.rawColor) {
            this.applyWaterTweak(p.category, material.uniforms as SceneMaterialUniforms);
        }
        this.register(material);
        return material;
    }

    /** A built material joins the live set: painted with the palette, fog and shading from now on. */
    private register(material: THREE.ShaderMaterial): void {
        this.materials.add(material);
        this.unpainted.push(material);
        if ((material.userData as SceneMaterialData).category === PaletteCategory.FX_FIRE) {
            this.fxFire.add(material);
        }
        // Tiles, trees and their materials come and go all flight long; the
        // set held on to every one of them, and setPalette walked them all.
        material.addEventListener('dispose', () => {
            this.materials.delete(material);
            this.fxFire.delete(material);
        });
    }

    /**
     * The same material under the ship's lamps rather than the sun
     * (SceneMaterialCommonProperties.interior), for a model whose materials
     * are shared with copies of it outdoors: an aircraft type parked in the
     * hangar is the same type the player flies. One copy per material, made
     * on first ask and kept while the material lives. A material that is not
     * one of ours, is lamp-lit already or is a particle's comes back as it is.
     * sunLit() is the way back.
     */
    lampLit(material: THREE.Material): THREE.Material {
        const src = material as THREE.ShaderMaterial;
        if (!this.canLightCopy(src)) return material;
        let copy = this.lampLitCopies.get(src);
        if (copy) return copy;
        copy = this.lightCopy(src, { interior: true });
        this.paint(copy, this.palette);
        this.lampLitCopies.set(src, copy);
        return copy;
    }

    /**
     * A copy of a sun-lit material lit by both the sun and the lamps, in the
     * share setLampMix() gives (0 all sun .. 1 all lamps): for a model in a
     * doorway between the hangar and the open air. Unlike lampLit()'s, the copy
     * is new on every call and belongs to the caller, who disposes of it once
     * done (when one light alone applies again); its light and colours are its
     * own and follow the time of day and the share. A material lampLit() or
     * lampMixed() could not copy comes back as it is.
     */
    lampMixed(material: THREE.Material, share: number): THREE.Material {
        const src = material as THREE.ShaderMaterial;
        if (!this.canLightCopy(src)) return material;
        const copy = this.lightCopy(src, { lampMix: share });
        this.paint(copy, this.palette);
        return copy;
    }

    /** True for a lampMixed() copy. */
    isLampMixed(material: THREE.Material): boolean {
        return (material.userData as SceneMaterialData).lampMix !== undefined;
    }

    /** A lampMixed() copy's share of the lamps' light (0 all sun .. 1 all lamps). */
    setLampMix(material: THREE.Material, share: number): void {
        const m = material as THREE.ShaderMaterial;
        const d = m.userData as SceneMaterialData;
        if (d.lampMix === undefined || d.lampMix === share) return;
        d.lampMix = share;
        this.paint(m, this.palette);
    }

    /** The sun-lit material a lampLit() or lampMixed() copy was made from; any other comes back as it is. */
    sunLit(material: THREE.Material): THREE.Material {
        return this.sunLitOriginals.get(material) ?? material;
    }

    /** One of ours, sun-lit, and not a particle's (whose colour ramp is shared). */
    private canLightCopy(src: THREE.ShaderMaterial): boolean {
        if (!this.materials.has(src)) return false;
        const d = src.userData as SceneMaterialData;
        return !d.interior && d.lampMix === undefined && !d.particles;
    }

    /**
     * A copy of `src` for another light, live from now on. It shares src's
     * uniforms (colour sliders, haze, cutaway, shade contrast), so a change to
     * those still reaches it; the colours paint() writes are its own. Gone
     * with src.
     */
    private lightCopy(src: THREE.ShaderMaterial, data: Partial<SceneMaterialData>): THREE.ShaderMaterial {
        const d = src.userData as SceneMaterialData;
        // Material.copy round-trips userData through JSON, and this one holds
        // the camera of its last refresh: lend it an empty one meanwhile.
        src.userData = {};
        let copy: THREE.ShaderMaterial;
        try {
            copy = src.clone();
        } finally {
            src.userData = d;
        }
        copy.userData = { ...d, ...data, __uniformFrame: undefined, __uniformCamera: undefined };
        copy.uniforms = { ...src.uniforms };
        for (const name of PAINTED_UNIFORMS) {
            const u = src.uniforms[name];
            if (u) copy.uniforms[name] = { value: copyUniformValue(u.value) };
        }
        // A model, not the room: lit by the hangar's panels where they reach.
        (copy.uniforms.uLamp?.value as THREE.Vector2 | undefined)?.setY(LampMode.PANELS);
        this.register(copy);
        this.sunLitOriginals.set(copy, src);
        const lit = copy;
        const withSrc = () => lit.dispose();
        src.addEventListener('dispose', withSrc);
        // A lampMixed() copy goes long before src: let go of it then.
        lit.addEventListener('dispose', () => src.removeEventListener('dispose', withSrc));
        return copy;
    }

    update(delta: number) {
        this.updateFxFire();
    }

    private updateFxFire() {
        // Steady two-tone fire. Previously this alternated the whole material
        // between FX_FIRE and FX_FIRE__B at 100Hz, which read as a harsh
        // orange/yellow flicker (most visibly on engine nozzles). Instead we set
        // both tones once and let the shader's ordered dither (colorDither) stipple
        // them per-pixel: a steady retro dither with no temporal flicker.
        const color = this.colorCache.getColor(PaletteColor(this.palette, PaletteCategory.FX_FIRE));
        const colorSecondary = this.colorCache.getColor(PaletteColor(this.palette, PaletteCategory.FX_FIRE__B));
        for (const m of this.fxFire) {
            const data = m.userData as SceneMaterialData & { afterburnerThrottleDriven?: boolean };
            if (data.afterburnerThrottleDriven) {
                continue;
            }
            const u = m.uniforms as SceneMaterialUniforms;
            u.color.value.copy(color);
            u.colorSecondary.value.copy(colorSecondary);
        }
    }

    private sanitiseProperties(properties: SceneMaterialProperties): SceneMaterialProperties {
        if (this.isFx(properties)) {
            return {
                ...properties,
                shaded: false,
                highp: undefined
            } as SceneMaterialProperties;
        }
        return { ...properties };
    }

    private buildData(properties: SceneMaterialProperties, palette: Palette): SceneMaterialData {
        const shaded = properties.type === SceneMaterialPrimitiveType.MESH && properties.shaded;
        return {
            shaded,
            shading: this.shading,
            category: properties.category,
            rawColor: properties.rawColor,
            tint: properties.tint,
            interior: properties.interior,
            depthWrite: properties.depthWrite,
            particles: properties.type === SceneMaterialPrimitiveType.PARTICLE_MESH,
            line: properties.type === SceneMaterialPrimitiveType.LINE,
            point: this.isPoint(properties),
            highp: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded && properties.highp || false,
            fog: this.fog,
            ...(shaded ? {
                clipBelowYAbs: typeof properties.clipBelowY === 'number' ? properties.clipBelowY : -1e30,
                terrain: properties.terrain,
                vertexTones: properties.vertexTones,
            } : {
                markCategories: this.markCategoriesOf(properties),
                secondTone: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                    ? properties.secondTone : undefined,
            }),
            ramp: (properties.type === SceneMaterialPrimitiveType.PARTICLE_MESH && (
                properties.category === PaletteCategory.FX_SMOKE
                || properties.category === PaletteCategory.FX_FIRE
            )) ? [
                this.colorCache.getColor(PaletteColor(palette, properties.category === PaletteCategory.FX_FIRE
                    ? PaletteCategory.FX_FIRE
                    : PaletteCategory.FX_SMOKE)).clone(),
                this.colorCache.getColor(PaletteColor(palette, properties.category === PaletteCategory.FX_FIRE
                    ? PaletteCategory.FX_FIRE__B
                    : PaletteCategory.FX_SMOKE__B)).clone(),
                this.colorCache.getColor(PaletteColor(palette, properties.category === PaletteCategory.FX_FIRE
                    ? PaletteCategory.FX_SMOKE
                    : PaletteCategory.FX_SMOKE__C)).clone(),
            ] : undefined,
        } as SceneMaterialData;
    }

    private categoryUsesColorDither(category: PaletteCategory): boolean {
        // Fire keeps a forced two-tone stipple in every shading mode.
        // Plane/ground shadows use alpha dither for semi-transparency instead.
        return category === PaletteCategory.FX_FIRE;
    }

    private colorDitherUniform(properties: SceneMaterialProperties): number {
        if (properties.colorDither === true) {
            return 1;
        }
        if (properties.colorDither === false) {
            return -1;
        }
        return this.categoryUsesColorDither(properties.category) ? 1 : 0;
    }

    private buildUniforms(properties: SceneMaterialProperties): SceneMaterialUniforms {
        return {
            ...{
                halfWidth: { value: 0 },
                halfHeight: { value: 0 },
                shadingType: { value: this.shading },
                color: { value: new THREE.Color(properties.rawColor ?? PaletteColor(this.palette, properties.category)) },
                colorSecondary: { value: new THREE.Color(properties.rawColor ?? PaletteColorShade(this.palette, properties.category)) },
                fogType: { value: this.fog },
                alphaDither: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        ? (properties.alphaDither ?? 0)
                        : 0,
                },
                overbright: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        ? (properties.overbright ?? 1)
                        : 1,
                },
                uGrazingHighlight: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        && properties.grazingHighlight
                        ? 1
                        : 0,
                },
                // Fire renders as a steady two-tone ordered dither (orange/yellow)
                // in every shading mode rather than a temporal colour flip.
                colorDither: {
                    value: this.colorDitherUniform(properties)
                },
                minPixels: {
                    value: properties.type === SceneMaterialPrimitiveType.PARTICLE_MESH
                        ? (properties.minPixels ?? 0)
                        : 0,
                },
                uPointSizePx: {
                    value: properties.type === SceneMaterialPrimitiveType.POINT ? (properties.sizePx ?? 1) : 1,
                },
                uPointSizeM: {
                    value: properties.type === SceneMaterialPrimitiveType.POINT ? (properties.sizeM ?? 0) : 0,
                },
                uPointMaxPx: {
                    value: properties.type === SceneMaterialPrimitiveType.POINT ? (properties.maxPx ?? 1) : 1,
                },
                uPointFadeM: {
                    value: new THREE.Vector2(...(properties.type === SceneMaterialPrimitiveType.POINT
                        || properties.type === SceneMaterialPrimitiveType.LINE
                        ? (properties.fadeM ?? [0, 0]) : [0, 0])),
                },
                uMinHalfPixels: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH
                        && !properties.shaded && properties.river
                        ? RIVER_MIN_HALF_PIXELS
                        : 0,
                },
                uMaxStretch: { value: RIVER_MAX_STRETCH },
                uRailPass: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        ? (properties.railDetail === 'rails' ? 2 : properties.railDetail === 'sleepers' ? 1 : 0)
                        : 0,
                },
                uRenderOrigin: { value: new THREE.Vector3() },
                // Reference (noon) forest colour, in the same colour space as the
                // palette's, so the tree shader can dim trunks by how much the
                // current palette's forest has darkened against it.
                uNoonForest: { value: new THREE.Color('#2f6b3c') },
                uMap: {
                    value: properties.type === SceneMaterialPrimitiveType.TREE_BILLBOARD
                        ? properties.map
                        : this.markingsOf(properties)?.map ?? null,
                },
                // A tree billboard's atlas layout, carried on its texture (see spriteAtlas.ts).
                uAtlasGrid: {
                    value: new THREE.Vector2(...atlasGridOf(
                        properties.type === SceneMaterialPrimitiveType.TREE_BILLBOARD ? properties.map : undefined)),
                },
                uLeafGain: {
                    value: properties.type === SceneMaterialPrimitiveType.TREE_BILLBOARD ? properties.leafGain ?? 1 : 1,
                },
                uMarkings: { value: this.markingsOf(properties) ? 1 : 0 },
                uPlates: { value: this.platesOf(properties) },
                uOpacity: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        ? (properties.opacity ?? 1) : 1,
                },
                uPlateShade: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        && properties.plates?.shade ? 1 : 0,
                },
                uSecondTone: { value: new THREE.Color() },
                uSecondToneShade: { value: new THREE.Color() },
                uMarkColorA: { value: this.markColor(properties, 0) },
                uMarkColorB: { value: this.markColor(properties, 1) },
                uMarkFade: {
                    value: new THREE.Vector2(
                        this.markingsOf(properties)?.fadeOutM ?? 0,
                        this.markingsOf(properties)?.fadeInM ?? 0),
                },
                uMaxFootprint: {
                    value: properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
                        ? (properties.maxFootprintM ?? 0) * (properties.footprintAcross ? -1 : 1)
                        : 0,
                },
                // Shared by reference: moving the sun (time of day) rewrites
                // these once and every material sees it.
                ...SUN_UNIFORMS,
                // Likewise the player's colour sliders, and the haze.
                ...COLOUR_ADJUST_UNIFORMS,
                ...HAZE_UNIFORMS,
            },
            ...(properties.type === SceneMaterialPrimitiveType.MESH && properties.shaded) ? {
                distance: { value: 0 },
                normalModelMatrix: { value: new THREE.Matrix3() },
                uShadeContrast: { value: 0 },
                // Its own share of the lamps' light (paint sets it), and the
                // lamps' frame, shared by reference like the sun's.
                uLamp: { value: new THREE.Vector2() },
                ...LAMP_UNIFORMS,
                clipBelowY: {
                    value: typeof properties.clipBelowY === 'number'
                        ? properties.clipBelowY
                        : -1e30,
                },
                ...(properties.terrain ? this.buildTerrainUniforms(properties.terrain) : {}),
                ...(properties.vertexTones ? this.buildVertexToneUniforms(properties.vertexTones) : {}),
                ...(properties.prominenceCut ? {
                    uProminencePerM: { value: 0 },
                    uProminenceRangeM: { value: 1e30 },
                } : {}),
            } : {
                vCameraPos: { value: new THREE.Vector3() },
                vCameraNormal: { value: new THREE.Vector3() },
                vCameraD: { value: 0 }
            },
            ...(properties.snow ? {
                uSnowTake: {
                    value: new THREE.Vector3(properties.snow.hiddenAtM, properties.snow.most,
                        properties.snow.mostSecond ?? properties.snow.most),
                },
                uWinterTake: { value: new THREE.Vector2(...(properties.snow.winter ?? [0, 0])) },
                ...SNOW_UNIFORMS,
            } : {}),
            // Shared by reference when cut away, like the sun's.
            ...(properties.type === SceneMaterialPrimitiveType.MESH && properties.cutaway
                ? CUTAWAY_UNIFORMS : noCutawayUniforms()),
        };
    }

    /** (plate length, plate width, pavement length, pavement width), or zero for none. */
    private platesOf(properties: SceneMaterialProperties): THREE.Vector4 {
        const p = properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
            ? properties.plates
            : undefined;
        return p === undefined
            ? new THREE.Vector4()
            : new THREE.Vector4(p.plateLengthM, p.plateWidthM, p.lengthM, p.widthM);
    }

    private markingsOf(properties: SceneMaterialProperties) {
        return properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded
            ? properties.markings
            : undefined;
    }

    private markCategoriesOf(properties: SceneMaterialProperties): [PaletteCategory, PaletteCategory] | undefined {
        if (properties.type === SceneMaterialPrimitiveType.MESH && !properties.shaded && properties.lanePaint !== undefined) {
            return [properties.lanePaint, properties.lanePaint];
        }
        return this.markingsOf(properties)?.categories;
    }

    private markColor(properties: SceneMaterialProperties, i: number): THREE.Color {
        const category = this.markCategoriesOf(properties)?.[i];
        return category === undefined
            ? new THREE.Color()
            : this.colorCache.getColor(PaletteColor(this.palette, category)).clone();
    }

    private buildTerrainUniforms(spec: TerrainMaterialSpec): Record<string, THREE.IUniform> {
        // Uniform arrays are fixed-length in GLSL, so both tables are padded to
        // the size the shader declares rather than to what this bake happens to
        // use. uSwatchCount is what stops the shader reading the padding.
        //
        // Both are flat rgb triples rather than Color/Vector3 arrays: three.js
        // uploads a numeric array as it is, but flattens an array of objects
        // into a fresh buffer at every material switch, which the terrain's
        // per-tile draws make hundreds of times a frame.
        const toneColors = new Float32Array(TERRAIN_TONE_COUNT * 3);
        for (let i = 0; i < TERRAIN_TONE_COUNT; i++) {
            const category = spec.toneCategories[i] ?? PaletteCategory.TERRAIN_DEFAULT;
            this.colorCache.getColor(PaletteColor(this.palette, category)).toArray(toneColors, i * 3);
        }
        // Raw sRGB, not through Color, and on purpose: THREE.Color decodes sRGB
        // to the linear working space, and the shader wants these in the space
        // the bake picked them in. See uSwatch in terrainVP.
        const swatches = new Float32Array(TERRAIN_SWATCH_COUNT * 3);
        for (let i = 0; i < TERRAIN_SWATCH_COUNT; i++) {
            srgbVector(spec.swatches[i]).toArray(swatches, i * 3);
        }
        const classTones = new Float32Array(TERRAIN_CLASS_COUNT);
        for (let i = 0; i < TERRAIN_CLASS_COUNT; i++) {
            classTones[i] = spec.classTones[i] ?? 0;
        }
        return {
            uTerrainMode: { value: 0 },
            uToneColor: { value: toneColors },
            uClassTone: { value: classTones },
            uSwatch: { value: swatches },
            uSwatchCount: { value: Math.min(spec.swatches.length, TERRAIN_SWATCH_COUNT) },
            uShadeSteps: { value: spec.shadeSteps },
            uShadeRange: { value: spec.shadeRange },
            uShadeWindow: { value: new THREE.Vector2(spec.shadeMid, spec.shadeSpread) },
            uRawLight: { value: new THREE.Vector3(1, 1, 1) },
            // Share of a land-use facet's Hybrid colour taken from its palette
            // tone; the rest is its sampled colour. See ConfigService.landuseBlend.
            uLanduseBlend: { value: LANDUSE_BLEND_DEFAULT },
            // The leaf dissolve, per tile, set per draw by the terrain
            // entity's tileBeforeRender. See lodReveal in terrainVP and
            // uDepthPush in logDepth.
            uLodFadeM: { value: 0 },
            uLodFadeCap: { value: 1 },
            uLodFills: { value: 0 },
            uLodUnder: { value: 0 },
            uDepthPush: { value: 0 },
            // Land-use regions by size; the entity sets the scale per
            // reconcile from the viewport. See LANDUSE_REVEAL_MIN_PX.
            uSizeRevealScale: { value: 0 },
            // The far cover texture, per tile, set per draw by
            // tileBeforeRender. The sampler always has *a* texture bound -
            // a lone no-data texel - so a draw without one is well-formed.
            uCoverTex: { value: this.noCoverTexture },
            uHasCoverTex: { value: 0 },
            uCoverEnabled: { value: 1 },
            uCoverEast: { value: new THREE.Vector3() },
            uCoverNorth: { value: new THREE.Vector3() },
            uCoverK: { value: 0 },
            uCoverFromM: { value: 0 },
            // A water texel's colour: the water mesh's, set with the tones.
            uCoverWater: { value: new THREE.Color() },
            // Shared by reference, like the sun's.
            ...SNOW_UNIFORMS,
        };
    }

    private buildVertexToneUniforms(tones: readonly PaletteCategory[]): Record<string, THREE.IUniform> {
        // Flat rgb triples for the same reason as uToneColor above.
        const u = {
            uVertexTone: { value: new Float32Array(VERTEX_TONE_COUNT * 3) },
            uVertexToneShade: { value: new Float32Array(VERTEX_TONE_COUNT * 3) },
            // Vertices with a colour of their own draw it while this is 1.
            uVertexRaw: { value: 1 },
            uRawLight: { value: new THREE.Vector3(1, 1, 1) },
        };
        this.fillVertexTones(tones, this.palette, u.uVertexTone.value, u.uVertexToneShade.value);
        return u;
    }

    private fillVertexTones(
        tones: readonly PaletteCategory[], palette: Palette, colors: Float32Array, shades: Float32Array,
    ) {
        for (let i = 0; i < VERTEX_TONE_COUNT; i++) {
            const category = tones[i] ?? tones[0];
            this.colorCache.getColor(PaletteColor(palette, category)).toArray(colors, i * 3);
            this.colorCache.getColor(PaletteColorShade(palette, category)).toArray(shades, i * 3);
        }
    }

    private isPoint(properties: SceneMaterialProperties): boolean {
        return properties.type === SceneMaterialPrimitiveType.POINT ||
            properties.category === PaletteCategory.SCENERY_SPECKLE ||
            properties.category === PaletteCategory.LIGHT_RED ||
            properties.category === PaletteCategory.LIGHT_GREEN ||
            properties.category === PaletteCategory.LIGHT_YELLOW ||
            properties.category === PaletteCategory.LIGHT_WHITE ||
            properties.category === PaletteCategory.LIGHT_BLUE;
    }

    private isFx(properties: SceneMaterialProperties): boolean {
        return properties.category.startsWith(PALETTE_FX_PREFIX);
    }

    private cloneMaterial(properties: SceneMaterialProperties): ShaderMaterial {
        if (this.isPoint(properties)) {
            return this.pointProto.clone();
        } else if (properties.type === SceneMaterialPrimitiveType.LINE) {
            return this.lineProto.clone();
        } else if (properties.type === SceneMaterialPrimitiveType.MESH) {
            if (properties.shaded) {
                return properties.terrain ? this.terrainProto.clone() : this.shadedProto.clone();
            } else if (properties.river) {
                return (properties.rail ? this.railProto
                    : properties.lanePaint !== undefined ? this.roadProto : this.riverProto).clone();
            } else if (properties.highp) {
                return this.highpFlatProto.clone();
            } else {
                return this.flatProto.clone();
            }
        } else if (properties.type === SceneMaterialPrimitiveType.PARTICLE_MESH) {
            return this.particleMeshProto.clone();
        } else if (properties.type === SceneMaterialPrimitiveType.IMPOSTOR) {
            return this.impostorProto.clone();
        } else if (properties.type === SceneMaterialPrimitiveType.TREE_BILLBOARD) {
            return this.treeBillboardProto.clone();
        }
        assertExpr(false, 'This should never happen');
    }

    /**
     * The palette lamp-lit materials take their palette colours from: the
     * noon one, the light of the ship's lamps. Applies at the next setPalette.
     */
    setInteriorPalette(palette: Palette): void {
        if (palette === this.interiorPalette) return;
        this.interiorPalette = palette;
        this.paintedPalette = undefined;
    }

    setPalette(palette: Palette) {
        this.palette = palette;
        SNOW_UNIFORMS.uSnowColor.value.copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.TERRAIN_SNOW)))
            .multiplyScalar(SNOW_BRIGHTNESS);
        const toPaint = palette === this.paintedPalette ? this.unpainted : this.materials;
        for (const m of toPaint) {
            this.paint(m, palette);
        }
        this.paintedPalette = palette;
        this.unpainted = [];
        this.updateFxFire();
    }

    /**
     * A palette colour (its shade with `shade`) under `mix` of the lamps: the
     * time of day's at 0, the lamps' full-light one (setInteriorPalette) at 1,
     * and in between the two mixed in linear light.
     */
    private litColor(palette: Palette, category: PaletteCategory, shade: boolean, mix: number, out: THREE.Color): THREE.Color {
        const of = (p: Palette) => this.colorCache.getColor(shade ? PaletteColorShade(p, category) : PaletteColor(p, category));
        if (mix <= 0) return out.copy(of(palette));
        if (mix >= 1) return out.copy(of(this.interiorPalette));
        return out.copy(of(palette)).lerp(of(this.interiorPalette), mix);
    }

    private paint(m: THREE.ShaderMaterial, palette: Palette): void {
        const d = m.userData as SceneMaterialData & { wingtipTrailDriven?: boolean };
        if (d.wingtipTrailDriven) {
            return;
        }
        const u = m.uniforms as SceneMaterialUniforms;
        const c = d.category;
        // Under the lamps, the colours at full light whatever the time of day.
        const mix = d.lampMix ?? (d.interior ? 1 : 0);
        if (!d.rawColor) {
            this.litColor(palette, c, false, mix, u.color.value);
            this.litColor(palette, c, true, mix, u.colorSecondary.value);
            if (d.tint) {
                u.color.value.multiply(_tint.fromArray(d.tint));
                u.colorSecondary.value.multiply(_tint);
            }
            this.applyWaterTweak(c, u);
        } else {
            // A raw colour opted out of the palette, so the blend above
            // never reaches it: a mod's camo used to stay at noon
            // brightness against a midnight landscape, lit or not. The
            // uniforms are linear light, which is what the factor is in,
            // so it multiplies straight in with no round trip. A palette
            // with no light (the showcase's) is full light, not "leave the
            // last palette's dimming in place".
            const raw = this.colorCache.getColor(d.rawColor);
            // Under artificial light it is the same colour day and night.
            const light = palette.light ?? [1, 1, 1];
            const lit = (k: number) => light[k] + (1 - light[k]) * mix;
            u.color.value.setRGB(raw.r * lit(0), raw.g * lit(1), raw.b * lit(2));
            u.colorSecondary.value.copy(u.color.value);
        }
        if (d.shaded && u.uLamp) {
            // The light's share; the shader works out the lamps' own.
            (u.uLamp.value as THREE.Vector2).setX(mix);
        }
        if (d.shaded && d.terrain) {
            // Two halves, matching what the modes are made of: the tone
            // table follows the blended palette like any authored colour,
            // and the imagery light factor is the raw-colour one above.
            const tones = u.uToneColor.value as Float32Array;
            for (let t = 0; t * 3 < tones.length; t++) {
                const category = d.terrain.toneCategories[t] ?? PaletteCategory.TERRAIN_DEFAULT;
                this.colorCache.getColor(PaletteColor(palette, category)).toArray(tones, t * 3);
            }
            const light = palette.light ?? [1, 1, 1];
            (u.uRawLight.value as THREE.Vector3).set(light[0], light[1], light[2]);
            const water = (u.uCoverWater.value as THREE.Color)
                .copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.TERRAIN_WATER)));
            adjustColourInPlace(water, this.waterTweak);
        }
        if (d.shaded && d.vertexTones) {
            this.fillVertexTones(d.vertexTones, palette, u.uVertexTone.value, u.uVertexToneShade.value);
            // Own colours opted out of the palette: the imagery light, as for terrain.
            const light = palette.light ?? [1, 1, 1];
            (u.uRawLight.value as THREE.Vector3).set(light[0], light[1], light[2]);
        }
        if (!d.shaded && d.secondTone !== undefined) {
            const second = { color: u.uSecondTone, colorSecondary: u.uSecondToneShade } as unknown as SceneMaterialUniforms;
            this.litColor(palette, d.secondTone, false, mix, second.color.value);
            this.litColor(palette, d.secondTone, true, mix, second.colorSecondary.value);
            this.applyWaterTweak(d.secondTone, second);
        }
        if (!d.shaded && d.markCategories) {
            this.litColor(palette, d.markCategories[0], false, mix, u.uMarkColorA.value);
            this.litColor(palette, d.markCategories[1], false, mix, u.uMarkColorB.value);
        }
        if (d.particles && d.ramp) {
            if (d.category === PaletteCategory.FX_SMOKE) {
                d.ramp[0].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_SMOKE)));
                d.ramp[1].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_SMOKE__B)));
                d.ramp[2].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_SMOKE__C)));
            } else if (d.category === PaletteCategory.FX_FIRE) {
                d.ramp[0].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_FIRE)));
                d.ramp[1].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_FIRE__B)));
                d.ramp[2].copy(this.colorCache.getColor(PaletteColor(palette, PaletteCategory.FX_SMOKE)));
            }
        }
    }

    /**
     * The player's water saturation and brightness. Water is a flat palette
     * colour drawn by the shader nearly every mesh shares, so it is adjusted
     * here, on the two colour uniforms, rather than in that shader.
     */
    setWaterTweak(tweak: ColourTweak) {
        this.waterTweak = { ...tweak };
        this.paintedPalette = undefined;
        this.setPalette(this.palette);
    }

    private applyWaterTweak(category: PaletteCategory, u: SceneMaterialUniforms) {
        if (category !== PaletteCategory.TERRAIN_WATER && category !== PaletteCategory.TERRAIN_SHALLOW_WATER) {
            return;
        }
        adjustColourInPlace(u.color.value, this.waterTweak);
        adjustColourInPlace(u.colorSecondary.value, this.waterTweak);
    }

    // This shouldn't be handled by the material system
    setFog(fog: FogQuality) {
        this.fog = fog;

        for (const m of this.materials) {
            const d = m.userData as SceneMaterialData;
            d.fog = this.fog;
            const u = m.uniforms as SceneMaterialUniforms;
            u.fogType.value = this.fog;
        }
    }

    // This shouldn't be handled by the material system
    setShadingType(shadingType: DisplayShading) {
        this.shading = shadingType;

        for (const m of this.materials) {
            const d = m.userData as SceneMaterialData;
            d.shading = shadingType;
            const u = m.uniforms as SceneMaterialUniforms;
            u.shadingType.value = shadingType;
        }
    }
}

/** `#rrggbb` to its raw 0..1 sRGB components, with no colour-space decode. */
function srgbVector(css: string | undefined): THREE.Vector3 {
    const hex = css?.trim().replace(/^#/, '') ?? '';
    if (hex.length !== 6) {
        return new THREE.Vector3(0, 0, 0);
    }
    const n = parseInt(hex, 16);
    if (Number.isNaN(n)) {
        return new THREE.Vector3(0, 0, 0);
    }
    return new THREE.Vector3(
        ((n >> 16) & 0xff) / 255,
        ((n >> 8) & 0xff) / 255,
        (n & 0xff) / 255,
    );
}

class ColorCache {
    private map: Map<string, THREE.Color> = new Map();

    constructor() { }

    getColor(css: string): THREE.Color {
        let c = this.map.get(css);
        if (!c) {
            c = new THREE.Color(css);
            this.map.set(css, c);
        }
        return c;
    }
}