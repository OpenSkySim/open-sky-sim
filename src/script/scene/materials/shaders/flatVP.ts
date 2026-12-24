import { HAZE_PARS_VERTEX } from './haze';
import { LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX } from './logDepth';
import { LAKE_TONE_FLAG } from '../../../terrain/lakeLevel';
import { SNOW_OBJECT_PARS_VERTEX, SNOW_SUN_PARS } from './snow';
import { TILE_BATCH_PARS_VERTEX, TILE_BATCH_VERTEX } from './tileBatch';

const shader = (highp: boolean): string => `
  precision highp float;

  uniform float halfWidth;
  uniform float halfHeight;
  uniform int shadingType;

  varying vec3 vPosition;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec2 vUv;
#ifdef VERTEX_ALPHA_DITHER
  attribute float ditherLevel;
  varying float vDitherLevel;
#endif
#ifdef INSTANCE_TONES
  attribute vec3 toneA;
  attribute vec3 toneB;
  varying vec3 vToneA;
  varying vec3 vToneB;
#endif
#ifdef SECOND_TONE
  attribute float secondTone;
  varying float vSecondTone;
#endif
#ifdef LAKE_ICE
  /** Thickness of the ice, metres; 0 on rivers and the sea. */
  varying float vIce;
#endif
${LOG_DEPTH_PARS_VERTEX}
${HAZE_PARS_VERTEX}
${TILE_BATCH_PARS_VERTEX}
${SNOW_SUN_PARS}
${SNOW_OBJECT_PARS_VERTEX}
  void main() {
${TILE_BATCH_VERTEX}
  #ifdef USE_INSTANCING
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vec4 viewPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
  #endif
    vPosition = vec3(worldPos.x, 0.0, worldPos.z);
    vHazeRay = worldPos.xyz;
#ifdef GROUND_SNOW
    // Laid on the ground, and taken as level.
    setSnow(worldPos.xyz, vec3(0.0, 1.0, 0.0));
#endif
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = -viewPos.xyz;
    vUv = uv;
#ifdef VERTEX_ALPHA_DITHER
    vDitherLevel = ditherLevel;
#endif
#ifdef INSTANCE_TONES
    vToneA = toneA;
    vToneB = toneB;
#endif
#ifdef SECOND_TONE
    vSecondTone = secondTone;
#endif
#ifdef LAKE_ICE
    // The tone attribute also carries whether this is a lake (lakeLevel.ts).
    float lake = step(${LAKE_TONE_FLAG.toFixed(1)} - 0.5, secondTone);
    vSecondTone -= lake * ${LAKE_TONE_FLAG.toFixed(1)};
    vIce = lake > 0.5 && uSnowOn > 0.5 ? winterAt(snowPlace(worldPos.xyz)).z : 0.0;
#endif
    vec4 pos = projectionMatrix * viewPos;`+ (highp ? '' : `
    if (shadingType != 3) {
      pos.x = floor(pos.x / pos.w * halfWidth + 0.5) / halfWidth * pos.w;
      pos.y = floor(pos.y / pos.w * halfHeight + 0.5) / halfHeight * pos.w;
    }`) + `
    gl_Position = pos;
${LOG_DEPTH_VERTEX}
  }
`;

export const FlatVertProgram: string = shader(false);
export const HighpFlatVertProgram: string = shader(true);
