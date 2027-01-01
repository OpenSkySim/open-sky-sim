"""Three liveries per aircraft type, after real paint schemes. Colours and marking places are by eye.

A scheme is a base colour, an underside colour, a radome colour and a list of layers painted in order.
Top-view outlines are (s metres aft of the nose, x left, wrapped down the sides); side outlines are (s, y up).
"""
import math
import random

import traced

# materials besides VEHICLE_PLANE_GREY that are skin: the radomes, painted in one colour
RADOME = {'su33_v4': ('#c9cbc9',), 'su27kub': ('#dedfd8',),
          'mig35': ('#464a4f',), 'su25utg_v2': ()}


class Shape:
    def __init__(self, front, length, half_span, fins, pts):
        self.front, self.L, self.hs, self.pts = front, length, half_span, pts
        if not fins:
            raise ValueError('no fins found')
        s = [f[0] for f in fins]
        y = [f[1] for f in fins]
        self.fin_s0, self.fin_s1 = min(s), max(s)
        self.fin_y0, self.fin_y1 = min(y), max(y)
        self.fin_x = sum(f[2] for f in fins) / len(fins)

    def s(self, p):
        return self.front - p[2]

    def chord_mid(self, x):
        """Station in the middle of the skin found at this distance from the centre line."""
        s = [self.front - p[2] for p in self.pts if abs(abs(p[0]) - x) < 0.5 and self.front - p[2] < 0.76 * self.L]
        return (min(s) + max(s)) / 2 if s else self.L * 0.6

    def fin_point(self, f):
        """(s, y) at share f of the fin's height, on its middle line (swept aft going up)."""
        y = self.fin_y0 + f * (self.fin_y1 - self.fin_y0)
        s = self.fin_s0 + (self.fin_s1 - self.fin_s0) * (0.45 + 0.34 * f)
        return s, y


def ellipse(cx, cy, rx, ry, turn=0.0, n=16):
    c, s = math.cos(turn), math.sin(turn)
    return [(cx + rx * math.cos(a) * c - ry * math.sin(a) * s, cy + rx * math.cos(a) * s + ry * math.sin(a) * c)
            for a in (2 * math.pi * i / n for i in range(n))]


def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def bar(a, b, width):
    dx, dy = b[0] - a[0], b[1] - a[1]
    n = math.hypot(dx, dy) or 1.0
    px, py = -dy / n * width / 2, dx / n * width / 2
    return [(a[0] + px, a[1] + py), (b[0] + px, b[1] + py), (b[0] - px, b[1] - py), (a[0] - px, a[1] - py)]


def star(cx, cy, r, up=(0.0, 1.0)):
    """A five-point star as convex pieces; `up` is the direction of its top point."""
    a0 = math.atan2(up[1], up[0])
    ring = [(cx + (r if i % 2 == 0 else r * 0.4) * math.cos(a0 + i * math.pi / 5),
             cy + (r if i % 2 == 0 else r * 0.4) * math.sin(a0 + i * math.pi / 5)) for i in range(10)]
    pieces = [[ring[i - 1], ring[i], ring[(i + 1) % 10]] for i in range(0, 10, 2)]
    pieces.append([ring[i] for i in range(1, 10, 2)])
    return pieces


