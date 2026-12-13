"""ink: measure line drawings in pixels, outside Blender (Python 3 + Pillow + numpy).

Pixel coordinates are (u right, v down) from the image's top-left, as lpj.px_to_world takes them.
Every command takes --box U0 V0 U1 V1 to keep to one view of a multi-view sheet, and
--ink dark|light (light: white lines on a blueprint) with --thresh 0..255.

    python ink.py extent IMG [--box ...]
        Ink bounding box: nose tip / tail / wing-tip pixels for the scale (lpj.scale_from).

    python ink.py profile IMG --step 4 [--box ...] [--axis u|v]
        Outer silhouette per column (axis u: [u, v_top, v_bottom], side view top and bottom
        lines) or per row (axis v: [v, u_left, u_right], top view widths). JSON on stdout.

    python ink.py section IMG --centre U V --n 13 [--side right|left] [--hit last|first] [--box ...]
        Half cross-section as rays from the centre, top (0 deg) round that side to the bottom
        (180 deg): the outermost ink on each ray (--hit first: the first line out from the
        centre, when wings or pylons reach past the body), top centre -> bottom centre, for
        lpj.outline_from_px. Use a centre inside the section; concave shapes (nacelles beside a
        fuselage) need more rays or a hand trace.

    python ink.py overlay DRAWING RENDER OUT.png [--box ...] [--k M_PER_PX]
        Lays an lpj.render_view silhouette (same pixel grid) over the drawing, writes OUT.png and
        prints two distances (px and, with --k, cm; mean, 95th percentile, max, worst places):
          model outline -> nearest drawn line        (the model bulges past the drawing)
          drawing's outer silhouette -> model outline (parts missing, too short or too thin)
        Render without the gear (or other parts) the drawing does not show.
"""
from __future__ import annotations

import argparse
import json
import math
import sys

import numpy as np
from PIL import Image


def ink_mask(path: str, ink: str = 'dark', thresh: int = 128, box=None) -> tuple[np.ndarray, tuple[int, int]]:
    im = Image.open(path).convert('RGBA')
    a = np.asarray(im).astype(np.float32)
    lum = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
    m = (lum < thresh) if ink == 'dark' else (lum > thresh)
    m &= a[..., 3] > 127
    off = (0, 0)
    if box:
        u0, v0, u1, v1 = (int(c) for c in box)
        keep = np.zeros_like(m)
        keep[v0:v1 + 1, u0:u1 + 1] = True
        m &= keep
        off = (u0, v0)
    return m, off


def cmd_extent(a) -> None:
    m, _ = ink_mask(a.image, a.ink, a.thresh, a.box)
    vs, us = np.nonzero(m)
    if not len(us):
        sys.exit('no ink')
    out = {'u': [int(us.min()), int(us.max())], 'v': [int(vs.min()), int(vs.max())]}
    # the extreme points themselves (nose tip / tail tip on a side view)
    out['left_px'] = [int(us.min()), int(np.median(vs[us == us.min()]))]
    out['right_px'] = [int(us.max()), int(np.median(vs[us == us.max()]))]
    out['top_px'] = [int(np.median(us[vs == vs.min()])), int(vs.min())]
    out['bottom_px'] = [int(np.median(us[vs == vs.max()])), int(vs.max())]
    print(json.dumps(out))


def cmd_profile(a) -> None:
    m, _ = ink_mask(a.image, a.ink, a.thresh, a.box)
    if a.axis == 'v':
        m = m.T
    rows = []
    cols = np.nonzero(m.any(0))[0]
    if not len(cols):
        sys.exit('no ink')
    for c in range(int(cols.min()), int(cols.max()) + 1, a.step):
        hits = np.nonzero(m[:, c])[0]
        if len(hits):
            rows.append([c, int(hits.min()), int(hits.max())])
    print(json.dumps(rows))


def cmd_section(a) -> None:
    m, _ = ink_mask(a.image, a.ink, a.thresh, a.box)
    cu, cv = a.centre
    h, w = m.shape
    sgn = 1.0 if a.side == 'right' else -1.0
    reach = math.hypot(w, h)
    pts = []
    for i in range(a.n):
        th = math.pi * i / (a.n - 1)              # 0 top, pi bottom
        du, dv = sgn * math.sin(th), -math.cos(th)
        best = None
        r = 0.0
        while r < reach:
            u, v = int(round(cu + du * r)), int(round(cv + dv * r))
            if not (0 <= u < w and 0 <= v < h):
                break
            if m[v, u]:
                best = (u, v)
                if a.hit == 'first':
                    break
            r += 0.5
        if best is None:
            best = (int(round(cu)), int(round(cv)))
        pts.append(list(best))
    # the ends sit on the centreline
    pts[0][0] = pts[-1][0] = int(round(cu))
    print(json.dumps(pts))


def _boundary(mask: np.ndarray) -> np.ndarray:
    """Pixels of a mask with a 4-neighbour outside it."""
    inner = mask.copy()
    inner[1:, :] &= mask[:-1, :]
    inner[:-1, :] &= mask[1:, :]
    inner[:, 1:] &= mask[:, :-1]
    inner[:, :-1] &= mask[:, 1:]
    return mask & ~inner


