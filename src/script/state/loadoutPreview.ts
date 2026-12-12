import * as THREE from 'three';
import { Palette } from '../config/palettes/palette';
import { CanvasPainter } from '../render/screen/canvasPainter';
import { FlyableAircraftDef } from '../scene/entities/aircraftDef';
import { StaticAircraft } from '../scene/entities/carrierParkedAircraft';
import { Entity } from '../scene/entity';
import { ModelManager } from '../scene/models/models';
import { Scene } from '../scene/scene';
import { FrameShift } from '../terrain/geodesy';
import { UP } from '../utils/math';
import { Pylon, pylonsOf } from '../weapons/pylons';
import { StoresRack } from '../weapons/storesRack';

/** Drag: degrees of orbit per pixel. */
const ORBIT_DEG_PER_PX = 0.3;
const PITCH_MIN_DEG = -85;
/** Not below the runway. */
const PITCH_MAX_DEG = 85;
/** Wheel: zoom factor per 100 px. */
const WHEEL_ZOOM_PER_100PX = 1.15;
/**
 * Start below and ahead of the nose, looking up and back at it: about two
 * thirds underside, one third front, the nose at the top of the screen.
 */
const START_PITCH_DEG = 60;
/** Round each pylon point, for the store under it and its number (m). */
const PYLON_MARGIN_M = 0.8;

export interface PreviewPose {
    /** Aircraft origin, scene metres. */
    position: THREE.Vector3;
    /** Scene heading (headingForward). */
    heading: number;
}

/**
 * The mission editor's loadout view: the selected flight's aircraft standing
 * still at its start, on its runway or in the air there, with its stores, in
 * the game's own scene; a camera orbits it (drag) and closes in (wheel). The
 * pylons carry their numbers, the one picked in the panel lit.
 *
 * The game draws the scene through {@link cameraPose} while {@link active};
 * the map is paused meanwhile (game.ts setLoadoutPreview).
 */
export class LoadoutPreview implements Entity {
    readonly tags: string[] = [];
    enabled = false;

    private aircraft: StaticAircraft | undefined;
    private readonly rack: StoresRack;
    private pylons: Pylon[] = [];
    private readonly position = new THREE.Vector3();
    private readonly quaternion = new THREE.Quaternion();
    private readonly target = new THREE.Vector3();
    private readonly _v = new THREE.Vector3();
    /** Camera bearing round the aircraft, relative to its nose (deg), its pitch (deg) and distance (m). */
    private orbitDeg = 0;
    private pitchDeg = START_PITCH_DEG;
    /** Wheel zoom on top of the distance that frames the pylons; 1 frames them. */
    private zoom = 1;
    /** Where the camera looks: the middle of the pylons, body frame. */
    private readonly centre = new THREE.Vector3();
    /** Radius round {@link centre} that must stay in view (m). */
    private reachM = 8;
    /** The aircraft's scene heading (rad). */
    private heading = 0;
    private readonly labels = new Map<string, HTMLElement>();
    private readonly labelHost: HTMLElement;
    selectedPylon: string | undefined;
    /** Light the selected pylon's twin too (symmetric loadouts). */
    selectTwin = false;

    constructor(
        private readonly models: ModelManager,
        private readonly container: HTMLElement,
    ) {
        this.rack = new StoresRack(models);
        this.labelHost = document.body.appendChild(document.createElement('div'));
        this.labelHost.className = 'pointer-events-none fixed inset-0 z-5';
        this.labelHost.style.display = 'none';
        this.bindPointer();
    }

    get active(): boolean {
        return this.enabled;
    }

    /**
     * Stand `def` at `pose` with `loadout` on it. A new aircraft type or
     * place puts the camera back to its start: below and ahead, every pylon in view.
     */
    show(def: FlyableAircraftDef, pose: PreviewPose, loadout: Readonly<Record<string, string>> | undefined): void {
        const moved = !this.enabled || this.aircraft?.def.id !== def.id
            || this.position.distanceToSquared(pose.position) > 1 || this.heading !== pose.heading;
        if (this.aircraft?.def !== def) {
            // Gear up, as it carries its stores in flight.
            this.aircraft = new StaticAircraft(this.models, def, false);
            // Wings spread, as it flies.
            this.aircraft.fold = 0;
            this.pylons = pylonsOf(def);
            this.frame(def);
            this.labelHost.replaceChildren();
            this.labels.clear();
            for (const p of this.pylons) {
                const el = document.createElement('div');
                el.className = 'absolute -translate-x-1/2 -translate-y-full rounded px-1 font-mono text-[11px] text-white';
                el.textContent = p.id.slice(1);
                this.labelHost.appendChild(el);
                this.labels.set(p.id, el);
            }
        }
        this.rack.set(def, loadout);
        this.position.copy(pose.position);
        this.quaternion.setFromAxisAngle(UP, pose.heading);
        this.heading = pose.heading;
        if (moved) {
            this.orbitDeg = 0;
            this.pitchDeg = START_PITCH_DEG;
            this.zoom = 1;
        }
        this.enabled = true;
        this.labelHost.style.display = '';
    }

    hide(): void {
        this.enabled = false;
        this.labelHost.style.display = 'none';
    }

