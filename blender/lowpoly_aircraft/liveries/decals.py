"""Tiger heads and the digits 8 and 1 from a Kinetic Su-33 decal sheet, as flat polygons.

  python decals.py SHEET.webp su33_decals.json [preview.png]

Units are the decal's own height, centred, u to the right and v up. Only outlines and flat colours are stored.
"""
import json
import sys

import cv2
import numpy as np

UP = 6
TIGERS = {'tiger_l': (283, 30, 378, 125), 'tiger_r': (386, 30, 482, 125)}
DIGIT_ROW = (15, 150, 640, 225)              # "1 2 3 4 5 6 6 7 7 8 8 0"
DIGITS = {'1': 0, '8': 9}


def upscale(img, box):
    x0, y0, x1, y1 = box
    return cv2.resize(img[y0:y1, x0:x1], None, fx=UP, fy=UP, interpolation=cv2.INTER_CUBIC)


def rings(mask, colour, eps, smallest):
    contours, tree = cv2.findContours(mask.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    for j, c in enumerate(contours):
        if tree[0][j][3] == -1 and cv2.contourArea(c) >= smallest:
            pts = cv2.approxPolyDP(c, eps, True)[:, 0]
            if len(pts) >= 3:
                yield cv2.contourArea(c), colour, pts


def normalise(found, mask):
    ys, xs = np.nonzero(mask)
    h, cx, cy = ys.max() - ys.min(), (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    found.sort(key=lambda f: -f[0])
    return [[colour, [[round(float((x - cx) / h), 4), round(float((cy - y) / h), 4)] for x, y in pts]]
            for _, colour, pts in found]


def tiger(img, box, paper):
    big = upscale(img, box)
    mask = (np.linalg.norm(big.astype(np.float32) - paper, axis=2) > 22).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3 * UP, 3 * UP), np.uint8))
    _, comp, stats, _ = cv2.connectedComponentsWithStats(mask)
    head = comp == 1 + stats[1:, cv2.CC_STAT_AREA].argmax()
    smooth = cv2.medianBlur(big, 2 * UP + 1)
    pixels = smooth[head].astype(np.float32)
    cv2.setRNGSeed(1)
    _, label, centre = cv2.kmeans(pixels, 5, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5), 4,
                                  cv2.KMEANS_PP_CENTERS)
    classes = np.full(head.shape, -1)
    classes[head] = label[:, 0]
    colours = ['#%02x%02x%02x' % tuple(int(v) for v in c[::-1]) for c in centre]
    most = np.bincount(label[:, 0]).argmax()
    outline = max(rings(head, colours[most], 0.8 * UP, 0), key=lambda f: f[0])
    found = [(1e12, outline[1], outline[2])]
    for i, colour in enumerate(colours):
        found += list(rings(classes == i, colour, 0.8 * UP, 5 * UP * UP))
    return normalise(found, head)


def digit(img, index, grow):
    big = upscale(img, DIGIT_ROW).astype(np.int32)
    red = ((big[..., 2] - big[..., 1] > 45) & (big[..., 2] > 90)).astype(np.uint8)
    n, comp, stats, _ = cv2.connectedComponentsWithStats(red)
    glyphs = sorted((i for i in range(1, n) if stats[i, cv2.CC_STAT_HEIGHT] > 30 * UP),
                    key=lambda i: stats[i, cv2.CC_STAT_LEFT])
    mask = (comp == glyphs[index]).astype(np.uint8)
    ys, xs = np.nonzero(mask)
    mid = (xs.min() + xs.max()) // 2
    shape = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * grow + 1, 2 * grow + 1))) if grow else mask
    found = []
    for half in (slice(0, mid + 1), slice(mid, None)):          # halves have no holes
        part = np.zeros_like(shape)
        part[:, half] = shape[:, half]
        found += list(rings(part, 'ink', 0.6 * UP, UP * UP))
    return normalise(found, mask), float((xs.max() - xs.min()) / (ys.max() - ys.min()))


def main(src, out, preview=None):
    img = cv2.imread(src)
    paper = np.median(img[140:150, 20:700].reshape(-1, 3), axis=0).astype(np.float32)
    data = {name: tiger(img, box, paper) for name, box in TIGERS.items()}
    for ch, index in DIGITS.items():
        data[ch], data[ch + '_width'] = digit(img, index, 0)
        data[ch + '_edge'], _ = digit(img, index, 3 * UP)
    json.dump(data, open(out, 'w'), separators=(',', ':'))
    if preview:
        canvas = np.full((300, 1200, 3), 200, np.uint8)
        for k, names in enumerate((['tiger_l'], ['tiger_r'], ['8_edge', '8'], ['1_edge', '1'])):
            for name in names:
                for colour, pts in data[name]:
                    if colour == 'ink':
                        colour = '#ffffff' if name.endswith('edge') else '#c01020'
                    rgb = tuple(int(colour[i:i + 2], 16) for i in (5, 3, 1))
                    cv2.fillPoly(canvas, [np.array([(150 + 300 * k + u * 220, 150 - v * 220) for u, v in pts], np.int32)], rgb)
        cv2.imwrite(preview, canvas)


if __name__ == '__main__':
    main(*sys.argv[1:])
