import * as THREE from 'three';
import { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PaletteCategory, PaletteTime } from '../../config/palettes/palette';
import { assertIsDefined } from '../../utils/asserts';
import { isZero } from '../../utils/math';
import { SceneMaterialData, SceneMaterialManager, SceneMaterialPrimitiveType } from '../materials/materials';
import { updateUniforms } from '../utils';
import { aircraftPackStore, isPackUrl, parsePackUrl } from '../../state/aircraftPack';
import { SHADOW_ALPHA_DITHER, SHADOW_RENDER_ORDER } from '../entities/aircraftShadow';


/** The see-through figure's colour, and how much of it the stipple leaves out (xrayMaterial). */
const XRAY_COLOR = '#9fe0a0';
const XRAY_DITHER = 0.5;

export interface ModelLodLevel {
    flats: THREE.Object3D[];
    volumes: THREE.Object3D[];
};

export interface Model {
    lod: ModelLodLevel[];
    animations: THREE.AnimationClip[];
    maxSize: number;
    center: THREE.Vector3;
}

const LIB_PREFFIX = 'lib:';
export type ModelLoadedListener = (url: string, model: Model) => void;

// The GLASS fill is alpha-blended so the canopy reads as tinted glass
// rather than a hole.
const GLASS_COLOR = '#333333';
const GLASS_OPACITY = 0.65;
// Legacy mod imports tagged glass as the default import_mod.py hex instead of GLASS.
const LEGACY_GLASS_MATERIAL_NAMES = new Set(['GLASS', '#d1f7ff']);
/**
 * Faces meeting at more than this keep a hard edge under Gouraud shading:
 * the fuselage and intake facets blend, the thin edges of wings and tails
 * (top and bottom meeting at ~170 degrees) do not. The F-22's side panels
 * meet at around 90 degrees, so anything below that left Gouraud looking
 * the same as flat.
 */
const SMOOTH_SHADING_CREASE_RAD = THREE.MathUtils.degToRad(120);
/** uShadeContrast for Gouraud-shaded aircraft (0 standard ramp, 1 deepest). */
const SMOOTH_SHADING_CONTRAST = 1;
/** Reserved material token from import_mod.py for TCA collider meshes. */
const COLLISION_MATERIAL = 'COLLISION';

function isGlassMaterialName(matName: string): boolean {
    return LEGACY_GLASS_MATERIAL_NAMES.has(matName);
}

function isCollisionMaterialName(matName: string): boolean {
    return matName === COLLISION_MATERIAL;
}

/** Land/water flats must write depth so entities under the ground are occluded. */
function isTerrainCategory(category: PaletteCategory): boolean {
    return (category as string).startsWith('TERRAIN_');
}

function shouldDepthWrite(isFlat: boolean, category: PaletteCategory): boolean {
    return !isFlat || isTerrainCategory(category);
}

export interface ModelLibBuilder {
    readonly type: string;
    build(materials: SceneMaterialManager): Model;
}

enum RequestStatus {
    LOADING,
    COMPLETED,
    ERROR
}

interface ModelWrapper {
    model: Model;
    status: RequestStatus;
    pending: { model: Model; listener?: ModelLoadedListener }[];
}

export function modelMatchesPaletteTime(obj: THREE.Object3D, time: PaletteTime): boolean {
    const modelTime = obj.userData.time as string | undefined;
    return !modelTime || modelTime === time;
}

export enum ModelAnimation {
    ROTATE_UP = 'rotateUp'
}

export function modelHasAnim(obj: THREE.Object3D, type: ModelAnimation): boolean {
    const modelAnim = obj.userData.anim as ModelAnimation | undefined;
    return modelAnim !== undefined && modelAnim === type;
}

/** Inside of a lowpoly aircraft hull (drawn from the hull's back faces): near black. */
const LOWPOLY_INTERIOR_COLOR = '#262626';

export class ModelManager {

    private libBuilders: Map<string, ModelLibBuilder> = new Map();
    private models: Map<string, ModelWrapper> = new Map();
    private gltfLoader: GLTFLoader = new GLTFLoader();
    private smoothShading = false;

