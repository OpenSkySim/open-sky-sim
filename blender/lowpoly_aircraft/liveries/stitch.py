"""Close the hairline cracks of a model's GLB: corners that nearly meet are made to meet, and a triangle with a
neighbour's corner lying on one of its edges is split there, so both sides run through the same points.

    python stitch.py <in.pack> <out.pack>      (bake.py already does this for every part it writes)
"""
import collections
import json
import math
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paint  # noqa: E402

SNAP = 0.003        # m; corners this close are one point, and this near an edge is on it
CELL = 0.25
FOLD_GAP = 0.03     # m; a folding wing's root this close to the fixed wing is drawn up against it
RAIL_GAP = 0.045    # m; and a wingtip rail this far off the wing's tip chord is drawn up against that


def sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def cell_of(p):
    return (int(math.floor(p[0] / CELL)), int(math.floor(p[1] / CELL)), int(math.floor(p[2] / CELL)))


def stitch_glb(data):
    """The GLB with its cracks closed (unchanged if it has none)."""
    js, blob = paint.read_glb(data)
    names = {m['name'] for m in js.get('materials', [])}
    transforms = paint.mesh_transforms(js)
    if any(t != ([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0])
           and (t[1] != [0, 0, 0] or any(abs(t[0][i][j] - (i == j)) > 1e-6 for i in range(3) for j in range(3)))
           for t in transforms.values()):
        meshes_apart = True        # parts placed by their nodes are only stitched within themselves
    else:
        meshes_apart = False
    groups = {}
    for mi, pi, tri, _ in paint.triangles(data, (0, 0, 0), names):
        groups.setdefault(mi if meshes_apart else 0, []).append(((mi, pi), [(v[0], v[1]) for v in tri]))
    out, changed = {}, 0
    for tris in groups.values():
        # one point per cluster of nearly equal corners
        points, grid = [], {}

        def index(p):
            c = cell_of(p)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        for i in grid.get((c[0] + dx, c[1] + dy, c[2] + dz), ()):
                            d = sub(points[i], p)
                            if dot(d, d) <= SNAP * SNAP:
                                return i
            points.append(tuple(p))
            grid.setdefault(c, []).append(len(points) - 1)
            return len(points) - 1

        welded = [(key, [(index(p), n) for p, n in tri]) for key, tri in tris]
        uses = collections.Counter()
        for _, corners in welded:
            ids = [c[0] for c in corners]
            if len(set(ids)) == 3:
                uses.update(frozenset((ids[e], ids[(e + 1) % 3])) for e in range(3))

        def on_edge(i, j, skip):
            a, b = points[i], points[j]
            d = sub(b, a)
            ll = dot(d, d)
            if ll <= (2 * SNAP) ** 2:
                return None
            lo, hi = cell_of([min(a[k], b[k]) - SNAP for k in range(3)]), cell_of([max(a[k], b[k]) + SNAP for k in range(3)])
            best = None
            for x in range(lo[0], hi[0] + 1):
                for y in range(lo[1], hi[1] + 1):
                    for z in range(lo[2], hi[2] + 1):
                        for k in grid.get((x, y, z), ()):
                            if k in skip:
                                continue
                            w = sub(points[k], a)
                            t = dot(w, d) / ll
                            if not 0.0 < t < 1.0:
                                continue
                            off = sub(w, (d[0] * t, d[1] * t, d[2] * t))
                            if dot(off, off) <= SNAP * SNAP and min(t, 1 - t) ** 2 * ll > SNAP * SNAP:
                                if best is None or abs(t - 0.5) < abs(best[1] - 0.5):
                                    best = (k, t)
            return best

        for key, corners in welded:
            if len({c[0] for c in corners}) < 3:
                changed += 1
                continue
            # only an edge the model left open is split (and its pieces), never one a split has just made:
            # among close points those would be split again and again
            ids = [c[0] for c in corners]
            stack = [(corners, [uses[frozenset((ids[e], ids[(e + 1) % 3]))] <= 1 for e in range(3)])]
            while stack:
                tri, open_ = stack.pop()
                ids = {c[0] for c in tri}
                for e in range(3):
                    a, b, c = tri[e], tri[(e + 1) % 3], tri[(e + 2) % 3]
                    hit = open_[e] and on_edge(a[0], b[0], ids)
                    if hit:
                        k, t = hit
                        mid = (k, tuple(a[1][i] * (1 - t) + b[1][i] * t for i in range(3)))
                        stack.append(([a, mid, c], [True, False, open_[(e + 2) % 3]]))
                        stack.append(([mid, b, c], [True, open_[(e + 1) % 3], False]))
                        changed += 1
                        break
                else:
                    mi, pi = key
                    colour = js['materials'][js['meshes'][mi]['primitives'][pi]['material']]['name']
                    out.setdefault(key, {}).setdefault(colour, []).extend((points[i], n) for i, n in tri)
        for key, _ in welded:
            out.setdefault(key, {})
    return paint.assemble(js, blob, out) if changed else data


