import * as THREE from 'three';

/**
 * The cutaway: indoors, the pilot on foot is seen through the walls, decks and
 * fittings between the camera and them. Fragments of a cutaway material inside
 * a capsule from the camera to a point by the pilot are not drawn.
 *
 * The lists are drawn camera-relative (the camera at the origin), so the
 * capsule runs from the origin to `uCutB`, the camera-relative end point, with
 * radius `uCutR` (m); 0 turns it off. Shared by reference: every cutaway
 * material sees one setting (setCutaway).
 */
export const CUTAWAY_UNIFORMS = {
    uCutB: { value: new THREE.Vector3() },
    uCutR: { value: 0 },
};

/** For materials that are never cut away: the same uniforms, off. */
export function noCutawayUniforms(): typeof CUTAWAY_UNIFORMS {
    return { uCutB: { value: new THREE.Vector3() }, uCutR: { value: 0 } };
}

/**
 * Cut away along the camera → `end` line (both in the scene frame), `radius`
 * (m) round it; a radius of 0 turns the cutaway off.
 */
export function setCutaway(camera: THREE.Vector3, end: THREE.Vector3, radius: number): void {
    CUTAWAY_UNIFORMS.uCutB.value.subVectors(end, camera);
    CUTAWAY_UNIFORMS.uCutR.value = radius;
}

export function clearCutaway(): void {
    CUTAWAY_UNIFORMS.uCutR.value = 0;
}

/** Fragment shader declarations; `CUTAWAY_FRAGMENT` takes the camera-relative position. */
export const CUTAWAY_PARS_FRAGMENT = `
  uniform vec3 uCutB;
  uniform float uCutR;
`;

/** Discards the fragment at camera-relative `p` when it is inside the capsule. */
export function cutawayFragment(p: string): string {
    return `
    if (uCutR > 0.0) {
      float cutT = clamp(dot(${p}, uCutB) / max(dot(uCutB, uCutB), 1e-6), 0.0, 1.0);
      if (length(${p} - uCutB * cutT) < uCutR) {
        discard;
      }
    }
`;
}