    constructor(private materials: SceneMaterialManager, libBuilders: ModelLibBuilder[]) {
        libBuilders.forEach(b => this.libBuilders.set(b.type, b));
    }

    getModel(url: string, listener?: ModelLoadedListener): Model {
        let modelWrapper = this.models.get(url);

        if (modelWrapper === undefined) {
            if (url.startsWith(LIB_PREFFIX)) {
                const libType = url.substring(LIB_PREFFIX.length);
                const builder = this.libBuilders.get(libType);
                assertIsDefined(builder, `"${libType}"`);
                modelWrapper = {
                    model: builder.build(this.materials),
                    status: RequestStatus.COMPLETED,
                    pending: []
                }
            } else if (isPackUrl(url)) {
                modelWrapper = {
                    model: this.empty(),
                    status: RequestStatus.LOADING,
                    pending: []
                };
                const { packId, path } = parsePackUrl(url);
                const pack = aircraftPackStore.get(packId);
                if (!pack) {
                    modelWrapper.status = RequestStatus.ERROR;
                    console.error(`Error loading "${url}": pack "${packId}" is not loaded`);
                } else {
                    const loader = new GLTFLoader(pack.createLoadingManager());
                    loader.load(
                        pack.getBlobUrl(path),
                        this.getLoadFn(url, modelWrapper),
                        undefined,
                        this.getErrorFn(url, modelWrapper),
                    );
                }
            } else {
                modelWrapper = {
                    model: this.empty(),
                    status: RequestStatus.LOADING,
                    pending: []
                }
                this.gltfLoader.load(url, this.getLoadFn(url, modelWrapper), undefined, this.getErrorFn(url, modelWrapper));
            }
            this.models.set(url, modelWrapper);
        }

        const newModel = this.empty();

        if (modelWrapper.status === RequestStatus.LOADING) {
            modelWrapper.pending.push({ model: newModel, listener: listener });
        } else if (modelWrapper.status === RequestStatus.COMPLETED) {
            this.copyTo(modelWrapper.model, newModel);
            if (listener) listener(url, newModel);
        }

        return newModel;
    }

    /** Drop cached models for a pack so a rebuilt archive is loaded fresh. */
    invalidatePack(packId: string): void {
        const prefix = `pack:${packId}/`;
        for (const url of [...this.models.keys()]) {
            if (url.startsWith(prefix)) {
                this.models.delete(url);
            }
        }
    }

    /**
     * Gouraud- or flat-shade aircraft. Clones share their source geometry and
     * material, so swapping the normal set (and the shade contrast that goes
     * with it) on the cached models restyles every aircraft already in the
     * scene as well as the ones loaded later.
     */
    setSmoothShading(on: boolean): void {
        this.smoothShading = on;
        for (const wrapper of this.models.values()) {
            for (const level of wrapper.model.lod) {
                for (const obj of [...level.flats, ...level.volumes]) {
                    if ('isMesh' in obj) {
                        ModelManager.applyShading(obj as THREE.Mesh, on);
                    }
                }
            }
        }
    }

    /** Resolves when the model at {@link url} has finished loading (no-op if cached). */
    waitForModel(url: string): Promise<void> {
        return new Promise((resolve) => {
            this.getModel(url, () => resolve());
        });
    }


    private getLoadFn(url: string, wrapper: ModelWrapper): (gltf: GLTF) => void {
        return (gltf: GLTF) => {
            wrapper.model = this.processModel(gltf, wrapper.model, url);
            wrapper.status = RequestStatus.COMPLETED;
            wrapper.pending.forEach(p => {
                this.copyTo(wrapper.model, p.model);
                if (p.listener) p.listener(url, p.model);
            });
            wrapper.pending = [];
        }
    }

    private getErrorFn(url: string, wrapper: ModelWrapper): (error: unknown) => void {
        return (error: unknown) => {
            wrapper.status = RequestStatus.ERROR;
            wrapper.pending = [];
            console.error(`Error loading "${url}":`, error);
        }
    }