    /** The pylons' middle and reach; an airframe without pylons is framed whole. */
    private frame(def: FlyableAircraftDef): void {
        if (this.pylons.length === 0) {
            this.centre.set(0, 0, 0);
            this.reachM = (this.models.getModel(def.body).maxSize || 15) / 2;
            return;
        }
        this.centre.set(0, 0, 0);
        for (const p of this.pylons) {
            this.centre.add(this._v.fromArray(p.position));
        }
        this.centre.divideScalar(this.pylons.length);
        let reach = 0;
        for (const p of this.pylons) {
            reach = Math.max(reach, this._v.fromArray(p.position).distanceTo(this.centre));
        }
        this.reachM = reach + PYLON_MARGIN_M;
    }

    /**
     * Where the camera is and which way it looks: degrees clockwise from
     * north, pitch up positive. Far enough back that every pylon is in
     * `camera`'s view, times the wheel zoom.
     */
    cameraPose(out: THREE.Vector3, camera: THREE.PerspectiveCamera): { position: THREE.Vector3; headingDeg: number; pitchDeg: number } {
        this.target.copy(this.centre).applyQuaternion(this.quaternion).add(this.position);
        const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;
        const half = Math.min(halfV, Math.atan(Math.tan(halfV) * camera.aspect));
        const distanceM = this.reachM / Math.sin(half) * this.zoom;
        // The nose's compass bearing: scene heading PI is north, clockwise is minus.
        const noseDeg = 180 - THREE.MathUtils.radToDeg(this.heading);
        // Standing at orbitDeg off the nose, looking back at it.
        const lookDeg = noseDeg + 180 + this.orbitDeg;
        const h = THREE.MathUtils.degToRad(lookDeg);
        const p = THREE.MathUtils.degToRad(this.pitchDeg);
        const dir = this._v.set(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
        // Nothing else is drawn (game.ts filters the scene to it), so the
        // camera may go under the runway.
        out.copy(this.target).addScaledVector(dir, -distanceM);
        return { position: out, headingDeg: lookDeg, pitchDeg: this.pitchDeg };
    }

    init(scene: Scene): void {
        // Nothing
    }

    update(delta: number): void {
        // Nothing: it stands still.
    }

    rebase(shift: FrameShift): void {
        shift.point(this.position);
    }

    render3D(targetWidth: number, targetHeight: number, camera: THREE.Camera, lists: Map<string, THREE.Scene>, palette: Palette): void {
        const a = this.aircraft;
        if (!a) {
            return;
        }
        // On black, with no ground to cast a shadow on.
        a.render(this.position, this.quaternion, undefined, targetWidth, camera, lists, palette);
        this.rack.render(this.position, this.quaternion, undefined, targetWidth, camera, lists, palette);
    }

    render2D(targetWidth: number, targetHeight: number, camera: THREE.Camera, lists: Set<string>, painter: CanvasPainter, palette: Palette): void {
        // Nothing
    }

    /** The pylon numbers over their pylons, on the page, as the main `camera` sees them. */
    placeLabels(camera: THREE.Camera): void {
        camera.updateMatrixWorld();
        const rect = this.container.getBoundingClientRect();
        for (const p of this.pylons) {
            const el = this.labels.get(p.id)!;
            this._v.fromArray(p.position).applyQuaternion(this.quaternion).add(this.position).project(camera);
            const shown = this._v.z < 1 && Math.abs(this._v.x) <= 1 && Math.abs(this._v.y) <= 1;
            el.style.display = shown ? '' : 'none';
            el.style.left = `${rect.left + (this._v.x + 1) / 2 * rect.width}px`;
            el.style.top = `${rect.top + (1 - this._v.y) / 2 * rect.height - 4}px`;
            const lit = p.id === this.selectedPylon
                || (this.selectTwin && p.mirror !== undefined && p.mirror === this.selectedPylon);
            el.style.background = lit ? '#4dd0e1' : 'rgba(0,0,0,0.6)';
            el.style.color = lit ? '#000' : '#fff';
        }
    }

    private bindPointer(): void {
        const c = this.container;
        let last: { x: number; y: number } | undefined;
        c.addEventListener('pointerdown', e => {
            if (!this.enabled) {
                return;
            }
            c.setPointerCapture(e.pointerId);
            last = { x: e.clientX, y: e.clientY };
        });
        c.addEventListener('pointermove', e => {
            if (!this.enabled || !last || (e.buttons & 1) === 0) {
                return;
            }
            this.orbitDeg -= (e.clientX - last.x) * ORBIT_DEG_PER_PX;
            this.pitchDeg = THREE.MathUtils.clamp(
                this.pitchDeg - (e.clientY - last.y) * ORBIT_DEG_PER_PX, PITCH_MIN_DEG, PITCH_MAX_DEG);
            last = { x: e.clientX, y: e.clientY };
        });
        const release = (): void => { last = undefined; };
        c.addEventListener('pointerup', release);
        c.addEventListener('pointercancel', release);
        c.addEventListener('wheel', e => {
            if (!this.enabled) {
                return;
            }
            e.preventDefault();
            const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 500 : 1);
            this.zoom = THREE.MathUtils.clamp(this.zoom * Math.pow(WHEEL_ZOOM_PER_100PX, dy / 100), 0.3, 4);
        }, { passive: false });
    }
}
