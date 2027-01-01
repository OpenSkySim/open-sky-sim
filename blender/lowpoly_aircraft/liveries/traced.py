"""Schemes traced from published drawings. Points are pixels of the drawing as enlarged for tracing;
each scheme maps them to (metres aft of the model's nose, height). The top surfaces, which a side view does
not show, are inferred unless the source has a top view. No image is stored here.

Sources: a Su-33 "red 81" paint guide (top and side view) supplied by the user; a Su-33 "blue 109" side view (basilzolotov.com); the Su-25UTG sheets of kit KPM4801; a Su-27KUB four-view and
its decal sheet, supplied by the user.
"""
import json
import math
import os


def cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def triangulate(poly):
    """Ear clipping: the painter takes convex outlines only."""
    area = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1]))
    ring = list(poly) if area > 0 else list(poly)[::-1]
    out = []
    while len(ring) > 3:
        for i in range(len(ring)):
            a, b, c = ring[i - 1], ring[i], ring[(i + 1) % len(ring)]
            if cross(a, b, c) <= 0:
                continue
            if any(cross(a, b, p) >= 0 and cross(b, c, p) >= 0 and cross(c, a, p) >= 0
                   for p in ring if p not in (a, b, c)):
                continue
            out.append([a, b, c])
            del ring[i]
            break
        else:
            del ring[min(range(len(ring)), key=lambda i: abs(cross(ring[i - 1], ring[i], ring[(i + 1) % len(ring)])))]
    out.append(ring)
    return out


def area(poly):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1]))) / 2


def patch(pts):
    """A guide outline as triangles. A hairline that crosses itself triangulates into something far bigger
    than it is: leave those out."""
    pts = [tuple(q) for q in pts]
    tris = triangulate(pts)
    return tris if sum(area(t) for t in tris) <= area(pts) * 1.15 + 0.1 else []


def side_face(n, c):
    return abs(n[0]) > 0.3 and -0.45 <= n[1] < 0.75 and abs(c[0]) < 2.9


def top_face(n, c):
    return n[1] > -0.45 and not side_face(n, c)


class Tracing:
    def __init__(self, p, to_model):
        self.p, self.to = p, to_model

    def shape(self, colour, pts, fin=False, where=None):
        for tri in triangulate([self.to(x, y, fin) for x, y in pts]):
            self.p.add(colour, tri, self.p.side_proj, where or side_face, camo=True)

    def top(self, colour, seed, count, size):
        self.p.broad(colour, seed, count, size, top_face)


SU33_STAR, KUB_STAR = (15.15, 5.95), (15.2, 6.3)


def su33_81(g, L, Painter, scheme, marks, code='81', tiger=True, title='Su-33'):
    """Su-33 "red 81": outlines read from a paint guide by extract.py (su33_guide.json), colours from its key."""
    p = Painter(g, L)
    guide = json.load(open(os.path.join(os.path.dirname(__file__), 'su33_guide.json')))
    colour = guide['palette']

    def hull(n, c):
        return side_face(n, c) and not (c[1] > 0.75 and g.s(c) > g.fin_s0 - 0.6)

    base = p.fin_where()
    fin = lambda n, c: base(n, c) and c[1] > 0.75
    for view, where, proj in (('top', top_face, p.top_proj), ('side', hull, p.side_proj), ('side', fin, p.side_proj)):
        for name, pts in guide[view]['shapes']:
            if view == 'side' and where is fin and max(y for _, y in pts) < 0.7:
                continue
            for tri in patch(pts):
                p.add(colour[name], tri, proj, where, camo=True)
    red, white = '#c8202a', '#f2f2ee'
    top = lambda n, c: n[1] > 0.3
    s, out = SU33_STAR
    for x in (-out, out):
        for piece in marks['star'](s, x, 0.34, (-1.0, 0.0)):           # its point towards the nose
            p.add(white, [(s + (a - s) * 1.22, x + (b - x) * 1.22) for a, b in piece], p.plan_proj, top)
            p.add(red, piece, p.plan_proj, top)
    outer = lambda n, c: base(n, c) and n[0] * c[0] > 0
    art = json.load(open(os.path.join(os.path.dirname(__file__), 'su33_decals.json')))
    for piece in marks['star'](17.35, 2.75, 0.34):
        p.add(white, [(17.35 + (a - 17.35) * 1.22, 2.75 + (b - 2.75) * 1.22) for a, b in piece], p.side_proj, outer)
        p.add(red, piece, p.side_proj, outer)
    for tone, y0, y1 in ((white, 2.45, 2.65), ('#1f3f9a', 2.25, 2.45), (red, 2.05, 2.25)):
        p.add(tone, [(17.95, y0), (18.45, y0), (18.45, y1), (17.95, y1)], p.side_proj, outer)
    p.side_text(code, 17.2, 2.0, 0.46, red, fin=True, outline=white)
    for side, name in ((1, 'tiger_l'), (-1, 'tiger_r')) if tiger else ():
        mine = lambda n, c, side=side: base(n, c) and n[0] * side > 0 and c[0] * side > 0
        for tone, pts in art[name]:
            for tri in triangulate([(17.05 + side * u * 1.15, 1.2 + v * 1.15) for u, v in pts]):
                p.add(tone, tri, p.side_proj, mine)
    marks['flag'](p, (5.95, 0.85), 0.8, 0.55, side_face)
    p.side_text(code, 4.2, 0.55, 0.66, red, outline=white)
    return scheme('%s "red %s", Russian Navy' % (title, code), colour['light'], colour['grey'], colour['white'], p)