    private processModel(gltf: GLTF, model: Model, url: string = ''): Model {
        const scenes = [...gltf.scenes].sort(this.sortingFn);
        const AABBox = new THREE.Box3();
        const worldAABB = new THREE.Box3();
        const isShadowModel = ModelManager.isShadowModelUrl(url);
        const isKuzModel = ModelManager.isKuzModelUrl(url);
        const isAircraftModel = ModelManager.isAircraftModelUrl(url);
        model.lod = scenes.map(scene => {
            const level: ModelLodLevel = {
                flats: [],
                volumes: []
            };
            // Bake ancestor transforms before extracting meshes — LODHelper
            // reparents each mesh into a fresh group, which would otherwise drop
            // rotations on intermediate Groups (e.g. kuz carrier's 90° X tilt).
            scene.updateWorldMatrix(true, true);
            scene.traverse(child => {
                if ('isGroup' in child) return;
                const obj = child as THREE.Mesh | THREE.LineSegments | THREE.Points;
                if (!obj.geometry) return;

                const srcMat = ('material' in obj && obj.material && !Array.isArray(obj.material))
                    ? (obj.material as THREE.Material)
                    : undefined;
                const matName = srcMat?.name ?? '';
                const isCollision = isCollisionMaterialName(matName)
                    || ModelManager.isCollisionModelUrl(url);
                if (isCollision) {
                    // Keep the mesh in the loaded graph for debugging, but never draw it.
                    obj.visible = false;
                    return;
                }

                if ('isMesh' in obj) {
                    obj.geometry = ModelManager.withFaceNormals(obj.geometry);
                }

                // A glTF node with several materials loads as a Group of one mesh per primitive;
                // the meshes are flattened out of it here, so keep the node's name for the
                // animation clips that target it (LODHelper.createActions).
                const parent = obj.parent;
                if (parent && parent !== scene && 'isGroup' in parent && parent.name && parent.name !== obj.name
                    && parent.children.every(c => 'isMesh' in c)) {
                    obj.userData.animNode = parent.name;
                }
                obj.matrix.copy(obj.matrixWorld);
                obj.matrix.decompose(obj.position, obj.quaternion, obj.scale);
                if (isShadowModel && obj.position.y !== 0) {
                    // A shadow lies where it is placed (aircraftShadow.ts): builders
                    // that shift every node by the airframe's origin (lp_yak44 +0.84 m,
                    // lp_ka29 -1.48 m) leave it hovering or sunk under the ground.
                    // Keep the planform's x/z, drop the height.
                    obj.position.y = 0;
                    obj.matrix.compose(obj.position, obj.quaternion, obj.scale);
                }
                obj.matrixAutoUpdate = true;

                obj.geometry.computeBoundingBox();
                obj.onBeforeRender = updateUniforms;

                const localAABB = obj.geometry.boundingBox;
                assertIsDefined(localAABB);
                worldAABB.copy(localAABB).applyMatrix4(obj.matrix);
                AABBox.union(worldAABB);

                // Flats are ground-aligned (zero thickness in world Y).
                const isFlat = isZero(worldAABB.max.y || 0.0) && isZero(worldAABB.min.y || 0.0);
                if (isFlat) {
                    level.flats.push(obj);
                } else {
                    obj.geometry.rotateY(0.0001); //! HACK: Fixes issue dithering axis-aligned triangles
                    level.volumes.push(obj);
                }

                if ('isMesh' in obj) {
                    if (isShadowModel) {
                        // Imported packs historically tagged shadows VEHICLE_PLANE_GREY;
                        // always map *_shadow models to a black alpha-stippled silhouette.
                        obj.material = this.materials.build({
                            type: SceneMaterialPrimitiveType.MESH,
                            category: PaletteCategory.SCENERY_TREE_SHADOW,
                            shaded: false,
                            depthWrite: false,
                            colorDither: false,
                            alphaDither: SHADOW_ALPHA_DITHER,
                        });
                        // Stippled, not blended: transparent only to be
                        // queued after the runway paint (SHADOW_RENDER_ORDER).
                        obj.material.transparent = true;
                        obj.renderOrder = SHADOW_RENDER_ORDER;
                    } else if (isGlassMaterialName(matName)) {
                        obj.material = this.materials.build({
                            type: SceneMaterialPrimitiveType.MESH,
                            category: PaletteCategory.GLASS,
                            rawColor: GLASS_COLOR,
                            shaded: false,
                            opacity: GLASS_OPACITY,
                            depthWrite: false,
                            grazingHighlight: true,
                        });
                        (obj.material as THREE.ShaderMaterial).side = THREE.DoubleSide;
                        // The pilot figure is placed under the canopy glass (pilotFit.ts).
                        obj.userData.glass = true;
                    } else {
                        // '_prop' after it: furniture, never cut away (see propColorName).
                        const prop = ModelManager.propColorName(matName);
                        // 'IN' ahead of a colour name: under artificial light (see interiorColorName).
                        const interior = ModelManager.interiorColorName(prop ?? matName);
                        const colorName = interior ?? prop ?? matName;
                        const glow = ModelManager.glowColorFor(colorName);
                        const rawColor = glow ?? ModelManager.rawColorFor(colorName);
                        let category = rawColor
                            ? PaletteCategory.VEHICLE_PLANE_GREY
                            : ModelManager.paletteCategoryOrFallback(matName);
                        // Kuz hull exports as building metal (light grey); use navy
                        // engine charcoal so the carrier reads darker at sea.
                        if (isKuzModel && category === PaletteCategory.SCENERY_BUILDING_METAL) {
                            category = PaletteCategory.VEHICLE_PLANE_ENGINE;
                        }
                        obj.material = this.materials.build({
                            type: SceneMaterialPrimitiveType.MESH,
                            category,
                            rawColor,
                            // Glow colours (light panels) ignore the sun: always full colour.
                            shaded: !isFlat && glow === undefined,
                            depthWrite: shouldDepthWrite(isFlat, category),
                            // Hide kuz hull below sea level (opaque water alone cannot occlude it).
                            ...(isKuzModel && !isFlat ? { clipBelowY: 0.05 } : {}),
                            cutaway: isKuzModel && prop === undefined,
                            interior: interior !== undefined,
                        });
                        // Mod imports and textured scenery often need both sides
                        // (original glTF doubleSided, or #rrggbb raw-color meshes).
                        if (matName.endsWith('_1s')) {
                            (obj.material as THREE.ShaderMaterial).side = THREE.FrontSide;
                        } else if (rawColor || srcMat?.side === THREE.DoubleSide) {
                            (obj.material as THREE.ShaderMaterial).side = THREE.DoubleSide;
                        }
                        if (isAircraftModel && !isFlat) {
                            const mesh = obj as THREE.Mesh;
                            mesh.geometry = ModelManager.withSmoothNormals(mesh.geometry);
                            ModelManager.applyShading(mesh, this.smoothShading);
                        }
                        if (isAircraftModel && !isFlat && rawColor && ModelManager.isLowpolyHull(obj)
                            // Single-face parts: their back is their other side, a dark copy would z-fight.
                            && !matName.endsWith('_2s')) {
                            // A lowpoly hull has no inner skin: seen through the glazing, its
                            // inside is the same faces drawn from behind, in a dark interior colour.
                            (obj.material as THREE.ShaderMaterial).side = THREE.FrontSide;
                            const mesh = obj as THREE.Mesh;
                            const inside = new THREE.Mesh(mesh.geometry, this.materials.build({
                                type: SceneMaterialPrimitiveType.MESH,
                                category: PaletteCategory.VEHICLE_PLANE_GREY,
                                rawColor: LOWPOLY_INTERIOR_COLOR,
                                shaded: false,
                                depthWrite: shouldDepthWrite(false, PaletteCategory.VEHICLE_PLANE_GREY),
                            }));
                            (inside.material as THREE.ShaderMaterial).side = THREE.BackSide;
                            inside.name = `${mesh.name}_Inside`;
                            inside.position.copy(mesh.position);
                            inside.quaternion.copy(mesh.quaternion);
                            inside.scale.copy(mesh.scale);
                            inside.onBeforeRender = updateUniforms;
                            level.volumes.push(inside);
                        }
                    }
                } else if ('isLineSegments' in child) {
                    const lineCategory = isShadowModel
                        ? PaletteCategory.SCENERY_TREE_SHADOW
                        : ModelManager.paletteCategoryOrFallback(
                            (obj.material as THREE.LineBasicMaterial).name);
                    obj.material = this.materials.build({
                        type: SceneMaterialPrimitiveType.LINE,
                        category: lineCategory,
                        depthWrite: shouldDepthWrite(isFlat, lineCategory)
                    });
                } else if ('isPoints' in child) {
                    const pointCategory = isShadowModel
                        ? PaletteCategory.SCENERY_TREE_SHADOW
                        : ModelManager.paletteCategoryOrFallback(
                            (obj.material as THREE.PointsMaterial).name);
                    obj.material = this.materials.build({
                        type: SceneMaterialPrimitiveType.POINT,
                        category: pointCategory,
                        depthWrite: shouldDepthWrite(isFlat, pointCategory)
                    });
                }
            });

            level.flats.sort(this.sortingFn);
            level.volumes.sort(this.sortingFn);
            return level;
        });
        model.animations = gltf.animations;
        model.maxSize = Math.max(...AABBox.getSize(new THREE.Vector3()).toArray());
        AABBox.getCenter(model.center);
        return model;
    }

