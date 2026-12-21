import { HAZE_PARS_VERTEX } from './haze';
import { LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX } from './logDepth';

export const LineVertProgram: string = `
  precision highp float;

  uniform float halfWidth;
  uniform float halfHeight;
  uniform int shadingType;
#ifdef POINT_FADE
  // Whole up to uPointFadeM.x metres from the camera, then dimming evenly
  // until gone at .y (the fragment reads vPointFade as its alpha).
  uniform vec2 uPointFadeM;
  varying float vPointFade;
#endif

  varying vec3 vPosition;
  // Unused by lines (uGrazingHighlight is always 0 here) but declared to
  // match the varyings DepthFragProgram shares with the mesh vertex shaders.
  varying vec3 vNormalView;
  varying vec3 vViewDir;
${LOG_DEPTH_PARS_VERTEX}
${HAZE_PARS_VERTEX}
  void main() {
    vec4 tmpPos = modelMatrix * vec4(position, 1.0);
    vPosition = vec3(tmpPos.x, 0.0, tmpPos.z);
    vHazeRay = tmpPos.xyz;
    vNormalView = vec3(0.0, 0.0, 1.0);
    vViewDir = vec3(0.0, 0.0, 1.0);

    vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
    vec4 pos = projectionMatrix * viewPos;
#ifdef POINT_FADE
    vPointFade = 1.0 - clamp((length(viewPos.xyz) - uPointFadeM.x) / (uPointFadeM.y - uPointFadeM.x), 0.0, 1.0);
#endif
    if (shadingType != 3) {
      pos.x = floor(pos.x / pos.w * halfWidth + 0.5) / halfWidth * pos.w;
      pos.y = floor(pos.y / pos.w * halfHeight + 0.5) / halfHeight * pos.w;
    }
    gl_Position = pos;
${LOG_DEPTH_VERTEX}
  }
`;
