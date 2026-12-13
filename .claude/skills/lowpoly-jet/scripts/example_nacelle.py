"""Worked example and smoke test for engine nacelles: twin Su-25-style nacelles beside a simple
fuselage, intake lip to nozzle exit, checked with lpj.nacelle_check and shown in close-ups.

    "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" -b --factory-startup \
        --python-exit-code 1 -P .claude/skills/lowpoly-jet/scripts/example_nacelle.py -- OUT_DIR

On a real aircraft every number below comes from the drawings: cx/cz and w/h per station
from the side and top nacelle outlines, the lip shape from the front view (or a section at
the lip), the exit size from the rear view, radii from the drawn sections.
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lpj  # noqa: E402

import bpy  # noqa: E402

OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.join(tempfile.gettempdir(), 'lpj_nacelle')
os.makedirs(OUT, exist_ok=True)
lpj.set_length(15.5, 'NAC')
if bpy.app.background and 'Cube' in bpy.data.objects:      # the factory scene's cube, headless runs only
    bpy.data.objects.remove(bpy.data.objects['Cube'], do_unlink=True)
for c in ('Body', 'Surfaces', 'Gear', 'Shadow'):
    lpj.clear(c)

# A plain fuselage the nacelles sit against (its own loft, overlapping the nacelles' inboard side).
fus = lpj.loft('Fuselage', [[lpj.Vector((x * r, lpj.Y(s), z * r)) for x, z in lpj.shape_ring(2, 2, n=16)]
                            for s, r in ((0.0, 0.001), (1.5, 0.45), (4.0, 0.62), (12.0, 0.55), (15.5, 0.15))])

# Left nacelle: a raked, D-shaped intake (flat on the fuselage side = the -X corners) that turns
# round at the compressor, a long body, a boat-tail and a round metal nozzle.
D = (1.0, 1.0, 0.25, 0.25)
stations = [
    {'s': 4.6, 'cx': 0.95, 'cz': 0.05, 'w': 0.62, 'h': 0.95, 'radii': D},          # intake lip
    {'s': 5.3, 'cx': 0.97, 'cz': 0.05, 'w': 0.78, 'h': 1.04, 'radii': (1, 1, 0.5, 0.5)},
    {'s': 7.5, 'cx': 0.98, 'cz': 0.02, 'w': 0.98, 'h': 1.08, 'radii': (1, 1, 0.85, 0.85)},
    {'s': 11.6, 'cx': 0.95, 'cz': 0.0, 'w': 0.94, 'h': 0.94},                         # round
    {'s': 13.6, 'cx': 0.90, 'cz': 0.0, 'w': 0.76, 'h': 0.76, 'mat': '#6b6660'},       # boat-tail; metal from here
    {'s': 14.3, 'cx': 0.88, 'cz': 0.0, 'w': 0.64, 'h': 0.64},                         # nozzle exit
]
nac = lpj.nacelle('Nacelle_L', stations, n=16,
                  intake={'rake_side': 8.0, 'depth': 1.4, 'face': 0.85, 'spinner': 0.35},
                  nozzle={'depth': 0.6, 'face': 0.75, 'cone': 0.45})
nac_r = lpj.mirror_object(nac)

results = [lpj.nacelle_check(o) for o in (nac, nac_r)]
for r in results:
    print('[nac]', r['name'], 'ok' if r['ok'] else 'BAD', r.get('intake'), r.get('nozzle'), r['problems'])

# Negative check: a fuselage loft that bulges over the intake must be reported.
bad = lpj.loft('Bulge', [[lpj.Vector((0.95 + x * 0.7, lpj.Y(s), z * 0.7)) for x, z in lpj.shape_ring(2, 2, n=12)]
                         for s in (3.8, 4.9)])
caught = any('sits in front' in p for p in lpj.nacelle_check(nac)['problems'])
print('[nac]', 'ok ' if caught else 'BAD', 'a part in front of the intake is reported')
bpy.data.objects.remove(bad, do_unlink=True)

st = lpj.stats()
print('[nac] body triangles', st['Body'])
lpj.render_closeup(os.path.join(OUT, 'intake_34.png'), (0.95, lpj.Y(4.8), 0.05), (1.2, -2.2, 0.6), distance=4.5)
lpj.render_closeup(os.path.join(OUT, 'nozzle_34.png'), (0.9, lpj.Y(14.0), 0.0), (1.0, 2.0, 0.5), distance=4.0)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'nacelle.blend'))
if not (all(r['ok'] for r in results) and caught):
    raise SystemExit('[nac] a nacelle check failed')
