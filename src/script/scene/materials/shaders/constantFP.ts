import { HAZE_MATERIAL_PARS_FRAGMENT } from './haze';
import { DITHER_PARS_FRAGMENT } from './dither';
import { LOG_DEPTH_FRAGMENT, LOG_DEPTH_PARS_FRAGMENT } from './logDepth';
import { CUTAWAY_PARS_FRAGMENT } from './cutaway';
import { LAMP_PARS_FRAGMENT } from './lamps';
import { SNOW_OBJECT_PARS_FRAGMENT } from './snow';
import { ROOF_COURSE_M, ROOF_TILES_MARK, ROOF_WAVE_M } from '../../../terrain/roofTiles';

export const ConstantFragProgram: string = `
  precision highp float;

  uniform float distance;
  uniform int shadingType;
  uniform vec3 color;
  uniform vec3 colorSecondary;
  uniform int fogType;
  varying vec3 vHazeRay;
  uniform float clipBelowY;

  varying float shade;
  varying vec3 vLight;
  varying float vWorldY;
  varying float vDist;
#ifdef VERTEX_TONES
  varying vec3 vToneColor;
  varying vec3 vToneShade;
  #define TONE_PRIMARY vToneColor
  #define TONE_SECONDARY vToneShade
#else
  #define TONE_PRIMARY color
  #define TONE_SECONDARY colorSecondary
#endif
#ifdef PROMINENCE_CUT
  varying vec4 vFacade;
  varying float vFacadeTop;
  varying float vRoofSun;
  float facadeHash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
  /**
   * A building's own facade colour: plaster in muted light green, pink, yellow,
   * white or brown (no loud colours), mixed with the palette's wall tone so time of
   * day and palette still carry. Most brick is painted over too; the rest
   * turns pastel brown, not red-brown.
   */
  vec3 facadeWall(vec3 tone) {
    float z = vFacade.z;
    if (z < 0.0) return tone;
    bool brick = z >= 16384.0;
    float s = brick ? z - 16384.0 : z;
    float h = facadeHash(s + 21.0);
    // Brick: 60 in a hundred white as well, 30 pastel brown, the other 10 share green, pink and yellow.
    if (brick) h = h < 0.10 ? h * 3.0 : h + 0.20;
    if (brick && h >= 0.90) return vec3(0.68, 0.52, 0.40) * mix(0.92, 1.06, facadeHash(s + 23.0));
    // Muted shades, per hundred buildings: 2 light green, 5 pink, 23 yellow, 60 white, 10 pastel brown.
    vec3 c = h < 0.02 ? vec3(0.62, 0.76, 0.55)
      : h < 0.07 ? vec3(0.85, 0.62, 0.62)
      : h < 0.30 ? vec3(0.86, 0.78, 0.48)
      : h < 0.90 ? vec3(0.86, 0.85, 0.82)
      : vec3(0.70, 0.56, 0.43);
    // Painted brick keeps nothing of the dark brick tone.
    float lum = brick ? 0.68 : dot(tone, vec3(0.3, 0.59, 0.11));
    return mix(brick ? c : tone, c * mix(1.0, lum / 0.68, 0.5), 0.9);
  }
  /**
   * Windows and doors on one wall, fitted between its corners: the wall holds
   * a whole number of bays, each with its window in the middle, and as many
   * storeys as fit under the eaves, so none is cut or wraps round a corner.
   * Each building draws its own window size; the glass is black. Returns the colour in .rgb and how much of it in .a
   * (0: plain wall).
   */
  vec4 facadeColor(vec3 wall) {
    vec4 f = vFacade;
    if (f.z < 0.0 || vDist > 4000.0) return vec4(0.0);
    bool brick = f.z >= 16384.0;
    float s = brick ? f.z - 16384.0 : f.z;
    float len = f.w;
    vec4 none = vec4(0.0);
    float storey = 2.8 + facadeHash(s + 1.0) * 0.4;
    // Every window of a building alike, as real ones are.
    float hh = 0.5 * mix(1.1, 1.5, facadeHash(s + 4.0));
    // Negative on the wall that has the building's door.
    float top = abs(vFacadeTop);
    bool doorWall = vFacadeTop < 0.0;
    // Storeys counted down from the eaves: a wall's foot may sit in the
    // ground on a slope, its top never does.
    float storeys = floor((top - 0.4) / storey + 0.35);
    float wantBay = 2.2 + facadeHash(s + 2.0) * 1.2;
    // Half a metre of plain wall kept at each corner.
    float bays = floor((len - 1.0) / wantBay);
    if (bays < 1.0 || storeys < 1.0) return none;
    float bay = (len - 1.0) / bays;
    float x = f.x - 0.5;
    float fromTop = top - f.y;
    if (x < 0.0 || x >= bay * bays || fromTop < 0.0) return none;
    float bayIdx = floor(x / bay);
    float floorIdx = min(floor(fromTop / storey), storeys - 1.0);
    // Window centre: in the upper part of its storey, sill about 0.9 m up.
    float cy = top - (floorIdx + 1.0) * storey + 0.9 + hh;
    vec2 local = vec2(x - (bayIdx + 0.5) * bay, f.y - cy);
    // The door: one ground-floor bay of a door wall, near the middle.
    float doorBay = floor(bays * 0.5 + (facadeHash(s + 6.0 + len) - 0.5) * min(bays - 1.0, 2.0));
    if (floorIdx == storeys - 1.0 && bayIdx == doorBay && doorWall) {
      float dw = 0.5 * min(1.1, bay * 0.6);
      float doorY = f.y - max(0.0, top - storeys * storey);
      if (abs(local.x) < dw && doorY < 2.2) {
        vec3 door = mix(vec3(0.3, 0.16, 0.08), vec3(0.12, 0.22, 0.3), step(0.6, facadeHash(s + 9.0)));
        if (abs(local.x) > dw - 0.08 || doorY > 2.12) door = vec3(0.85, 0.84, 0.8);
        if (abs(local.x - dw * 0.6) < 0.04 && abs(doorY - 1.05) < 0.06) door = vec3(0.8, 0.7, 0.35);
        return vec4(door, 1.0);
      }
      return none;
    }
    float hw = 0.5 * min(mix(1.0, 1.7, facadeHash(s + 3.0)), bay - 0.5);
    if (abs(local.x) > hw || abs(local.y) > hh || cy - hh < 0.5) return none;
    float rim = min(hw - abs(local.x), hh - abs(local.y));
    if (rim < 0.1) return vec4(vec3(0.85, 0.84, 0.8), 1.0);
    float t = (local.y + hh) / (2.0 * hh);
    // Black glass, with a faint sheen towards the top.
    vec3 glass = mix(vec3(0.02, 0.02, 0.025), vec3(0.09, 0.1, 0.11), t);
    // Mullion down the middle of a wide window.
    if (hw > 0.6 && abs(local.x) < 0.04) glass = vec3(0.85, 0.84, 0.8);
    return vec4(glass, 1.0 - smoothstep(2500.0, 4000.0, vDist));
  }
  /**
   * Pantiles: what a tiled roof's colour is multiplied by. Waves side by side
   * along the eaves, lit on the flank toward the sun and dark in the trough,
   * in courses up the slope, each with its wavy lower edge throwing a shadow on
   * the one below. Every part averages 1 and fades out as it nears a pixel, so
   * a far roof keeps its plain colour and none shimmers.
   */
  float roofTiles() {
    vec2 p = vFacade.xy / vec2(${ROOF_WAVE_M.toFixed(3)}, ${ROOF_COURSE_M.toFixed(3)});
    vec2 fp = fwidth(p);
    if (vFacade.z > ${(ROOF_TILES_MARK + 0.5).toFixed(1)}) return 1.0;
    vec2 seen = 1.0 - smoothstep(vec2(0.2), vec2(0.55), fp);
    if (seen.x + seen.y <= 0.0) return 1.0;
    float wave = sin(6.2831853 * p.x);
    float flank = -cos(6.2831853 * p.x) * vRoofSun * 0.6;
    float light = 1.0 + (0.16 * wave + clamp(flank, -0.35, 0.35)) * seen.x;
    // The crest of a tile hangs a little lower than its trough.
    float y = p.y + 0.09 * wave * seen.x;
    float up = fract(y);
    float soft = max(fp.y, 0.02);
    float lip = 1.0 - smoothstep(0.16 - soft * 0.5, 0.16 + soft * 0.5, 1.0 - up);
    light *= 1.0 + (0.056 - 0.35 * lip) * seen.y;
    // No two tiles quite alike.
    float one = facadeHash(mod(floor(p.x + 0.25), 256.0) + 57.0 * mod(floor(y), 256.0));
    return light * (1.0 + (one - 0.5) * 0.14 * min(seen.x, seen.y));
  }
#endif
${LOG_DEPTH_PARS_FRAGMENT}
${HAZE_MATERIAL_PARS_FRAGMENT}
${DITHER_PARS_FRAGMENT}
${CUTAWAY_PARS_FRAGMENT}
${LAMP_PARS_FRAGMENT}
${SNOW_OBJECT_PARS_FRAGMENT}
  void main() {
    // Hide ship hull (etc.) below the waterline. Disabled when clipBelowY is very negative.
    // Threshold is in camera-relative world Y (absolute clip − RENDER_ORIGIN.y).
    if (clipBelowY > -1.0e20 && vWorldY < clipBelowY) {
      discard;
    }
    // Indoors on foot: not between the camera and the pilot (see cutaway.ts).
    float cutRim = cutaway(vHazeRay);
    vec3 diffuse;
    if (shadingType == 0) {
      if (shade > 0.9) {
        diffuse = TONE_PRIMARY;
      } else if (shade > 0.8) {
        vec2 screen = gl_FragCoord.xy;
        bool dithering = mod(floor(screen.x + screen.y), 2.0) > 0.5;
        diffuse = dithering ? TONE_PRIMARY : TONE_SECONDARY;
      } else {
        diffuse = TONE_SECONDARY;
      }
    } else {
      // Coloured light, not a grey multiply: see vLight in shadedVP. The
      // duotone branch above stays on the scalar shade on purpose: its two
      // authored tones are the whole look, and warming them would break it.
      // The hangar's own faces get the lamps' light here, per pixel (lamps.ts).
      diffuse = TONE_PRIMARY * lampLight(vLight);
    }
#ifdef PROMINENCE_CUT
    if (shadingType != 0) diffuse = facadeWall(TONE_PRIMARY) * lampLight(vLight);
    vec4 fc = facadeColor(facadeWall(TONE_PRIMARY));
    diffuse = mix(diffuse, fc.rgb * lampLight(vLight), fc.a);
    diffuse *= roofTiles();
#endif
#ifdef GROUND_SNOW
    diffuse = mix(winterColour(diffuse, vWinter), vSnowLit, objectSnow(0.0));
#endif
    gl_FragColor = vec4(cutRim > 0.5 ? CUT_RIM_COLOR : hazed(diffuse, vHazeRay), 1.0);
${LOG_DEPTH_FRAGMENT}
  }
`;