# Side numbers as the decal sheets draw them: even strokes with cut corners. Centre lines in a box W wide, 1 high.
W, C = 0.56, 0.15
_EIGHT_TOP = ((C, 0.5), (0, 0.5 + C), (0, 1 - C), (C, 1), (W - C, 1), (W, 1 - C), (W, 0.5 + C), (W - C, 0.5), (C, 0.5))
_EIGHT_LOW = ((C, 0.5), (0, 0.5 - C), (0, C), (C, 0), (W - C, 0), (W, C), (W, 0.5 - C), (W - C, 0.5))
_SIX = ((W, 1), (C, 1), (0, 1 - C), (0, C), (C, 0), (W - C, 0), (W, C), (W, 0.52 - C), (W - C, 0.52), (0, 0.52))
DIGITS = {
    '0': (((C, 0), (W - C, 0), (W, C), (W, 1 - C), (W - C, 1), (C, 1), (0, 1 - C), (0, C), (C, 0)),),
    '1': (((0.12, 0.76), (0.4, 1), (0.4, 0)),),
    '2': (((0, 1 - C), (C, 1), (W - C, 1), (W, 1 - C), (W, 0.66), (0, 0.14), (0, 0), (W, 0)),),
    '3': (((0, 1), (W - C, 1), (W, 1 - C), (W, 0.5 + C), (W - C, 0.5), (0.16, 0.5)),
          ((W - C, 0.5), (W, 0.5 - C), (W, C), (W - C, 0), (0, 0))),
    '4': (((0.42, 0), (0.42, 1), (0, 0.3), (W, 0.3)),),
    '5': (((W, 1), (0, 1), (0, 0.56), (W - C, 0.56), (W, 0.56 - C), (W, C), (W - C, 0), (0, 0)),),
    '6': (_SIX,),
    '7': (((0, 1), (W, 1), (W, 0.86), (0.14, 0)),),
    '8': (_EIGHT_TOP, _EIGHT_LOW),
    '9': (tuple((W - x, 1 - y) for x, y in _SIX),),
}
STROKE, EDGE, GAP = 0.135, 0.045, 0.2      # stroke width, outline and space between figures, as shares of the height


def number_width(text):
    return len(text) * (W * (1 - STROKE) + STROKE) + (len(text) - 1) * GAP


def strokes(text, grow=0.0):
    """Polygons covering `text`, height 1, centred, reading left to right: a bar per stroke, cut-cornered joints."""
    half = STROKE / 2 + grow
    left = -number_width(text) / 2
    joint = [(math.cos(math.pi * (k + 0.5) / 4), math.sin(math.pi * (k + 0.5) / 4)) for k in range(8)]
    out = []
    for i, ch in enumerate(text):
        x0 = left + i * (W * (1 - STROKE) + STROKE + GAP) + STROKE / 2
        for line in DIGITS[ch]:
            pts = [(x0 + x * (1 - STROKE), -0.5 + STROKE / 2 + y * (1 - STROKE)) for x, y in line]
            for j, (a, b) in enumerate(zip(pts, pts[1:])):
                dx, dy = b[0] - a[0], b[1] - a[1]
                n = math.hypot(dx, dy) or 1.0
                dx, dy = dx / n, dy / n
                k0 = half if j == 0 and pts[0] != pts[-1] else 0.0
                k1 = half if j == len(pts) - 2 and pts[0] != pts[-1] else 0.0
                p0, p1 = (a[0] - dx * k0, a[1] - dy * k0), (b[0] + dx * k1, b[1] + dy * k1)
                out.append([(p0[0] - dy * half, p0[1] + dx * half), (p1[0] - dy * half, p1[1] + dx * half),
                            (p1[0] + dy * half, p1[1] - dx * half), (p0[0] + dy * half, p0[1] - dx * half)])
            for p in pts[1:-1] + ([pts[0]] if pts[0] == pts[-1] else []):
                out.append([(p[0] + c * half * 1.082, p[1] + s * half * 1.082) for c, s in joint])
    return out


