/**
 * The vertex-program side of TileBatch (src/script/terrain/tileBatch.ts):
 * under USE_BATCHING, which three defines for a batched object's program,
 * the model matrix is the draw's own, fetched from uDrawMatrices by
 * gl_DrawID, and modelMatrix / modelViewMatrix / normalMatrix stand for it
 * from the top of main on. Without USE_BATCHING both chunks are empty, so a
 * program that includes them compiles exactly as before for every other
 * object drawn with it.
 *
 * Without WEBGL_multi_draw three draws the batch one range at a time and
 * sets _gl_DrawID itself; the same fallback its own batching chunk has.
 */
export const TILE_BATCH_PARS_VERTEX = `
#ifdef USE_BATCHING
  #if ! defined( GL_ANGLE_multi_draw )
  #define gl_DrawID _gl_DrawID
  uniform int _gl_DrawID;
  #endif
  uniform highp sampler2D uDrawMatrices;
  mat4 tileBatchMatrix() {
    int j = gl_DrawID * 4;
    int width = textureSize(uDrawMatrices, 0).x;
    ivec2 at = ivec2(j % width, j / width);
    return mat4(
      texelFetch(uDrawMatrices, at, 0),
      texelFetch(uDrawMatrices, at + ivec2(1, 0), 0),
      texelFetch(uDrawMatrices, at + ivec2(2, 0), 0),
      texelFetch(uDrawMatrices, at + ivec2(3, 0), 0));
  }
#endif
`;

/** First thing in main: what the rest of the program reads as its matrices. */
export const TILE_BATCH_VERTEX = `
#ifdef USE_BATCHING
    mat4 tileBatchModel = tileBatchMatrix();
    mat4 tileBatchModelView = viewMatrix * tileBatchModel;
    #define modelMatrix tileBatchModel
    #define modelViewMatrix tileBatchModelView
    #define normalMatrix mat3(tileBatchModelView)
#endif
`;

/** Texels of a draw's row in uTileDraws: its matrix, then four of the layer's own. */
export const TILE_DRAW_TEXELS = 8;

/**
 * The same for a PagedBatch (src/script/terrain/tilePages.ts): a draw's row
 * also carries what its layer would otherwise set as uniforms per tile, read
 * into tileDrawA to tileDrawD.
 */
export const TILE_DRAW_PARS_VERTEX = `
#ifdef USE_BATCHING
  #if ! defined( GL_ANGLE_multi_draw )
  #define gl_DrawID _gl_DrawID
  uniform int _gl_DrawID;
  #endif
  uniform highp sampler2D uTileDraws;
  uniform int uTileDrawBase;
  mat4 tileDrawModel;
  vec4 tileDrawA;
  vec4 tileDrawB;
  vec4 tileDrawC;
  vec4 tileDrawD;
  void readTileDraw() {
    int j = (uTileDrawBase + gl_DrawID) * ${TILE_DRAW_TEXELS};
    int width = textureSize(uTileDraws, 0).x;
    ivec2 at = ivec2(j % width, j / width);
    tileDrawModel = mat4(
      texelFetch(uTileDraws, at, 0),
      texelFetch(uTileDraws, at + ivec2(1, 0), 0),
      texelFetch(uTileDraws, at + ivec2(2, 0), 0),
      texelFetch(uTileDraws, at + ivec2(3, 0), 0));
    tileDrawA = texelFetch(uTileDraws, at + ivec2(4, 0), 0);
    tileDrawB = texelFetch(uTileDraws, at + ivec2(5, 0), 0);
    tileDrawC = texelFetch(uTileDraws, at + ivec2(6, 0), 0);
    tileDrawD = texelFetch(uTileDraws, at + ivec2(7, 0), 0);
  }
#endif
`;

/** First thing in main, like TILE_BATCH_VERTEX. */
export const TILE_DRAW_VERTEX = `
#ifdef USE_BATCHING
    readTileDraw();
    mat4 tileDrawModelView = viewMatrix * tileDrawModel;
    #define modelMatrix tileDrawModel
    #define modelViewMatrix tileDrawModelView
#endif
`;
