"""Reading and writing the .aircraft.pack's GLBs, shared by to_paint.py and bake.py.

GLB coordinates are the sim's body frame: x left, y up, z forward; surface models sit at their pivot.
"""
import json
import math
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import schemes  # noqa: E402

GREY = 'VEHICLE_PLANE_GREY'


# ---------------------------------------------------------------- glb
def read_glb(data):
    n = struct.unpack('<I', data[12:16])[0]
    js = json.loads(data[20:20 + n])
    rest = data[20 + n:]
    blob = bytearray(rest[8:8 + struct.unpack('<I', rest[:4])[0]]) if rest else bytearray()
    return js, blob


def write_glb(js, blob):
    while len(blob) % 4:
        blob.append(0)
    js['buffers'] = [{'byteLength': len(blob)}]
    j = json.dumps(js, separators=(',', ':')).encode()
    j += b' ' * (-len(j) % 4)
    return (struct.pack('<III', 0x46546C67, 2, 28 + len(j) + len(blob)) + struct.pack('<II', len(j), 0x4E4F534A) + j
            + struct.pack('<II', len(blob), 0x004E4942) + bytes(blob))


FMT = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def read_accessor(js, blob, i):
    a = js['accessors'][i]
    v = js['bufferViews'][a['bufferView']]
    f, w = FMT[a['componentType']], WIDTH[a['type']]
    size = struct.calcsize(f) * w
    stride = v.get('byteStride') or size
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    return [struct.unpack_from('<' + f * w, blob, start + k * stride) for k in range(a['count'])]


def add_accessor(js, blob, values, comp, kind, target):
    while len(blob) % 4:
        blob.append(0)
    w, f = WIDTH[kind], FMT[comp]
    start = len(blob)
    for v in values:
        blob.extend(struct.pack('<' + f * w, *v))
    js['bufferViews'].append({'buffer': 0, 'byteOffset': start, 'byteLength': len(blob) - start, 'target': target})
    a = {'bufferView': len(js['bufferViews']) - 1, 'componentType': comp, 'count': len(values), 'type': kind}
    if kind == 'VEC3':
        a['min'] = [min(v[k] for v in values) for k in range(3)]
        a['max'] = [max(v[k] for v in values) for k in range(3)]
    js['accessors'].append(a)
    return len(js['accessors']) - 1


def quat_matrix(q):
    x, y, z, w = q
    return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]


def mesh_transforms(js):
    """mesh index -> (3x3, translation) of the node that draws it."""
    nodes = js.get('nodes', [])
    parent = {c: i for i, n in enumerate(nodes) for c in n.get('children', [])}

    def local(n):
        r = quat_matrix(n.get('rotation', [0, 0, 0, 1]))
        s = n.get('scale', [1, 1, 1])
        return [[r[i][j] * s[j] for j in range(3)] for i in range(3)], list(n.get('translation', [0, 0, 0]))

    def world(i):
        m, t = local(nodes[i])
        if i not in parent:
            return m, t
        pm, pt = world(parent[i])
        return ([[sum(pm[a][k] * m[k][b] for k in range(3)) for b in range(3)] for a in range(3)],
                [sum(pm[a][k] * t[k] for k in range(3)) + pt[a] for a in range(3)])

    return {n['mesh']: world(i) for i, n in enumerate(nodes) if 'mesh' in n}


def triangles(data, offset, names):
    """Yield (mesh index, primitive index, [vertex = (local pos, local normal, world pos)] * 3, world normal)."""
    js, blob = read_glb(data)
    tf = mesh_transforms(js)
    for mi, mesh in enumerate(js.get('meshes', [])):
        m, t = tf.get(mi, ([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0]))
        for pi, prim in enumerate(mesh['primitives']):
            if js['materials'][prim['material']]['name'] not in names:
                continue
            pos = read_accessor(js, blob, prim['attributes']['POSITION'])
            nor = read_accessor(js, blob, prim['attributes']['NORMAL'])
            idx = [v[0] for v in read_accessor(js, blob, prim['indices'])]
            wpos = [tuple(sum(m[a][k] * p[k] for k in range(3)) + t[a] + offset[a] for a in range(3)) for p in pos]
            for k in range(0, len(idx), 3):
                tri = [(pos[i], nor[i], wpos[i]) for i in idx[k:k + 3]]
                a, b, c = (v[2] for v in tri)
                u, v_ = [b[i] - a[i] for i in range(3)], [c[i] - a[i] for i in range(3)]
                n = (u[1] * v_[2] - u[2] * v_[1], u[2] * v_[0] - u[0] * v_[2], u[0] * v_[1] - u[1] * v_[0])
                ln = math.sqrt(sum(x * x for x in n)) or 1.0
                yield mi, pi, tri, tuple(x / ln for x in n)


# ---------------------------------------------------------------- writing
def assemble(js, blob, out):
    """The model with the primitives in `out` replaced: {(mesh, prim): {colour: [vertex, vertex, vertex, ...]}}."""
    index = {m['name']: i for i, m in enumerate(js['materials'])}

    def material_index(name):
        if name not in index:
            index[name] = len(js['materials'])
            js['materials'].append({'doubleSided': True, 'name': name, 'pbrMetallicRoughness': {
                'baseColorFactor': [0.8, 0.8, 0.8, 1], 'metallicFactor': 0, 'roughnessFactor': 0.5}})
        return index[name]

    for mi, mesh in enumerate(js['meshes']):
        prims = []
        for pi, prim in enumerate(mesh['primitives']):
            if (mi, pi) not in out:
                prims.append(prim)
                continue
            for colour, verts in out[(mi, pi)].items():
                seen, unique, idx = {}, [], []
                for v in verts:
                    ln = math.sqrt(sum(x * x for x in v[1])) or 1.0
                    key = tuple(round(x, 5) for x in v[0]) + tuple(round(x / ln, 3) for x in v[1])
                    if key not in seen:
                        seen[key] = len(unique)
                        unique.append(key)
                    idx.append((seen[key],))
                prims.append({'attributes': {'POSITION': add_accessor(js, blob, [k[:3] for k in unique], 5126, 'VEC3', 34962),
                                             'NORMAL': add_accessor(js, blob, [k[3:] for k in unique], 5126, 'VEC3', 34962)},
                              'indices': add_accessor(js, blob, idx, 5125, 'SCALAR', 34963),
                              'material': material_index(colour), 'mode': 4})
        mesh['primitives'] = prims
    return write_glb(js, blob)




# ---------------------------------------------------------------- pack
def shape_of(files, manifest, skin):
    """What the schemes place their markings by: length, half span, the fins' extent, and a chord finder."""
    pts, fins = [], []
    parts = [(manifest['body'], (0, 0, 0))] + [(s['path'], tuple(s['pivot'])) for s in manifest['surfaces']]
    for path, offset in parts:
        for _, _, tri, n in triangles(files[path], offset, skin):
            pts.extend(v[2] for v in tri)
    front, back = max(p[2] for p in pts), min(p[2] for p in pts)
    length = front - back
    for path, offset in parts:
        for _, _, tri, n in triangles(files[path], offset, skin):
            # whole upright faces above the fuselage, so a tall face brings its root corners along
            if abs(n[0]) > 0.8 and sum(v[2][1] for v in tri) / 3 > 1.1 and front - sum(v[2][2] for v in tri) / 3 > 0.65 * length:
                fins.extend((front - v[2][2], v[2][1], abs(v[2][0])) for v in tri)
    return schemes.Shape(front, length, max(abs(p[0]) for p in pts), fins, pts)
