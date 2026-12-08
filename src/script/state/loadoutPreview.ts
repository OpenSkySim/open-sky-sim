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
const PITCH_MIN_DEG = -80;
/** Not below the runway. */
const PITCH_MAX_DEG = 5;
/** Wheel: zoom factor per 100 px. */
const WHEEL_ZOOM_PER_100PX = 1.15;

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
    private readonly shadowPosition = new THREE.Vector3();
    private readonly target = new THREE.Vector3();
    private readonly _v = new THREE.Vector3();
    /** Camera bearing round the aircraft, relative to its nose (deg), its pitch (deg) and distance (m). */
    private orbitDeg = 0;
    private pitchDeg = -15;
    private distanceM = 25;
    /** The aircraft's scene heading (rad). */
    private heading = 0;
    private readonly labels = new Map<string, HTMLElement>();
    private readonly labelHost: HTMLElement;
    selectedPylon: string | undefined;

    constructor(
        private readonly models: ModelManager,
        private readonly container: HTMLElement,
        private readonly groundHeightAt: (x: number, z: number) => number,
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
     * place puts the camera back in front of it, three-quarters from the left.
     */
    show(def: FlyableAircraftDef, pose: PreviewPose, loadout: Readonly<Record<string, string>> | undefined): void {
        const moved = !this.enabled || this.aircraft?.def.id !== def.id
            || this.position.distanceToSquared(pose.position) > 1 || this.heading !== pose.heading;
        if (this.aircraft?.def !== def) {
            this.aircraft = new StaticAircraft(this.models, def);
            // Wings spread, as it flies.
            this.aircraft.fold = 0;
            this.pylons = pylonsOf(def);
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
            this.orbitDeg = 40;
            this.pitchDeg = -12;
            // Far enough to frame the span or the length, whichever is longer.
            const size = this.models.getModel(def.body).maxSize || 15;
            this.distanceM = THREE.MathUtils.clamp(size * 2.2, 10, 80);
        }
        this.enabled = true;
        this.labelHost.style.display = '';
    }

    hide(): void {
        this.enabled = false;
        this.labelHost.style.display = 'none';
    }

    /** Where the camera is and which way it looks: degrees clockwise from north, pitch up positive. */
    cameraPose(out: THREE.Vector3): { position: THREE.Vector3; headingDeg: number; pitchDeg: number } {
        const size = this.aircraft ? this.models.getModel(this.aircraft.def.body).maxSize || 15 : 15;
        this.target.copy(this.position).addScaledVector(UP, size * 0.05);
        // The nose's compass bearing: scene heading PI is north, clockwise is minus.
        const noseDeg = 180 - THREE.MathUtils.radToDeg(this.heading);
        // Standing at orbitDeg off the nose, looking back at it.
        const lookDeg = noseDeg + 180 + this.orbitDeg;
        const h = THREE.MathUtils.degToRad(lookDeg);
        const p = THREE.MathUtils.degToRad(this.pitchDeg);
        const dir = this._v.set(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
        out.copy(this.target).addScaledVector(dir, -this.distanceM);
        // Never under the ground (a parked aircraft seen from below the runway).
        const floor = this.groundHeightAt(out.x, out.z) + 1.5;
        if (out.y < floor) {
            out.y = floor;
        }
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
        this.shadowPosition.set(this.position.x, this.groundHeightAt(this.position.x, this.position.z) + 0.05, this.position.z);
        a.render(this.position, this.quaternion, this.shadowPosition, targetWidth, camera, lists, palette);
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
            const lit = p.id === this.selectedPylon;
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
            this.distanceM = THREE.MathUtils.clamp(this.distanceM * Math.pow(WHEEL_ZOOM_PER_100PX, dy / 100), 4, 150);
        }, { passive: false });
    }
}