class Painter:
    def __init__(self, shape, Layer):
        self.g, self.Layer, self.layers = shape, Layer, []
        s = shape.s
        self.top_proj = lambda p: (s(p), p[0] + math.copysign(1.0, p[0] or 1.0) * max(0.0, -p[1]) * 1.2)
        self.side_proj = lambda p: (s(p), p[1])
        self.plan_proj = lambda p: (s(p), p[0])

    def add(self, colour, outline, proj, where, camo=False):
        layer = self.Layer(colour, outline, proj, where)
        layer.camo = camo                      # camouflage is painted with the brush, markings stay crisp
        self.layers.append(layer)

    # ---- camouflage
    def patches(self, colour, seed, count, size, turn=(-0.6, 0.6), sides=16):
        """Soft (sides 16) or hard-edged (sides 4-6) patches over the upper surfaces, with ragged edges:
        each is a meandering chain of lobes, fringed with small bites and followed by loose flecks."""
        rng, g = random.Random(seed), self.g
        soft = sides > 7
        upper = lambda n, c: n[1] > -0.45

        def blob(cs, cx, rx, ry, angle, corners):
            phase = rng.uniform(0, 2 * math.pi)
            c, sn = math.cos(angle), math.sin(angle)
            ring = [(cs + rx * math.cos(a) * c - ry * math.sin(a) * sn, cx + rx * math.cos(a) * sn + ry * math.sin(a) * c)
                    for a in (phase + 2 * math.pi * k / corners for k in range(corners))]
            self.add(colour, ring, self.top_proj, upper, camo=True)

        total = count * 4
        for i in range(total):
            cs = g.L * (i + rng.random()) / total
            cx = rng.uniform(-0.85, 0.85) * g.hs
            heading = rng.uniform(*turn) + (rng.random() < 0.5) * math.pi
            r = size * rng.uniform(0.28, 0.48)
            for k in range(rng.randint(3, 4)):
                angle = heading + rng.uniform(-0.6, 0.6)
                rx, ry = r * rng.uniform(0.6, 1.0), r * rng.uniform(0.28, 0.55)
                blob(cs, cx, rx, ry, angle, 9 if soft else rng.randint(3, 5))
                for _ in range(4):                                      # the ragged fringe
                    a = rng.uniform(0, 2 * math.pi)
                    ex, ey = rx * math.cos(a), ry * math.sin(a)
                    bs = cs + ex * math.cos(angle) - ey * math.sin(angle)
                    bx = cx + ex * math.sin(angle) + ey * math.cos(angle)
                    small = r * rng.uniform(0.12, 0.28)
                    blob(bs, bx, small * rng.uniform(1.0, 1.8), small * 0.7, rng.uniform(0, math.pi), 6 if soft else 3)
                step = heading + rng.uniform(-1.1, 1.1)
                cs, cx = cs + math.cos(step) * r * 0.8, cx + math.sin(step) * r * 0.8
            for _ in range(4):                                          # loose flecks off the end
                small = r * rng.uniform(0.1, 0.22)
                blob(cs + rng.uniform(-r, r), cx + rng.uniform(-r, r), small * 1.5, small * 0.8,
                     rng.uniform(0, math.pi), 6 if soft else 4)

    def broad(self, colour, seed, count, size, where):
        """Large smooth patches: chains of overlapping ellipses."""
        rng, g = random.Random(seed), self.g
        for i in range(count):
            cs = g.L * (i + rng.random()) / count
            cx = rng.uniform(-0.75, 0.75) * g.hs
            heading = rng.uniform(-0.6, 0.6) + (rng.random() < 0.5) * math.pi
            r = size * rng.uniform(0.75, 1.25)
            for _ in range(3):
                self.add(colour, ellipse(cs, cx, r * rng.uniform(0.7, 1.0), r * rng.uniform(0.35, 0.65),
                                         heading + rng.uniform(-0.45, 0.45), 13), self.top_proj, where, camo=True)
                step = heading + rng.uniform(-1.0, 1.0)
                cs, cx = cs + math.cos(step) * r * 0.85, cx + math.sin(step) * r * 0.85

    def digits(self, colours, seed, cell):
        """Pixel camouflage: ragged clusters of square cells, with stray pixels round them."""
        rng, g = random.Random(seed), self.g
        cells = {}
        for colour in colours:
            for _ in range(int(g.L * g.hs / 2.3)):
                i, j = rng.randint(0, int(g.L / cell)), rng.randint(-int(g.hs / cell), int(g.hs / cell))
                for _ in range(rng.randint(5, 16)):                     # a random walk
                    cells[(i, j)] = colour
                    di, dj = rng.choice(((1, 0), (1, 0), (-1, 0), (0, 1), (0, -1)))
                    i, j = i + di, j + dj
                cells[(i + rng.randint(-3, 3), j + rng.randint(-3, 3))] = colour
        for (i, j), colour in cells.items():                            # merge runs along the body
            if cells.get((i - 1, j)) == colour:
                continue
            end = i + 1
            while cells.get((end, j)) == colour:
                end += 1
            self.add(colour, rect(i * cell, j * cell, end * cell, (j + 1) * cell), self.top_proj,
                     lambda n, c: n[1] > -0.45)

    def fin_camo(self, colours, seed, count, size):
        """Patches on the fins and rudders, which the top-view camouflage cannot reach."""
        rng, g = random.Random(seed), self.g
        for i in range(count):
            for colour in colours:
                s = rng.uniform(g.fin_s0 + 0.4, g.fin_s1)
                y = g.fin_y0 + (g.fin_y1 - g.fin_y0) * (i + rng.random()) / count
                self.add(colour, ellipse(s, y, size * rng.uniform(0.7, 1.2), size * rng.uniform(0.25, 0.45),
                                         rng.uniform(0.2, 0.9), 11), self.side_proj, self.fin_where(0.75), camo=True)

    def tail_camo(self, colours, seed, size):
        """A patch of each colour across each tailplane, where the random patches leave them nearly plain."""
        rng, g = random.Random(seed), self.g
        for side in (1, -1):
            for k, colour in enumerate(colours):
                s, x = g.L * (0.84 + 0.07 * k) + rng.uniform(-0.3, 0.3), side * rng.uniform(2.6, 4.0)
                self.add(colour, ellipse(s, x, size * rng.uniform(0.8, 1.2), size * rng.uniform(0.3, 0.5),
                                         side * rng.uniform(0.5, 1.0), 11), self.plan_proj,
                         lambda n, c: n[1] > 0.45, camo=True)

    def fin_digits(self, colours, seed, cell, count):
        """Pixel camouflage on the fins and rudders."""
        rng, g = random.Random(seed), self.g
        for _ in range(count):
            colour = rng.choice(colours)
            s, y = rng.uniform(g.fin_s0 + 0.3, g.fin_s1), rng.uniform(g.fin_y0 + 0.4, g.fin_y1)
            for _ in range(rng.randint(5, 12)):
                self.add(colour, rect(s, y, s + cell, y + cell), self.side_proj, self.fin_where(0.75))
                self.layers[-1].fin = True
                ds, dy = rng.choice(((1, 0), (-1, 0), (1, 0), (0, 1), (0, -1)))
                s, y = s + ds * cell, y + dy * cell

    # ---- tail and nose
    def fin_where(self, y_min=None):
        g = self.g
        y_min = g.fin_y0 if y_min is None else y_min
        return lambda n, c: abs(n[0]) > 0.6 and c[1] > y_min - 0.05 and g.s(c) > g.fin_s0 - 0.6

    def fin_paint(self, colour, f0=0.0, f1=1.2):
        g = self.g
        h = g.fin_y1 - g.fin_y0
        y0, y1 = g.fin_y0 + f0 * h, g.fin_y0 + f1 * h
        self.add(colour, rect(g.fin_s0 - 1, y0, g.fin_s1 + 1, y1), self.side_proj, self.fin_where())

    def fin_outboard(self, colour, outline):
        """An outline on the outer face of both fins."""
        base = self.fin_where()
        self.add(colour, outline, self.side_proj, lambda n, c: base(n, c) and n[0] * c[0] > 0)

    def nose_cap(self, colour, length):
        self.add(colour, rect(-1, -3, length, 3), self.side_proj, lambda n, c: True)

    def fin_tips(self, colour, share=0.9):
        self.fin_paint(colour, share)

    # ---- markings
    def side_text(self, text, s_mid, y_mid, height, colour, x_max=2.5, fin=False, outline=None):
        """A number on both sides, reading left to right from each side."""
        layers = ([(outline, EDGE)] if outline else []) + [(colour, 0.0)]
        for side in (1, -1):
            def where(n, c, side=side):
                if fin:
                    return abs(n[0]) > 0.6 and c[1] > self.g.fin_y0 - 0.05 and n[0] * side > 0 and c[0] * side > 0
                return n[0] * side > 0.3 and c[0] * side > 0 and abs(c[0]) < x_max
            for paint, grow in layers:
                for piece in strokes(text, grow):
                    # u runs left to right as seen: aft on the left side, forward on the right
                    self.add(paint, [(s_mid + side * u * height, y_mid + v * height) for u, v in piece],
                             self.side_proj, where)

    def wing_marks(self, draw, x_share=0.62, r=0.6, at=None):
        g = self.g
        x = x_share * g.hs
        s = g.chord_mid(x)
        if at:                                  # (station, distance from the centre line) off a drawing
            s, x = at
        for side in (1, -1):
            for up in (1, -1):
                where = lambda n, c, up=up, side=side: n[1] * up > 0.45 and c[0] * side > 1.0
                draw(self, (s, side * x), r, self.plan_proj, where, (-1.0, 0.0))

    def fin_marks(self, draw, f=0.45, r=0.45):
        base = self.fin_where()
        draw(self, self.g.fin_point(f), r, self.side_proj, lambda n, c: base(n, c) and n[0] * c[0] > 0, (0.0, 1.0))


