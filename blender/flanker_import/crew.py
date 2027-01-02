"""Take the game's own pilots, with their seats, out of an aircraft's body.

    python crew.py PACK [PACK ...]        rewrites packs made before the importer did this

The sim seats its own pilot and ejection seat at the manifest's `pilotSeats`
(eye points). Import_flanker.py asks crew_of() for both: the faces to leave out
and where the crew's eyes are. A pack that names its seats is left alone.
"""
from __future__ import annotations

import json
import struct
import sys
import zipfile

import numpy as np

# A crew member about their eye point (m): helmet, bust, stick and seat, in loose parts that lie wholly in this box.
LOW, HIGH = np.array([-.21, -.42, -.45]), np.array([.21, .13, .72])

# The sim's pilot about their eye point (m): the shoulders this far under it, the helmet's crown (and air over it) above.
SHOULDERS, CROWN = .3, .13


def loose_parts(tris: np.ndarray) -> np.ndarray:
    """The number of the connected part each triangle (n x 3 x 3) belongs to."""
    index = np.unique(np.round(tris.reshape(-1, 3), 3), axis=0, return_inverse=True)[1].ravel().reshape(-1, 3)
    parent = list(range(index.max() + 1))

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    for a, b, c in index:
        parent[find(a)] = find(b)
        parent[find(b)] = find(c)
    return np.array([find(a) for a in index[:, 0]])


def crew_of(tris: np.ndarray, eye) -> tuple[np.ndarray, list[np.ndarray]]:
    """Which triangles are crew, and every crew member's eye point, the one at `eye` first."""
    part = loose_parts(tris)
    ids = np.unique(part)
    boxes = {i: (tris[part == i].reshape(-1, 3).min(0), tris[part == i].reshape(-1, 3).max(0)) for i in ids}

    def at(seat):
        return [i for i in ids if (boxes[i][0] > seat + LOW).all() and (boxes[i][1] < seat + HIGH).all()]
    eye = np.asarray(eye, float)
    first = at(eye)
    seats = [eye] if first else []
    if first and eye[0] > .1:                            # side by side
        seats.append(eye * [-1, 1, 1])
    elif first:                                          # one behind the other: the same helmet again
        size = {i: np.append(boxes[i][1] - boxes[i][0], (part == i).sum()) for i in ids}
        lead = max(first, key=lambda i: size[i][3])
        for i in ids:
            step = boxes[i][0] - boxes[lead][0]
            if i not in first and np.abs(size[i] - size[lead]).max() < .01 and np.abs(step[:2]).max() < .01 and step[2] < -1:
                seats.append(eye + [0, 0, step[2]])
    crew = np.isin(part, [i for s in seats for i in at(s)])
    seats = [s for s in seats if at(s)]
    up = min((lift(tris[~crew], s) for s in seats), default=0)
    return crew, [s + [0, up, 0] for s in seats]


def lift(tris: np.ndarray, eye: np.ndarray) -> float:
    """How far up a pilot goes to show their shoulders over a high cockpit floor, as the canopy lets them."""
    a, b, c = (tris[:, k][:, [0, 2]] - eye[[0, 2]] for k in range(3))
    area = [p[:, 0] * q[:, 1] - p[:, 1] * q[:, 0] for p, q in ((b, c), (c, a), (a, b))]
    whole = sum(area)
    hit = (np.min(area * np.sign(whole), axis=0) >= 0) & (np.abs(whole) > 1e-6)
    height = sum(w[hit] * tris[hit, k, 1] for k, w in enumerate(area)) / whole[hit] - eye[1]
    floor = max(height[height < 0], default=-SHOULDERS)
    over = tris.reshape(-1, 3)[(np.abs(tris - eye)[:, :, [0, 2]] < [.45, .8]).all(axis=2).ravel()]
    roof = max(over[:, 1], default=eye[1]) - eye[1]
    return max(0.0, min(floor + SHOULDERS, roof - CROWN))


# ------------------------------------------------------------------------ packs
def read_glb(data: bytes) -> tuple[dict, bytes]:
    n = struct.unpack_from('<I', data, 12)[0]
    return json.loads(data[20:20 + n]), data[28 + n:]


