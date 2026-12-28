/**
 * The Kuznetsov's deck paint, lights and Luna landing sight, riding with the
 * ship. Built once from the hull's own triangles (the collision bake of
 * kuz.glb), so a re-export of the hull keeps the paint on it.
 *
 * Also the hands of the ready room's wall clock, at the sim's local time
 * (carrierReadyRoomClock.ts), and what the Ulyanovsk's command room's glass
 * reflects (commandRoomGlass.ts).
 *
 * Draws in EntityFX, after the carrier's volumes: the paint is unlit, does
 * not write depth and sits PAINT_LIFT_M above the deck, the way runway paint
 * sits on pavement. Thin lines go at a distance where they would only sparkle.
 */
import { IS_ULYANOVSK } from '../../state/activeCarrier';
import * as THREE from 'three';
import { Palette, PaletteCategory, PaletteTime } from '../../config/palettes/palette';
import { CanvasPainter } from '../../render/screen/canvasPainter';
import { attachToRenderList } from '../../render/renderList';
import { SceneMaterialManager, SceneMaterialPrimitiveType } from '../materials/materials';
import { updateUniforms } from '../utils';
import { Entity } from '../entity';
import { Scene, SceneLayers } from '../scene';
import { ArrestorCarrierPose } from './arrestorCables';
import { DeckPaint, carrierDeckMarkings } from './carrierDeckMarkings';
import { CarrierDeckSurface } from './carrierDeckSurface';
import { buildCarrierLights } from './carrierLights';
import { buildLuna } from './carrierLuna';
import { ReadyRoomClockHands } from './carrierReadyRoomClock';
import { CommandRoomGlass } from './commandRoomGlass';
import { SUN_STATE } from '../materials/shaders/sun';

/** Paint above the deck plane (m), as runway paint above pavement. */
const PAINT_LIFT_M = 0.04;
/** Line paint is dropped where a pixel spans more than this (m) across the view: beyond ~2 km. */
const PAINT_MAX_FOOTPRINT_M = 2;
/** Beyond this the whole deck set is not drawn (the lights fade out sooner on their own). */
const DRAW_RANGE_M = 25000;

const PAINT_STYLE: Record<DeckPaint, { category: PaletteCategory; rawColor?: string; far?: boolean }> = {
    white: { category: PaletteCategory.SCENERY_BASE_RUNWAY_LINES },
    yellow: { category: PaletteCategory.SCENERY_FIELD_YELLOW },
    red: { category: PaletteCategory.SCENERY_BUILDING_METAL_RED },
    dark: { category: PaletteCategory.SCENERY_TREE_SHADOW, rawColor: '#1c1d20' },
    lip: { category: PaletteCategory.SCENERY_BUILDING_METAL_WHITE, far: true },
    /** The lift frames: a darker, browner yellow, as the platforms' border in kuz.glb. */
    lift: { category: PaletteCategory.SCENERY_FIELD_YELLOW, rawColor: '#8a6a2c' },
};

export class CarrierDeckEntity implements Entity {
    readonly tags: string[] = [];
    enabled = true;

    private readonly root = new THREE.Object3D();
    private readonly night = new THREE.Group();
    private readonly anchor = new THREE.Vector3();
    private readonly clock: ReadyRoomClockHands;
    private readonly glass?: CommandRoomGlass;

    constructor(
        materials: SceneMaterialManager,
        private readonly getCarrierPose: () => ArrestorCarrierPose,
        hullTriangles: ArrayLike<number>,
    ) {
        const deck = new CarrierDeckSurface(hullTriangles);
        // The Ulyanovsk shows her model as it is: no paint or deck lights
        // drawn over it by the sim, only the Luna and the ready room clock's hands.
        const drawn = !IS_ULYANOVSK;
        for (const [paint, xz] of drawn ? carrierDeckMarkings() : []) {
            const soup = deck.drape(xz, PAINT_LIFT_M);
            if (soup.length === 0) continue;
            const style = PAINT_STYLE[paint];
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(soup), 3));
            geometry.computeBoundingSphere();
            const material = materials.build({
                type: SceneMaterialPrimitiveType.MESH,
                category: style.category,
                rawColor: style.rawColor,
                shaded: false,
                depthWrite: false,
                maxFootprintM: style.far ? undefined : PAINT_MAX_FOOTPRINT_M,
                footprintAcross: true,
            });
            (material as THREE.ShaderMaterial).side = THREE.DoubleSide;
            const mesh = new THREE.Mesh(geometry, material);
            mesh.name = 'carrierPaint:' + paint;
            mesh.onBeforeRender = updateUniforms;
            mesh.frustumCulled = false;
            this.root.add(mesh);
        }

        if (drawn) {
            for (const o of buildCarrierLights(deck, materials)) this.night.add(o);
        }
        for (const o of buildLuna(materials)) this.root.add(o);
        this.root.add(this.night);
        this.clock = new ReadyRoomClockHands(materials);
        this.root.add(this.clock.object);
        if (IS_ULYANOVSK) {
            this.glass = new CommandRoomGlass();
            this.root.add(this.glass.object);
        }
        this.anchor.set(0, 14, 0);
        this.syncRoot();
    }

    private syncRoot(): void {
        const pose = this.getCarrierPose();
        this.root.position.copy(pose.position as THREE.Vector3);
        if (pose.quaternion) {
            this.root.quaternion.copy(pose.quaternion);
        } else {
            this.root.quaternion.identity();
        }
        this.root.updateMatrixWorld(true);
    }

    init(_scene: Scene): void {
        //
    }

    update(_delta: number): void {
        this.syncRoot();
    }

    render3D(
        _targetWidth: number,
        _targetHeight: number,
        camera: THREE.Camera,
        lists: Map<string, THREE.Scene>,
        palette: Palette,
    ): void {
        this.syncRoot();
        const at = this.root.localToWorld(this.anchor.set(0, 14, 0));
        if (camera.position.distanceTo(at) > DRAW_RANGE_M) return;
        this.night.visible = palette.time === PaletteTime.NIGHT;
        this.clock.setHours(SUN_STATE.hours);
        this.glass?.update(camera, this.root);
        const list = lists.get(SceneLayers.EntityFX);
        if (list) {
            attachToRenderList(list, this.root);
        }
    }

    render2D(
        _targetWidth: number,
        _targetHeight: number,
        _camera: THREE.Camera,
        _lists: Set<string>,
        _painter: CanvasPainter,
        _palette: Palette,
    ): void {
        //
    }
}
