import * as THREE from 'three';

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
export const KUZ_DECK_SLOPE = { perX: 0.009409, perZ: -0.002734 } as const;

/** Turns the model's deck plane level: the carrier's rotation at rest (it always heads -Z). */
export const KUZ_LEVEL_QUAT: Readonly<THREE.Quaternion> = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(-KUZ_DECK_SLOPE.perX, 1, -KUZ_DECK_SLOPE.perZ).normalize(),
    new THREE.Vector3(0, 1, 0),
);
