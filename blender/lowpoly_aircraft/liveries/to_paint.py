"""The schemes in schemes.py as the Hangar's own Paint shapes (paint.json), so they can be edited there.

    python to_paint.py <aircraft.pack> <paint.json out> [--kind su33_v4]

A scheme's patches and markings are recorded, sorted into the Paint tool's views (top, bottom, side), and
pieces of one colour are merged into low-poly outlines. Pack and Paint frames are the same here:
side shapes are [z, y], top and bottom shapes [z, x].
"""
import json
import sys
import zipfile
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paint  # noqa: E402
import schemes  # noqa: E402
import traced  # noqa: E402

PX = 100                      # raster pixels per metre, camouflage
FINE = 320                    # and for numbers and insignia
SMALL = 1.6                   # shapes no larger than this (m) are markings and keep finer corners
BRUSH = 0.16                  # camouflage: how round the brush leaves a patch's edge (m)
LOOK = (0.766, -0.643)        # (x, y) of the angled view that sees one fin's inner face over the other fin

# whole outlines instead of the convex pieces the mesh painter needs
traced.patch = lambda pts: [[tuple(q) for q in pts]]
traced.triangulate = lambda poly: [list(poly)]


def whole_star(cx, cy, r, up=(0.0, 1.0)):
    a0 = np.arctan2(up[1], up[0])
    return [[(float(cx + (r if i % 2 == 0 else r * 0.4) * np.cos(a0 + i * np.pi / 5)),
              float(cy + (r if i % 2 == 0 else r * 0.4) * np.sin(a0 + i * np.pi / 5))) for i in range(10)]]


schemes.star = schemes.MARKS['star'] = whole_star


class Record:
    camo = fin = False

    def __init__(self, colour, outline, proj, where):
        self.colour, self.pts, self.proj, self.where = colour, [tuple(p) for p in outline], proj, where


def views_of(layer, g):
    """The Paint views a recorded layer paints: probes of its `where` rule."""
    us = [p[0] for p in layer.pts]
    vs = [p[1] for p in layer.pts]
    mid_u, mid_v = sum(us) / len(us), sum(vs) / len(vs)
    probe = layer.proj((0.0, 0.0, 0.0))[0]                    # s of z = 0: the model's front
    z = lambda s: probe - s
    points = [(mid_u, mid_v)] + layer.pts
    out = []
    if layer.proj((0.0, 7.0, 0.0))[1] == 7.0:                 # side projection (s, y)
        for side in (1, -1):
            if any(layer.where((side, 0.0, 0.0), (side * x, v, z(u))) for u, v in points for x in (0.2, 0.9, 1.6, 2.4, 2.8)):
                out.append(('side', side))
    else:                                                     # top projection (s, x)
        for view, up in (('top', 1), ('bottom', -1)):
            if any(layer.where((0.0, up, 0.0), (x, y, z(u))) for u, x in points for y in (-0.3, 0.3, 1.0)):
                out.append((view, 0))
    return out


def box(pts):
    us, vs = [p[0] for p in pts], [p[1] for p in pts]
    return min(us), min(vs), max(us), max(vs)


