"""Su-27KUB (Su-33UB), low-poly: the Su-33 v4 with a side-by-side forward fuselage and larger wing, canards and
tailplanes. It runs build_su33_v4.py and replaces only what differs, so fixes to the Su-33 carry over.

The KUB's shape is measured on the three-view credited to A. Mikheev (as published by redsamovar.com; photos by
G. Ryabokon and others), kept locally in data/su27kub_refs/ and not in git. Calibration of that drawing, in pixels:
side s = .8 + (x - 59.3) * .03253, z = 3.69 - (y - 5) * .03253; top s = .8 + (x - 308) * .0326, span = (292 - y) * .0326.
See PLAN.md for the differences. PLAN.md's sources are not all agreed; the canopy is fixed here, as one of them says it
was on the prototype, and the "canopy / doors" control lets down a ladder through the nose gear bay.

Run in Blender with data/su27kub.blend open: exec() this file, then build() (12,900 triangles), the checks of
check_su27kub.py, reduce() and export().
"""
import os

import bpy

_BASE = os.path.join(os.path.dirname(os.path.dirname(bpy.data.filepath)), 'blender', 'lowpoly_aircraft', 'examples', 'su33_v4',
                     'build_su33_v4.py')
_src = open(_BASE, encoding='utf8').read()
_angle = 'a0 = math.radians(45)'                                # the refuelling probe's height round the nose
assert _angle in _src, 'build_su33_v4.py changed: the probe angle is gone'
_src = _src.replace(_angle, 'a0 = math.radians(PROBE_DEG)')
for _a, _b in (('(0, Y(8.6), GROUND + .309)', '(0, Y(8.6), GROUND + .309 + NOSE_LIFT)'),
               ('pins = N(0, 7.2, .20), N(0, 6.82, .088), N(0, 6.44, .29)',
                'pins = N(0, 7.2, .20), N(0, 6.82, .088) + Vector((0, 0, NOSE_LIFT / 2)), N(0, 6.44, .29) + Vector((0, 0, NOSE_LIFT))')):
    assert _src.count(_a) == 1, 'build_su33_v4.py changed: ' + _a
    _src = _src.replace(_a, _b)
exec(compile(_src, _BASE, 'exec'), globals())

ID = 'su27kub'
BUDGET = 6500                                                   # for slim(): the parts it must not touch come on top
PROBE_DEG = 32                                                  # lower than the Su-33's, clear of the wider canopy
RADOME, WHITE = '#dedfd8', '#dedfd8'                            # white radome and fin caps, as painted
BOOM_TIP = (7.93, 18.2, .335)
NOSE_LIFT = .12                                                 # the KUB drawing's nose wheel sits this much higher than the Su-33's
RUDDER_TE = 19.19                                               # the rudder's trailing edge is upright on the drawing
SLAT_CUT = 2.18                                                 # the drawing's cut at the inner slat's inboard end

# ---------------------------------------------------------------- forward fuselage: the Su-33's sections, reshaped
ROUND = 2.05                                                    # the canopy's cross-section: a superellipse this full
# s: half width of the canopy at its sill, sill height, crown height
HOOD = [(3.95, .03, .95, .975), (4.2, .345, .955, 1.135), (4.5, .535, .975, 1.325), (4.85, .67, 1.00, 1.51), (5.21, .775, 1.035, 1.69),
        (5.5, .81, 1.065, 1.77), (6.0, .83, 1.10, 1.85), (6.4, .83, 1.13, 1.89), (6.8, .815, 1.16, 1.89), (7.3, .775, 1.20, 1.855),
        (7.8, .745, 1.23, 1.785), (8.0, .73, 1.24, 1.745), (8.3, .70, 1.25, 1.70)]
# behind the canopy the spine carries its hump: s: half width, foot, crown
SPINE_HUMP = {8.3: (.70, 1.25, 1.70), 8.75: (.62, 1.18, 1.615), 9.5: (.45, 1.15, 1.47)}
widen = line((3.2, 0), (3.95, .04), (4.5, .095), (5.0, .11), (5.5, .095), (6.5, .085), (7.2, .11), (8.2, .17), (8.75, .09), (9.5, 0))


def _hood(s, i):
    return float(np.interp(s, [h[0] for h in HOOD], [h[i] for h in HOOD]))


M['sill'] = [[s, a, z] for s, a, z, _ in HOOD]
_S = np.array(M['sill'])
M['canopy'] = [[s, [((math.cos(math.radians(d)) / a) ** ROUND + (math.sin(math.radians(d)) / (top - z)) ** ROUND) ** (-1 / ROUND)
                    for d in (15, 30, 45, 60, 75)] + [top - z]] for s, a, z, top in HOOD]
for _q in M['sections']:
    _s = _q['s']
    if not 3.2 < _s < 9.8:
        continue
    for _k in ('top', 'bot'):
        _q[_k] = [(x + widen(_s) * min(1, x / .6), z) for x, z in _q[_k]]
    if _s == 3.95:                                               # the nose droops a little ahead of the windscreen
        _q['top'] = [(x, z - .06 * float(np.interp(x, (.1, .5), (1, 0)))) for x, z in _q['top']]
    if _s in SPINE_HUMP:
        a, foot, crown = SPINE_HUMP[_s]
        _q['top'] = [(x, max(z, foot + (crown - foot) * (1 - (x / a) ** ROUND) ** (1 / ROUND)) if x < a else z) for x, z in _q['top']]



def _height(top, x):
    pts = sorted(top)
    return float(np.interp(x, [p[0] for p in pts], [p[1] for p in pts]))


def blend(dome, foot_x, skin, reach):
    """dome: (x, z) from the crown down to foot_x; its flank is bent over to run tangentially into the skin, `reach`
    further out. Returns crown to that point."""
    cut = next((i for i, p in enumerate(dome) if p[0] > .72 * foot_x), len(dome) - 1)
    (x0, z0), (x1, z1) = dome[cut - 1], dome[cut]
    x2 = foot_x + reach
    z2 = min(skin(x2), z1 - .05)
    span, chord = x2 - x1, (z2 - z1) / (x2 - x1)
    a, b = (min(max(m / chord, 0), 2.5) * chord for m in ((z1 - z0) / max(x1 - x0, 1e-6), (skin(x2 + .04) - skin(x2 - .04)) / .08))
    out = dome[:cut + 1]
    for t in (.2, .4, .6, .8, 1.0):
        out.append((x1 + span * t, (2 * t ** 3 - 3 * t * t + 1) * z1 + (t ** 3 - 2 * t * t + t) * span * a
                    + (3 * t * t - 2 * t ** 3) * z2 + (t ** 3 - t * t) * span * b))
    return out