def su33_109(g, L, Painter, scheme, marks):
    p = Painter(g, L)

    def to(x, y, fin):
        s = (x - 80) / 80.9
        return (s, 0.6 + (300 - y) * 0.01144) if fin else (s, (376 - y) / 80.9)

    light, blue, mid, pale = '#a6cbe6', '#26709f', '#4f97c4', '#9cc8e6'
    t = Tracing(p, to)
    t.top(mid, 5, 7, 2.2)
    t.top(pale, 12, 5, 1.9)
    t.shape(light, ((0, 0), (1900, 0), (1900, 520), (0, 520)))
    t.shape(blue, ((300, 270), (470, 262), (660, 243), (900, 252), (1100, 268), (1300, 292), (1420, 298),
                   (1420, 336), (1200, 325), (1000, 322), (800, 330), (600, 341), (430, 350), (300, 352)))
    t.shape(pale, ((620, 300), (642, 268), (665, 252), (752, 246), (730, 274), (690, 301), (650, 310)))
    t.shape(pale, ((845, 306), (882, 273), (965, 262), (1010, 268), (962, 290), (900, 306)))
    t.shape(mid, ((1020, 300), (1070, 272), (1160, 282), (1125, 320), (1050, 322)))
    t.shape(blue, ((1560, 300), (1640, 290), (1730, 308), (1700, 330), (1600, 332)))
    # fin: a blue swathe up the middle and a patch at the root
    t.shape(mid, ((1395, 192), (1478, 104), (1522, 110), (1522, 228), (1470, 224), (1420, 214)), fin=True)
    t.shape(blue, ((1340, 300), (1372, 258), (1430, 262), (1470, 300)), fin=True)
    p.wing_marks(marks['red_star'], r=0.34, at=SU33_STAR)
    base = p.fin_where()
    outer = lambda n, c: base(n, c) and n[0] * c[0] > 0
    for piece in marks['star'](17.5, 2.45, 0.34):
        p.add('#f2f2ee', [(17.5 + (a - 17.5) * 1.2, 2.45 + (b - 2.45) * 1.2) for a, b in piece], p.side_proj, outer)
        p.add('#c8202a', piece, p.side_proj, outer)
    for colour, y0, y1 in (('#f2f2ee', 1.7, 2.1), ('#1f3f9a', 1.3, 1.7), ('#c8202a', 0.9, 1.3)):
        p.add(colour, [(17.75, y0), (18.25, y0), (18.25, y1), (17.75, y1)], p.side_proj, outer)
    marks['flag'](p, (6.14, 0.95), 0.7, 0.5, lambda n, c: side_face(n, c))
    p.side_text('109', 4.3, 0.78, 0.66, '#14234f', outline='#f2f2ee')
    return scheme('Su-33 "blue 109", Russian Navy', mid, light, '#eef0ee', p)