# ---------------------------------------------------------------- national insignia: (painter, centre, radius, ...)
def red_star(p, c, r, proj, where, up):
    for colour, k in (('#1f4a8c', 1.3), ('#f2f2ee', 1.18), ('#c8202a', 1.0)):
        for piece in star(c[0], c[1], r * k, up):
            p.add(colour, piece, proj, where)


def roundel(*rings):
    def draw(p, c, r, proj, where, up):
        for colour, k in rings:
            p.add(colour, ellipse(c[0], c[1], r * k, r * k), proj, where)
    return draw


# ---------------------------------------------------------------- tail art
def andrew_flag(p, at, w, h):
    s, y = at
    base = p.fin_where()
    where = lambda n, c: base(n, c) and n[0] * c[0] > 0
    p.add('#f2f2ee', rect(s - w / 2, y - h / 2, s + w / 2, y + h / 2), p.side_proj, where)
    for a, b in (((s - w / 2, y - h / 2), (s + w / 2, y + h / 2)), ((s - w / 2, y + h / 2), (s + w / 2, y - h / 2))):
        p.add('#2a5cb8', bar(a, b, h * 0.18), p.side_proj, where)


# ---------------------------------------------------------------- the schemes
def scheme(name, base, under, radome, p):
    return {'name': name, 'base': base, 'under': under, 'radome': radome, 'layers': p.layers}