# behind the windows the dome runs out into the fuselage this far beyond the canopy's sill: station, metres
REACH = line((6.81, .03), (7.0, .09), (7.3, .15), (8.0, .16), (8.75, .12), (9.5, 0))
_at68 = next(q for q in M['sections'] if abs(q['s'] - 6.8) < .005)
M['sections'] += [dict(_at68, s=s, top=list(_at68['top'])) for s in (6.815, 7.0)]
M['sections'].remove(_at68)                                     # too near the arch: it would leave a seam
M['sections'].sort(key=lambda q: q['s'])
for _q in M['sections']:                                        # from the rear arch on the fuselage itself is the dome
    _s = _q['s']
    if not 6.81 < _s < 8.8:
        continue
    _a, _foot, _crown = (float(np.interp(_s, [h[0] for h in HOOD], [h[i] for h in HOOD])) for i in (1, 2, 3))
    if _s > 8.3:
        _a, _foot, _crown = SPINE_HUMP[8.75]
    _dome = [(x, _foot + (_crown - _foot) * (1 - min(x / _a, 1) ** ROUND) ** (1 / ROUND))
             for x in (_a * math.sin(math.radians(d)) for d in range(0, 91, 6))]
    _old = sorted(_q['top'])
    _skin = lambda x, t=_old: _height(t, x)
    if _s < 6.9:                                                 # at the arch: the skin below the sill as before it
        _new = _dome
        _q['top'] = _new + [p for p in _q['top'] if p[0] > _a + .02 and p[1] < _foot - .005]
    else:
        _new = blend(_dome, _a, _skin, float(REACH(_s)))
        _q['top'] = _new + [p for p in _q['top'] if p[0] > _new[-1][0] + .02]
    _q['domed'], _q['edge'] = True, _new[-1][0]

_su33_half_ring = half_ring


def half_ring(sec, at=None, opened=False):
    """The Su-33's ring; a domed section is taken as it is, with nothing cut down for a hood."""
    if sec.get('domed'):
        return arc(sec['top'], N_TOP) + arc(sec['bot'], N_BOT)
    return _su33_half_ring(sec, at, opened)


FLOOR, TUB = .70, (5.0, 6.45)
STING = {s: [(x * .92, z) for x, z in half] for s, half in STING.items()}      # a slightly slimmer tail cone


def cockpit_rings():
    """The hood is fixed: the skin under it is not cut down, these are the hull's own rings."""
    return [(q['s'], half_ring(q)) for q in M['sections'] if 5.51 < q['s'] < 7.61]


# ---------------------------------------------------------------- canopy, cockpit for two, IRST
BOW, REAR = .42, -.33                                          # rake of the frames, as the side drawing has them
WS_BAR, HOOD_BAR, DIVIDER, REAR_BAR = (5.175, 5.225), (5.228, 5.278), (6.17, 6.205), (6.77, 6.81)
SEAT_X = .38


def spine_bar(stations, half=.055):
    """The frame along the crown between the two sides, its top level with the glass."""
    rings = [[Vector((x, Y(s), _hood(s, 3) + z)) for x, z in ((-half, -.02), (half, -.02), (half, .003), (-half, .003))] for s in stations]
    return lpj.loft(f'FrameBar{next(PART)}', rings, GREY, 'Body', smooth_deg=20)


def window_trim(heights, cols, front, rear, radius=.10, sill_strip=.035, bar=.055):
    """The metal that rounds a side window's corners, lying just on the glass. cols: the canopy part's columns;
    front / rear: (column, which corners) of the frames the pane ends at. A front of None rounds the rear end only."""
    rings = [hood_ring(s, k, heights) for s, k, t in cols]
    half = len(rings[0]) // 2 + 1

    def along(i, d):                                            # d m up column i's ring from the sill
        q = rings[i][:half]
        for a, b in zip(q, q[1:]):
            n = (b - a).length
            if d <= n:
                return a.lerp(b, d / max(n, 1e-6))
            d -= n
        return q[-1].copy()

    def top(i):                                                 # the crown, less the bar along it
        return sum((b - a).length for a, b in zip(rings[i][:half], rings[i][1:half])) - bar + .004

    def at(i, step, da, d, upper=False):                        # da m into the pane from column i
        def p(c):                                               # d m up from the sill, or down from the strip
            return along(c, top(c) - d if upper else d)
        while True:
            a, b = p(i), p(i + step)
            n = (b - a).length
            if da <= n or not 0 <= i + 2 * step < len(rings):
                return a.lerp(b, da / max(n, 1e-6))
            da, i = da - n, i + step

    bm = bmesh.new()

    def face(pts):
        for side in (1, -1):
            qs = []
            for q in pts:
                out = Vector((q.x, 0, q.z - 1.0)).normalized() * .004
                qs.append(Vector((side * (q.x + out.x), q.y, q.z + out.z)))
            f = bm.faces.new([bm.verts.new(q) for q in qs])
            f.normal_update()
            c = f.calc_center_median()
            if f.normal.dot(Vector((c.x, 0, c.z - 1.0))) < 0:
                f.normal_flip()

    for end, step in ((front, 1), (rear, -1)):
        if end is None:
            continue
        i = end
        for upper in (False, True):
            def pt(da, db, upper=upper):
                return at(i, step, da, db, upper)
            arc_ = [(radius * (1 + math.cos(a)), radius * (1 + math.sin(a)))
                    for a in (math.radians(d) for d in (180, 202.5, 225, 247.5, 270))]
            for a, b in zip(arc_, arc_[1:]):
                face([pt(0, 0), pt(*a), pt(*b)])
    lo, hi = (front if front is not None else 0), rear
    for i in range(lo, hi):
        face([along(i, 0), along(i + 1, 0), along(i + 1, sill_strip), along(i, sill_strip)])
    return lpj.mesh_object(f'WindowTrim{next(PART)}', bm, [GREY], 'Body', smooth_deg=SMOOTH)