    /**
     * Mod imports export every vertex normal as straight up, which lights all
     * faces alike. Where that is the case, give each face its own normal.
     */
    private static withFaceNormals(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
        const normal = geometry.getAttribute('normal');
        if (normal) {
            let allUp = true;
            for (let i = 0; i < normal.count && allUp; i++) {
                allUp = Math.abs(normal.getX(i)) < 1e-3 && normal.getY(i) > 0.999 && Math.abs(normal.getZ(i)) < 1e-3;
            }
            if (!allUp) {
                return geometry;
            }
        }
        const flat = geometry.index ? geometry.toNonIndexed() : geometry;
        flat.computeVertexNormals();
        return flat;
    }

    /**
     * Keeps the geometry's own (flat) normals and adds a creased, averaged set
     * beside them for Gouraud shading; {@link applyShading} picks one. Both
     * sets need one vertex per corner, so an indexed mesh is expanded first.
     */
    private static withSmoothNormals(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
        const expanded = geometry.index ? geometry.toNonIndexed() : geometry;
        if (!expanded.getAttribute('normal')) {
            expanded.computeVertexNormals();
        }
        expanded.computeBoundingBox();
        expanded.userData.flatNormal = expanded.getAttribute('normal');
        expanded.userData.smoothNormal = toCreasedNormals(expanded.clone(), SMOOTH_SHADING_CREASE_RAD)
            .getAttribute('normal');
        return expanded;
    }

