/**
 * The Kuznetsov's lights, in carrier-local metres.
 *
 * Deck lights are night-only points built the way an airfield's are
 * (airfieldLights.ts): edge lights along the landing area's foul lines, flush
 * centreline lights, a red row across the stern ramp, amber drop lights down
 * the transom under the angled centreline, yellow lights along the ski-jump
 * lanes, a red row at the lip and the ship's navigation lights.
 * The Luna landing sight is carrierLuna.ts.
 */
import { perCarrier } from '../../state/activeCarrier';
import * as THREE from 'three';
import { PaletteCategory } from '../../config/palettes/palette';
import { BRIGHT, DIM, LightPoints, LightSize, STEADY, facingOnly } from '../airfield/airfieldLights';
import { SceneMaterialManager, SceneMaterialPrimitiveType } from '../materials/materials';
import {
    ANGLED_DECK_AXIS,
    ANGLED_DECK_END_STATION_M,
    ANGLED_DECK_RIGHT,
    KUZ_CENTRELINE_X,
    KUZ_STERN_Z,
    LANDING_AREA_HALF_WIDTH_M,
    SKI_JUMP_LIP_Z,
    TAKEOFF_POSITIONS,
    angledDeckPoint,
} from './carrierDeckLayout';
import { CarrierDeckSurface } from './carrierDeckSurface';

/** Deck lights stand this far above the deck (m). */
const LIGHT_LIFT_M = 0.25;
const EDGE_SPACING_M = 15;
const CENTRELINE_SPACING_M = 15;
const RAMP_SPACING_M = 3;
const DROP_LIGHTS = 8;
const DROP_SPACING_M = 1;
const LANE_SPACING_M = 10;
const LIP_SPACING_M = 2.5;

/** Navigation light positions on the island (carrier-local, from kuz.glb). */
const MASTHEAD = perCarrier({
    kuznetsov: new THREE.Vector3(30.08, 53.4, -0.04),
    ulyanovsk: new THREE.Vector3(29.1, 50.2, 20.4),
});
const STARBOARD_SIDELIGHT = perCarrier({
    kuznetsov: new THREE.Vector3(38.5, 30, -10),
    ulyanovsk: new THREE.Vector3(39.5, 30, 6),
});
const PORT_SIDELIGHT = perCarrier({
    kuznetsov: new THREE.Vector3(15.2, 30, -10),
    ulyanovsk: new THREE.Vector3(18.5, 30, 6),
});
const STERN_LIGHT_Z_PAST = 0.3;