def fairing(heights, s0):
    """The closed rear arch is the fuselage's own skin: its first domed ring is drawn forward onto the window's rear
    frame and tucked just under it, so one mesh runs from there aft, with no separate piece and no slot."""
    hull = bpy.data.objects['Fuselage']
    dome = next(q for q in M['sections'] if q.get('domed'))
    edge = hood_ring(s0 - .02, REAR, heights, .008)             # the middle of the frame, a little inside its top
    edge = edge[:len(edge) // 2 + 1]                            # one side: sill ... crown
    foot = Vector((_hood(dome['s'], 1), _hood(dome['s'], 2)))
    ring = [v for v in hull.data.vertices if abs(v.co.y - Y(dome['s'])) < 1e-4]
    keep = hull.data.attributes.get('keep') or hull.data.attributes.new('keep', 'INT', 'POINT')

    def lengths(q):
        d = [0.0]
        for a, b in zip(q, q[1:]):
            d.append(d[-1] + (b - a).length)
        return d
    for side in (1, -1):
        line_ = [Vector((side * abs(p.x), p.y, p.z)) for p in edge]
        half = [v for v in ring if v.co.x * side > -1e-4]
        sill_v = min(half, key=lambda v: (abs(v.co.x) - foot.x) ** 2 + (v.co.z - foot.y) ** 2)
        upper = sorted((v for v in half if v.co.z >= sill_v.co.z - 1e-4), key=lambda v: math.atan2(abs(v.co.x), v.co.z - .9),
                       reverse=True)                            # sill ... crown
        have, want = lengths([v.co.copy() for v in upper]), lengths(line_)
        at = [d / have[-1] * want[-1] for d in have]
        below = [v for v in half if .85 < v.co.z < sill_v.co.z - 1e-4]
        back = sill_v.co.y - line_[0].y
        for v in below:                                         # the skin under the sill follows, less the lower it is
            t = (v.co.z - .85) / (sill_v.co.z - .85)
            v.co.y -= back * t
        for i, v in enumerate(upper):
            k = next((k for k in range(1, len(want)) if want[k] >= at[i] - 1e-6), len(want) - 1)
            t = (at[i] - want[k - 1]) / max(want[k] - want[k - 1], 1e-6)
            v.co = line_[k - 1].lerp(line_[k], min(max(t, 0), 1))
            keep.data[v.index].value = 1
        print('FAIRING', side, len(upper), len(want), len(below))
    hull.data.update()
    band(hull, ring)


def band(hull, rear):
    """Re-knits the skin between the last cockpit ring and the arch, sill to sill: the two rings are laid out
    differently, and joined point for point their triangles would cross the sill."""
    ahead = max(q['s'] for q in M['sections'] if q['s'] < 6.81)
    bm = bmesh.new()
    bm.from_mesh(hull.data)
    bm.verts.ensure_lookup_table()
    a = [v for v in bm.verts if abs(v.co.y - Y(ahead)) < 1e-4]
    b = [bm.verts[v.index] for v in rear]
    names = [m.name for m in hull.data.materials]

    def chain(ring, side, end):                                 # the ring's edges from the top of the middle to `end`
        half = {v for v in ring if v.co.x * side > -1e-4}
        top = max((v for v in half if abs(v.co.x) < 1e-3), key=lambda v: v.co.z)
        seen, todo = {top: None}, [top]
        while todo:
            v = todo.pop(0)
            for e in v.link_edges:
                w = e.other_vert(v)
                if w in half and w not in seen:
                    seen[w] = v
                    todo.append(w)
        out = [end]
        while out[-1] != top:
            out.append(seen[out[-1]])
        return out[::-1]
    for side in (1, -1):
        rings = set(a) | set(b)
        old = [f for f in bm.faces if all(v in rings for v in f.verts)
               and f.calc_center_median().x * side > 0 and f.calc_center_median().z > .55]
        rims = {e for f in old for e in f.edges}
        bmesh.ops.delete(bm, geom=old, context='FACES_ONLY')
        # the lowest rung left standing: both chains end on it, so no face is left across the new ones
        rung = min((e for e in rims if e.is_valid and len(e.link_faces) == 1 and abs(e.verts[0].co.x) > .5
                    and sum(v in set(a) for v in e.verts) == 1), key=lambda e: e.verts[0].co.z + e.verts[1].co.z)
        va = next(v for v in rung.verts if v in set(a))
        p, q = chain(a, side, va), chain(b, side, rung.other_vert(va))
        both = set(p) | set(q)
        for v in both:                                          # pinned: slim.py would fold the wall into the middle
            v[bm.verts.layers.int['keep']] = 1
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v in both for v in f.verts)], context='FACES_ONLY')
        sill_at = lambda c: min(range(len(c)), key=lambda i: (abs(c[i].co.x) - _hood(6.6, 1)) ** 2 + (c[i].co.z - _hood(6.6, 2)) ** 2)
        i0, j0 = sill_at(p), sill_at(q)
        for front, back, mat, out in ((p[:i0 + 1], q[:j0 + 1], COCKPIT, Vector((0, -1, .3))),
                                      (p[i0:], q[j0:], GREY, Vector((side, 0, 0)))):
            def share(c):
                d = [0.0]
                for v, w in zip(c, c[1:]):
                    d.append(d[-1] + (w.co - v.co).length)
                return [x / d[-1] for x in d]
            u, w = share(front), share(back)
            i = j = 0
            while i < len(front) - 1 or j < len(back) - 1:
                if j == len(back) - 1 or (i < len(front) - 1 and u[i + 1] <= w[j + 1]):
                    tri, i = (front[i], front[i + 1], back[j]), i + 1
                else:
                    tri, j = (front[i], back[j + 1], back[j]), j + 1
                f = bm.faces.get(tri) or bm.faces.new(tri)
                f.material_index, f.smooth = names.index(mat), True
                f.normal_update()
                if f.normal.dot(out) < 0:
                    f.normal_flip()
    bm.to_mesh(hull.data)
    bm.free()