def su25utg(g, L, Painter, scheme, marks, code):
    """Su-25UTG "red 11" (Severomorsk 2003), "blue 60" (Saki 1990) and Ukrainian "red 64": one camouflage, traced
    from both sides and the top view of sheet 3 of the Kovozavody Prostejov 1:48 kit KPM4801, markings after
    sheets 1-3. Points are pixels of the sheet enlarged four times."""
    p = Painter(g, L)
    light, mid, sky, deep, green = '#9fbdbd', '#4a7a8c', '#2b8ab8', '#1668b0', '#188a3a'
    port = lambda x, ys: ((x - 145) / 118.5, (600 - ys) / 126 - 0.8)               # nose left
    star = lambda x, ys: ((1777 - x) / 118.5, (640 - ys) / 126 - 0.8)              # nose right
    port_fin = lambda x, ys: ((x - 145) / 118.5, 0.6 + (385 - ys) * 0.00808)
    star_fin = lambda x, ys: ((1777 - x) / 118.5, 0.6 + (425 - ys) * 0.00803)
    top = lambda X, Y: ((Y - 130) / 73, (610 - X) / 73)                            # nose up, left wing left

    def side_of(sign, to, colour, pts, fin=False):
        base = p.fin_where()

        def where(n, c):
            if n[0] * sign <= 0 or c[0] * sign <= 0:
                return False
            upright = base(n, c) and c[1] > 0.75
            return upright if fin else side_face(n, c) and not (c[1] > 0.75 and g.s(c) > g.fin_s0 - 0.6)
        for tri in patch([to(x, y) for x, y in pts]):
            p.add(colour, tri, p.side_proj, where, camo=True)

    def above(colour, pts):
        for tri in patch([top(x, y) for x, y in pts]):
            p.add(colour, tri, p.top_proj, top_face, camo=True)

    # from above
    above(mid, ((0, 100), (1200, 100), (1200, 1200), (0, 1200)))
    above(deep, ((590, 130), (640, 130), (665, 300), (665, 560), (560, 560), (560, 300)))
    above(deep, ((515, 480), (712, 480), (712, 735), (515, 735)))
    above(deep, ((380, 685), (420, 640), (515, 600), (515, 790), (450, 790), (420, 740), (390, 720)))
    above(sky, ((105, 720), (260, 655), (335, 680), (270, 790), (105, 790)))
    above(sky, ((810, 790), (862, 690), (1000, 700), (1140, 750), (1140, 795)))
    above(deep, ((700, 560), (795, 585), (805, 660), (700, 650)))
    above(mid, ((540, 730), (690, 730), (690, 880), (540, 880)))
    above(deep, ((565, 930), (650, 930), (630, 1150), (590, 1150)))
    above(sky, ((420, 1050), (500, 1020), (512, 1115), (420, 1110)))
    above(mid, ((500, 1010), (582, 1000), (562, 1120), (510, 1115)))
    above(deep, ((626, 1005), (792, 1050), (782, 1115), (626, 1125)))

    # left side
    side_of(1, port, light, ((0, -100), (2000, -100), (2000, 900), (0, 900)))
    side_of(1, port, mid, ((145, 552), (230, 500), (370, 462), (480, 420), (650, 345), (1062, 345), (1330, 368),
                           (1500, 365), (1800, 390), (1827, 420), (1712, 425), (1532, 432), (1452, 500), (1412, 540),
                           (1162, 548), (912, 540), (720, 558), (500, 566), (230, 588)))
    side_of(1, port, deep, ((145, 552), (232, 500), (372, 478), (402, 500), (300, 560), (200, 590)))
    side_of(1, port, deep, ((700, 345), (900, 345), (1000, 350), (1000, 470), (940, 556), (852, 556), (840, 470),
                            (720, 420), (690, 380)))
    side_of(1, port, deep, ((912, 345), (1062, 350), (1100, 382), (1062, 420), (912, 420)))
    side_of(1, port, deep, ((1332, 376), (1500, 366), (1500, 440), (1400, 520), (1290, 522), (1330, 442)))
    side_of(1, port, deep, ((1290, 470), (1412, 470), (1412, 528), (1290, 528)))
    side_of(1, port_fin, mid, ((1330, 390), (1540, 100), (1680, 100), (1730, 390)), True)
    side_of(1, port_fin, sky, ((1440, 250), (1500, 200), (1600, 232), (1705, 258), (1718, 302), (1640, 292),
                               (1560, 286), (1480, 282), (1428, 292)), True)
    side_of(1, port_fin, deep, ((1425, 300), (1480, 282), (1562, 288), (1642, 292), (1718, 305), (1722, 388),
                                (1320, 388), (1392, 330)), True)
    side_of(1, port_fin, green, ((1520, 105), (1556, 38), (1678, 38), (1682, 105)), True)

    # right side
    side_of(-1, star, light, ((-100, -100), (2000, -100), (2000, 900), (-100, 900)))
    side_of(-1, star, mid, ((35, 430), (250, 425), (440, 420), (640, 420), (1000, 415), (1152, 380), (1332, 390),
                            (1500, 470), (1600, 522), (1712, 560), (1777, 590), (1712, 610), (1512, 610),
                            (1162, 600), (912, 580), (750, 560), (640, 525), (520, 525), (500, 480), (440, 450),
                            (250, 440), (35, 440)))
    side_of(-1, star, deep, ((1612, 540), (1712, 570), (1777, 590), (1712, 610), (1640, 600), (1600, 560)))
    side_of(-1, star, deep, ((912, 395), (1062, 385), (1200, 380), (1332, 390), (1310, 482), (1200, 472),
                             (1220, 590), (1080, 590), (1090, 482), (912, 472)))
    side_of(-1, star, deep, ((35, 410), (300, 420), (600, 420), (620, 452), (450, 450), (250, 440), (35, 432)))
    side_of(-1, star, deep, ((510, 525), (640, 525), (640, 562), (510, 562)))
    side_of(-1, star_fin, mid, ((200, 430), (255, 135), (385, 135), (600, 430)), True)
    side_of(-1, star_fin, sky, ((230, 238), (300, 275), (390, 320), (500, 325), (532, 345), (380, 348),
                                (300, 320), (222, 292)), True)
    side_of(-1, star_fin, deep, ((214, 292), (300, 328), (400, 346), (520, 350), (592, 428), (200, 428)), True)
    side_of(-1, star_fin, green, ((250, 145), (262, 80), (372, 80), (394, 145)), True)

    base = p.fin_where()
    outer = lambda n, c: base(n, c) and n[0] * c[0] > 0
    white, red, blue, yellow = '#f2f2ee', '#c8202a', '#1f3f9a', '#e8c223'

    def gull(s_mid, y_mid, size):
        """The white gull on the fins of the Saki aircraft."""
        for wing in (((-1.0, 0.28), (-0.35, 0.3), (0.05, -0.02), (-0.3, 0.1)),
                     ((0.05, -0.02), (0.35, 0.25), (1.0, 0.42), (0.3, 0.06)),
                     ((-0.14, 0.03), (0.05, 0.1), (0.24, 0.03), (0.05, -0.2))):
            for tri in triangulate([(s_mid + u * size, y_mid + v * size) for u, v in wing]):
                p.add(white, tri, p.side_proj, outer)

    def fin_star():
        for piece in marks['star'](12.0, 2.45, 0.27):
            p.add(white, [(12.0 + (a - 12.0) * 1.22, 2.45 + (b - 2.45) * 1.22) for a, b in piece], p.side_proj, outer)
            p.add(red, piece, p.side_proj, outer)

    if code == '64':                                                  # Ukrainian Navy
        def roundel(q, c, r, proj, where, up):
            for tone, k in ((blue, 1.0), (yellow, 0.8), (blue, 0.45)):
                turn = [(c[0] + r * k * math.cos(t * math.pi / 8), c[1] + r * k * math.sin(t * math.pi / 8)) for t in range(16)]
                q.add(tone, turn, proj, where)
        p.wing_marks(roundel, r=0.45)
        roundel(p, (5.45, -0.06), 0.34, p.side_proj, side_face, None)
        for tone, k in ((yellow, 1.0), (blue, 0.78)):                 # the trident's shield
            shield = [(12.0 + x * k * 0.24, 2.45 + y * k * 0.3) for x, y in ((-1, 1), (1, 1), (1, -0.2), (0, -1), (-1, -0.2))]
            p.add(tone, shield, p.side_proj, outer)
        p.add(yellow, [(11.97, 2.3), (12.03, 2.3), (12.03, 2.62), (11.97, 2.62)], p.side_proj, outer)
        gull(11.75, 1.9, 0.62)
        p.side_text('64', 3.04, -0.1, 0.56, red, outline=white)
        return scheme('Su-25UTG "red 64", Ukrainian Navy', mid, light, None, p)

    p.wing_marks(marks['red_star'], r=0.5)
    fin_star()
    if code == '60':                                                  # Soviet Navy
        gull(11.75, 1.9, 0.62)
        for tone, x0, y0, x1, y1 in ((white, 4.95, -0.29, 5.67, 0.19), ('#2a5cb8', 4.95, -0.29, 5.67, -0.17)):
            p.add(tone, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], p.side_proj, side_face)
        for piece in marks['star'](5.14, 0.0, 0.12) + marks['star'](5.47, 0.0, 0.08):
            p.add(red, piece, p.side_proj, side_face)
        p.side_text('60', 3.04, -0.1, 0.56, '#23276e', outline=white)
        return scheme('Su-25UTG "blue 60", Soviet Navy', mid, light, None, p)
    for tone, y0 in ((white, 2.34), (blue, 2.2), (red, 2.06)):
        p.add(tone, [(12.4, y0), (13.0, y0), (13.0, y0 + 0.14), (12.4, y0 + 0.14)], p.side_proj, outer)
    marks['flag'](p, (3.9, -0.05), 0.72, 0.48, side_face)
    p.side_text('11', 3.04, -0.1, 0.56, '#c0282e', outline=white)
    return scheme('Su-25UTG "red 11", Russian Navy', mid, light, None, p)