    /**
     * Flat normals and the standard light ramp, or smooth normals and a deeper
     * one: on a faceted airframe a Gouraud gradient under the standard ramp is
     * too faint to see.
     */
    private static applyShading(mesh: THREE.Mesh, smooth: boolean): void {
        const geometry = mesh.geometry;
        const normal = (smooth ? geometry.userData.smoothNormal : geometry.userData.flatNormal) as
            THREE.BufferAttribute | undefined;
        if (!normal) return;
        if (geometry.getAttribute('normal') !== normal) {
            geometry.setAttribute('normal', normal);
        }
        const contrast = (mesh.material as THREE.ShaderMaterial).uniforms?.uShadeContrast;
        if (contrast) {
            contrast.value = smooth ? SMOOTH_SHADING_CONTRAST : 0;
        }
    }

    /** True for flyable aircraft: built-in F-22 / F-14 / Su-33 parts and every aircraft pack asset. */
    private static isAircraftModelUrl(url: string): boolean {
        return isPackUrl(url) || /(^|\/)(f(22|14)|su33d)[^/]*\.(gltf|glb)(\?|#|$)/i.test(url);
    }

    /** True for flyable-aircraft ground-shadow assets (`*_shadow.gltf` / `.glb`). */
    private static isShadowModelUrl(url: string): boolean {
        const path = isPackUrl(url) ? parsePackUrl(url).path : url;
        return /_shadow\.(gltf|glb)(\?|#|$)/i.test(path);
    }

    /** True for a carrier hull (`kuz.glb`, `ulyanovsk.glb`). */
    private static isKuzModelUrl(url: string): boolean {
        const path = isPackUrl(url) ? parsePackUrl(url).path : url;
        return /(^|\/)(kuz|ulyanovsk)\.(gltf|glb)(\?|#|$)/i.test(path);
    }

    /** True for flyable-aircraft collider assets (`*_collision.gltf` / `.glb`). */
    private static isCollisionModelUrl(url: string): boolean {
        const path = isPackUrl(url) ? parsePackUrl(url).path : url;
        return /_collision\.(gltf|glb)(\?|#|$)/i.test(path);
    }

    private sortingFn(a: THREE.Object3D, b: THREE.Object3D) {
        return parseInt(a.name.charAt(0)) - parseInt(b.name.charAt(0));
    }

    /**
     * Material names shaped like '#rrggbb' carry a literal colour (models that
     * bring their own per-polygon palette, e.g. an imported mod) rather than a
     * PaletteCategory. Returns the CSS colour, or undefined for category names.
     */
    /** The lowpoly builder's hull: its body mesh ('0_Body…') and the cabin door panel. */
    private static isLowpolyHull(obj: THREE.Object3D): boolean {
        return /^0_Body|_CabinDoor/.test(obj.name || obj.parent?.name || '');
    }

    private static rawColorFor(name: string): string | undefined {
        // '#rrggbb_2s': a single-face part (a lowpoly missile fin), same colour, drawn from both sides.
        // '#rrggbb_1s': drawn from the front only, for models built to be back-face culled (blender/flanker_import).
        const m = /^(#[0-9a-fA-F]{6})(?:_[12]s)?$/.exec(name);
        return m ? m[1] : undefined;
    }

    /**
     * A see-through tint for a figure hidden behind something (the pilot on
     * foot, pilotWalker.ts): drawn only where something nearer already is, as
     * a flat stipple, the same colour whatever the light. Front faces only:
     * they alone cover the closed figure's silhouette, and its back faces,
     * the far side of the body, would lie deeper behind the near side than
     * the copy is pulled forward, and show through it (a far arm as a patch
     * on the hip). Stippled rather than blended: however many layers of the
     * figure overlap, a pixel is the tint or not, so it reads as one
     * silhouette with nothing of its inside showing. One, shared.
     */
    xrayMaterial(): THREE.Material {
        if (!this.xray) {
            const m = this.materials.build({
                type: SceneMaterialPrimitiveType.MESH,
                category: PaletteCategory.VEHICLE_PILOT_HELMET,
                rawColor: XRAY_COLOR,
                shaded: false,
                depthWrite: false,
                alphaDither: XRAY_DITHER,
            });
            m.depthFunc = THREE.GreaterDepth;
            m.side = THREE.FrontSide;
            this.xray = m;
        }
        return this.xray;
    }

    private xray: THREE.Material | undefined;

    /** Cloth of `colour` ('#rrggbb'), the crew's dress: under the ship's lamps (`lamps`) or in the sun out on deck. One per colour and light, shared. */
    clothMaterial(colour: string, lamps = true): THREE.Material {
        const key = lamps ? colour : `sun ${colour}`;
        let m = this.cloth.get(key);
        if (!m) {
            const sun = this.materials.build({
                type: SceneMaterialPrimitiveType.MESH,
                category: PaletteCategory.VEHICLE_PILOT_SUIT,
                rawColor: colour,
                shaded: true,
                depthWrite: true,
            });
            m = lamps ? this.materials.lampLit(sun) : sun;
            this.cloth.set(key, m);
        }
        return m;
    }

    private readonly cloth = new Map<string, THREE.Material>();

    /**
     * Gives `model` its own copies of its materials of `category`, tinted by
     * `tint` (linear RGB the palette colour is multiplied by): one figure's
     * look (a pilot's suit) without touching the others made from the same file.
     */
    tintModel(model: Model, category: PaletteCategory, tint: readonly [number, number, number]): void {
        const copies = new Map<THREE.Material, THREE.Material>();
        for (const level of model.lod) {
            for (const obj of [...level.flats, ...level.volumes]) {
                const mesh = obj as THREE.Mesh;
                if (!mesh.isMesh || Array.isArray(mesh.material)) continue;
                const m = mesh.material as THREE.ShaderMaterial;
                const d = m.userData as SceneMaterialData;
                if (d?.category !== category || d.rawColor) continue;
                let copy = copies.get(m);
                if (!copy) {
                    copy = this.materials.build({
                        type: SceneMaterialPrimitiveType.MESH,
                        category,
                        shaded: d.shaded,
                        depthWrite: d.depthWrite,
                        interior: d.interior,
                        tint,
                    });
                    copy.side = m.side;
                    copies.set(m, copy);
                }
                mesh.material = copy;
            }
        }
    }

    /**
     * This copy of a loaded model lit by the ship's lamps, the sun, or both:
     * `share` is the lamps' part, 0 all sun .. 1 all lamps. Its meshes swap
     * to copies of their materials for that light (SceneMaterialManager
     * lampLit, lampMixed); the materials it shares with every other copy from
     * the same file are left as they are, so an aircraft parked in the hangar
     * changes and the same type flying outside does not. In between, each
     * mesh has a copy of its own, let go again once one light alone applies.
     * Its parts' own children (a figure's x-ray copies) are not its meshes.
     */
    setLampShare(model: Model, share: number): void {
        const m = this.materials;
        const swap = (current: THREE.Material): THREE.Material => {
            const sun = m.sunLit(current);
            let next: THREE.Material;
            if (share <= 0) {
                next = sun;
            } else if (share >= 1) {
                next = m.lampLit(sun);
            } else if (m.isLampMixed(current)) {
                m.setLampMix(current, share);
                next = current;
            } else {
                next = m.lampMixed(sun, share);
            }
            if (next !== current && m.isLampMixed(current)) current.dispose();
            return next;
        };
        for (const level of model.lod) {
            for (const obj of [...level.flats, ...level.volumes]) {
                const mesh = obj as THREE.Mesh;
                if (!mesh.isMesh || !mesh.material) continue;
                mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
            }
        }
    }

    /**
     * '<colour name>_prop': free-standing furniture (the ready room's chairs,
     * tables, urn), drawn whole by the on-foot cutaway (cutaway.ts) rather
     * than sliced with the walls when it stands in front of the camera. The
     * name without the suffix, or undefined.
     */
    private static propColorName(name: string): string | undefined {
        const m = /^(.+)_prop$/.exec(name);
        return m ? m[1] : undefined;
    }

    /**
     * 'IN#rrggbb' or 'INGLOW#rrggbb': that colour name, on a face under
     * artificial light (the carrier's hangar and ready room), which neither the
     * sun nor the time of day reaches. The name without the prefix, or undefined.
     */
    private static interiorColorName(name: string): string | undefined {
        const m = /^IN((?:GLOW)?#[0-9a-fA-F]{6}(?:_2s)?)$/.exec(name);
        return m ? m[1] : undefined;
    }

    /**
     * Material names shaped like 'GLOW#rrggbb' are drawn in that colour unshaded
     * (lamps, light panels: lit from inside, so the sun must not darken them).
     */
    private static glowColorFor(name: string): string | undefined {
        const m = /^GLOW(#[0-9a-fA-F]{6})$/.exec(name);
        return m ? m[1] : undefined;
    }

    /** Map a glTF material name to a PaletteCategory; unknown names fall back. */
    private static paletteCategoryOrFallback(name: string): PaletteCategory {
        const values = Object.values(PaletteCategory) as string[];
        if (values.includes(name)) {
            return name as PaletteCategory;
        }
        return PaletteCategory.VEHICLE_PLANE_GREY;
    }

    private empty(): Model {
        return { lod: [], animations: [], maxSize: 0, center: new THREE.Vector3() };
    }

    private copyTo(src: Model, dst: Model) {
        dst.lod = src.lod.map(level => ({
            flats: level.flats.map(obj => this.cloneObj(obj)),
            volumes: level.volumes.map(obj => this.cloneObj(obj))
        }));
        dst.animations = src.animations; // No need to copy the clips
        dst.maxSize = src.maxSize;
        dst.center.copy(src.center);
    }

    private cloneObj(obj: THREE.Object3D): THREE.Object3D {
        const o = obj.clone();
        // A builder's own hook (which must call updateUniforms itself) survives
        // the clone when it says so; everything else gets the plain refresh.
        o.onBeforeRender = (obj.onBeforeRender as { keepOnClone?: boolean }).keepOnClone
            ? obj.onBeforeRender
            : updateUniforms;
        return o;
    }
}
