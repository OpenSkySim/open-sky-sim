import { perCarrier } from '../../state/activeCarrier';
import * as THREE from 'three';
import { EnuBasis, enuFrameRotation, makeEnuBasis, worldToGeodetic } from '../../terrain/geodesy';

/**
 * kuz.glb's hull is modelled out of level, as one rigid piece: its flat deck
 * (a plane to 5 mm, fitted over x -20..20, z -90..120) rises 0.94 cm a metre
 * to starboard and 0.27 cm a metre to the bow, and the keel with it. Afloat
 * that reads as a ship listing half a degree to port with her bow 0.5 m high.
 *
 * Carrier-local coordinates stay the model's own (everything placed on board
 * is measured in them); the carrier's pose turns them level instead, by
 * {@link KUZ_LEVEL_QUAT}.
 */
export const KUZ_DECK_SLOPE: { readonly perX: number; readonly perZ: number } = perCarrier({
    kuznetsov: { perX: 0.009409, perZ: -0.002734 },
    // tools/build_ulyanovsk.py builds her level.
    ulyanovsk: { perX: 0, perZ: 0 },
});

/** Turns the model's deck plane level: the carrier's rotation at rest (it always heads -Z). */
export const KUZ_LEVEL_QUAT: Readonly<THREE.Quaternion> = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(-KUZ_DECK_SLOPE.perX, 1, -KUZ_DECK_SLOPE.perZ).normalize(),
    new THREE.Vector3(0, 1, 0),
);

/**
 * The carrier's rotation in the scene for a ship at scene (x, z), heading
 * north there: her own site's level frame turned into the scene's, then the
 * model's tilt taken out.
 *
 * The scene is the tangent plane at its origin and the sea leans away from it
 * a degree per 111 km; away from home the ship can be placed hundreds of
 * kilometres off the origin, and set upright in the scene she floated 4 degrees
 * over in the Black Sea. A re-base carries this with her like everything else.
 */
export function carrierRestRotation(basis: EnuBasis, x: number, z: number,
    out: THREE.Quaternion = new THREE.Quaternion()): THREE.Quaternion {
    const site = worldToGeodetic(basis, x, 0, z);
    return out.copy(enuFrameRotation(makeEnuBasis(site.lat, site.lon, 0), basis)).multiply(KUZ_LEVEL_QUAT);
}
