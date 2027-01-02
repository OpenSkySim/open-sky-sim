/**
 * The title scene's camera (titleScene.ts), in px of a picture of a fixed size
 * that covers the screen, so the sky is composed once for every window shape.
 * It looks level; the sea's horizon lies lower, by the dip from its height.
 */

import { WGS84_A } from '../terrain/geodesy';

export const TITLE_IMAGE_W = 1672;
export const TITLE_IMAGE_H = 941;

/** Focal length, as a share of the picture's width. */
export const TITLE_FOCAL = 0.75;
/** Height of the camera, m. */
export const TITLE_CAMERA_M = 8500;
/**
 * The title's planet is this many times smaller than the earth: from this height
 * the real one's horizon bends by a mere hundredth of the screen.
 */
export const TITLE_PLANET_SHRINK = 25;
export const TITLE_PLANET_R = WGS84_A / TITLE_PLANET_SHRINK;
/** How far below eye level the sea's horizon lies, radians, on the title's planet and on the earth. */
export const TITLE_DIP = Math.acos(TITLE_PLANET_R / (TITLE_PLANET_R + TITLE_CAMERA_M));
export const TITLE_EARTH_DIP = Math.acos(WGS84_A / (WGS84_A + TITLE_CAMERA_M));
/** Height of the sea's horizon in the middle of the picture, px from the top. */
export const TITLE_SEA_Y = 428;
/** Height of the camera's eye level, px from the top. */
export const TITLE_HORIZON_Y = TITLE_SEA_Y - Math.tan(TITLE_DIP) * TITLE_FOCAL * TITLE_IMAGE_W;

/** Picture px of a point in front of the camera. */
export function projectToImage(p: readonly [number, number, number]): [number, number] {
    const k = TITLE_FOCAL * TITLE_IMAGE_W / p[2];
    return [TITLE_IMAGE_W / 2 + p[0] * k, TITLE_HORIZON_Y - p[1] * k];
}

/** Slopes (left, right, top, bottom) of the view through a window of this size, the picture covering it, centred. */
export function viewSlopes(width: number, height: number): [number, number, number, number] {
    const scale = Math.max(width / TITLE_IMAGE_W, height / TITLE_IMAGE_H);
    const f = TITLE_FOCAL * TITLE_IMAGE_W;
    const halfW = width / scale / 2, halfH = height / scale / 2;
    return [-halfW / f, halfW / f,
        (TITLE_HORIZON_Y - (TITLE_IMAGE_H / 2 - halfH)) / f, (TITLE_HORIZON_Y - (TITLE_IMAGE_H / 2 + halfH)) / f];
}
