"""The Su-27KUB "blue 21" four-view and its decal sheet, as outlines (see extract.py and decals.py).

  python extract_kub.py FOURVIEW.webp DECALS.webp su27kub_guide.json su27kub_decals.json [preview.png]
"""
import json
import sys

import cv2
import numpy as np

import decals
import extract

LENGTH = 21.1
PALETTE = {'light': (178, 214, 240), 'mid': (72, 136, 172), 'grey': (200, 208, 210)}
# both views have the nose to the right: (crop, skipped boxes, radome tip x, tail tip x, datum row)
VIEWS = {'top': ((40, 158, 700, 645), [(345, 150, 720, 292), (460, 440, 720, 650)], 682, 45, 401.5),
         'side': ((28, 14, 700, 162), [(230, 0, 720, 48)], 668, 32, 118)}
# decal sheet boxes; ink is what differs from the decal's own light blue backing
EMBLEMS = {'2_1': (303, 36, 380, 97), 'rook': (398, 94, 468, 132), 'logo': (686, 550, 735, 601)}


def views(src):
    rgb = cv2.cvtColor(cv2.imread(src), cv2.COLOR_BGR2RGB)
    extract.PALETTE, extract.NAMES = PALETTE, list(PALETTE)
    data = {'palette': {n: '#%02x%02x%02x' % c for n, c in PALETTE.items()}}
    for view, (box, skip, nose, tail, datum) in VIEWS.items():
        label = extract.classify(rgb, box, skip)
        found, _ = extract.outlines(label)
        k, (x0, y0) = (nose - tail) / LENGTH, box[:2]
        data[view] = {'shapes': [[name, [[round(float((nose - (x + x0)) / k), 3), round(float((datum - (y + y0)) / k), 3)]
                                         for x, y in pts]] for _, name, pts in found]}
        print(view, 'px/m %.2f' % k, 'shapes', len(found))
    return data


def emblem(img, box, colour):
    big = decals.upscale(img, box).astype(np.int32)
    b, g, r = big[..., 0], big[..., 1], big[..., 2]
    if colour == 'ink':
        ink = ((g < 125) & (r < 90)).astype(np.uint8)                        # navy on the lighter backing
    else:
        ink = ((g > 225) & (r > 225)).astype(np.uint8)                       # the rook's white wing
    ys, xs = np.nonzero(ink)
    mid = (xs.min() + xs.max()) // 2
    found = []
    for half in (slice(0, mid + 1), slice(mid, None)):
        part = np.zeros_like(ink)
        part[:, half] = ink[:, half]
        found += list(decals.rings(part, colour, 0.7 * decals.UP, 3 * decals.UP * decals.UP))
    return decals.normalise(found, ink), float((xs.max() - xs.min()) / (ys.max() - ys.min()))


def main(fourview, sheet, guide_out, decals_out, preview=None):
    json.dump(views(fourview), open(guide_out, 'w'), separators=(',', ':'))
    img, art = cv2.imread(sheet), {}
    for name, box in EMBLEMS.items():
        art[name], art[name + '_width'] = emblem(img, box, 'ink')
    art['rook_white'], _ = emblem(img, EMBLEMS['rook'], 'white')
    json.dump(art, open(decals_out, 'w'), separators=(',', ':'))
    if preview:
        canvas = np.full((300, 1200, 3), 235, np.uint8)
        for i, name in enumerate(EMBLEMS):
            for _, pts in art[name]:
                cv2.fillPoly(canvas, [np.array([(200 + 400 * i + u * 150, 150 - v * 150) for u, v in pts], np.int32)],
                             (150, 70, 20))
        cv2.imwrite(preview, canvas)


if __name__ == '__main__':
    main(*sys.argv[1:])