def su27kub_21(g, L, Painter, scheme, marks):
    """Su-27KUB "blue 21": outlines from the KNAAPO four-view (su27kub_guide.json), number, rook emblem and
    Sukhoi logo from the Trumpeter Su-33UB decal sheet (su27kub_decals.json)."""
    here = os.path.dirname(__file__)
    guide = json.load(open(os.path.join(here, 'su27kub_guide.json')))
    art = json.load(open(os.path.join(here, 'su27kub_decals.json')))
    p = Painter(g, L)
    colour = guide['palette']
    fin = p.fin_where()
    upright = lambda n, c: fin(n, c) and c[1] > 0.75

    def hull(n, c):
        return side_face(n, c) and not (c[1] > 0.75 and g.s(c) > g.fin_s0 - 0.6)

    for view, where, proj in (('top', top_face, p.top_proj), ('side', hull, p.side_proj), ('side', upright, p.side_proj)):
        for name, pts in guide[view]['shapes']:
            if where is upright and max(y for _, y in pts) < 0.7:
                continue
            for tri in patch(pts):
                p.add(colour[name], tri, proj, where, camo=True)
    red, white, blue = '#c8202a', '#f2f2ee', '#1c2f8c'
    top = lambda n, c: n[1] > 0.3
    s, out = KUB_STAR
    for x in (-out, out):
        for piece in marks['star'](s, x, 0.38, (-1.0, 0.0)):
            p.add(white, [(s + (a - s) * 1.22, x + (b - x) * 1.22) for a, b in piece], p.plan_proj, top)
            p.add(red, piece, p.plan_proj, top)
    outer = lambda n, c: fin(n, c) and n[0] * c[0] > 0
    for piece in marks['star'](17.25, 2.2, 0.36):
        p.add(white, [(17.25 + (a - 17.25) * 1.22, 2.2 + (b - 2.2) * 1.22) for a, b in piece], p.side_proj, outer)
        p.add(red, piece, p.side_proj, outer)

    def stick(name, s_mid, y_mid, height, ink, where):
        """One decal, the same way round as seen from each side."""
        for side in (1, -1):
            def one(n, c, side=side):
                return where(n, c) and n[0] * side > 0 and c[0] * side > 0
            for _, pts in art[name]:
                for tri in triangulate([(s_mid + side * u * height, y_mid + v * height) for u, v in pts]):
                    p.add(ink, tri, p.side_proj, one)

    p.side_text('21', 3.9, 0.55, 0.72, blue)
    marks['flag'](p, (5.6, 0.75), 0.75, 0.5, side_face)
    stick('rook_white', 11.0, -0.3, 0.5, '#f2f2ee', side_face)
    stick('rook', 11.0, -0.35, 0.55, blue, side_face)
    stick('logo', 16.75, 1.15, 0.62, blue, fin)
    return scheme('Su-27KUB "blue 21", KnAAPO', colour['light'], colour['light'], '#f0f2f2', p)
