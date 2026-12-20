/**
 * The hands of the ready room's wall clock aboard the Kuznetsov, showing the
 * sim's local time. The clock's rim, face and marks are in kuz.glb
 * (tools/build_kuz_ready_room.py: CLOCK_X, CLOCK_Y, CLOCK_R); only the hands
 * are drawn here, in carrier-local metres, riding with the deck entity.
 */
import { perCarrier } from '../../state/activeCarrier';
import * as THREE from 'three';
import { PaletteCategory } from '../../config/palettes/palette';
import { SceneMaterialManager, SceneMaterialPrimitiveType } from '../materials/materials';
import { updateUniforms } from '../utils';

/**
 * The face's centre, on the forward wall facing aft (+z) into the room: the
 * builder's CLOCK_X, CLOCK_Y and the face's z (ROOM_Z_FWD + 0.04).
 */
export const READY_ROOM_CLOCK = perCarrier({
    kuznetsov: new THREE.Vector3(24.4, 9.85, 7.84),
    // tools/build_ulyanovsk.py CLOCK_X, CLOCK_Z, -ROOM_Y[1] + 0.04.
    ulyanovsk: new THREE.Vector3(23.1, 10.45, 10.04),
});
/** Hand lengths and widths (m): the face's radius is 0.18. */
const HOUR_HAND = { length: 0.1, tail: 0.02, width: 0.016 };
const MINUTE_HAND = { length: 0.155, tail: 0.025, width: 0.01 };
/** How far each hand stands proud of the face (m), the minute hand over the hour hand. */
const HOUR_PROUD_M = 0.012;
const MINUTE_PROUD_M = 0.018;
const HANDS_COLOR = '#141414';

/**
 * The hands' angles (rad) clockwise from twelve, from the local time in hours
 * (any value: it is wrapped onto the dial).
 */
export function clockHandAngles(hours: number): { hour: number; minute: number } {
    const h = ((hours % 12) + 12) % 12;
    return {
        hour: (2 * Math.PI * h) / 12,
        minute: 2 * Math.PI * (h - Math.floor(h)),
    };
}

/** A hand: a flat quad pointing up (+y) from the pivot, with a short tail, in the xy plane facing +z. */
function handGeometry(hand: { length: number; tail: number; width: number }): THREE.BufferGeometry {
    const w = hand.width / 2;
    const tip = hand.length;
    const positions = new Float32Array([
        -w, -hand.tail, 0, w, -hand.tail, 0, w, tip - w, 0,
        -w, -hand.tail, 0, w, tip - w, 0, -w, tip - w, 0,
        -w, tip - w, 0, w, tip - w, 0, 0, tip, 0,
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    return geometry;
}

export class ReadyRoomClockHands {
    readonly object = new THREE.Group();
    private readonly hour: THREE.Mesh;
    private readonly minute: THREE.Mesh;
    private shownHours = NaN;

    constructor(materials: SceneMaterialManager) {
        const material = materials.build({
            type: SceneMaterialPrimitiveType.MESH,
            category: PaletteCategory.SCENERY_TREE_SHADOW,
            rawColor: HANDS_COLOR,
            shaded: false,
            depthWrite: true,
        });
        (material as THREE.ShaderMaterial).side = THREE.DoubleSide;
        this.hour = new THREE.Mesh(handGeometry(HOUR_HAND), material);
        this.hour.position.z = HOUR_PROUD_M;
        this.minute = new THREE.Mesh(handGeometry(MINUTE_HAND), material);
        this.minute.position.z = MINUTE_PROUD_M;
        for (const m of [this.hour, this.minute]) {
            m.onBeforeRender = updateUniforms;
            m.frustumCulled = false;
            this.object.add(m);
        }
        this.object.name = 'readyRoomClockHands';
        this.object.position.copy(READY_ROOM_CLOCK);
    }

    /** Set the hands to the local time, in hours. */
    setHours(hours: number): void {
        if (hours === this.shownHours) return;
        this.shownHours = hours;
        const { hour, minute } = clockHandAngles(hours);
        // Seen from the room (+z), clockwise is a negative turn about +z.
        this.hour.rotation.z = -hour;
        this.minute.rotation.z = -minute;
    }
}