def _distance(src: np.ndarray, reach: int = 80) -> np.ndarray:
    """Chessboard distance (px) of every pixel to the nearest pixel of src, capped at reach."""
    d = np.full(src.shape, reach, np.int32)
    front = src.copy()
    d[front] = 0
    seen = front.copy()
    for r in range(1, reach):
        grown = front.copy()
        grown[1:, :] |= front[:-1, :]
        grown[:-1, :] |= front[1:, :]
        grown[:, 1:] |= grown[:, :-1].copy()
        grown[:, :-1] |= grown[:, 1:].copy()
        new = grown & ~seen
        if not new.any():
            break
        d[new] = r
        seen |= new
        front = grown
    return d


def _outer(mask: np.ndarray) -> np.ndarray:
    """The outer silhouette of a line drawing: first and last ink pixel of every row and column."""
    out = np.zeros_like(mask)
    for axis in (0, 1):
        m = mask if axis == 0 else mask.T
        o = out if axis == 0 else out.T
        cols = np.nonzero(m.any(0))[0]
        first = m.argmax(0)
        last = m.shape[0] - 1 - m[::-1].argmax(0)
        o[first[cols], cols] = True
        o[last[cols], cols] = True
    return out


def _report(name: str, pts: np.ndarray, dist: np.ndarray, k: float, worst: int) -> None:
    vs, us = np.nonzero(pts)
    d = dist[vs, us].astype(np.float32)
    if not len(d):
        print(f'  {name}: nothing to measure')
        return
    unit = (lambda px: f'{px:.1f} px' + (f' ({px * k * 100:.1f} cm)' if k else ''))
    print(f'  {name}: mean {unit(float(d.mean()))}  p95 {unit(float(np.percentile(d, 95)))}  max {unit(float(d.max()))}')
    taken: list[tuple[int, int]] = []
    for i in np.argsort(-d):
        if len(taken) >= worst or d[i] <= 2:
            break
        u, v = int(us[i]), int(vs[i])
        if all(abs(u - a) + abs(v - b) > 25 for a, b in taken):
            taken.append((u, v))
            print(f'      at px ({u}, {v}): {unit(float(d[i]))}')


def cmd_overlay(a) -> None:
    drawing = Image.open(a.drawing).convert('RGBA')
    render = Image.open(a.render).convert('RGBA')
    if render.size != drawing.size:
        sys.exit(f'render {render.size} and drawing {drawing.size} differ: render with lpj.render_view on this reference')
    model = np.asarray(render)[..., 3] > 127
    ink, _ = ink_mask(a.drawing, a.ink, a.thresh, a.box)
    if a.box:
        u0, v0, u1, v1 = (int(c) for c in a.box)
        keep = np.zeros_like(model)
        keep[v0:v1 + 1, u0:u1 + 1] = True
        model &= keep
    # picture: drawing, model tinted red at 45 %, drawing ink on top in black
    base = np.asarray(drawing.convert('RGB')).astype(np.float32)
    base[model] = 0.55 * base[model] + 0.45 * np.array([230, 40, 40], np.float32)
    base[ink] = (0, 0, 0)
    Image.fromarray(base.clip(0, 255).astype(np.uint8)).save(a.out)
    if not model.any():
        print(f'wrote {a.out}; the model is not in the picture: check the reference calibration')
        return
    edge = _boundary(model)
    k = a.k or 0.0
    print(f'wrote {a.out}')
    # Every model outline pixel should lie on some drawn line; every point of the drawing's outer
    # silhouette should lie on the model's outline (parts the model lacks, or too short / thin).
    _report("model outline -> nearest drawn line", edge, _distance(ink), k, a.worst)
    _report("drawing's outer silhouette -> model outline", _outer(ink), _distance(edge), k, a.worst)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)

    def common(p):
        p.add_argument('--box', type=float, nargs=4, metavar=('U0', 'V0', 'U1', 'V1'))
        p.add_argument('--ink', choices=('dark', 'light'), default='dark')
        p.add_argument('--thresh', type=int, default=128)

    p = sub.add_parser('extent')
    p.add_argument('image')
    common(p)
    p.set_defaults(fn=cmd_extent)
    p = sub.add_parser('profile')
    p.add_argument('image')
    p.add_argument('--step', type=int, default=4)
    p.add_argument('--axis', choices=('u', 'v'), default='u')
    common(p)
    p.set_defaults(fn=cmd_profile)
    p = sub.add_parser('section')
    p.add_argument('image')
    p.add_argument('--centre', type=float, nargs=2, required=True)
    p.add_argument('--n', type=int, default=13)
    p.add_argument('--side', choices=('right', 'left'), default='right')
    p.add_argument('--hit', choices=('last', 'first'), default='last',
                   help='last: outermost ink on the ray; first: the first line out from the centre (wings, pylons beyond)')
    common(p)
    p.set_defaults(fn=cmd_section)
    p = sub.add_parser('overlay')
    p.add_argument('drawing')
    p.add_argument('render')
    p.add_argument('out')
    p.add_argument('--k', type=float, help='m per px, to print deviations in cm')
    p.add_argument('--worst', type=int, default=8)
    common(p)
    p.set_defaults(fn=cmd_overlay)
    a = ap.parse_args()
    a.fn(a)


if __name__ == '__main__':
    main()