def canopy():
    hull = bpy.data.objects['Fuselage']                         # body() takes the dome's crown for the cockpit's floor
    names = [m.name for m in hull.data.materials]
    for f in hull.data.polygons:
        c = hull.matrix_world @ f.center
        if Y(6.82) < c.y < Y(8.3) and c.z > 1.2 and abs(c.x) < .5 and names[f.material_index] == COCKPIT:
            f.material_index = names.index(GREY)
        elif Y(6.45) < c.y < Y(6.815) and c.z > .6 and abs(c.x) < .5:  # the wall behind the seats
            f.material_index = names.index(COCKPIT)
    # Ahead of column 1 the windscreen is the metal apron round the IRST, its rear edge raked aft to the sill.
    ws = [(4.15, 0, .012), (4.36, .45, .012), (4.6, .25, .012), (4.85, .2, .012), (5.10, .42, .015), (WS_BAR[0], BOW, .025),
          (WS_BAR[1], BOW, .025)]
    ob = canopy_shell('Windscreen', ws, (.07,), lambda i: 0 < i < 5, {}, front=Vector((0, Y(3.93), .955)), open_bays=(5,))
    add_bars(ob, [frame_bar((.07,), *WS_BAR, k=BOW), spine_bar((4.36, 4.6, 4.85, 5.10, WS_BAR[0]), .033),
                  window_trim((.07,), ws, 1, 5, bar=.033)])
    cs = [(HOOD_BAR[0], BOW, .025), (HOOD_BAR[1], BOW, .025), (5.32, .4, .02), (5.55, .28, .02), (5.85, .17, .02), (DIVIDER[0], .12, .025),
          (DIVIDER[1], .12, .025), (6.45, -.08, .02), (REAR_BAR[0], REAR, .02)]
    r = CORNER
    ob = canopy_shell('canopy', cs, (RAIL, RAIL + r), lambda i: i < 5, {}, open_bays=(0, 5))   # behind the window: skin
    add_bars(ob, [frame_bar((RAIL, RAIL + r), *HOOD_BAR, k=BOW), frame_bar((RAIL, RAIL + r), *DIVIDER, k=.12),
                  frame_bar((RAIL, RAIL + r), *REAR_BAR, k=REAR), spine_bar((HOOD_BAR[1], 5.55, 5.85, 6.17)),
                  spine_bar((6.205, 6.45, REAR_BAR[0])), window_trim((RAIL, RAIL + r), cs, 1, 5)])
    fairing((RAIL, RAIL + r), REAR_BAR[1])

    def box(name, secs, mat):                                   # secs: s, centre x, half width low, high, z low, z high
        lpj.loft(name, [[Vector((x + sx * w, Y(s), z)) for sx, w, z in ((-1, a, zl), (1, a, zl), (1, b, zh), (-1, b, zh))]
                        for s, x, a, b, zl, zh in secs], mat, 'Body', smooth_deg=20)
    for n, k in (('L', 1), ('R', -1)):
        x = SEAT_X * k
        lpj.plate('Seat' + n, [(x - .2, Y(6.0), .70), (x + .2, Y(6.0), .70), (x + .17, Y(6.22), 1.50), (x - .17, Y(6.22), 1.50)], .14,
                  normal=(0, 1, 0), mat=SEAT, collection='Body')
        box('Headrest' + n, [(6.02, x, .14, .11, 1.34, 1.54), (6.1, x, .16, .13, 1.32, 1.60), (6.3, x, .16, .13, 1.32, 1.60)], SEAT)
        box('Console_' + n, [(5.25, .70 * k, .06, .06, .71, .98), (6.3, .70 * k, .06, .06, .71, .98)], PANEL)
    box('Console_C', [(5.2, 0, .08, .07, .71, .95), (6.0, 0, .08, .07, .71, .92)], PANEL)
    box('Coaming', [(4.45, 0, .36, .24, 1.00, 1.08), (4.85, 0, .60, .42, 1.02, 1.23), (5.18, 0, .72, .52, 1.04, 1.31)], COCKPIT)
    box('Panel', [(5.09, 0, .70, .70, .71, 1.11), (5.15, 0, .70, .70, .71, 1.11)], PANEL)
    box('PanelTop', [(5.185, 0, .70, .52, 1.11, 1.29), (5.192, 0, .69, .51, 1.12, 1.28)], PANEL)
    box('HUD', [(4.90, SEAT_X, .07, .06, 1.22, 1.31), (5.12, SEAT_X, .07, .06, 1.27, 1.35)], PANEL)
    irst()


def on_windscreen(ring_):
    """The fairing's tail: each of the ring's points carried aft, closing in a little, until it lands on the windscreen
    (or, underneath, on the nose)."""
    from mathutils.bvhtree import BVHTree
    V, F = [], []
    for o in (bpy.data.objects['Windscreen'], bpy.data.objects['Fuselage']):
        n = len(V)
        V += [o.matrix_world @ v.co for v in o.data.vertices]
        F += [[n + i for i in p.vertices] for p in o.data.polygons]
    tree = BVHTree.FromPolygons(V, F)
    out = []
    for p in ring_:
        aim = Vector((-.55 * p.x, .42, -.12 * (p.z - 1.0))).normalized()
        hit = tree.ray_cast(p, aim, 1.5)[0]
        out.append((hit if hit else p + aim * .25) + aim * .006)      # just into it, so no slit shows
    return out


IRST_AFT, IRST_UP = .20, .03     # seated higher and against the windscreen, as in the photos of blue 21


def irst():
    """The sensor ball on the centreline ahead of the windscreen, on a short mound."""
    def ring(n, s, z, rx, rz):
        return [Vector((rx * math.cos(a), Y(s + IRST_AFT), z + IRST_UP + rz * math.sin(a))) for a in [k * math.tau / n for k in range(n)]]
    dome = [ring(12, s, 1.05, r, r) for s, r in ((3.56, 0), (3.575, .065), (3.62, .112), (3.70, .138))]
    loft_mats('IRST_Ball', dome, lambda i, j: GLASS, smooth=50, caps=(True, False))
    body_ = [ring(12, *q) for q in ((3.70, 1.05, .14, .14), (3.72, 1.05, .142, .142), (3.88, 1.045, .132, .14))]
    lpj.loft('IRST_Fairing', body_ + [on_windscreen(body_[-1])], GREY, 'Body', True, False, smooth_deg=50)
    lpj.loft('IRST_Shoulder', [[Vector((sx * w, Y(s + IRST_AFT), z)) for sx, z in ((-1, .70), (1, .70), (1, t), (-1, t))]
                               for s, w, t in ((3.30, .02, .71), (3.62, .10, .95), (3.85, .16, 1.00), (4.05, .10, .99))],   # runs up out of the nose
             GREY, 'Body', smooth_deg=60)
    head = [ring(8, s, 1.05, r, r) for s, r in ((3.615, .036), (3.602, .042), (3.61, .068), (3.65, .086), (3.697, .086), (3.697, .132))]
    loft_mats('IRST_Sensor', head, lambda i, j: '#c08a2e' if i in (1, 2, 3) else '#14171a', smooth=40, caps=(True, False))