def xs_of(data, off):
    js, _ = paint.read_glb(data)
    return [v[2][0] for _, _, tri, _ in paint.triangles(data, off, {m['name'] for m in js['materials']}) for v in tri]


def bridge(data, off, at, to):
    """The GLB with a strip across the joint beside the station x = `at` (world), out to x = `to`, following the
    part's own outline there: the rim of its end cap, or its open edge where it has none. Nothing is moved."""
    js, blob = paint.read_glb(data)
    names = {m['name'] for m in js['materials']}
    tris = [((mi, pi), tri) for mi, pi, tri, _ in paint.triangles(data, off, names)]
    key_of = lambda v: tuple(round(c, 3) for c in v[2])
    at_x = lambda v: abs(v[2][0] - at) < 0.002
    cap = [t for t in tris if all(at_x(v) for v in t[1])]
    uses, seen = collections.Counter(), {}
    for part, tri in (cap or tris):
        for e in range(3):
            a, b = tri[e], tri[(e + 1) % 3]
            edge = frozenset((key_of(a), key_of(b)))
            uses[edge] += 1
            seen[edge] = (part, a, b)
    out = {}
    for part, tri in tris:
        out.setdefault(part, []).extend((v[0], v[1]) for v in tri)
    added = 0
    for edge, n in uses.items():
        part, a, b = seen[edge]
        if n != 1 or len(edge) < 2 or not (at_x(a) and at_x(b)):
            continue
        far = lambda v: (to - off[0], v[0][1], v[0][2])
        dy, dz = b[0][1] - a[0][1], b[0][2] - a[0][2]
        ln = math.hypot(dy, dz) or 1.0
        normal = (0.0, dz / ln, -dy / ln) if dz < 0 else (0.0, -dz / ln, dy / ln)
        for corner in (a[0], b[0], far(b), a[0], far(b), far(a)):
            out[part].append((corner, normal))
        added += 1
    if not added:
        return data
    named = {key: {js['materials'][js['meshes'][key[0]]['primitives'][key[1]]['material']]['name']: verts}
             for key, verts in out.items()}
    return paint.assemble(js, blob, named)


def seat_folds(files, manifest):
    """Bridge the slit at each folding wing's root and the one between its tip chord and the wingtip rail."""
    body = [abs(x) for x in xs_of(files[manifest['body']], (0, 0, 0))]
    skins = [l for l in manifest.get('liveries', []) if l.get('surfaces')]
    for s in manifest['surfaces']:
        if s['control'] != 'fold' or not s['role'].startswith('wingFold'):
            continue
        off = tuple(s['pivot'])
        xs = xs_of(files[s['path']], off)
        side = 1 if sum(xs) > 0 else -1
        out = sorted(abs(x) for x in xs)
        root = out[0]
        joints = []
        edge = max((x for x in body if root - FOLD_GAP < x < root), default=None)
        if edge is not None:
            joints.append((root * side, (edge - 0.004) * side))
        # the tip chord: the outermost station carrying many points before the gap out to the rail
        count = collections.Counter(round(v, 3) for v in out)
        stations = sorted(count)
        tip = next((x for x in reversed(stations) if count[x] >= 8 and stations[-1] - 0.3 < x < stations[-1] - 0.05
                    and any(0.012 < y - x <= RAIL_GAP for y in stations)), None)
        if tip is not None:
            joints.append((tip * side, (tip + RAIL_GAP) * side))
        for path in [s['path']] + [l['surfaces'][s['role']] for l in skins if s['role'] in l['surfaces']]:
            for at, to in joints:
                files[path] = bridge(files[path], off, at, to)


def stitch_files(files):
    """Every model of a pack, in place."""
    for name in list(files):
        if name.endswith('.glb'):
            files[name] = stitch_glb(files[name])
    seat_folds(files, json.loads(files['manifest.json']))


def stitch_pack(src, dst):
    with zipfile.ZipFile(src) as z:
        files = {n: z.read(n) for n in z.namelist()}
    stitch_files(files)
    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)


if __name__ == '__main__':
    stitch_pack(sys.argv[1], sys.argv[2])
