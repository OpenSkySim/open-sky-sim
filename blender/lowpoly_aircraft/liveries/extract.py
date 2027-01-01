"""Read patch outlines out of a flat-coloured paint guide: top view and side view, nose to the left.

  python extract.py GUIDE.png su33_guide.json [debug.png]

Writes outlines in metres (s aft of the nose; x to port for the top view, height for the side view), largest
first, so painting them in order rebuilds the nesting. Only the outlines are stored, never the drawing.
"""
import json
import sys

import cv2
import numpy as np

# the guide's own colour key
PALETTE = {'grey': (176, 193, 196), 'light': (62, 163, 220), 'dark': (23, 107, 154), 'white': (238, 238, 224)}
NAMES = list(PALETTE)
UP = 8
LENGTH = 21.1                       # radome tip to tail stinger, metres
# crops in the 736 x 520 guide: the top view (without the legend) and the side view
TOP = dict(box=(112, 30, 690, 408), skip=[(0, 236, 240, 408)])
SIDE = dict(box=(140, 355, 712, 488), skip=[])


def classify(rgb, box, skip):
    x0, y0, x1, y1 = box
    crop = rgb[y0:y1, x0:x1].astype(np.float32)
    for a, b, c, d in skip:
        crop[max(b - y0, 0):max(d - y0, 0), max(a - x0, 0):max(c - x0, 0)] = 255
    big = cv2.resize(crop, None, fx=UP, fy=UP, interpolation=cv2.INTER_CUBIC)
    keys = np.array([PALETTE[n] for n in NAMES] + [(255, 255, 255)], np.float32)
    dist = np.stack([np.linalg.norm(big - k, axis=2) for k in keys])
    label = dist.argmin(0)
    unknown = (dist.min(0) > 34) & (big.min(axis=2) < 250)          # linework and blends
    # fill the linework from its neighbours, so panel lines do not cut the patches apart
    label[unknown] = 255
    label = label.astype(np.uint8)
    kernel = np.ones((3, 3), np.uint8)
    for _ in range(3 * UP):
        hole = label == 255
        if not hole.any():
            break
        for value in range(len(NAMES) + 1):
            grown = cv2.dilate((label == value).astype(np.uint8), kernel) > 0
            label[hole & grown & (label == 255)] = value
    label[label == 255] = len(NAMES)
    return cv2.medianBlur(label, 2 * UP + 1)


def outlines(label):
    body = (label < len(NAMES)).astype(np.uint8)
    n, comp, stats, _ = cv2.connectedComponentsWithStats(body)
    main = 1 + stats[1:, cv2.CC_STAT_AREA].argmax()
    body = comp == main
    found = []
    for i, name in enumerate(NAMES):
        mask = ((label == i) & body).astype(np.uint8)
        contours, tree = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        for j, c in enumerate(contours):
            if tree[0][j][3] != -1 or cv2.contourArea(c) < 28 * UP * UP:
                continue
            pts = cv2.approxPolyDP(c, 1.7 * UP, True)[:, 0]
            if len(pts) >= 3:
                found.append((cv2.contourArea(c), name, pts / UP))
    found.sort(key=lambda f: -f[0])
    ys, xs = np.nonzero(body)
    return found, (xs.min() / UP, xs.max() / UP, ys.min() / UP, ys.max() / UP)


def main(src, out, debug=None):
    rgb = cv2.cvtColor(cv2.imread(src), cv2.COLOR_BGR2RGB)
    data = {'palette': {n: '#%02x%02x%02x' % c for n, c in PALETTE.items()}}
    shots = []
    for view, spec in (('top', TOP), ('side', SIDE)):
        label = classify(rgb, spec['box'], spec['skip'])
        found, (left, right, up, down) = outlines(label)
        # the pitot probe is not part of the length: measure from the white radome, and level on its tip
        radome = max((f for f in found if f[1] == 'white'), key=lambda f: f[0])[2]
        left = radome[:, 0].min()
        datum = radome[radome[:, 0] < left + 3][:, 1].mean()
        k = (right - left) / LENGTH
        x0, y0 = spec['box'][:2]
        data[view] = {'k': k, 'nose': float(left + x0), 'datum': float(datum + y0), 'shapes': [
            [name, [[round(float((x - left) / k), 3), round(float((datum - y) / k if view == 'side' else (y - datum) / k), 3)]
                    for x, y in pts]] for _, name, pts in found]}
        print(view, 'px/m %.2f' % k, 'nose', round(left + x0, 1), 'datum', round(float(datum + y0), 1), 'shapes', len(found))
        lut = np.array([PALETTE[n] for n in NAMES] + [(255, 0, 255)], np.uint8)
        canvas = lut[label]
        for _, name, pts in found:
            cv2.polylines(canvas, [(pts * UP).astype(np.int32)], True, (255, 0, 0), 2)
        shots.append(cv2.resize(canvas, None, fx=3 / UP, fy=3 / UP))
    json.dump(data, open(out, 'w'), separators=(',', ':'))
    if debug:
        w = max(s.shape[1] for s in shots)
        cv2.imwrite(debug, cv2.cvtColor(np.vstack([np.pad(s, ((0, 0), (0, w - s.shape[1]), (0, 0)), constant_values=255)
                                                   for s in shots]), cv2.COLOR_RGB2BGR))


if __name__ == '__main__':
    main(*sys.argv[1:])