# ---------------------------------------------------------------- wing: longer, fold further out, two flaps inboard of it
X_FLAP, X_FOLD, X_SLAT, X_TIP, X_RAIL = 3.69, 5.20, 7.35, 7.79, 7.87
le_wing = lambda x: 13.74 + (x - 5.2) * .914
te_wing = line((2.0, 16.80), (2.27, 16.84), (5.16, 17.45), (7.44, 17.98), (7.81, 18.06))
H_SLAT = ray_line(2.18, 11.79, .834)
H_FLAP = ray_line(2.27, 15.54, .37)
FLAP_UP, FLAP_LOW = ray_line(2.3, 16.23, .30), ray_line(2.3, 15.93, .33)


def rows(key, xs, le, te, x_su):
    """Panel rows for Rows: the KUB's edges, the Su-33's thickness at x_su(x) of its own span."""
    base = sorted(M['panels'][key])

    def thick(x):
        i = min(max(sum(1 for q in base if q[0] <= x), 1), len(base) - 1)
        a, b = base[i - 1], base[i]
        f = min(max((x - a[0]) / (b[0] - a[0]), 0), 1)
        return [[u[k] + (v[k] - u[k]) * f for k in (0, 1)] for u, v in zip(a[3], b[3])]
    return [[x, le(x), te(x), thick(x_su(x))] for x in xs]


le_canard = lambda x: 8.2 + (x - 1.70) * 1.044
te_canard = lambda x: 10.19 + (x - 1.94) * .45
tip_canard = lambda x: 10.32 + (3.73 - x) * 2.375
le_stab = lambda x: 17.12 + (x - 2.27) * .955
te_stab = ray_line(2.3, 20.6501, .1103)
tip_stab = ray_line(4.76, 20.92, -2.89)
M['panels'].update(
    wing=rows('wing', (2.0, 2.27, X_FLAP, X_FOLD, 6.5, X_SLAT, 7.44, 7.81), le_wing, te_wing, lambda x: 2.0 + (x - 2.0) * .905),
    canard=rows('canard', (1.87, 2.5, 3.1, 3.49, 3.70), le_canard, lambda x: min(te_canard(x), tip_canard(x)),
                lambda x: 1.91 + (x - 1.87) * .71),
    stab=rows('stab', (2.27, 3.2, 4.0, 4.76, 5.10), le_stab, lambda x: min(te_stab(x), tip_stab(x)),
              lambda x: 2.27 + (x - 2.27) * .91))


def wing():
    W = Rows('wing')
    inner = mpanel('Wing_Inner_L', W, (2.42, X_FLAP, X_FOLD - G), H_SLAT, H_FLAP)
    fold = mpanel('Wing_Fold_L', W, (X_FOLD + G, 6.5, X_SLAT), H_SLAT, H_FLAP)
    tip = mpanel('Wing_Tip_L', W, (X_SLAT, X_TIP), None, H_FLAP, us=(0, .12, .35, .65, 1))
    rail = [[Vector((X_RAIL + r * math.cos(a), Y(s), .314 + 1.95 * r * math.sin(a))) for a in [k * math.pi / 3 for k in range(6)]]
            for s, r in ((14.64, .02), (14.9, .06), (17.9, .078), (18.2, .05))]
    rail = lpj.loft('Rail_L', rail, GREY, 'Body')
    join(fold, [tip, rail])
    slat_i = mpanel('SlatI_L', W, (2.18, X_FLAP, X_FOLD - G), None, H_SLAT, us=(0, .25, 1))
    slat_o = mpanel('SlatO_L', W, (X_FOLD + G, X_SLAT - G), None, H_SLAT, us=(0, .25, 1))
    x = SLAT_CUT - G                                          # the fixed wing reaches the slat's rear corner
    for v in inner.data.vertices:
        if abs(v.co.x - 2.42) < 1e-4 and abs(v.co.y - Y(H_SLAT(2.42))) < 1e-4:
            v.co.x, v.co.y = x, Y(H_SLAT(x))
    lpj.mirror_object(inner)
    aft = lambda f: lambda x: f(x) + G
    flaps = {}
    for key, span in (('I', (2.26, X_FLAP - G)), ('O', (X_FLAP + G, X_FOLD - G))):
        flaps[key] = (mpanel(f'Flap{key}_L', W, span, H_FLAP, FLAP_UP, us=(0, .5, 1), low=(H_FLAP, FLAP_LOW)),
                      mpanel(f'FlapRear{key}_L', W, span, aft(FLAP_UP), None, us=(0, .5, 1), low=(aft(FLAP_LOW), None)))
    end = X_TIP - .05
    ail = mpanel('Ail_L', W, (X_FOLD + G, 6.5, end), H_FLAP, None, us=(0, .4, 1))
    zf = .5 * sum(W.z(X_FOLD, 14.7)) + .10                    # fold hinge on the upper skin
    pair(fold, (X_FOLD, Y(W.le(X_FOLD)), zf), (X_FOLD, Y(W.te(X_FOLD)), zf), 'wingFold', control='fold', signs=(1.0, -1.0), range_deg=92)
    low = lambda x, h: (x, Y(h(x)), W.z(x, h(x))[1] + .01)
    pair(slat_i, low(2.18, H_SLAT), low(X_FOLD, H_SLAT), 'slatInner', kind='slat', range_deg=25)
    pair(slat_o, low(X_FOLD, H_SLAT), low(X_SLAT, H_SLAT), 'slat', 'wingFold', kind='slat', range_deg=25)
    for key, x0, x1, base in (('I', 2.26, X_FLAP, 'flapInner'), ('O', X_FLAP, X_FOLD, 'flap')):
        front, rear = flaps[key]
        h1, h2 = ((low(x0, h), low(x1, h), d) for h, d in zip((H_FLAP, FLAP_LOW), FLAP_DEG))
        pair(front, *h1[:2], base, None, kind='flap', range_deg=h1[2])
        a, b, deg = one_hinge(h1, h2)
        pair(rear, a, b, base + 'Rear', None, kind='flap', range_deg=deg)
    pair(ail, hinge(W, X_FOLD, H_FLAP(X_FOLD)), hinge(W, end, H_FLAP(end)), 'aileron', 'wingFold', kind='aileron', range_deg=20)


