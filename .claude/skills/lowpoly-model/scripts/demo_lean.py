"""A tiny made-up aircraft built with lean.py: the smallest working example, and the test for lean.py.

    blender -b --factory-startup --python-exit-code 1 -P demo_lean.py -- <out dir>

Writes <out dir>/demo.blend; look at it with inspect_model.py.
"""
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lean  # noqa: E402
from lean import P3, lpj  # noqa: E402

out = os.path.abspath(sys.argv[sys.argv.index('--') + 1])
os.makedirs(out, exist_ok=True)
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
lpj.set_length(8.0, 'demo')
GREY, GLASS, DARK, TYRE, CHROME = 'VEHICLE_PLANE_GREY', 'GLASS', '#3a3f41', '#1e1e1d', '#c3c8cc'

# ---- hull: five points per half ring, lines running nose to tail; the belly between stations 3 and 5 is left open
STATIONS = (0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.5, 8.0)
SIZE = (.04, .30, .48, .55, .55, .55, .36, .20)     # equal round the bay: a hinge edge has to be straight


def half(s, r):
    return [P3(x * r, s, z * r) for x, z in ((0, 1), (.8, .7), (1, 0), (.7, -.75), (0, -1))]


rings = [half(s, r) for s, r in zip(STATIONS, SIZE)]
bay = lambda i, j: 3.0 <= STATIONS[i] < 5.0 and j == 3                     # the face from the lower chine to the keel
lean.mirrored_hull('Fuselage', rings, lambda i, j: None if bay(i, j) else GREY, smooth=32.0)

# the bay behind the doors: a dark trough hanging from the opening's edges
edge = [rings[i] for i in (3, 4, 5)]
lean.skin('MainBay', [[r[3], r[3] + Vector((0, 0, .36)), lean.flip(r[3]) + Vector((0, 0, .36)), lean.flip(r[3])] for r in edge], DARK,
          caps=(True, True), closed=False, smooth=None)

# ---- doors from the hull's own points
for side, m in (('L', lambda p: p), ('R', lean.flip)):
    rows = [[m(r[3]), m(r[4])] for r in edge]
    lean.door('Door' + side, rows, GREY, .02, rows[0][0].lerp(rows[-1][0], .5), rows[-1][0] - rows[0][0], 95,
              lambda p: p + Vector((0, 0, 1)))

# ---- one leg: a strut with a wheel, folding aft into the bay
pivot = P3(0, 3.4, -.28)
leg = lean.rods('Leg', [('t', [(pivot, .05), (P3(0, 3.4, -.95), .04)], 8),
                        ('l', P3(-.12, 3.4, -.95), P3(.12, 3.4, -.95), (0, 1, 0), .05, .05, .05)], CHROME)
wheel = lean.rods('Wheel', [('t', [(P3(-.07, 3.4, -.95), .18), (P3(.07, 3.4, -.95), .18)], 10)], TYRE)
for part in (leg, wheel):
    lpj.gear_part(part, pivot, lpj.leg_keys((1, 0, 0), 90))

# ---- canopy glass with two frame bars, built to the bar's width so the edges are shared
top = lambda s, z: [P3(x, s, z + dz) for x, dz in ((-.22, -.12), (-.14, .14), (0, .18), (.14, .14), (.22, -.12))]
W = .035
for k, s in enumerate((1.6, 2.4)):
    lean.bar(f'Frame{k}', top(s, .44), GREY, lambda p: Vector((0, p.y, .3)), width=W)
lean.skin('Glass', [top(1.3, .30), top(1.6 - W / 2, .44)], GLASS, closed=False, caps=(True, False), smooth=None)
lean.skin('GlassMid', [top(1.6 + W / 2, .44), top(2.4 - W / 2, .44)], GLASS, closed=False, caps=(False, False), smooth=None)
lean.skin('GlassRear', [top(2.4 + W / 2, .44), top(2.8, .34)], GLASS, closed=False, caps=(False, True), smooth=None)

# ---- wings with a flap each, spanwise lines root to tip
section = lambda x, s0, s1, z: [P3(x, s0, z), P3(x, s0 + .25 * (s1 - s0), z + .05), P3(x, s1, z + .02), P3(x, s1, z - .02),
                                P3(x, s0 + .25 * (s1 - s0), z - .05)]
for side, sign in (('L', 1), ('R', -1)):
    lean.skin('Wing_' + side, [section(sign * .5, 3.4, 4.9, 0), section(sign * 3.0, 4.4, 5.2, 0)], GREY)
flap = lean.skin('flapPart', [section(.62, 4.95, 5.36, 0), section(2.0, 5.13, 5.45, 0)], GREY)
lean.surface_pair(flap, P3(.62, 4.95, 0), P3(2.0, 5.13, 0), 'flap', kind='flap')

lpj.gear_pose(0.0)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'demo.blend'))
print('BUILT', lpj.stats()['Body'], 'body,', lpj.stats()['Surfaces'], 'surface,', lpj.stats()['Gear'], 'gear triangles')
