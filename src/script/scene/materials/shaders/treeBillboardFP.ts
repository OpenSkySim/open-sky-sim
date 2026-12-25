import { HAZE_MATERIAL_PARS_FRAGMENT } from './haze';
import { WANTS_TIGHT_DEPTH } from '../../../render/tightDepth';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT } from './logDepth';
import { SNOW_OBJECT_PARS_FRAGMENT } from './snow';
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
  varying float vBare;
  /** The atlas's (cols, rows) of cells, for the point sprite's cell size. */
  uniform vec2 uAtlasGrid;
  /** Foliage brightness: the sprites' foliage averages 1 / this (see treeSprites.ts's TREE_LEAF_GAIN); 1 for stones. */
  uniform float uLeafGain;
${WANTS_TIGHT_DEPTH}
${LOG_DEPTH_PARS_FRAGMENT}
${HAZE_MATERIAL_PARS_FRAGMENT}
${SNOW_OBJECT_PARS_FRAGMENT}

  /**
   * Least alpha drawn. Lower for a bare tree: its twigs are finer than a
   * texel of the atlas's smaller mips, which average them down, and at the
   * usual cut a bare wood vanished a few hundred metres off.
   */
  float alphaCut() {
    return vBare > 0.5 ? 0.22 : 0.5;
  }

  /** The most snow on bark, as a share of what the foliage carries. */
  const float WOOD_SNOW = 0.7;

  /** The tree's colour at atlas texel \`texel\` (alpha already tested). */
  vec3 treeColour(vec4 texel) {
    float mx = max(texel.r, max(texel.g, texel.b));
    float mn = min(texel.r, min(texel.g, texel.b));
    // Grey = foliage, its grey level its shading; bark is a brown, which
    // fails this and keeps its own baked colour untinted. Saturation is
    // taken relative to brightness, so bark in shadow (dark, but no less
    // brown) is still bark.
    float canopyMask = step((mx - mn) / max(mx, 0.004), 0.15);
    vec3 leaf = vLeaf * texel.r * uLeafGain;
#ifdef GROUND_SNOW
    // It lies all over a tree, whose shading shows through; on a stone (gain 1)
    // only where it catches the light, the grey's bright side.
    float bough = texel.r * uLeafGain;
    leaf = mix(leaf, vSnowLit * min(0.55 + 0.45 * bough, 1.05),
      objectSnow(0.0) * max(smoothstep(0.55, 1.05, bough), step(1.01, uLeafGain)));
#endif
    // The bark is an sRGB colour, like any picked by eye, but the scene is lit
    // in linear light (and encoded on write - see renderer.ts's
    // sceneColourFormat), so it is decoded first: read as linear, a dark
    // brown came out a pale beige. The foliage needs no decode: its grey is a
    // shading factor on the (linear) palette green, not a colour.
    vec3 bark = pow(texel.rgb, vec3(2.2));
    vec3 wood = bark * vTrunk * 0.7;
#ifdef GROUND_SNOW
    // Less on trunk and branches: a bare tree still stands out from white ground.
    wood = mix(wood, vSnowLit * 0.85, objectSnow(0.0) * WOOD_SNOW);
#endif
    return mix(wood, leaf, canopyMask);
  }
`;

/**
 * Textured counterpart to DepthFragProgram: same fog treatment, sampling the
 * tree atlas instead of a flat palette colour - except the atlas itself only
 * carries a neutral grey canopy, its shading, not a baked colour.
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
    if (texel.a < alphaCut()) {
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
  varying float vMirror;

  void main() {
    vec3 colour;
    if (vPointPx < ${TREE_POINT_DOT_PX.toFixed(1)}) {
      // A bare tree is a dot of its bark's brown, decoded (treeSprites.ts's BARE_SHADE).
      colour = mix(vLeaf * 0.75, vec3(0.057, 0.041, 0.023) * vTrunk * 0.7, vBare);
#ifdef GROUND_SNOW
      colour = mix(colour, vSnowLit * 0.9, objectSnow(0.0) * mix(step(1.01, uLeafGain) * 0.4 + 0.6, WOOD_SNOW, vBare));
#endif
    } else {
      // gl_PointCoord runs top to bottom, as the atlas cells do (canopy up).
      float u = (gl_PointCoord.x - 0.5) * ${(TREE_QUAD_HEIGHT_M / TREE_QUAD_WIDTH_M).toFixed(4)} + 0.5;
      if (u < 0.0 || u > 1.0) {
        discard;
      }
      u = mix(u, 1.0 - u, vMirror);
      vec4 texel = texture2D(uMap, vCellOrigin + vec2(u, gl_PointCoord.y) * ${TREE_ATLAS_CELL_UV});
      if (texel.a < alphaCut()) {
        discard;
      }
      colour = treeColour(texel);
    }
    gl_FragColor = vec4(hazed(colour, vHazeRay), 1.0);
${LOG_DEPTH_FRAGMENT}
  }
`;