# ---------------------------------------------------------------- canards, tailplanes that do not fold, fins
def tails():
    C = Rows('canard', (te_canard, tip_canard))
    ob = mpanel('Canard_L', C, (1.87, 3.49, 3.70), us=(0, .12, .5, 1))
    pair(ob, (1.86, Y(9.4), .355), (3.5, Y(9.4), .373), 'canard', kind='canard', range_deg=20)
    T = Rows('stab', (te_stab, tip_stab))
    main = mpanel('Stab_L', T, (2.27, 3.2), us=(0, .12, .5, 1))
    skin = [sorted((v.co.y, v.co.z) for v in main.data.vertices if abs(v.co.x - 2.27) < 1e-4 and k * (v.co.z + .18) > -1e-3) for k in (1, -1)]
    rings = []                                                   # its thick root and the fairing that carries on behind the fin
    for s, xi, et, eb, mt, mb, ridge, ot, ob in STAB_ROOT:
        ot, ob = (float(np.interp(Y(s), *zip(*q))) for q in skin)
        ot, ob = max(ot, -.177), min(ob, -.183)
        dive = min(.004, .3 * (ot - ob))
        x1 = max(2.065, xi + .01)
        foot = max(mt, ridge - .055)
        rings.append([Vector((x, Y(s), z)) for x, z in [(xi, et), (x1, mt), (max(2.078, xi + .02), foot), (max(2.115, xi + .03), max(mt, ridge - .012)),
                      (max(2.195, xi + .04), max(mt, ridge - .012)), (max(2.232, xi + .05), max(ot, ridge - .06)), (2.243, ot), (2.271, ot),
                      (2.285, ot - dive), (2.285, ob + dive), (2.271, ob), (max(2.1, xi + .02), mb), (xi, eb)]])
    stub = lpj.loft('StabRoot_L', stab_tongue(rings), GREY, 'Body', smooth_deg=SMOOTH)
    outer = mpanel('StabTip_L', T, (3.2, 4.0, 4.76, 5.10), us=(0, .12, .5, 1))
    join(main, [outer])
    bm = bmesh.new()                                             # one surface: weld the outer part on
    bm.from_mesh(main.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    seam = [f for f in bm.faces if all(abs(v.co.x - 3.2) < 1e-4 for v in f.verts)]
    bmesh.ops.delete(bm, geom=seam, context='FACES_ONLY')
    bm.to_mesh(main.data)
    bm.free()
    join(main, [stub])
    pair(main, (1.9, Y(STAB_AXIS[0]), STAB_AXIS[1]), (3.2, Y(STAB_AXIS[0]), STAB_AXIS[1]), 'elevator', kind='stabilator',
         controls=('stabilatorLeft', 'stabilatorRight'), range_deg=20)
    F = Rows('fin', (ray_line(1.2, 18.9508, .0972), ray_line(3.1, 19.134, -.087), ray_line(3.6, 18.77, -5.98)))
    fle = ray_line(1.2, 16.0978, .8412)
    h_line = ray_line(.942, 17.88, .3168)                         # a little more rudder than the Su-33's
    kink = .76                                                   # below it the rudder's front edge drops upright
    h_r = lambda z: h_line(max(z, kink))
    base = mpanel('FinBase_L', F, (.03, .37), fle, None, us=(0, .12, .5, 1), fin=True)
    for v in base.data.vertices:                                # its hidden foot must not hang into the open wheel bay
        w = base.matrix_world @ v.co
        if w.y < Y(BAY[1]) and w.z < .36:
            v.co.z += .36 - w.z
    fin = mpanel('Fin_L', F, (.37, kink, 2.66), fle, h_r, us=(0, .15, .5, 1), fin=True)
    tip = mpanel('FinTip_L', F, (2.66, 3.1), None, None, us=(0, .15, .5, 1), fin=True)
    cap = mpanel('FinCap_L', F, (3.1, 3.545, 3.693), None, None, us=(0, .15, .5, 1), fin=True, mat=WHITE)
    vent = mpanel('Ventral_L', Rows('ventral', (lambda z: 18.543, ray_line(-1.0, 18.2059, 5.396))), (-.2, -.9375, -1.14), None, None,
                  us=(0, .15, .5, 1), fin=True)
    foot = []
    for s, top in ((17.3, .355), (17.8, .362), (18.4, .362), (18.65, .357), (18.86, .347)):
        low = float(np.interp(s, [b[0] for b in BOOM], [b[3] for b in BOOM])) - .03
        foot.append([Vector((x, Y(s), z)) for x, z in ((2.074, low), (2.074, top - .05), (2.11, top), (2.2, top), (2.24, top - .05), (2.24, low))])
    foot = lpj.loft('FinFoot_L', foot, GREY, 'Body', smooth_deg=SMOOTH)
    pieces = (base, fin, tip, foot, cap)
    names = [o.name for o in pieces]
    mir = {o.name: lpj.mirror_object(o) for o in (*pieces, vent)}
    merge_fin(pieces, 'Fin_L')
    merge_fin(tuple(mir[n] for n in names), 'Fin_R')
    rud = mpanel('Rudder_L', F, (.37 + G, kink, 2.66 - G), h_r, lambda z: RUDDER_TE, us=(0, .4, 1), fin=True)
    pair(rud, hinge(F, .4, h_line(.4), True), hinge(F, 2.66, h_r(2.66), True), 'rudder', kind='rudder', range_deg=22)


# ---------------------------------------------------------------- crew ladder
LADDER_HINGE, LADDER_DEG, LADDER_LEN = (-.14, 6.15, .42), 80, 2.2       # hinge x, s, z; short enough to miss the nose leg


def ladder():
    """Stowed lying aft along the nose bay; opening "canopy / doors" swings it down, ending half a metre above the ground. One rigid
    piece, as a part here either turns or slides."""
    x, s, z = LADDER_HINGE
    bars = [lpj.loft(f'Ladder{next(PART)}', [[Vector((x + k * .065 + dx, Y(q), z + h)) for dx, h in
                     ((-.014, -.022), (.014, -.022), (.014, .022), (-.014, .022))] for q in (s, s + LADDER_LEN)], METAL, 'Surfaces')
            for k in (-1, 1)]
    for i in range(7):
        q = s + LADDER_LEN * (i + 1) / 7.3
        bars.append(lpj.loft(f'Ladder{next(PART)}', [[Vector((x + k * .065, Y(q + a), z + h)) for a, h in
                             ((-.03, -.008), (.03, -.008), (.03, .008), (-.03, .008))] for k in (-1, 1)], METAL, 'Surfaces'))
    join(bars[0], bars[1:])
    bars[0].name = bars[0].data.name = 'ladder'
    lpj.make_surface(bars[0], (x + .15, Y(s), z), (x - .15, Y(s), z), 'ladder', kind='canopy', sign=-1.0, range_deg=LADDER_DEG)


# thrust vectoring: each nozzle turns about one hinge canted TVC_CANT from the level, so it goes down and inwards
# together, or up and outwards. It follows the stabilator on its side (pitch, with the differential for roll).
TVC_AT, TVC_CANT, TVC_DEG = 19.47, 32, 15
TVC_BALL = (-23, -12, 0, 9, 18)         # latitudes (deg, aft positive) of the joint's ball collar


def vectoring_nozzles():
    """Cuts each nacelle at the nozzle joint: the petals and everything inside them become a moving part. Its front
    is a ball centred on the joint: a ball turned about its own centre stays where it is, so the nacelle's rim lies
    on it at every nozzle angle and no gap can open."""
    for side, k in (('L', 1), ('R', -1)):
        nac = bpy.data.objects['Nacelle_' + side]
        names = [m.name for m in nac.data.materials]

        def moves(f):                                           # aft of the joint, and the pipe and end wall inside
            s_ = (nac.matrix_world @ f.calc_center_median()).y - Y(0)
            return s_ > TVC_AT or (s_ > 19.0 and names[f.material_index] in (DARK, PETAL_IN))
        noz = nac.copy()
        noz.data = nac.data.copy()
        nac.users_collection[0].objects.link(noz)
        for ob, keep in ((nac, False), (noz, True)):
            bm = bmesh.new()
            bm.from_mesh(ob.data)
            bmesh.ops.delete(bm, geom=[f for f in bm.faces if moves(f) != keep], context='FACES')
            bm.to_mesh(ob.data)
            bm.free()
        c = Vector((1.207 * k, Y(TVC_AT), -.089))

        def radial(v):
            return Vector((v.co.x - c.x, 0, v.co.z - c.z))

        def ring_verts(ob):
            """Split the cut's edges once (12 corners to 24, the ball's) and return the ring's points."""
            bm = bmesh.new()
            bm.from_mesh(ob.data)

            def on_ring(v):
                return abs(v.co.y - c.y) < .005 and radial(v).length > .55
            bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if e.is_boundary and all(map(on_ring, e.verts))],
                                      cuts=1)
            bm.to_mesh(ob.data)
            bm.free()
            return [v for v in ob.data.vertices if on_ring(v)]
        front = ring_verts(noz)
        rim = ring_verts(nac)
        rb = max(radial(v).length for v in rim)
        angles = sorted(math.atan2(radial(v).z, radial(v).x) for v in rim)

        def at(angle, lat):
            r = rb * math.cos(lat)
            return c + Vector((r * math.cos(angle), rb * math.sin(lat), r * math.sin(angle)))
        for v in rim:                                           # a hair proud, so the two surfaces never flicker
            v.co = c + radial(v).normalized() * rb * 1.008
        for v in front:                                         # the petals start on the ball's last ring
            v.co = at(math.atan2(radial(v).z, radial(v).x), math.radians(TVC_BALL[-1]))
        rings = [[at(a, math.radians(f)) for a in angles] for f in TVC_BALL]
        join(noz, [lpj.loft(f'NozzleBall_{side}', rings, METAL, 'Body', False, False, smooth_deg=50)])
        d = Vector((math.cos(math.radians(TVC_CANT)), 0, -k * math.sin(math.radians(TVC_CANT))))
        lpj.make_surface(noz, c - d * .6, c + d * .6, 'nozzle' + ('Left' if k > 0 else 'Right'),
                         control='nozzle' + ('Left' if k > 0 else 'Right'), sign=1, range_deg=TVC_DEG)
        noz['lpa_curve'] = [0.0, 1.0]                        # full roll on full pitch goes no further


