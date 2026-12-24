/**
 * GLSL snippets for the depth the custom ShaderMaterials write: Three's
 * logarithmic depth (USE_LOGARITHMIC_DEPTH_BUFFER), or under a reversed float
 * depth buffer (USE_REVERSED_DEPTH_BUFFER, see Renderer useReversedDepth)
 * nothing but the depth push - the rasteriser's own depth is the depth, and
 * leaving gl_FragDepth alone is what keeps the early depth test on.
 */

export const LOG_DEPTH_PARS_VERTEX = `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  varying float vFragDepth;
  varying float vIsPerspective;
#endif
#if defined(USE_LOGARITHMIC_DEPTH_BUFFER) || defined(USE_REVERSED_DEPTH_BUFFER)
  /**
   * Metres added to the view depth before it is written, so a surface can be
   * made to lose the depth test to anything drawn within that of it. A
   * material that never sets it leaves it at GLSL's zero; only the terrain
   * land material does, for a parent tile drawn under its dissolving children
   * (see LOD_DEPTH_PUSH_SCALE).
   */
  uniform float uDepthPush;
#endif
#if defined(TIGHT_DEPTH) && defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  uniform float logDepthBufFC;
  /**
   * For a program that WANTS_TIGHT_DEPTH (render/tightDepth.ts): pos with a
   * rasterised depth that is never past the logarithmic depth its fragments
   * write, and equal to it at view depth "from". The rasteriser interpolates
   * a + b / w, and the log depth is convex in 1 / w, so its tangent at any
   * one "from" lies in front of it everywhere. It must be the same for
   * all of a triangle. Too large a one would cut what is near the camera
   * off, where the tangent runs out of the depth range: a surface wholly
   * past d metres can take 5 d. 0 is always safe, and rejects next to nothing.
   */
  vec4 tightDepth(vec4 pos, float from) {
    if (projectionMatrix[2][3] != -1.0) {
      return pos;
    }
    float w0 = max(from, 2.0 * projectionMatrix[3][2] / (projectionMatrix[2][2] - 1.0));
    float k = 0.5 * logDepthBufFC;
    float slope = k * 1.4426950 * w0 / (1.0 + uDepthPush + w0);
    // A hair in front, for the rounding of either side.
    float at0 = k * log2(1.0 + uDepthPush + w0) + slope - 2.0e-6;
    pos.z = pos.w * (2.0 * at0 - 1.0) - 2.0 * slope * w0;
    return pos;
  }
#endif
`;

export const LOG_DEPTH_VERTEX = `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  vFragDepth = 1.0 + gl_Position.w + uDepthPush;
  // Orthographic projections leave w at 1, so the log curve would hand every
  // fragment the same depth and the pass would z-fight itself. Same test
  // Three's own chunk makes; the ortho branch falls back to gl_FragCoord.z.
  vIsPerspective = projectionMatrix[2][3] == -1.0 ? 1.0 : 0.0;
#elif defined(USE_REVERSED_DEPTH_BUFFER)
  // Three's reversed projection writes depth = d / w - c, with c and d its
  // [2][2] and [3][2] entries; a push takes the depth of w + uDepthPush.
  // Per vertex rather than per fragment, so only exact at the vertices: the
  // pushes are a tile's geometric error and more, far past that error.
  if (uDepthPush != 0.0 && projectionMatrix[2][3] == -1.0) {
    gl_Position.z = gl_Position.w * (projectionMatrix[3][2] / (gl_Position.w + uDepthPush) - projectionMatrix[2][2]);
  }
#endif
`;

/** After LOG_DEPTH_VERTEX, in a program that WANTS_TIGHT_DEPTH; see tightDepth. */
export const TIGHT_DEPTH_VERTEX = `
#if defined(TIGHT_DEPTH) && defined(USE_LOGARITHMIC_DEPTH_BUFFER)
  gl_Position = tightDepth(gl_Position, TIGHT_DEPTH_FROM);
#endif
`;

export const LOG_DEPTH_PARS_FRAGMENT = `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  uniform float logDepthBufFC;
  varying float vFragDepth;
  varying float vIsPerspective;
  #ifdef TIGHT_DEPTH
  layout(depth_greater) out highp float gl_FragDepth;
  #endif
#endif
`;

export const LOG_DEPTH_FRAGMENT = `
#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
  gl_FragDepth = vIsPerspective == 0.0 ? gl_FragCoord.z : log2(vFragDepth) * logDepthBufFC * 0.5;
#endif
`;