def array(g: dict, blob: bytes, i: int) -> np.ndarray:
    a = g['accessors'][i]
    view = g['bufferViews'][a['bufferView']]
    width = {'SCALAR': 1, 'VEC3': 3}[a['type']]
    kind = {5126: 'float32', 5123: 'uint16', 5125: 'uint32'}[a['componentType']]
    out = np.frombuffer(blob, kind, a['count'] * width, view.get('byteOffset', 0))
    return out.reshape(-1, width) if width > 1 else out


def without_crew(data: bytes, eye) -> tuple[bytes, list[np.ndarray], int]:
    """The body model (one primitive to a node) with the crew's faces gone."""
    g, blob = read_glb(data)
    prims = [m['primitives'][0] for m in g['meshes']]
    index = [array(g, blob, p['indices']).reshape(-1, 3) for p in prims]
    tris = np.concatenate([array(g, blob, p['attributes']['POSITION'])[i] for p, i in zip(prims, index)]).astype(float)
    crew, seats = crew_of(tris, eye)
    keep = np.split(~crew, np.cumsum([len(i) for i in index])[:-1])
    out = {k: g[k] for k in ('asset', 'scene')}
    out.update(scenes=[{**g['scenes'][0], 'nodes': []}], nodes=[], meshes=[], materials=g['materials'], accessors=[], bufferViews=[])
    raw = bytearray()

    def add(a, like):
        raw.extend(b'\0' * (-len(raw) % 4))
        old = g['accessors'][like]
        view = {**g['bufferViews'][old['bufferView']], 'byteOffset': len(raw), 'byteLength': a.nbytes}
        raw.extend(a.tobytes())
        out['bufferViews'].append(view)
        out['accessors'].append({**old, 'bufferView': len(out['bufferViews']) - 1, 'count': len(a),
                                 'min': np.atleast_1d(a.min(0)).tolist(), 'max': np.atleast_1d(a.max(0)).tolist()})
        return len(out['accessors']) - 1
    for node in g['nodes']:
        k = node['mesh']
        if not keep[k].any():
            continue
        used, new = np.unique(index[k][keep[k]], return_inverse=True)
        p = prims[k]
        prim = {**p, 'attributes': {n: add(array(g, blob, a)[used], a) for n, a in p['attributes'].items()}}
        prim['indices'] = add(new.ravel().astype(index[k].dtype), p['indices'])
        out['meshes'].append({**g['meshes'][k], 'primitives': [prim]})
        out['scenes'][0]['nodes'].append(len(out['nodes']))
        out['nodes'].append({**node, 'mesh': len(out['meshes']) - 1})
    raw.extend(b'\0' * (-len(raw) % 4))
    out['buffers'] = [{'byteLength': len(raw)}]
    head = json.dumps(out, separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(raw)) + struct.pack('<I4s', len(head), b'JSON') + head
            + struct.pack('<I4s', len(raw), b'BIN\0') + bytes(raw)), seats, int(crew.sum())


def main() -> None:
    for path in sys.argv[1:]:
        with zipfile.ZipFile(path) as z:
            files = {n: z.read(n) for n in z.namelist()}
        manifest = json.loads(files['manifest.json'])
        if manifest.get('pilotSeats'):
            print(f'{path}: names its seats already')
            continue
        files[manifest['body']], seats, gone = without_crew(files[manifest['body']], manifest['cockpitOffset'])
        if not seats:
            print(f'{path}: no crew found')
            continue
        entries = {}
        for k, v in manifest.items():
            entries[k] = v
            if k == 'cockpitOffset':
                entries['pilotSeats'] = [[round(float(c), 4) + 0.0 for c in s] for s in seats]
        files['manifest.json'] = json.dumps(entries, indent=1).encode()
        with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for fn in sorted(files):
                z.writestr(zipfile.ZipInfo(fn, (2000, 1, 1, 0, 0, 0)), files[fn], zipfile.ZIP_DEFLATED)
        print(f'{path}: {gone} faces of {len(seats)} crew out, seats {entries["pilotSeats"]}')


if __name__ == '__main__':
    main()
