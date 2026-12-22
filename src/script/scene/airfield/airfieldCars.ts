/**
 * Cars parked beside an airfield's buildings.
 *
 * The model is "Low Poly Car (Pontiac Le Mans 1971)" by Calipo
 * (https://sketchfab.com/3d-models/low-poly-car-pontiac-le-mans-1971-86ec22eeceee4cd78ef10352c8d0e6d9),
 * CC BY 4.0, scaled to the real car's 5.3 m and recoloured by material name
 * for assets/pontiac_lemans.glb.
 */
import { AirfieldBuilding } from '../../terrain/airfields';
import { FrameShift } from '../../terrain/geodesy';
import { SimpleEntity } from '../entities/simpleEntity';

export const PARKED_CAR_MODEL_URL = 'assets/pontiac_lemans.glb';

/** A parked car: where it stands, and the bearing its long axis points along. */
export interface CarSpot {
    lat: number;
    lon: number;
    headingDeg: number;
}

/** Buildings per airfield that get a row of cars. */
const BUILDINGS_WITH_CARS = 3;
/** Most cars in one row. */
const CARS_PER_ROW = 5;
/** Centre to centre along the row. */
const CAR_SPACING_M = 3.8;
/** From the wall to the car's centre: half a car and a footpath. */
const WALL_GAP_M = 4.5;

/** Small deterministic hash, so a field's cars are the same on every visit. */
function hash01(a: number, b: number): number {
    const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return s - Math.floor(s);
}

/**
 * Car spots for one airfield: a row nose-in along one long side of its
 * terminals (hangars where there are none), some bays left empty.
 */
export function parkedCarSpots(buildings: readonly AirfieldBuilding[]): CarSpot[] {
    const ranked = buildings
        .filter(b => b.kind !== 'tower' && b.depthM >= 12)
        .sort((a, b) => (a.kind === 'terminal' ? 0 : 1) - (b.kind === 'terminal' ? 0 : 1)
            || b.depthM - a.depthM)
        .slice(0, BUILDINGS_WITH_CARS);
    const spots: CarSpot[] = [];
    for (const b of ranked) {
        const perDegLat = 110540;
        const perDegLon = Math.max(1, 111320 * Math.cos(b.lat * Math.PI / 180));
        const r = b.headingDeg * Math.PI / 180;
        const side = hash01(b.lat, b.lon) < 0.5 ? -1 : 1;
        const across = side * (b.widthM / 2 + WALL_GAP_M);
        const fit = Math.floor((b.depthM - 4) / CAR_SPACING_M);
        const count = Math.max(0, Math.min(CARS_PER_ROW, fit));
        for (let i = 0; i < count; i++) {
            if (hash01(b.lon + i, b.lat - i) < 0.3) {
                continue; // an empty bay
            }
            const along = (i - (count - 1) / 2) * CAR_SPACING_M;
            spots.push({
                lat: b.lat + (along * Math.cos(r) - across * Math.sin(r)) / perDegLat,
                lon: b.lon + (along * Math.sin(r) + across * Math.cos(r)) / perDegLon,
                // Square to the wall; which way the nose points, the hash says.
                headingDeg: b.headingDeg + (hash01(i, b.lat) < 0.5 ? 90 : 270),
            });
        }
    }
    return spots;
}

/** A parked car: plain scenery that moves with the scene when it is re-based. */
export class ParkedCarEntity extends SimpleEntity {
    rebase(shift: FrameShift): void {
        shift.object(this.obj);
    }
}
