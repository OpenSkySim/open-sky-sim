"""Worked example and smoke test: the made-up trainer (blender/lowpoly_aircraft/examples/trainer)
built with lpj from its three-view sheet, with moving surfaces, canopy and animated gear.

Headless (writes the pack, renders and asserts the moving parts):
    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup \
        --python-exit-code 1 -P .claude/skills/lowpoly-jet/scripts/example_trainer.py -- OUT_DIR
then
    python blender/lowpoly_aircraft/check_pack.py OUT_DIR/lpj_trainer.aircraft.pack
    python .claude/skills/lowpoly-jet/scripts/ink.py overlay <sheet> OUT_DIR/side.png OUT_DIR/side_vs.png \
        --box 600 250 1040 462 --k 0.025

The pixel tables below are what ink.py (extent / profile / section) and reading the sheet give;
on a real aircraft they live as traced curves in <ID>_outlines that you correct by hand.
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lpj  # noqa: E402

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

SHEET = os.path.join(lpj.REPO, 'blender', 'lowpoly_aircraft', 'examples', 'trainer', 'trainer_3view.png')
OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.join(tempfile.gettempdir(), 'lpj_trainer')

# ---- 1. frame and calibration (ink.py extent: nose 640, tail 1000 on the side view; 9.0 m)
L = 9.0
lpj.set_length(L, 'TRN')
K = lpj.scale_from((640, 0), (1000, 0), L, along='u')            # 0.025 m/px
lpj.add_reference('Ref_Side', SHEET, 'side', K, (640, 420), (0, lpj.Y(0), 0))    # nose, fuselage bottom = datum z 0
lpj.add_reference('Ref_Top', SHEET, 'top', K, (300, 80), (0, lpj.Y(0), -2))      # centreline at the nose
lpj.add_reference('Ref_Front', SHEET, 'front', K, (1300, 420), (0, lpj.Y(0) - 1, 0))

# ---- 2. traced outlines (px)
SIDE_FUS = [(640, 386), (656, 378), (688, 368), (744, 364), (840, 366), (920, 370), (1000, 370), (1000, 382),
            (920, 396), (840, 416), (744, 420), (688, 418), (656, 410), (640, 398)]
TOP_FUS = [(295, 80), (283, 100), (278, 140), (278, 220), (288, 320), (294, 424), (297, 440), (303, 440),
           (306, 424), (312, 320), (322, 220), (322, 140), (317, 100), (305, 80)]
SEC_MAIN = [(1300, 364), (1308, 366), (1316, 372), (1320, 381), (1322, 392), (1320, 403), (1316, 412),
            (1308, 418), (1300, 420)]                                # front view, top -> bottom on +X
SIDE_CANOPY = [(740, 364), (768, 340), (824, 340), (852, 366)]
lpj.outline_from_px('Side_Fuselage', 'Ref_Side', SIDE_FUS, closed=True)
lpj.outline_from_px('Top_Fuselage', 'Ref_Top', TOP_FUS, closed=True)
lpj.outline_from_px('Sec_Main', 'Ref_Front', SEC_MAIN)
lpj.outline_from_px('Side_Canopy', 'Ref_Side', SIDE_CANOPY, closed=True)

for c in ('Body', 'Surfaces', 'Gear', 'Shadow'):
    lpj.clear(c)

# ---- 3. fuselage from the three views and the section
top_c, bot_c = lpj.chains(lpj.outline('Side_Fuselage'), 'y', 'z')
wid_c, _ = lpj.chains(lpj.outline('Top_Fuselage'), 'y', 'x')
top = lambda s: lpj.interp(top_c, lpj.Y(s))           # noqa: E731
bot = lambda s: lpj.interp(bot_c, lpj.Y(s))           # noqa: E731
hw = lambda s: lpj.interp(wid_c, lpj.Y(s))            # noqa: E731
shapes = [(3.0, lpj.half_shape(lpj.outline('Sec_Main'), 7))]
stations = lpj.auto_stations(0.0, L, [top, bot, hw], tol=0.03, forced=(2.5, 5.3))
fus = lpj.loft('Fuselage', lpj.body_rings(stations, shapes, top, bot, hw))
print(f'[ex] fuselage: {len(stations)} stations {[round(s, 2) for s in stations]}')

# ---- 4. canopy (glass), hinged at its rear sill: opens with 'fold' (parked)
ctop, csill = lpj.chains(lpj.outline('Side_Canopy'), 'y', 'z')
cshape = [(0.0, 1.0), (0.8, 1.0), (1.0, 0.0), (0.0, 0.0)]
crings = [lpj.ring(s, cshape, 0.35 if 2.6 < s < 5.2 else 0.2, lpj.interp(csill, lpj.Y(s)) - 0.05,
                   max(lpj.interp(ctop, lpj.Y(s)), lpj.interp(csill, lpj.Y(s)) - 0.04))
          for s in (2.5, 3.2, 4.6, 5.3)]
canopy = lpj.loft('Canopy', crings, mat='GLASS')
lpj.make_surface(canopy, (-0.3, lpj.Y(5.3), 1.36), (0.3, lpj.Y(5.3), 1.36), 'canopy', kind='canopy', sign=-1.0)


# ---- 5. wing, tail, fin: fixed panels and their control surfaces share the hinge faces
def planform(ref, quad_px, z_root, z_tip):
    """Corner pixels (root LE, tip LE, tip TE, root TE) -> (root, tip) as (LE, TE) points."""
    p = lpj.px_to_world(ref, quad_px)
    rle, tle, tte, rte = (Vector((v.x, v.y, z)) for v, z in zip(p, (z_root, z_tip, z_tip, z_root)))
    return (rle, rte), (tle, tte)


def at_span(root, tip, f):
    return tuple(r.lerp(t, f) for r, t in zip(root, tip))


def hinge_frac(sec, hinge_y):
    le, te = sec
    return (hinge_y - le.y) / (te.y - le.y)


def split_panel(base, root, tip, hinge_px, ref, role, kind, tc):
    """Fixed part + control surface for one side (L), then their mirror images (R)."""
    h = lpj.px_to_world(ref, hinge_px)
    # hinge y at the panel's root and tip span (straight hinge line through the two pixels)
    def hy(x):
        return h[0].y + (h[1].y - h[0].y) * (x - h[0].x) / (h[1].x - h[0].x)
    fr, ft = hinge_frac(root, hy(root[0].x)), hinge_frac(tip, hy(tip[0].x))
    fixed = lpj.panel(f'{base}_L', root, tip, tc=tc, chord=((0, 0), (fr, ft)))
    surf = lpj.panel(f'{role}Left', root, tip, tc=tc, chord=((fr, ft), (1, 1)))
    lpj.mirror_object(fixed)
    surf_r = lpj.mirror_object(surf, f'{role}Right', 'Body')
    a = root[0].lerp(root[1], fr)
    b = tip[0].lerp(tip[1], ft)
    lpj.make_surface(surf, a, b, f'{role}Left', kind=kind, side='L')
    lpj.make_surface(surf_r, Vector((-a.x, a.y, a.z)), Vector((-b.x, b.y, b.z)), f'{role}Right', kind=kind, side='R')
    return surf


wroot, wtip = planform('Ref_Top', [(288, 192), (100, 200), (100, 244), (288, 256)], 0.325, 0.715)
mid = at_span(wroot, wtip, (3.0 - 0.3) / 4.7)                       # inner panel ends where the aileron starts
flap = split_panel('WingIn', wroot, mid, [(272, 238), (184, 236)], 'Ref_Top', 'flap', 'flap', 0.10)
ail = split_panel('WingOut', mid, wtip, [(180, 234), (108, 231)], 'Ref_Top', 'aileron', 'aileron', 0.09)
troot, ttip = planform('Ref_Top', [(296, 384), (228, 396), (228, 428), (296, 432)], 1.14, 1.195)
elev = split_panel('Tail', troot, ttip, [(292, 414), (228, 414)], 'Ref_Top', 'elevator', 'elevator', 0.08)

f = lpj.px_to_world('Ref_Side', [(916, 369), (972, 304), (996, 304), (1000, 370)])
froot, ftip = (f[0], f[3]), (f[1], f[2])
rh = lpj.px_to_world('Ref_Side', [(976, 367), (984, 304)])
fr_r, fr_t = hinge_frac(froot, rh[0].y), hinge_frac(ftip, rh[1].y)
lpj.panel('Fin', froot, ftip, tc=0.07, chord=((0, 0), (fr_r, fr_t)), up=(1, 0, 0))
rudder = lpj.panel('rudder', froot, ftip, tc=0.07, chord=((fr_r, fr_t), (1, 1)), up=(1, 0, 0))
lpj.make_surface(rudder, froot[0].lerp(froot[1], fr_r), ftip[0].lerp(ftip[1], fr_t), 'rudder', kind='rudder')

# ---- 6. gear: legs modelled down, doors modelled shut
nose_c = lpj.px_to_world('Ref_Side', [(692, 450)])[0]               # ground contact
nose_piv = Vector((0, nose_c.y, 0.15))
nw = lpj.wheel('LG_Nose_Tyre', nose_c + Vector((0, 0, 0.2)), 0.2, 0.12)
ns = lpj.tube('LG_Nose_Strut', nose_piv, nose_c + Vector((0, 0, 0.2)), 0.04)
for o in (nw, ns):
    lpj.gear_part(o, nose_piv, lpj.leg_keys((1, 0, 0), 90))          # folds aft-up into the nose
main_c = lpj.px_to_world('Ref_Side', [(776, 452)])[0]
main_x = lpj.px_to_world('Ref_Top', [(236, 216)])[0].x
for side, sx in (('Left', 1), ('Right', -1)):
    c = Vector((sx * main_x, main_c.y, main_c.z + 0.28))
    piv = Vector((sx * main_x, main_c.y, 0.32))
    t = lpj.wheel(f'LG_Main{side}_Tyre', c, 0.28, 0.16)
    s_ = lpj.tube(f'LG_Main{side}_Strut', piv, c, 0.05)
    for o in (t, s_):
        lpj.gear_part(o, piv, lpj.leg_keys((0, 1, 0), sx * 90))     # inward: +90 about +Y on the left
y0, y1 = lpj.Y(0.95), lpj.Y(1.65)
for side, sx in (('Left', 1), ('Right', -1)):
    zb = bot(1.3) - 0.005
    d = lpj.plate(f'Door_Nose{side}', [(0, y0, zb), (sx * 0.12, y0, zb), (sx * 0.12, y1, zb), (0, y1, zb)],
                  0.02, normal=(0, 0, -1))
    lpj.gear_part(d, (sx * 0.12, lpj.Y(1.3), zb), lpj.door_keys((0, 1, 0), -sx * 90))

lpj.finish('lpj_trainer', 'lpj Trainer', cockpit=(0, lpj.Y(3.6), 1.75))

# ---- 7. checks: moving parts go the right way
bpy.context.view_layer.update()


def lowest(o):
    return min((o.matrix_world @ v.co).z for v in o.data.vertices)


def mean_vec(o, pick):
    vs = [o.matrix_world @ v.co for v in o.data.vertices]
    vs = pick(vs)
    return sum(vs, Vector()) / len(vs)


def te(o):  # trailing edge: the aftmost verts
    return mean_vec(o, lambda vs: [v for v in vs if v.y > max(w.y for w in vs) - 0.02])


checks = []
lpj.gear_pose(1.0)
bpy.context.view_layer.update()
checks.append(('nose tyre on the ground when down', abs(lowest(nw) - nose_c.z) < 0.02))
lpj.gear_pose(0.0)
bpy.context.view_layer.update()
checks.append(('nose tyre stowed above the keel when up', lowest(nw) > nose_c.z + 0.5))
door = bpy.data.objects['Door_NoseLeft']
lpj.gear_pose(0.5)
bpy.context.view_layer.update()
checks.append(('nose door hangs down at mid-cycle', lowest(door) < bot(1.3) - 0.08))
lpj.gear_pose(1.0)
for obj, val, test, label in (
        (elev, 1.0, lambda a, b: b.z > a.z + 0.02, 'elevator +pitch raises its trailing edge'),
        (ail, 1.0, lambda a, b: b.z < a.z - 0.02, 'left aileron +roll lowers its trailing edge'),
        (flap, 1.0, lambda a, b: b.z < a.z - 0.02, 'flap +flaps lowers its trailing edge'),
        (rudder, 1.0, lambda a, b: b.x < a.x - 0.02, 'rudder +yaw swings its trailing edge right (-X)')):
    bpy.context.view_layer.update()
    a = te(obj)
    lpj.preview(obj, val)
    bpy.context.view_layer.update()
    checks.append((label, test(a, te(obj))))
    lpj.preview(obj, 0.0)
front_lo = lambda o: mean_vec(o, lambda vs: [v for v in vs if v.y < min(w.y for w in vs) + 0.05])  # noqa: E731
a = front_lo(canopy)
lpj.preview(canopy, 1.0)
bpy.context.view_layer.update()
checks.append(('canopy opens front-up', front_lo(canopy).z > a.z + 0.3))
lpj.preview(canopy, 0.0)
bpy.context.view_layer.update()

st = lpj.stats()
print('[ex] triangles', {k: v for k, v in st.items() if k in ('Body', 'Surfaces', 'Gear', 'Shadow')})
for label, ok in checks:
    print(f'[ex] {"ok " if ok else "BAD"} {label}')

os.makedirs(OUT, exist_ok=True)
man = lpj.export(OUT)
print(f'[ex] exported {len(man["surfaces"])} surfaces, gear {man["gear"]}')
lpj.slice_at(3.0)
lpj.render_view('Ref_Side', os.path.join(OUT, 'side.png'), ('Body', 'Surfaces'))  # the sheet shows no gear
lpj.render_view('Ref_Top', os.path.join(OUT, 'top.png'), ('Body', 'Surfaces'))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'lpj_trainer.blend'))
if not all(ok for _, ok in checks):
    raise SystemExit('[ex] a moving-part check failed')