def fittings():
    """The small things on the drawing's side view (its item numbers): antennae, probes, sensors, the nose leg's lamps and
    mudguard. Positions are read off that drawing, sizes are estimates."""
    from mathutils.bvhtree import BVHTree
    hull = bpy.data.objects['Fuselage']
    tree = BVHTree.FromPolygons([hull.matrix_world @ v.co for v in hull.data.vertices], [list(q.vertices) for q in hull.data.polygons])

    def skin(s, z, side):                                       # the hull's flank at station s, height z
        return tree.ray_cast(Vector((side * 3, Y(s), z)), Vector((-side, 0, 0)))[0]

    def keel(s):
        return tree.ray_cast(Vector((0, Y(s), -3)), Vector((0, 0, 1)))[0].z

    def crest(s):
        return tree.ray_cast(Vector((0, Y(s), 5)), Vector((0, 0, -1)))[0].z

    def blade(name, x, s0, s1, z0, t0, t1, z1, thick=.014, mat=GREY):   # a fin in the xz plane: foot s0-s1, tip t0-t1
        ring = lambda a, b, z, w: [Vector((x + k * w, Y(q), z)) for k, q in ((-1, a), (1, a), (1, b), (-1, b))]
        lpj.loft(name, [ring(s0, s1, z0, thick / 2), ring(t0, t1, z1, thick / 4)], mat, 'Body')

    def spike(name, pts, sides=6, mat=METAL):                   # a round rod through (point, radius) pairs
        d = (Vector(pts[-1][0]) - Vector(pts[0][0])).normalized()
        e1 = d.orthogonal().normalized()
        e2 = d.cross(e1)
        lpj.loft(name, [[Vector(q) + (e1 * math.cos(a) + e2 * math.sin(a)) * r for a in (math.tau * i / sides for i in range(sides))]
                        for q, r in pts], mat, 'Body')

    for k, side in (('L', 1), ('R', -1)):
        a = skin(7.8, 1.25, side)                               # 7.16: the L-shaped probe behind the canopy
        elbow = a + Vector((side * .11, -.10, .08))
        spike(f'FitProbeArm_{k}', [(a - Vector((side * .03, 0, 0)), .03), (elbow, .018)], 4, GREY)
        spike(f'FitProbe_{k}', [(elbow + Vector((0, .05, 0)), .016), (elbow + Vector((0, -.62, 0)), .009)])
        a = skin(4.13, .37, side)                               # 7.15: the flow sensor on the nose
        out = Vector((side, 0, 0))
        spike(f'FitSensor_{k}', [(a - out * .03, .065), (a + out * .018, .055)], 8, GREY)
        spike(f'FitVane_{k}', [(a, .018), (a + out * .09, .008)], 4)
    a = skin(5.13, .09, 1)                                      # 7.17: left side only
    spike('FitStub', [(a - Vector((.03, 0, 0)), .022), (a + Vector((.07, 0, 0)), .022)], 6, GREY)
    spike('FitStubPlate', [(a + Vector((.065, 0, 0)), .06), (a + Vector((.085, 0, 0)), .06)], 8, GREY)
    z = crest(9.75)                                             # 7.14: blade on the spine
    blade('FitSpineBlade', 0, 9.50, 9.74, z - .03, 9.76, 9.85, z + .24)
    for i, s0 in enumerate((3.70, 3.79, 3.88)):                 # 7.12
        z = keel(s0)
        blade(f'FitBelly{i}', 0, s0 - .018, s0 + .018, z + .02, s0 - .008, s0 + .018, z - .11, .012, METAL)
    z = keel(4.2)                                               # 7.15
    spike('FitBellyVane', [((0, Y(4.2), z + .02), .022), ((0, Y(4.22), z - .06), .018), ((0, Y(4.30), z - .07), .008)], 4)
    z = keel(4.68)                                              # 7.13
    blade('FitBellyStud', 0, 4.63, 4.74, z + .02, 4.65, 4.72, z - .06, .06)

    F = Rows('fin', (ray_line(1.2, 18.9508, .0972), ray_line(3.1, 19.134, -.087), ray_line(3.6, 18.77, -5.98)))
    for k, side in (('L', 1), ('R', -1)):
        for i, (z, r) in enumerate(((2.98, .020), (2.83, .030), (2.69, .030))):   # 8.11-8.13 on the fin tips
            te = F.te(z)
            x = side * .5 * sum(F.z(z, te - .15))
            spike(f'FitTip{i}_{k}', [((x, Y(te - .12), z), .006), ((x, Y(te - .02), z), r), ((x, Y(te + .08), z), r * .8),
                                     ((x, Y(te + .13), z), .008)], 6, GREY)
        x = max(F.z(.6, 16.0))                                  # 8.8: the fairing at the fin's root
        rings = []
        for s0, w, lo, hi in ((15.55, .004, .55, .60), (15.75, .05, .50, .70), (16.05, .05, .48, .66), (16.15, .004, .50, .60)):
            rings.append([Vector((side * q, Y(s0), h)) for q, h in ((x - .03, lo), (x + w, lo), (x + w, hi), (x - .03, hi))])
        lpj.loft(f'FitRoot_{k}', rings, GREY, 'Body')