/** The ship's deck and navigation lights, all night-only. */
export function buildCarrierLights(
    deck: CarrierDeckSurface, materials: SceneMaterialManager,
): THREE.Object3D[] {
    const night: THREE.Object3D[] = [];
    const materialFor = new Map<string, THREE.Material>();
    const make = (
        category: PaletteCategory, size: LightSize, points: THREE.Vector3[],
        onEye?: (p: LightPoints, eye: THREE.Vector3, t: number) => void,
    ): LightPoints | undefined => {
        if (points.length === 0) return undefined;
        const key = category + '|' + size.sizeM + '|' + size.sizePx;
        let material = materialFor.get(key);
        if (material === undefined) {
            material = materials.build({ type: SceneMaterialPrimitiveType.POINT, category, depthWrite: false, ...size });
            materialFor.set(key, material);
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        geometry.computeBoundingSphere();
        const p = new LightPoints(geometry, material, onEye);
        p.frustumCulled = false;
        return p;
    };
    const add = (list: THREE.Object3D[], p: LightPoints | undefined) => {
        if (p) list.push(p);
    };
    /** A point on the deck, `lift` up; undefined off the deck. */
    const onDeck = (x: number, z: number, lift = LIGHT_LIFT_M): THREE.Vector3 | undefined => {
        const y = deck.heightAt(x, z);
        return Number.isFinite(y) ? new THREE.Vector3(x, y + lift, z) : undefined;
    };
    const along = (
        from: { x: number; z: number }, to: { x: number; z: number }, spacing: number,
    ): THREE.Vector3[] => {
        const len = Math.hypot(to.x - from.x, to.z - from.z);
        const n = Math.max(1, Math.round(len / spacing));
        const out: THREE.Vector3[] = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const p = onDeck(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t);
            if (p) out.push(p);
        }
        return out;
    };
    const aft = new THREE.Vector3(-ANGLED_DECK_AXIS.x, 0, -ANGLED_DECK_AXIS.z);

    // Where the deck starts along the angled axis (the stern edge under it).
    let sternStation = -5;
    while (sternStation < 20 && !Number.isFinite(deck.heightAt(angledDeckPoint(sternStation).x, angledDeckPoint(sternStation).z))) {
        sternStation += 0.25;
    }
    const end = ANGLED_DECK_END_STATION_M + 5;
    const hw = LANDING_AREA_HALF_WIDTH_M;

    // Landing area: white edge lights on both foul lines, flush centreline lights.
    add(night, make(PaletteCategory.LIGHT_WHITE, STEADY, [
        ...along(angledDeckPoint(sternStation + 1, -hw), angledDeckPoint(end, -hw), EDGE_SPACING_M),
        ...along(angledDeckPoint(sternStation + 1, hw), angledDeckPoint(190, hw), EDGE_SPACING_M),
    ]));
    add(night, make(PaletteCategory.LIGHT_WHITE, DIM,
        along(angledDeckPoint(sternStation + 2), angledDeckPoint(end), CENTRELINE_SPACING_M)));
    // Red across the ramp, seen from astern only.
    const ramp = along(angledDeckPoint(sternStation + 0.5, -hw), angledDeckPoint(sternStation + 0.5, hw), RAMP_SPACING_M);
    if (ramp.length > 0) {
        add(night, make(PaletteCategory.LIGHT_RED, STEADY, ramp, facingOnly(ramp[0], aft)));
    }
    // Amber drop lights down the transom under the angled centreline.
    const sternAt = angledDeckPoint(sternStation - 0.3);
    const sternDeck = deck.heightAt(angledDeckPoint(sternStation + 0.5).x, angledDeckPoint(sternStation + 0.5).z);
    if (Number.isFinite(sternDeck)) {
        const drops: THREE.Vector3[] = [];
        for (let i = 1; i <= DROP_LIGHTS; i++) {
            drops.push(new THREE.Vector3(sternAt.x, sternDeck - i * DROP_SPACING_M, sternAt.z));
        }
        add(night, make(PaletteCategory.LIGHT_YELLOW, STEADY, drops, facingOnly(drops[0], aft)));
    }

    // Ski-jump: yellow along each lane, white at each start, red across the lip facing aft.
    const lanes: THREE.Vector3[] = [];
    const starts: THREE.Vector3[] = [];
    for (const pos of TAKEOFF_POSITIONS) {
        for (let i = 0; i + 1 < pos.lane.length; i++) {
            lanes.push(...along(pos.lane[i], pos.lane[i + 1], LANE_SPACING_M).slice(i === 0 ? 0 : 1));
        }
        const s = onDeck(pos.start.x, pos.start.z);
        if (s) starts.push(s);
    }
    add(night, make(PaletteCategory.LIGHT_YELLOW, DIM, lanes));
    add(night, make(PaletteCategory.LIGHT_WHITE, STEADY, starts));
    const lip = along({ x: KUZ_CENTRELINE_X - 15, z: SKI_JUMP_LIP_Z - 4 }, { x: KUZ_CENTRELINE_X + 15, z: SKI_JUMP_LIP_Z - 4 }, LIP_SPACING_M);
    if (lip.length > 0) {
        add(night, make(PaletteCategory.LIGHT_RED, STEADY, lip, facingOnly(lip[0], new THREE.Vector3(0, 0, 1))));
    }

    // Navigation lights: masthead (ahead, 225°), sidelights (112.5° each side), stern (135° aft).
    add(night, make(PaletteCategory.LIGHT_WHITE, BRIGHT, [MASTHEAD.clone()], arc(MASTHEAD, 0, 112.5)));
    add(night, make(PaletteCategory.LIGHT_GREEN, BRIGHT, [STARBOARD_SIDELIGHT.clone()], arc(STARBOARD_SIDELIGHT, 0, 112.5, 1)));
    add(night, make(PaletteCategory.LIGHT_RED, BRIGHT, [PORT_SIDELIGHT.clone()], arc(PORT_SIDELIGHT, 0, 112.5, -1)));
    const sternLight = onDeck(KUZ_CENTRELINE_X, KUZ_STERN_Z - 6.28, 1);
    if (sternLight) {
        sternLight.z += STERN_LIGHT_Z_PAST;
        add(night, make(PaletteCategory.LIGHT_WHITE, BRIGHT, [sternLight], arc(sternLight, 180, 67.5)));
    }

    for (const o of night) o.name = 'carrierLight';
    return night;
}

/**
 * Shown only within `halfDeg` of carrier-local bearing `centreDeg` (0 the bow,
 * 90 starboard) from `at`; `side` +1 / −1 also limits it to starboard / port.
 */
function arc(at: THREE.Vector3, centreDeg: number, halfDeg: number, side = 0) {
    const local = new THREE.Vector3();
    const inv = new THREE.Matrix4();
    const centre = (centreDeg * Math.PI) / 180;
    return (points: LightPoints, eye: THREE.Vector3) => {
        inv.copy(points.matrixWorld).invert();
        local.copy(eye).applyMatrix4(inv).sub(at);
        // Bearing from the bow (−Z) toward starboard (+X).
        const bearing = Math.atan2(local.x, -local.z);
        let d = Math.abs(bearing - centre);
        if (d > Math.PI) d = 2 * Math.PI - d;
        const seen = (d * 180) / Math.PI <= halfDeg && (side === 0 || Math.sign(local.x) === side);
        points.geometry.setDrawRange(0, seen ? Infinity : 0);
    };
}