def overlaps(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def grouped(items):
    """[(key, [polygons])] in painting order, a polygon joining an earlier group of its view and colour
    when nothing painted in between lies under it."""
    groups = []
    for view, side, colour, pts in items:
        key, b = (view, side, colour), box(pts)
        for gkey, polys in reversed(groups):
            if gkey == key:
                polys.append(pts)
                break
            if gkey[:2] == (view, side) and any(overlaps(b, box(q)) for q in polys):
                groups.append((key, [pts]))
                break
        else:
            groups.append((key, [pts]))
    return groups


def bridge(outer, hole):
    """One outline with the hole cut into it (even-odd filling leaves it open)."""
    d = ((outer[:, None, :] - hole[None, :, :]) ** 2).sum(2)
    i, j = np.unravel_index(d.argmin(), d.shape)
    return np.concatenate([outer[:i + 1], hole[j:], hole[:j + 1], outer[i:]])


def merged(polys, brush=False, clip=None):
    pad = 40 if brush else 4
    px_m = PX if brush else FINE
    u0, v0, u1, v1 = box([p for q in polys for p in q])
    size = (int((v1 - v0) * px_m) + 2 * pad, int((u1 - u0) * px_m) + 2 * pad)
    mask = np.zeros(size, np.uint8)
    for q in polys:
        cv2.fillPoly(mask, [np.array([((u - u0) * px_m + pad, (v - v0) * px_m + pad) for u, v in q], np.int32)], 255)
    if brush:                     # round brush strokes: soft corners, grown a little so neighbours meet
        soft = cv2.GaussianBlur(mask, (0, 0), BRUSH * px_m)
        mask = np.where(soft > 108, 255, 0).astype(np.uint8)
    if clip:                      # keep only what lies on these faces
        keep = np.zeros(size, np.uint8)
        for q in clip:
            cv2.fillPoly(keep, [np.array([((u - u0) * px_m + pad, (v - v0) * px_m + pad) for u, v in q], np.int32)], 255)
        mask = cv2.bitwise_and(mask, cv2.dilate(keep, np.ones((3, 3), np.uint8)))
    contours, tree = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if tree is None:
        return
    for k, c in enumerate(contours):
        if tree[0][k][3] >= 0 or cv2.contourArea(c) < 0.004 * px_m * px_m:
            continue
        x, y, w, h = cv2.boundingRect(c)
        eps = 2.5 if brush else 1.0 if max(w, h) <= SMALL * px_m else 4.5
        ring = cv2.approxPolyDP(c, eps, True)[:, 0, :]
        if len(ring) < 3:
            continue
        child = tree[0][k][2]
        while child >= 0:
            hole = contours[child]
            if cv2.contourArea(hole) > 0.01 * px_m * px_m:
                inner = cv2.approxPolyDP(hole, eps, True)[:, 0, :]
                if len(inner) >= 3:
                    ring = bridge(ring, inner)
            child = tree[0][child][0]
        yield [((float(px) - pad) / px_m + u0, (float(py) - pad) / px_m + v0) for px, py in ring]


def fin_faces(files, manifest, g):
    """The inner faces of the left fin and rudder as [(s, y)] triangles (none on a single fin)."""
    out = []
    if g.fin_x < 0.8:
        return out
    parts = [(manifest['body'], (0, 0, 0))] + [(s['path'], tuple(s['pivot'])) for s in manifest['surfaces']]
    for path, offset in parts:
        for _, _, tri, _ in paint.triangles(files[path], offset, {paint.GREY}):
            a, b, c = (np.array(v[2]) for v in tri)
            n = np.cross(b - a, c - a)
            n /= np.linalg.norm(n) or 1.0
            mid = (a + b + c) / 3
            if n[0] < -0.6 and abs(mid[0] - g.fin_x) < 0.6 and mid[1] > 0.75 and g.front - mid[2] > g.fin_s0 - 0.6:
                out.append([(float(g.front - p[2]), float(p[1])) for p in (a, b, c)])
    return out


def fin_inner(layers, g):
    """The inner fin faces get the fins' camouflage and colour bands, no insignia. No side view can see them
    (the other fin is in the way), so these are camera shapes from above and across, mirrored to both fins."""
    if not g.fins_in:
        return []
    items = []
    for layer in layers:
        b = box(layer.pts)
        if layer.proj((0.0, 7.0, 0.0))[1] != 7.0 or not (layer.camo or layer.fin or max(b[2] - b[0], b[3] - b[1]) > SMALL):
            continue
        z = g.front - (b[0] + b[2]) / 2
        if any(layer.where((side, 0.0, 0.0), (side * g.fin_x, v, z)) for side in (1, -1)
               for v in (b[1], (b[1] + b[3]) / 2, b[3], 1.0, 2.0, 3.0) if v > 0.75):
            items.append(('fin', 0, (layer.colour, layer.camo), layer.pts))
    dx, dy = LOOK
    out = []
    for (_, _, (colour, camo)), polys in grouped(items):
        for ring in merged(polys, camo, g.fins_in):
            out.append({'view': 'dir:%s,%s,0' % (dx, dy), 'color': colour, 'mirror': True,
                        'pts': [[round(s - g.front, 3), round(-dy * g.fin_x + dx * v, 3)] for s, v in ring]})
    return out


def regions_of(layers, g, under, base):
    items = []
    if under != base:
        items.append(('bottom', 0, (under, False), [(-1.0, -g.hs - 1), (g.L + 1, -g.hs - 1), (g.L + 1, g.hs + 1), (-1.0, g.hs + 1)]))
    seen = set()
    for layer in layers:
        for view, side in views_of(layer, g):
            tag = (view, side, layer.camo, layer.colour, tuple((round(a, 3), round(b, 3)) for a, b in layer.pts))
            if tag not in seen:
                seen.add(tag)
                b = box(layer.pts)
                if view == 'side' and not layer.camo and max(b[2] - b[0], b[3] - b[1]) <= SMALL:
                    view = 'mark'
                items.append((view, side, (layer.colour, layer.camo), layer.pts))
    found = []                                               # (view, side, colour, [[z, v]])
    for (view, side, (colour, camo)), polys in grouped(items):
        for ring in merged(polys, camo):
            found.append((view, side, colour, [[round(g.front - s, 3), round(v, 3)] for s, v in ring]))
    inner = fin_inner(layers, g)
    out, twin = [], {}
    for n, (view, side, colour, pts) in enumerate(found):
        if view not in ('side', 'mark'):
            out.append({'view': view, 'color': colour, 'mirror': False, 'pts': pts})
            continue
        key = (view, colour, str(pts))
        first = twin.get(key)
        # the same outline on the other side joins its twin, unless that would slip it under something
        if first and first[1] != side and not any(
                v == view and d == side and overlaps(box(pts), box(q)) for v, d, _, q in found[first[2]:n]):
            region = first[0]
            if view == 'mark' and first[1] < 0:
                region.update(view='dir:-1,0,0', pts=[[z, y] for z, y in pts])
            region['mirror'] = True
            continue
        if view == 'side':
            region = {'view': 'side', 'color': colour, 'mirror': False, 'x_side': side, 'pts': pts}
        else:
            # markings are camera shapes, which the Hangar draws over the flat views: looking at the left
            # side (u = z) or the right one (u = -z)
            region = {'view': 'dir:%d,0,0' % -side, 'color': colour, 'mirror': False,
                      'pts': [[side * z, y] for z, y in pts]}
        out.append(region)
        twin[key] = (region, side, n)
    return out + inner


def main(pack, out, kind=None):
    with zipfile.ZipFile(pack) as z:
        files = {n: z.read(n) for n in z.namelist()}
    manifest = json.loads(files['manifest.json'])
    kind = kind or manifest['id']
    g = paint.shape_of(files, manifest, {paint.GREY, *schemes.RADOME.get(kind, ())})
    g.fins_in = fin_faces(files, manifest, g)
    skins = [{'id': 'default', 'name': 'Grey', 'regions': []}]
    for lid, s in schemes.for_aircraft(kind, g, Record).items():
        regions = regions_of(s['layers'], g, s['under'], s['base'])
        skins.append({'id': lid, 'name': s['name'], 'base': s['base'], 'regions': regions})
        print(kind, lid, 'shapes', len(regions), 'points', sum(len(r['pts']) for r in regions))
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps({'material': paint.GREY, 'skins': skins}, separators=(',', ':')))


if __name__ == '__main__':
    args = sys.argv[1:]
    main(args[0], args[1], args[args.index('--kind') + 1] if '--kind' in args else None)