# wing stars as (station, distance from the centre line): read off the paint guide and the KnAAPO four-view
SU33_STAR, KUB_STAR = traced.SU33_STAR, traced.KUB_STAR


def mig_swifts(g, L):
    """The Strizhi display team: white with a blue back, wing tips and tail."""
    p = Painter(g, L)
    deep, sky, white = '#173f94', '#4a86d8', '#eef0f0'
    upper = lambda n, c: n[1] > -0.45
    x = g.hs
    for side in (1, -1):
        def half(pts):
            return [(s, side * w) for s, w in pts]
        p.add(deep, half(((2.0, 0.0), (7.5, 0.0), (g.L * 0.86, 1.25), (g.L * 0.6, 1.3), (8.0, 1.0))), p.top_proj, upper)
        p.add(sky, half(((7.6, 1.2), (9.0, 1.35), (g.L * 0.72, x * 0.93), (g.L * 0.66, x * 0.93))), p.top_proj, upper)
        p.add(deep, half(((g.L * 0.56, x * 0.66), (g.L * 0.66, x * 0.58), (g.L * 0.76, x), (g.L * 0.66, x))), p.top_proj, upper)
    p.fin_paint(deep, 0.22)
    p.fin_paint(white, 0.5, 0.6)
    p.fin_paint(sky, 0.6, 0.72)
    p.wing_marks(red_star, r=0.45)
    p.fin_marks(red_star, 0.86, 0.3)
    p.side_text('04', g.L * 0.17, 0.0, 0.52, '#173f94', outline='#f2f2ee')
    return scheme('MiG-29 Swifts display team, blue 04', white, '#dfe6ee', '#e8ebec', p)