def nose_extras():
    """9.11, 9.12: the leg's lamps, which fold with it; 9.25/9.26: the mudguard behind the wheels, which rides with them."""
    strut, axle_ob = bpy.data.objects['NoseStrut'], bpy.data.objects['NoseAxle']
    lamps = []
    for x, s0, z, r in ((.12, 8.43, -.18, .085), (-.12, 8.43, -.18, .085), (0, 8.40, -.56, .075)):
        lamps.append(rods('NoseLamp', [('t', [((x, Y(s0 + .1), z), r * .55), ((x, Y(s0), z), r)], 8),
                                        ('t', [((x, Y(s0 + .09), z), .022), ((0, Y(8.57), z - .03), .022)], 4)], GEAR_GREY))
        lamps.append(rods('NoseGlass', [('t', [((x, Y(s0 + .004), z), r * .78), ((x, Y(s0 - .008), z), r * .7)], 8)], GEAR_GREY))
    axle = Vector((0, Y(8.6), GROUND + .309 + NOSE_LIFT))
    arc = [(a, Vector((0, math.cos(a), math.sin(a)))) for a in (math.radians(d) for d in (-30, -10, 10, 30))]
    rings = [[p + d * r + Vector((x, 0, 0)) for x, r in ((-.29, .328), (.29, .328), (.29, .35), (-.29, .35))]
             for p, d in ((axle, d) for _, d in arc)]
    guard = [lpj.loft('NoseGuard', rings, GEAR_GREY, 'Gear')]
    guard.append(rods('NoseGuardArm', [('t', [(axle, .022), (axle + arc[1][1] * .34, .022)], 4)], GEAR_GREY))
    for part, host in [(q, strut) for q in lamps] + [(q, axle_ob) for q in guard]:
        world = part.matrix_world.copy()
        part.data.transform(host.matrix_world.inverted() @ world)
        part.matrix_world = host.matrix_world
        join(host, [part])


def build():
    if not bpy.data.filepath.endswith('su27kub.blend'):        # never build into some other open file
        raise RuntimeError('open data/su27kub.blend first; this file is ' + (bpy.data.filepath or 'unsaved'))
    for c in ('Body', 'Surfaces', 'Gear', 'Shadow', 'Hook'):
        lpj.clear(c)
    for a in list(bpy.data.actions):
        if a.users == 0 or a.name.split('Action')[0][:4] in ('Main', 'Nose', 'Whee', 'Stru'):
            bpy.data.actions.remove(a)
    HULL.clear()
    SEAMS.clear()
    body()
    tail()
    booms()
    canopy()
    nacelles()
    vectoring_nozzles()
    gearboxes()
    louvres()
    refuelling_probe()
    wing()
    tails()
    airbrake()
    nose_bay()
    bay_ribs()
    gear()
    nose_extras()
    hook()
    ladder()
    fittings()
    lpj.gear_pose(0.0)
    bpy.context.view_layer.update()
    for names, edges, tol in SEAMS:
        for n in names:
            pin(bpy.data.objects[n], edges, tol)
    return lpj.stats()


def reduce():
    """slim() of the Su-33 v4, with the ladder left whole and the wheel door held harder so nothing shows through it."""
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import slim
    importlib.reload(slim)
    slim.SOLID += ('ladder', 'Fit', 'nozzle')
    slim.WEIGHT['WheelDoor'] = 5
    slim.slim(lpj, BUDGET)
    return lpj.stats()


def export(out=os.path.join(REPO, 'data', 'su27kub_export')):
    lpj.finish(ID, 'Su-27KUB', cockpit=(SEAT_X, Y(5.75), 1.60), pilot_seats=[(SEAT_X, Y(5.92), 1.60), (-SEAT_X, Y(5.92), 1.60)],
               description='Su-27KUB (Su-33UB), side-by-side two-seat carrier trainer, low-poly: folding wings, canards, slats, '
                           'flaps, airbrake, crew ladder, animated gear and tail hook.', rest_height=2.225, gear_sag=.15)
    tip = (BOOM_TIP[0], Y(BOOM_TIP[1]), BOOM_TIP[2])
    bpy.context.scene['lpa_thrust_vectoring'] = True             # the nozzles turn the thrust
    bpy.context.scene['lpa_gear_drawn_heights'] = True           # the nose wheel is NOSE_LIFT above the mains
    bpy.context.scene['lpa_wingtips'] = [lpj.to_body(tip), lpj.to_body(flip(tip))]
    return lpj.export(out)
