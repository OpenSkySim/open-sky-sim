import { HAZE_MATERIAL_PARS_FRAGMENT } from './haze';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT } from './logDepth';
import { TREE_ATLAS_CELL_UV, TREE_POINT_DOT_PX, TREE_QUAD_HEIGHT_M, TREE_QUAD_WIDTH_M } from './treeBillboardVP';

const TREE_FRAG_PARS = `
  // highp for the logarithmic gl_FragDepth - see DepthFragProgram.
  precision highp float;

  uniform sampler2D uMap;
  uniform vec3 vCameraPos;
  uniform vec3 vCameraNormal;
  uniform float vCameraD;
  uniform int shadingType;
  uniform int fogType;
  varying vec3 vHazeRay;

  varying vec3 vPosition;
  varying vec3 vLeaf;
  varying vec3 vTrunk;
${LOG_DEPTH_PARS_FRAGMENT}
${HAZE_MATERIAL_PARS_FRAGMENT}

  /** The tree's colour at atlas texel \`texel\` (alpha already tested). */
  vec3 treeColour(vec4 texel) {
    float mx = max(texel.r, max(texel.g, texel.b));
    float mn = min(texel.r, min(texel.g, texel.b));
    // Low saturation = the neutral canopy fill; the trunk is a saturated
    // brown and fails this, so it keeps its own baked colour untinted.
    float canopyMask = step(mx - mn, 0.12);
    vec3 leaf = vLeaf * texel.r;
    // Trunks are darkened here rather than in the sprite colours: darker
    // sprite browns would also lose saturation and start passing the canopy
    // test above (fir's #45482a is already right at the 0.12 edge).
    return mix(texel.rgb * vTrunk * 0.7, leaf, canopyMask);
  }
`;

/**
 * Textured counterpart to DepthFragProgram: same fog treatment, sampling the
 * tree atlas instead of a flat palette colour - except the atlas itself only
 * carries a neutral (near-white/grey) canopy silhouette, not a baked colour.
 * `color` (the standard palette uniform every material gets, here built from
 * PaletteCategory.TERRAIN_FOREST - see treeScatter.ts) is what actually
 * tints the canopy, so trees read as the same forest green the ground paints
 * for TerrainTone.Forest, time-of-day and palette changes included, rather
 * than a fixed hue baked in at sprite-generation time. The trunk is left
 * alone: it is drawn as an actual saturated brown in the atlas, which the
 * low-saturation canopy test excludes from tinting.
 */
export const TreeBillboardFragProgram: string = `
${TREE_FRAG_PARS}
  varying vec2 vUv;

  void main() {
    vec4 texel = texture2D(uMap, vUv);
    if (texel.a < 0.5) {
      discard;
    }
    gl_FragColor = vec4(hazed(treeColour(texel), vHazeRay), 1.0);
${LOG_DEPTH_FRAGMENT}
  }
`;

/**
 * A far tree's point sprite (TreeBillboardPointVertProgram): the same atlas
 * cell as the quad, framed in a square as tall as the tree - the quad is
 * narrower than tall, so the cell spans the middle of the square across.
 * Under TREE_POINT_DOT_PX tall, a flat dot of the canopy colour.
 */
export const TreeBillboardPointFragProgram: string = `
${TREE_FRAG_PARS}
  varying vec2 vCellOrigin;
  varying float vPointPx;

  void main() {
    vec3 colour;
    if (vPointPx < ${TREE_POINT_DOT_PX.toFixed(1)}) {
      colour = vLeaf * 0.75;
    } else {
      // gl_PointCoord runs top to bottom, as the atlas cells do (canopy up).
      float u = (gl_PointCoord.x - 0.5) * ${(TREE_QUAD_HEIGHT_M / TREE_QUAD_WIDTH_M).toFixed(4)} + 0.5;
      if (u < 0.0 || u > 1.0) {
        discard;
      }
      vec4 texel = texture2D(uMap, vCellOrigin + vec2(u, gl_PointCoord.y) * ${TREE_ATLAS_CELL_UV});
      if (texel.a < 0.5) {
        discard;
      }
      colour = treeColour(texel);
    }
    gl_FragColor = vec4(hazed(colour, vHazeRay), 1.0);
${LOG_DEPTH_FRAGMENT}
  }
`;