def mig_splinter(g, L):
    p = Painter(g, L)
    p.patches('#1f4f94', 19, 8, 1.9, turn=(-0.9, -0.3), sides=5)
    p.patches('#8cbce4', 31, 7, 1.5, turn=(-0.9, -0.3), sides=5)
    p.wing_marks(red_star, r=0.5)
    p.side_text('702', g.L * 0.17, 0.0, 0.52, '#0d1a30', outline='#f2f2ee')
    p.fin_paint('#1f4f94', 0.55)
    p.fin_camo(('#1f4f94', '#8cbce4'), 23, 3, 0.65)
    p.tail_camo(('#1f4f94', '#8cbce4'), 17, 0.7)
    p.side_text('35', g.fin_point(0.68)[0] + 0.15, g.fin_point(0.68)[1], 0.4, '#f2f2ee', fin=True)
    return scheme('MiG-35D demonstrator, blue splinter 702', '#4f84c0', '#a9cbe8', '#c9d4dc', p)


def mig_pixel(g, L):
    p = Painter(g, L)
    p.digits(('#1d3f6e', '#9cc4e4', '#2f66a8'), 9, 0.16)
    p.fin_digits(('#1d3f6e', '#9cc4e4', '#2f66a8'), 3, 0.16, 45)
    ring = roundel(('#1f5fc4', 1.0), ('#e8c223', 0.55))
    p.wing_marks(ring, r=0.5)
    p.fin_marks(ring, 0.5, 0.38)
    p.side_text('08', g.L * 0.17, 0.0, 0.52, '#e8c223', outline='#14234f')
    return scheme('Ukrainian MiG-29 blue pixel, 08', '#5b8cc0', '#a4c3df', '#8fa9c2', p)


def kub_splinter(g, L):
    p = Painter(g, L)
    p.patches('#1d4a82', 41, 9, 1.9, sides=6)
    p.patches('#b4d4ee', 7, 7, 1.6, sides=6)
    p.wing_marks(red_star, r=0.34, at=KUB_STAR)
    p.fin_camo(('#1d4a82', '#b4d4ee'), 5, 4, 0.75)
    p.tail_camo(('#1d4a82', '#b4d4ee'), 13, 0.9)
    p.fin_marks(red_star, 0.55, 0.45)
    p.side_text('717', g.L * 0.165, 0.1, 0.56, '#14357a', outline='#f2f2ee')
    return scheme('Su-27KUB blue splinter, 717', '#5b90c4', '#b4d0e8', '#e8eef2', p)


def flag_on(p, at, w, h, where):
    """St Andrew's flag on the fuselage side."""
    s, y = at
    p.add('#f2f2ee', rect(s - w / 2, y - h / 2, s + w / 2, y + h / 2), p.side_proj, where)
    for a, b in (((s - w / 2, y - h / 2), (s + w / 2, y + h / 2)), ((s - w / 2, y + h / 2), (s + w / 2, y - h / 2))):
        p.add('#2a4a9c', bar(a, b, h * 0.17), p.side_proj, where)


MARKS = {'red_star': red_star, 'flag': flag_on, 'star': star}


def tracing(build):
    return lambda g, L: build(g, L, Painter, scheme, MARKS)


def su33_red64(g, L):
    return traced.su33_81(g, L, Painter, scheme, MARKS, code='64', tiger=False)


def kub_navy(g, L):
    return traced.su33_81(g, L, Painter, scheme, MARKS, code='45', tiger=False, title='Su-27KUB')


def utg(code):
    return lambda g, L: traced.su25utg(g, L, Painter, scheme, MARKS, code)


SCHEMES = {
    'su33_v4': {'navy_blue': tracing(traced.su33_81), 'blue109': tracing(traced.su33_109), 'red64': su33_red64},
    'su27kub': {'blue21': tracing(traced.su27kub_21), 'splinter717': kub_splinter, 'navy45': kub_navy},
    'mig35': {'swifts': mig_swifts, 'splinter702': mig_splinter, 'ua_pixel': mig_pixel},
    'su25utg_v2': {'blue60': utg('60'), 'navy': utg('11'), 'ua64': utg('64')},
}


def for_aircraft(kind, shape, Layer):
    return {lid: build(shape, Layer) for lid, build in SCHEMES[kind].items()}
