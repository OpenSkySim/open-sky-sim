import { HAZE_PARS_VERTEX } from './haze';
import { LAMP_PARS_VERTEX } from './lamps';
import { LOG_DEPTH_PARS_VERTEX, LOG_DEPTH_VERTEX } from './logDepth';
import { SNOW_OBJECT_PARS_VERTEX } from './snow';
import { TILE_DRAW_PARS_VERTEX, TILE_DRAW_VERTEX } from './tileBatch';
import { ROOF_TILES_MARK } from '../../../terrain/roofTiles';

/** Size of the VERTEX_TONES colour table (see `vertexTones` in materials.ts). */
export const VERTEX_TONE_COUNT = 16;

export const ShadedVertProgram: string = `
  precision highp float;

  uniform float halfWidth;
  uniform float halfHeight;
  uniform mat3 normalModelMatrix;
  uniform int shadingType;
  // Direction towards the sun (ENU) and its shading weights, all moved by the
  // time-of-day setting; see shaders/sun.ts. uSunShade is the scalar (ambient,
  // direct) pair; uSunAmbient / uSunDirect are the same two weights in colour.
  uniform vec3 uSunDir;
  uniform vec2 uSunShade;
  uniform vec3 uSunAmbient;
  uniform vec3 uSunDirect;
  uniform vec3 uSunTint;
  // 1 with the sun up, 0 at night: the rim light goes out with the sun.
  uniform float uRimFade;
  /**
   * 0 is the standard ramp; 1 deepens the shadow side (less skylight on faces
   * turned from the sun or looking down) and lifts the beam, so a gradient
   * across a Gouraud-shaded aircraft reads. Set per material (aircraft only).
   */
  uniform float uShadeContrast;

  /**
   * Skylight arrives from the dome overhead, not from all around, so how much
   * of it a surface collects depends on how much sky it can see. A flat ambient
   * term lit the underside of a wing exactly as brightly as its top, which is
   * what kept backlit shapes looking lit-but-dim instead of going to silhouette.
   */
  const float AMBIENT_SKY_FLOOR = 0.5;

  /** Same terminator sharpening as terrain, so meshes read from slope shading alone. */
  const float SHADOW_CONTRAST_POWER = 1.0;
  /** Skylight kept on a face fully turned from the sun, and the beam boost toward it. */
  const float SHADE_AWAY_AMBIENT = 0.8;
  const float SUN_FACING_GAIN = 1.12;
  /** The same three at uShadeContrast = 1. */
  const float AMBIENT_SKY_FLOOR_CONTRAST = 0.3;
  const float SHADE_AWAY_AMBIENT_CONTRAST = 0.5;
  const float SUN_FACING_GAIN_CONTRAST = 1.35;

  /** Fresnel rim: how sharply it tightens to the edge, and how far it lifts. */
  const float RIM_POWER = 3.0;
  const float RIM_STRENGTH = 0.35;

  varying float shade;
  varying vec3 vLight;
  varying float vWorldY;
  /** Camera distance at this vertex, so haze varies across a mesh, not per draw. */
  varying float vDist;
#ifdef VERTEX_TONES
  // Looked up here, not in the fragment shader: a vertex shader may index a
  // uniform array by any expression. Every vertex of a face carries the same
  // tone, so the varyings arrive uninterpolated in effect.
  attribute float tone;
  uniform vec3 uVertexTone[${VERTEX_TONE_COUNT}];
  uniform vec3 uVertexToneShade[${VERTEX_TONE_COUNT}];
  varying vec3 vToneColor;
  varying vec3 vToneShade;
  // A colour of its own (sRGB bytes, alpha 1 when there is one), drawn in
  // place of the tone while uVertexRaw is on: a measured roof. Every mesh with
  // this material must bind it - an unbound attribute reads (0, 0, 0, 1),
  // which is black. In linear light under uRawLight, like terrain imagery.
  attribute vec4 rawColor;
  uniform float uVertexRaw;
  uniform vec3 uRawLight;
  vec3 rawToLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  }
#endif
#ifdef PROMINENCE_CUT
  // The object this vertex belongs to: its centre (mesh-local metres) and its
  // prominence (decimetres). See \`prominenceCut\` in materials.ts.
  attribute vec4 site;
  uniform float uProminencePerM;
  uniform float uProminenceRangeM;
  // Along the wall from its start and above the base, the building's seed
  // (+16384 on brick, -1 on roofs and gables) and the wall's length; the
  // eaves. Decimetres in, metres out: windows, doors and bricks in constantFP.
  // On a tiled roof the seed is ${ROOF_TILES_MARK}, and the first two are the way along the eaves
  // and up the slope from them, in centimetres.
  attribute vec4 facade;
  attribute float facadeTop;
  varying vec4 vFacade;
  varying float vFacadeTop;
  // The sun's pull along a tiled roof's eaves, against the light the face gets.
  varying float vRoofSun;
#endif
${LOG_DEPTH_PARS_VERTEX}
${HAZE_PARS_VERTEX}
${LAMP_PARS_VERTEX}
${SNOW_OBJECT_PARS_VERTEX}
${TILE_DRAW_PARS_VERTEX}
  void main() {
${TILE_DRAW_VERTEX}
#ifdef PROMINENCE_CUT
    // Camera-relative lists: the camera is at the origin.
    float siteM = length((modelMatrix * vec4(site.xyz, 1.0)).xyz);
    if (site.w * 0.1 < uProminencePerM * siteM || siteM > uProminenceRangeM) {
      // Every vertex of the object lands on one point outside the clip volume:
      // its triangles are degenerate and never rasterise.
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      return;
    }
    bool roofTiles = facade.z < ${(ROOF_TILES_MARK + 0.5).toFixed(1)};
    vFacade = vec4(facade.xy * (roofTiles ? 0.01 : 0.1), facade.z, facade.w * 0.1);
    vFacadeTop = facadeTop * 0.1;
#endif
#ifdef VERTEX_TONES
    int toneIndex = int(tone + 0.5);
    vToneColor = uVertexTone[toneIndex];
    vToneShade = uVertexToneShade[toneIndex];
    if (uVertexRaw > 0.5 && rawColor.a > 0.5) {
      vToneColor = rawToLinear(rawColor.rgb) * uRawLight;
      vToneShade = vToneColor * 0.7;
    }
#endif
    vec3 worldNormal;

    if (shadingType == 2 || shadingType == 3) {
#ifdef USE_BATCHING
      // A tile's matrix scales alike on every axis: no inverse transpose.
      worldNormal = normalize(mat3(modelMatrix) * normal);
#else
      worldNormal = normalize(normalModelMatrix * normal);
#endif
    } else {
      // STATIC / DUOTONE: attribute is already in world/ENU for unrotated meshes.
      worldNormal = normalize(normal);
    }

    // Clamped at zero: a surface turned away from the sun receives none of the
    // beam, never a negative amount of it.
    float rawNdl = max(dot(worldNormal, uSunDir), 0.0);
    float ndl = pow(rawNdl, SHADOW_CONTRAST_POWER);
    // How much of the sky this surface can see, 1 looking up and a floor's
    // worth looking straight down.
    float skyFloor = mix(AMBIENT_SKY_FLOOR, AMBIENT_SKY_FLOOR_CONTRAST, uShadeContrast);
    float skyView = mix(skyFloor, 1.0, 0.5 + 0.5 * worldNormal.y);

    // Ambient floor so land keeps the palette base colour in shadow. The direct
    // weight fades to 0 as the sun sets, leaving night lit flat by its palette.
    // Faces turned from the sun lose part of their skylight, faces toward it
    // gain a boosted beam: contrast both ways around the old mid-tone.
    float awayAmbient = mix(SHADE_AWAY_AMBIENT, SHADE_AWAY_AMBIENT_CONTRAST, uShadeContrast);
    float ambientScale = mix(awayAmbient, 1.0, rawNdl);
    float directGain = mix(SUN_FACING_GAIN, SUN_FACING_GAIN_CONTRAST, uShadeContrast);
    shade = uSunShade.x * skyView * ambientScale + uSunShade.y * ndl * directGain;
    // Same ramp in colour: a reddened beam over a blue skylight fill, so a low
    // sun leaves the faces it strikes warmer than the ones it misses. Both
    // tints are luminance-normalised, so this matches shade in brightness.
    vLight = uSunAmbient * skyView * ambientScale + uSunDirect * ndl * directGain;

#ifdef PROMINENCE_CUT
    // Along the eaves the way buildingBuild.ts measures it. Out with the beam:
    // at night, and on a face the sun does not reach.
    vec2 eaves = vec2(worldNormal.z, -worldNormal.x);
    vRoofSun = roofTiles
      ? dot(eaves, uSunDir.xz) / max(length(eaves), 1.0e-3) * uSunShade.y * smoothstep(0.0, 0.15, rawNdl) / max(shade, 0.2)
      : 0.0;
#endif

    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldY = worldPos.y;
    vHazeRay = worldPos.xyz;
    vDist = length(worldPos.xyz);
#ifdef GROUND_SNOW
    setSnow(worldPos.xyz, worldNormal);
#endif

    // Rim light. The lists are drawn camera-relative, so the camera is at the
    // origin and the direction back to it is just the negated position.
    //
    // Gated twice over, because an ungated Fresnel is a chrome edge on
    // everything: only where the surface is turned away from the sun, and only
    // where the sun is behind the subject from where the camera stands. What is
    // left is the one case it is for - a shape against a bright sky, which
    // without it reads as a hole cut out of the background.
    vec3 toCamera = normalize(-worldPos.xyz);
    float backlit = max(-dot(toCamera, uSunDir), 0.0);
    float fresnel = pow(1.0 - max(dot(worldNormal, toCamera), 0.0), RIM_POWER);
    vLight += uSunTint * (fresnel * backlit * (1.0 - ndl) * RIM_STRENGTH) * uRimFade;

    // Under the ship's lamps, in their share: their own light, white and from
    // the panels overhead (lamps.ts), on the same ramp; no rim. A material lit
    // per pixel has its light mixed in by the fragment shader (lampLight).
    vLampPos = vec3(0.0);
    vLampNormal = vec3(0.0, 1.0, 0.0);
    vLampRamp = vec3(1.0);
    if (uLamp.x > 0.0) {
      float lamp = lampShade(worldPos.xyz, worldNormal, vec3(skyFloor, awayAmbient, directGain));
      shade = mix(shade, lamp, uLamp.x);
      if (uLamp.y < 1.5) vLight = mix(vLight, vec3(lamp), uLamp.x);
    }
    vec4 pos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    if (shadingType != 3) {
      pos.x = floor(pos.x / pos.w * halfWidth + 0.5) / halfWidth * pos.w;
      pos.y = floor(pos.y / pos.w * halfHeight + 0.5) / halfHeight * pos.w;
    }
    gl_Position = pos;
${LOG_DEPTH_VERTEX}
  }
`;
