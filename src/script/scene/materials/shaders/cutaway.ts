import * as THREE from 'three';

/**
 * The cutaway: indoors, the pilot on foot is seen through the walls, decks and
 * fittings between the camera and them. Fragments of a cutaway material inside
 * a tube from the camera back to just inside the pilot's room are not drawn,
 * the way a dollhouse is opened: everything on the camera's side of that room
 * goes, whole wall panels at a time, while the room itself is left whole.
 *
 * The tube is wide across and shallow up and down (elliptical, its axes level
 * and upright), so it clears the walls round the camera without opening the
 * floor under it onto the deck below; and it widens towards the camera, a
 * cone, so the near walls that would frame the view tightly go first. Its
 * ends are cut flat: nothing past `uCutB`, the end just inside the pilot's
 * room, is touched.
 *
 * The lists are drawn camera-relative (the camera at the origin), so the tube
 * runs from the origin to `uCutB`, the camera-relative end point. `uCut` is
 * (half width at the camera, half width at the end, half height in m, how
 * open 0..1): the hole grows from nothing as it opens, so it fades in and out
 * rather than popping. Shared by reference: every cutaway material sees one
 * setting (setCutaway).
 *
 * The edge is a band of ordered dither, so the hole frays out into the wall
 * in the game's own stipple rather than stopping at a hard line, and a thin
 * dark rim round it, so the cut reads as walls sliced through, the way a
 * section drawing shows them.
 *
 * Only floors are cut by the tube: a wall or ceiling face whose plane stands
 * between the camera and the pilot's chest is not drawn at all, whole, so a
 * camera in another room sees straight into the pilot's. Faces seen from
 * behind (the outsides of rooms) are black.
 */
export const CUTAWAY_UNIFORMS = {
    uCutB: { value: new THREE.Vector3() },
    uCut: { value: new THREE.Vector4() },
    /** The pilot's chest, camera-relative: faces seen from behind short of it are not drawn. */
    uCutChest: { value: new THREE.Vector3() },
};

/** For materials that are never cut away: the same uniforms, off. */
export function noCutawayUniforms(): typeof CUTAWAY_UNIFORMS {
    return { uCutB: { value: new THREE.Vector3() }, uCut: { value: new THREE.Vector4() }, uCutChest: { value: new THREE.Vector3() } };
}

/** The cut's shape (m): half its width at the camera and at the far end, and half its height. */
export interface CutawayShape {
    halfWidthAtCamera: number;
    halfWidthAtEnd: number;
    halfHeight: number;
}

/**
 * Cut away along the camera → `end` line (all in the scene frame), shaped
 * `shape`, opened `open` (0..1) of the way; 0 cuts nothing. On whatever
 * `open`, the outsides of rooms are black, and those nearer than the
 * pilot's `chest` are not drawn at all.
 */
export function setCutaway(camera: THREE.Vector3, end: THREE.Vector3, shape: CutawayShape, open: number, chest: THREE.Vector3): void {
    CUTAWAY_UNIFORMS.uCutB.value.subVectors(end, camera);
    CUTAWAY_UNIFORMS.uCutChest.value.subVectors(chest, camera);
    CUTAWAY_UNIFORMS.uCut.value.set(shape.halfWidthAtCamera, shape.halfWidthAtEnd, shape.halfHeight, open);
}

/** Off: not on foot aboard, nothing cut and nothing blacked out. */
export function clearCutaway(): void {
    CUTAWAY_UNIFORMS.uCut.value.set(0, 0, 0, 0);
}

/** A face is in the way when the pilot's chest is at least this far behind its plane (m). */
export const CUTAWAY_BETWEEN_M = 0.05;
/** A face whose normal is this far up (its y) is a floor, which the cut keeps but for the tube. */
export const CUTAWAY_FLOOR_NORMAL_Y = 0.7;

/** Width of the dithered band inside the cut's edge, and of the dark rim outside it (m). */
export const CUTAWAY_EDGE_M = 0.3;
export const CUTAWAY_RIM_M = 0.05;

/**
 * Fragment shader declarations, and `cutaway(p)`, which discards the fragment
 * at camera-relative `p` when cut away, and returns 1 where it is to be drawn
 * black (CUT_RIM_COLOR): the cut's rim, the ship on the camera's side of
 * the pilot's room, behind the wall, and any face seen from behind (outside a
 * room); 0 elsewhere. All of it only on foot aboard (setCutaway).
 */
export const CUTAWAY_PARS_FRAGMENT = `
  uniform vec3 uCutB;
  uniform vec4 uCut;
  uniform vec3 uCutChest;
  /** The section colour the cut's dithered band and rim are drawn in: black, unhazed. */
  const vec3 CUT_RIM_COLOR = vec3(0.0);
  /** 2x2 Bayer rank of the low bit of each coordinate: 0, 2 / 3, 1. */
  float cutBayer2(vec2 b) {
    return 2.0 * abs(b.x - b.y) + b.y;
  }
  /** 4x4 ordered dither threshold of this pixel, 0..1. */
  float cutBayer4(vec2 fc) {
    vec2 q = mod(floor(fc), 4.0);
    vec2 lo = mod(q, 2.0);
    vec2 hi = floor(q / 2.0);
    return (4.0 * cutBayer2(lo) + cutBayer2(hi) + 0.5) / 16.0;
  }
  float cutaway(vec3 p) {
    // Not on foot aboard (clearCutaway): as modelled.
    if (uCut.x <= 0.0) return 0.0;
    // The face's plane: its flat-shaded normal, from the screen derivatives,
    // turned to the camera. A face whose plane has the pilot's chest on its
    // far side stands between the camera and them: a wall, a ceiling or a
    // door frame of a room on the way, or their room's near wall. It goes
    // whole, never part of it, so no wall is left half there.
    vec3 n = normalize(cross(dFdx(p), dFdy(p)));
    if (dot(n, p) > 0.0) n = -n;
    bool between = dot(n, uCutChest - p) < -${CUTAWAY_BETWEEN_M.toFixed(2)};
    bool floor = n.y >= ${CUTAWAY_FLOOR_NORMAL_Y.toFixed(2)};
    // The rooms face inwards: a face seen from behind is the outside of a
    // room, or the inside of a wall or a deck. In the way, it is not drawn,
    // so the room is seen into; elsewhere black, so only rooms show.
    if (!gl_FrontFacing && between) discard;
    float outside = gl_FrontFacing ? 0.0 : 1.0;
    if (uCut.w <= 0.0) return outside;
    float t = dot(p, uCutB) / max(dot(uCutB, uCutB), 1e-6);
    // A camera in another room: the walls and ceilings in the way go too
    // (dithered away as the cut opens), and what is left of them round the
    // line of sight, a door's jambs, goes with the tube. Only short of the
    // pilot's room (the cut's far end): their room's chairs and fittings stay
    // whole. Floors stay, the deck the camera looks across, only cut by the
    // tube where in the way.
    if (!floor && between && t < 1.0 && cutBayer4(gl_FragCoord.xy) < uCut.w) discard;
    // Flat ends: the camera's back, and the pilot's room past the far end, stay.
    if (t <= 0.0 || t >= 1.0) return outside;
    vec3 v = p - uCutB * t;
    float halfWidth = mix(uCut.x, uCut.y, t);
    // Out from the axis as a share of the cut's size there, 1 on its edge.
    float d = length(vec2(length(v.xz) / halfWidth, v.y / uCut.z)) / uCut.w;
    float edge = ${CUTAWAY_EDGE_M.toFixed(3)} / halfWidth;
    float rim = ${CUTAWAY_RIM_M.toFixed(3)} / halfWidth;
    // Fully cut inside the band; across it, fewer pixels cut the further out.
    if (d < 1.0 - edge || (d < 1.0 && cutBayer4(gl_FragCoord.xy) < (1.0 - d) / edge)) {
      discard;
    }
    if (!floor) return outside;
    // What is left of the band, and a thin line past it, is the sliced floor.
    if (d < 1.0 + rim) return 1.0;
    // The rest of the floors this side of the pilot's room are behind the
    // wall: black, dithered in and out as the cut opens and closes.
    return cutBayer4(gl_FragCoord.xy) < uCut.w ? 1.0 : outside;
  }
`;
