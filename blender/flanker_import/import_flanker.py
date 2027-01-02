"""Turn the Su-27 Flanker aircraft exports (.blend) into .aircraft.pack files for the sim.

    python import_flanker.py BLEND_DIR OUT_DIR [ID ...]        (Python with the bpy module)
    blender -b --python import_flanker.py -- BLEND_DIR OUT_DIR [ID ...]

BLEND_DIR holds the aircraft written by flanker_to_blender.py (one .blend per
model, "<label> (<game id>).blend"), where every moving part is an object posed by
drivers from the custom properties of a "..._CONTROLS" object. An ID is a game id
(f15, tu22 ...); none means every aircraft found. The Su-27's paint schemes
(su27-1 ...) are left out unless --schemes makes them liveries of the Su-27 pack.
A model that comes out the same as an earlier one (the Tu-95 with its missiles
inside) is not written again.

The importer never reads the drivers. It poses the model with each control and
measures how every part moved, then sorts the parts by what moves them:

    nothing                  body
    gear                     gear model, one clip per part sampled over the travel
    a flight control         a hinged surface: pivot, axis and range from the motion
    wing sweep + a control   a surface carried by the wing (sweepParent)
    propellers               `spin` surfaces, the two rows turning against each other

What the sim draws itself (pilots and their seats, afterburner flames, vapour,
lamps, brake chute, gun flash) and the weapons are left out; flames and weapons only give the nozzle and
pylon positions. Each surface is checked by posing it the way the sim does
(wingSweep.ts poseSurface) and comparing it with the .blend.

The game data is not ours: see README.md before sharing the packs this writes.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import struct
import sys
import zipfile

import bpy  # type: ignore
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from crew import crew_of  # noqa: E402

PREFIX = 'fl_'
# Blender (-Y forward, +Z up) -> sim body frame (+Z forward, +Y up); +X is left in both.
C = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)
WHEELS_Y = -2.0            # where the sim's default legs stand (defs.ts PLANE_DISTANCE_TO_GROUND)
MAIN_WHEELS_MAX_Z = -0.6   # main wheels at least this far behind the origin, or it sits on its tail
GEAR_STEPS = 30
HIDDEN_SCALE = 1e-3
PROP_RAD_S = 12.2173       # as the shipped Yak-44E's
KNOTS_PER_MACH = 661.5
FLAPERON_FLAPS = math.pi / 5   # surfaceInputs.ts FLAPS_EXTENDED_ANGLE
MAX_ERROR_M = 0.01

# The pose everything is measured from: clean wing, gear down on its wheels, lamps off.
REST = {'gear': 1.0, 'flaps': 0.0, 'slats': 0.0, 'nose_strut': 2 / 3, 'propellers': False, 'lights': False,
        'pilot': True, 'auto_motion': 0.0}
# control in the .blend -> sim control
FLIGHT = {'pitch': 'pitch', 'roll': 'roll', 'rudder': 'yaw', 'flaps': 'flaps', 'slats': 'slats',
          'airbrake': 'airbrake', 'wing_sweep': 'sweep'}
SEE_THROUGH = re.compile(r'_(\d+)%$')


def body(v) -> np.ndarray:
    return np.asarray(v, float) @ C.T


def hex_colour(material) -> str:
    def srgb(c: float) -> int:
        c = min(1.0, max(0.0, c))
        return round(255 * (12.92 * c if c <= .0031308 else 1.055 * c ** (1 / 2.4) - .055))
    return '#%02x%02x%02x' % tuple(srgb(c) for c in material.diffuse_color[:3])


# ------------------------------------------------------------------- geometry
class Tris:
    """Triangle corners in the body frame, by sim material name."""

    def __init__(self):
        self.by_material: dict[str, list[tuple[np.ndarray, np.ndarray]]] = {}

    def add(self, material: str, points: np.ndarray, normals: np.ndarray) -> None:
        self.by_material.setdefault(material, []).append((points, normals))

    def merge(self, other: 'Tris') -> None:
        for m, parts in other.by_material.items():
            self.by_material.setdefault(m, []).extend(parts)

    def points(self) -> np.ndarray:
        parts = [p for v in self.by_material.values() for p, _ in v]
        return np.concatenate(parts) if parts else np.zeros((0, 3))

    def moved(self, offset) -> 'Tris':
        out = Tris()
        for m, parts in self.by_material.items():
            out.by_material[m] = [(p + offset, n) for p, n in parts]
        return out

    def count(self) -> int:
        return len(self.points()) // 3


def read_tris(obj, depsgraph, dropped: dict[str, int]) -> Tris:
    """An object's evaluated triangles, posed as it stands."""
    out = Tris()
    ev = obj.evaluated_get(depsgraph)
    me = ev.to_mesh()
    if me is None or not me.polygons:
        ev.to_mesh_clear()
        return out
    me.calc_loop_triangles()
    m = np.array(ev.matrix_world)
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
    corner = np.empty(len(me.loops) * 3)
    me.corner_normals.foreach_get('vector', corner)
    corner = corner.reshape(-1, 3) @ np.linalg.inv(m[:3, :3])
    corner /= np.maximum(np.linalg.norm(corner, axis=1, keepdims=True), 1e-9)
    n = len(me.loop_triangles)
    verts, loops, mats = np.empty(n * 3, int), np.empty(n * 3, int), np.empty(n, int)
    me.loop_triangles.foreach_get('vertices', verts)
    me.loop_triangles.foreach_get('loops', loops)
    me.loop_triangles.foreach_get('material_index', mats)
    if np.linalg.det(m[:3, :3]) < 0:
        verts, loops = verts.reshape(-1, 3)[:, ::-1].ravel(), loops.reshape(-1, 3)[:, ::-1].ravel()
    for i, slot in enumerate(me.materials):
        pick = np.repeat(mats == i, 3)
        if not pick.any():
            continue
        see = SEE_THROUGH.search(slot.name)
        if see and int(see.group(1)) < 50:
            dropped[obj.name] = dropped.get(obj.name, 0) + int(pick.sum()) // 3
            continue
        # The game never draws the back of a face ('_1s'). '_open' faces show both sides: one
        # face each way, so that both are lit from their own side.
        name = hex_colour(slot) + '_1s'
        points, normals = body(co[verts[pick]]), body(corner[loops[pick]])
        out.add(name, points, normals)
        if '_open' in slot.name:
            back = np.arange(len(points)).reshape(-1, 3)[:, ::-1].ravel()
            out.add(name, points[back], -normals[back])
    ev.to_mesh_clear()
    return out


# ----------------------------------------------------------------- glTF output
class Glb:
    """A minimal GLB: nodes with one primitive each, plus one clip per animated node."""

    def __init__(self):
        self.bin = bytearray()
        self.g: dict = {'asset': {'version': '2.0', 'generator': 'open-sky-sim import_flanker.py'}, 'scene': 0,
                        'scenes': [{'name': '0', 'nodes': []}], 'nodes': [], 'meshes': [], 'materials': [],
                        'accessors': [], 'bufferViews': []}
        self.materials: dict[str, int] = {}

    def accessor(self, a: np.ndarray, kind: str, target: int | None = None) -> int:
        while len(self.bin) % 4:
            self.bin.append(0)
        view = {'buffer': 0, 'byteOffset': len(self.bin), 'byteLength': a.nbytes}
        if target:
            view['target'] = target
        self.bin += a.tobytes()
        self.g['bufferViews'].append(view)
        acc = {'bufferView': len(self.g['bufferViews']) - 1, 'count': len(a), 'type': kind,
               'componentType': {'float32': 5126, 'uint16': 5123, 'uint32': 5125}[a.dtype.name]}
        if kind != 'VEC4':
            acc['min'] = np.atleast_1d(a.min(0)).tolist()
            acc['max'] = np.atleast_1d(a.max(0)).tolist()
        self.g['accessors'].append(acc)
        return len(self.g['accessors']) - 1

    def material(self, name: str) -> int:
        if name not in self.materials:
            rgb = [int(name[i:i + 2], 16) / 255 for i in (1, 3, 5)]
            linear = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb]
            self.g['materials'].append({
                'name': name,
                'pbrMetallicRoughness': {'baseColorFactor': [*linear, 1], 'metallicFactor': 0, 'roughnessFactor': .6}})
            self.materials[name] = len(self.g['materials']) - 1
        return self.materials[name]

    def nodes(self, name: str, tris: Tris, translation=None) -> list[int]:
        """One node per material, so that every animated node is a single primitive."""
        out = []
        for k, (mat, parts) in enumerate(sorted(tris.by_material.items())):
            p = np.concatenate([a for a, _ in parts]).astype('float32')
            n = np.concatenate([b for _, b in parts]).astype('float32')
            corners = np.round(np.hstack([p, n]), 5)
            _, first, index = np.unique(corners, axis=0, return_index=True, return_inverse=True)
            index = index.ravel().astype('uint16' if len(first) < 65536 else 'uint32')
            prim = {'attributes': {'POSITION': self.accessor(p[first], 'VEC3', 34962),
                                   'NORMAL': self.accessor(n[first], 'VEC3', 34962)},
                    'indices': self.accessor(index, 'SCALAR', 34963), 'material': self.material(mat)}
            node_name = f'{name}_{k}'
            self.g['meshes'].append({'name': node_name, 'primitives': [prim]})
            node = {'name': node_name, 'mesh': len(self.g['meshes']) - 1}
            if translation is not None:
                node['translation'] = [float(c) for c in translation]
            self.g['nodes'].append(node)
            out.append(len(self.g['nodes']) - 1)
            self.g['scenes'][0]['nodes'].append(out[-1])
        return out

    def clip(self, node: int, times: np.ndarray, moves: np.ndarray, turns: np.ndarray, scales: np.ndarray | None) -> None:
        t = self.accessor(times.astype('float32'), 'SCALAR')
        tracks = [('translation', moves, 'VEC3', 'LINEAR'), ('rotation', turns, 'VEC4', 'LINEAR')]
        if scales is not None:
            tracks.append(('scale', scales, 'VEC3', 'STEP'))
        samplers = [{'input': t, 'interpolation': how, 'output': self.accessor(v.astype('float32'), kind)}
                    for _, v, kind, how in tracks]
        channels = [{'sampler': i, 'target': {'node': node, 'path': path}} for i, (path, *_) in enumerate(tracks)]
        self.g.setdefault('animations', []).append(
            {'name': self.g['nodes'][node]['name'] + 'Action', 'channels': channels, 'samplers': samplers})

    def data(self) -> bytes:
        while len(self.bin) % 4:
            self.bin.append(0)
        self.g['buffers'] = [{'byteLength': len(self.bin)}]
        head = json.dumps(self.g, separators=(',', ':')).encode()
        head += b' ' * (-len(head) % 4)
        return (struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(self.bin))
                + struct.pack('<I4s', len(head), b'JSON') + head
                + struct.pack('<I4s', len(self.bin), b'BIN\0') + bytes(self.bin))


def model_glb(name: str, tris: Tris) -> bytes:
    g = Glb()
    g.nodes(name, tris)
    return g.data()


# --------------------------------------------------------------------- motion
def quaternion(r: np.ndarray) -> np.ndarray:
    """Rotation matrix -> x, y, z, w."""
    k = np.array([[r[0, 0] - r[1, 1] - r[2, 2], 0, 0, 0],
                  [r[0, 1] + r[1, 0], r[1, 1] - r[0, 0] - r[2, 2], 0, 0],
                  [r[0, 2] + r[2, 0], r[1, 2] + r[2, 1], r[2, 2] - r[0, 0] - r[1, 1], 0],
                  [r[2, 1] - r[1, 2], r[0, 2] - r[2, 0], r[1, 0] - r[0, 1], np.trace(r)]]) / 3
    w, v = np.linalg.eigh(k)
    return v[:, np.argmax(w)]


def rotation(axis: np.ndarray, angle: float) -> np.ndarray:
    x, y, z = axis
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + math.sin(angle) * k + (1 - math.cos(angle)) * k @ k


def hinge_of(rel: np.ndarray, near: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Pivot (beside `near`), unit axis and angle (> 0) of a rigid motion that turns."""
    q = quaternion(rel[:3, :3])
    if q[3] < 0:
        q = -q
    s = np.linalg.norm(q[:3])
    axis, angle = q[:3] / s, 2 * math.atan2(s, q[3])
    pivot = np.linalg.lstsq(np.eye(3) - rel[:3, :3], rel[:3, 3], rcond=None)[0]
    return pivot + axis * np.dot(near - pivot, axis), axis, angle


def about(pivot: np.ndarray, axis: np.ndarray, angle: float) -> np.ndarray:
    m = np.eye(4)
    m[:3, :3] = rotation(axis, angle)
    m[:3, 3] = pivot - m[:3, :3] @ pivot
    return m


def apply(m: np.ndarray, p: np.ndarray) -> np.ndarray:
    return p @ m[:3, :3].T + m[:3, 3]


class Part:
    def __init__(self, obj, tris: Tris, rest: np.ndarray):
        self.name = re.sub(r'\W+', '_', obj.name)
        self.tris, self.rest = tris, rest
        self.moves: dict[str, np.ndarray] = {}      # control -> motion from rest at its full value
        self.shown_by: str | None = None            # hidden at rest, drawn with this control


# -------------------------------------------------------------------- aircraft
class Aircraft:
    """One .blend, measured: `body`, `gear`, `surfaces` and the manifest's numbers."""

    def __init__(self, path: str):
        self.label, self.id = re.match(r'(.+) \((.+)\)\.blend$', os.path.basename(path)).groups()
        self.notes: list[str] = []
        bpy.ops.wm.open_mainfile(filepath=path)
        self.scene = bpy.context.scene
        self.scene.frame_set(1)
        self.root = next(o for o in bpy.data.objects if o.name.endswith('_CONTROLS'))
        if self.root.animation_data:
            self.root.animation_data.action = None      # the demo
        self.controls = {k: v for k, v in self.root.items() if isinstance(v, (int, float))}
        self.limits = {k: self.root.id_properties_ui(k).as_dict() for k in self.controls
                       if not isinstance(self.controls[k], bool)}
        for o in bpy.data.objects:                      # objects hidden in the viewport are not evaluated
            if o.animation_data:
                for d in list(o.animation_data.drivers):
                    if d.data_path == 'hide_viewport':
                        o.driver_remove('hide_viewport')
            o.hide_viewport = False
        stores = {o for c in bpy.data.collections if c.name.endswith(' stores') for o in c.objects}
        self.objects = [o for o in bpy.data.objects if o.type in ('MESH', 'CURVE') and o not in stores]
        self.stores = sorted((o for o in stores if re.search(r'_station\d+', o.name)), key=lambda o: o.name)
        self.measure()

    def pose(self, **controls):
        for k, v in self.controls.items():
            v = controls.get(k, REST.get(k, type(v)(0)))
            self.root[k] = bool(v) if isinstance(self.controls[k], bool) else float(v)
        self.root.update_tag()
        self.scene.frame_set(1)
        dg = bpy.context.evaluated_depsgraph_get()
        cc = np.eye(4)
        cc[:3, :3] = C
        out = {}
        for o in bpy.data.objects:
            e = o.evaluated_get(dg)
            out[o] = (cc @ np.array(e.matrix_world) @ cc.T, bool(e.hide_render))
        return out

    def tris_now(self, obj) -> Tris:
        return read_tris(obj, bpy.context.evaluated_depsgraph_get(), self.see_through)

    def measure(self) -> None:
        self.see_through: dict[str, int] = {}
        rest = self.pose()
        geometry = {o: self.tris_now(o) for o in self.objects if not rest[o][1]}
        full = {}
        for k in FLIGHT:
            if k in self.controls:
                full[k] = self.pose(**{k: self.limits[k]['max']})
                for o in self.objects:                  # hidden at rest: read it where it first shows
                    if k == 'airbrake' and rest[o][1] and not full[k][o][1]:
                        t = self.tris_now(o)
                        c = self.carrier(o, rest)
                        back = rest[c][0] @ np.linalg.inv(full[k][c][0])
                        r = Tris()
                        for m, ps in t.by_material.items():
                            r.by_material[m] = [(apply(back, p), n @ back[:3, :3].T) for p, n in ps]
                        geometry[o] = r
        steps = [i / GEAR_STEPS for i in range(GEAR_STEPS + 1)]
        gear = [self.pose(gear=t) for t in steps]
        self.pose()

        self.body, self.gear, self.fixed_gear, self.props, moving = Tris(), [], Tris(), {}, []
        self.pilots, self.exhausts = [], {}
        for o in self.objects:
            tris = geometry.get(o)
            if tris is None or not tris.by_material:
                continue
            c = self.carrier(o, rest)
            part = Part(o, tris, rest[c][0])
            inv = np.linalg.inv(rest[c][0])
            hidden = [g[o][1] and not rest[o][1] for g in gear]
            path = [g[c][0] @ inv for g in gear]
            if any(hidden) or any(np.abs(m - np.eye(4)).max() > 1e-4 for m in path):
                if any(np.abs(m - np.eye(4)).max() > 1e-4 for m in path):
                    part.path, part.hidden = path, hidden
                    self.gear.append(part)
                else:
                    self.fixed_gear.merge(tris)          # wells: the sim hides these with the gear up
                continue
            for k, posed in full.items():
                m = posed[c][0] @ inv
                if np.abs(m - np.eye(4)).max() > 1e-4:
                    part.moves[k] = m
            if rest[o][1]:
                part.shown_by = 'airbrake'
            row = o.parent if o.parent and o.parent.name.startswith('PropellerRow') else None
            if row is not None:
                self.props.setdefault(row.name, (rest[row][0][:3, 3], row.parent.name, Tris()))[2].merge(tris)
            elif part.moves or part.shown_by:
                moving.append(part)
            else:
                self.body.merge(tris)
                if o.name.startswith('Pilot'):
                    self.pilots.append(tris.points())
                if re.match(r'(Engine|EngineNacelle)(\.|$)', o.name):
                    self.exhausts[o.name] = tris.points()
        self.surfaces = [s for group in self.grouped(moving) for s in self.surface(group)]
        self.link_wings()
        self.propellers()
        self.stations(rest)
        self.nozzles(rest)
        self.swing_schedule(rest)
        self.eye(geometry)
        self.crew()
        self.stand()
        self.check(full)

    @staticmethod
    def carrier(obj, rest):
        """The object whose motion a part takes: its own, but an airbrake strut that is squashed
        flat at rest goes with the brake it holds, at its full length."""
        while abs(np.linalg.det(rest[obj][0])) < 1e-6:
            obj = obj.parent
        return obj

    # ------------------------------------------------------------ surfaces
    def grouped(self, parts: list[Part]) -> list[list[Part]]:
        """Parts that move and show as one (an airbrake and its strut lines) are one surface."""
        groups: list[list[Part]] = []
        for p in sorted(parts, key=lambda p: p.name):
            for g in groups:
                q = g[0]
                if (p.shown_by == q.shown_by and p.moves.keys() == q.moves.keys()
                        and all(np.abs(p.moves[k] - q.moves[k]).max() < 2e-4 for k in p.moves)):
                    g.append(p)
                    break
            else:
                groups.append([p])
        return groups

    def surface(self, group: list[Part]) -> list[dict]:
        tris = Tris()
        for p in group:
            tris.merge(p.tris)
        moves, name = group[0].moves, min((p.name for p in group), key=len)
        pts = tris.points()
        near = (pts.min(0) + pts.max(0)) / 2
        s = {'role': name, 'tris': tris, 'sign': 1.0, 'near': near, 'origin': group[0].rest[:3, 3]}
        if group[0].shown_by:
            s['hideAtRest'] = True
        own = [k for k in moves if k != 'wing_sweep']
        s['rides'] = 'wing_sweep' in moves and bool(own)
        if not moves:                                    # a well: no motion, only shown
            return [{**s, 'control': 'airbrake', 'pivot': near, 'axis': np.array([1.0, 0, 0]), 'rangeRad': 0.0}]
        if set(own) == {'pitch', 'roll'}:
            k, control = 'pitch', 'stabilatorLeft' if near[0] > 0 else 'stabilatorRight'
        elif set(own) == {'flaps', 'roll'}:
            k, control = 'flaps', 'flaperonLeft' if near[0] > 0 else 'flaperonRight'
        elif len(own) <= 1:
            k = own[0] if own else 'wing_sweep'
            control = FLIGHT[k]
        else:
            raise RuntimeError(f'{self.id}: {name} moves with {sorted(moves)}')
        m = moves[k]
        if np.abs(m[:3, :3] - np.eye(3)).max() < 1e-4:   # slides
            return [{**s, 'control': control, 'pivot': near, 'axis': np.array([1.0, 0, 0]), 'rangeRad': 1.0,
                     'slide': m[:3, 3]}]
        pivot, axis, angle = hinge_of(m, near)
        if control == 'sweep' and angle < math.radians(1):
            raise RuntimeError(f'{self.id}: {name} hardly sweeps')
        # Spanwise and fin hinges point the way lpa's do; the sign carries the direction.
        lead = int(np.argmax(np.abs(axis)))
        if axis[lead] < 0:
            axis, angle = -axis, -angle
        # The game's stick and pedals run either way round: which way the trailing edge goes decides.
        trailing = pts[pts[:, 2] < np.quantile(pts[:, 2], .2) + 1e-6]
        shift = (apply(about(pivot, axis, angle), trailing) - trailing).mean(0)
        if control in ('pitch', 'stabilatorLeft', 'stabilatorRight') and shift[1] < 0:
            angle = -angle                               # +1 pitches up: trailing edge up
        if control == 'roll' and (shift[1] > 0) == (near[0] > 0):
            angle = -angle                               # +1 rolls right: left trailing edge down
        if control == 'yaw' and shift[0] > 0:
            angle = -angle                               # +1 yaws right: trailing edge to -X
        if control.startswith('flaperon'):               # their sign is built into surfaceValue
            want = -1 if control == 'flaperonLeft' else 1
            if angle * want < 0:
                axis, angle = -axis, -angle
            return [{**s, 'control': control, 'pivot': pivot, 'axis': axis, 'rangeRad': abs(angle) / FLAPERON_FLAPS}]
        return [{**s, 'control': control, 'pivot': pivot, 'axis': axis, 'sign': math.copysign(1, angle),
                 'rangeRad': abs(angle)}]

    def link_wings(self) -> None:
        wings = [s for s in self.surfaces if s['control'] == 'sweep' and 'slide' not in s]
        for s in self.surfaces:
            if s['rides']:
                side = [w for w in wings if w['near'][0] * s['near'][0] > 0]
                s['sweepParent'] = max(side, key=lambda w: w['rangeRad'])['role']
            elif s['control'] == 'sweep' and 'slide' in s:
                # A pylon that goes round with the wing but keeps pointing ahead: it turns back as the wing turns.
                wing = max((w for w in wings if w['near'][0] * s['near'][0] > 0), key=lambda w: w['rangeRad'])
                del s['slide']
                s.update(sweepParent=wing['role'], pivot=s['origin'], axis=wing['axis'], rangeRad=wing['rangeRad'], sign=-wing['sign'])
        self.wing_roles = {w['role'] for w in wings}

    def propellers(self) -> None:
        engines: dict[str, list] = {}
        for name, (hub, engine, tris) in self.props.items():
            engines.setdefault(engine, []).append((hub, name, tris))
        for rows in engines.values():
            for i, (hub, name, tris) in enumerate(sorted(rows, key=lambda r: -r[0][2])):
                self.surfaces.append({'role': re.sub(r'\W+', '_', name), 'tris': tris, 'near': hub, 'rides': False,
                                      'control': 'spin', 'pivot': hub, 'axis': np.array([0, 0, 1.0]),
                                      'sign': -1.0 if i % 2 else 1.0, 'rangeRad': PROP_RAD_S})

    # ----------------------------------------------------- the manifest's points
    def stations(self, rest) -> None:
        self.pylons = {}
        for o in self.stores:
            if rest[o][1]:
                continue
            pts = [self.tris_now(c).points() for c in [o, *o.children_recursive] if c.type in ('MESH', 'CURVE')]
            pts = np.concatenate([p for p in pts if len(p)] or [np.zeros((0, 3))])
            if not len(pts):
                continue
            mid = (pts.min(0) + pts.max(0)) / 2
            # The sim hangs a store's top on the point: its body, not the fins standing above it.
            spine = pts[(np.abs(pts[:, 0] - mid[0]) < .12)]
            self.pylons[o.name] = np.array([mid[0], np.quantile(spine[:, 1], .9), mid[2]])

    def nozzles(self, rest) -> None:
        self.nozzle_points, self.nozzle_radius = [], None
        flames = [o for o in self.objects if o.name.startswith('AfterburnerFlame')]
        if flames:
            self.pose(afterburner=1.0)
            rings = [self.flame_points(o) for o in flames]
            self.pose()
        else:
            rings = list(self.exhausts.values())
        radii = []
        for pts in rings:
            end = pts[:, 2].max() if flames else pts[:, 2].min()     # the flame starts, the nacelle ends there
            ring = pts[np.abs(pts[:, 2] - end) < .05]
            mid = (ring.min(0) + ring.max(0)) / 2
            self.nozzle_points.append(np.array([mid[0], mid[1], end]))
            radii.append(max(np.ptp(ring[:, 0]), np.ptp(ring[:, 1])) / 2)
        if radii:
            self.nozzle_radius = float(np.clip(np.mean(radii), .2, 1.0))

    def flame_points(self, obj) -> np.ndarray:
        e = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        m = np.array(e.matrix_world)
        return body(np.array([v.co for v in obj.data.vertices]) @ m[:3, :3].T + m[:3, 3])

    def swing_schedule(self, rest) -> None:
        """The game sweeps the wings in steps of Mach number: the sim gets the speeds they start and end at."""
        self.swing = None
        if not self.wing_roles or 'mach' not in self.controls:
            return
        wing = next(o for o in self.objects if re.sub(r'\W+', '_', o.name) in self.wing_roles)
        turned = []
        for i in range(51):
            m = self.pose(mach=i * .05)[wing][0] @ np.linalg.inv(rest[wing][0])
            turned.append(math.acos(np.clip((np.trace(m[:3, :3]) - 1) / 2, -1, 1)))
        self.pose()
        first = next(i for i, a in enumerate(turned) if a > 1e-3)
        last = next(i for i, a in enumerate(turned) if a > max(turned) - 1e-3)
        self.swing = {'minKias': round((first - 1) * .05 * KNOTS_PER_MACH), 'maxKias': round(last * .05 * KNOTS_PER_MACH),
                      'travelSeconds': 8}

    def eye(self, geometry) -> None:
        if self.pilots:
            front = max(p[:, 2].max() for p in self.pilots)
            crew = [p for p in self.pilots if p[:, 2].max() > front - .6]
            left = max(crew, key=lambda p: p[:, 0].mean())
            pts = np.concatenate(crew)
            aside = left[:, 0].min() > .1                # two people side by side, not two halves of one
            if aside:
                pts = left
            top = pts[:, 1].max()
            head = pts[pts[:, 1] > top - .25]
            self.cockpit = np.array([(pts[:, 0].min() + pts[:, 0].max()) / 2 if aside else 0, top - .12,
                                     (head[:, 2].min() + head[:, 2].max()) / 2 + .05])
        else:
            pts = np.concatenate([t.points() for o, t in geometry.items() if re.match('CanopyFront|Canopy|Cockpit', o.name)])
            self.cockpit = np.array([0, pts[:, 1].max() - .3, (pts[:, 2].min() + pts[:, 2].max()) / 2])
            self.notes.append('no pilot in the model: eye point set under the canopy')

    def crew(self) -> None:
        """Leave the game's pilots and seats out of the body: the sim seats its own at their eye points."""
        parts = [(m, p, n) for m, ps in self.body.by_material.items() for p, n in ps]
        crew, self.seats = crew_of(np.concatenate([p for _, p, _ in parts]).reshape(-1, 3, 3), self.cockpit)
        keep = np.split(np.repeat(~crew, 3), np.cumsum([len(p) for _, p, _ in parts])[:-1])
        self.body = Tris()
        for (m, p, n), k in zip(parts, keep):
            if k.any():
                self.body.add(m, p[k], n[k])
        if self.pilots and not self.seats:
            self.notes.append('its pilots were not found in the body: they stay, and the sim adds none')

    def stand(self) -> None:
        """Move the origin so the wheels stand where the sim's legs do, the mains behind it."""
        pts = np.concatenate([p.tris.points() for p in self.gear])
        low = pts[:, 1].min()
        ground = pts[pts[:, 1] < low + .3]
        mains = ground[np.abs(ground[:, 0]) > .5]
        z = mains[:, 2].mean()
        self.shift = np.array([0, WHEELS_Y - low, min(0.0, MAIN_WHEELS_MAX_Z - z)])

    # --------------------------------------------------------------- checking
    def check(self, full) -> None:
        """Pose every surface as the sim does, full travel and (riding a wing) with the wing swept."""
        worst = 0.0
        by_role = {s['role']: s for s in self.surfaces}
        objs = {re.sub(r'\W+', '_', o.name): o for o in self.objects}
        rest = self.pose()
        back = {v: k for k, v in FLIGHT.items()}
        back.update(stabilatorLeft='pitch', stabilatorRight='pitch', flaperonLeft='flaps', flaperonRight='flaps')
        for s in self.surfaces:
            if s['control'] == 'spin' or s['rangeRad'] == 0:
                continue
            k = back[s['control']]
            for swept in (True,) if k == 'wing_sweep' and s.get('sweepParent') else (False, True) if s.get('sweepParent') else (False,):
                best = math.inf
                for v in (1, -1) if k in ('pitch', 'roll', 'rudder') else (1,):   # either way round, see surface()
                    controls = {k: v * self.limits[k]['max']}
                    if swept:
                        controls['wing_sweep'] = self.limits['wing_sweep']['max']
                    want = self.pose(**controls)
                    o = self.carrier(objs[s['role']], rest)
                    m = want[o][0] @ np.linalg.inv(rest[o][0])
                    best = min(best, self.error(s, by_role.get(s.get('sweepParent')) if swept else None, m))
                worst = max(worst, best)
                if best > MAX_ERROR_M:
                    self.notes.append(f'{s["role"]}: {best * 100:.1f} cm off at full {k}{" with the wings swept" if swept else ""}')
        self.worst = worst
        self.pose()

    @staticmethod
    def error(s: dict, wing: dict | None, want: np.ndarray) -> float:
        value = {'flaperonLeft': -FLAPERON_FLAPS, 'flaperonRight': FLAPERON_FLAPS}.get(s['control'], s['sign'])
        pts = s['tris'].points()
        if 'slide' in s:
            got = pts + s['slide'] * value
        else:
            m = about(s['pivot'], s['axis'], value * s['rangeRad'])
            if wing:                                      # poseSurface: its hinge first goes round with the wing
                m = about(wing['pivot'], wing['axis'], wing['sign'] * wing['rangeRad']) @ m
            got = apply(m, pts)
        return float(np.linalg.norm(got - apply(want, pts), axis=1).max())

    # ----------------------------------------------------------------- output
    def gear_glb(self) -> bytes:
        g = Glb()
        times = np.linspace(0, 1, GEAR_STEPS + 1)
        groups: list[tuple[Part, Tris]] = []
        for p in self.gear:                               # parts that go together are one node
            for q, tris in groups:
                if p.hidden == q.hidden and all(np.abs(a - b).max() < 2e-4 for a, b in zip(p.path, q.path)):
                    tris.merge(p.tris)
                    break
            else:
                t = Tris()
                t.merge(p.tris)
                groups.append((p, t))
        for p, tris in groups:
            pivot = p.rest[:3, 3]
            moves = np.array([apply(m, pivot[None])[0] for m in p.path]) + self.shift
            turns = np.array([quaternion(m[:3, :3]) for m in p.path])
            for i in range(1, len(turns)):
                if np.dot(turns[i], turns[i - 1]) < 0:
                    turns[i] *= -1
            scales = None
            if any(p.hidden):
                scales = np.array([[HIDDEN_SCALE if h else 1.0] * 3 for h in p.hidden])
            for node in g.nodes(p.name, tris.moved(-pivot), pivot + self.shift):
                g.clip(node, times, moves, turns, scales)
        if self.fixed_gear.by_material:
            g.nodes('Wells', self.fixed_gear.moved(self.shift))
        return g.data()

    def shadow_glb(self) -> bytes:
        """The planform: every face that looks up, laid flat."""
        faces = [self.body.points().reshape(-1, 3, 3)]
        faces += [s['tris'].points().reshape(-1, 3, 3) for s in self.surfaces if not s.get('hideAtRest')]
        t = np.concatenate(faces) + self.shift
        area = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])[:, 1]
        t = t[area > 2e-3]
        t[:, :, 1] = 0
        g = Glb()
        flat = Tris()
        flat.add('#000000_1s', t.reshape(-1, 3), np.tile([0.0, 1, 0], (len(t) * 3, 1)))
        g.nodes('Shadow', flat)
        g.g['materials'][0]['name'] = 'SCENERY_TREE_SHADOW'
        return g.data()

    def files(self) -> dict[str, bytes]:
        out = {'body': model_glb('Airframe', self.body.moved(self.shift)), 'gear': self.gear_glb(),
               'shadow': self.shadow_glb()}
        for s in self.surfaces:
            out['surface:' + s['role']] = model_glb(s['role'], s['tris'].moved(-s['pivot']))
        return out

    def wingtips(self) -> list:
        pts = [self.body.points()] + [s['tris'].points() for s in self.surfaces if s['control'] != 'spin']
        pts = np.concatenate(pts)
        tip = pts[pts[:, 0] > pts[:, 0].max() - .05]
        y, z = tip[:, 1].mean(), tip[:, 2].min()
        x = float(pts[:, 0].max())
        return [np.array([x, y, z]), np.array([-x, y, z])]

    def surface_entries(self) -> list[dict]:
        out = []
        for s in self.surfaces:
            e = {'role': s['role'], 'path': f'{PREFIX}{self.id}_{s["role"]}.glb', 'pivot': vec(s['pivot'] + self.shift),
                 'axis': vec(s['axis'], 6), 'control': s['control'], 'sign': s.get('sign', 1.0), 'rangeRad': round(s['rangeRad'], 5)}
            for k in ('sweepParent', 'hideAtRest'):
                if s.get(k):
                    e[k] = s[k]
            if 'slide' in s:
                e['slide'] = vec(s['slide'])
            out.append(e)
        return out

    def manifest(self) -> dict:
        aid = PREFIX + self.id
        m = {
            'id': aid, 'name': self.label, 'displayName': self.label, 'canonicalName': f'{self.label} (Flanker)',
            'category': 'flanker-import',
            'description': f'{self.label} from Su-27 Flanker (Eagle Dynamics), imported by blender/flanker_import.',
            'body': f'{aid}.glb', 'shadow': f'{aid}_shadow.glb', 'gear': f'{aid}_gear.glb', 'gearAnimated': True,
            'surfaces': self.surface_entries(), 'cockpitOffset': vec(self.cockpit + self.shift),
            'fx': {'wingtips': [vec(p + self.shift) for p in self.wingtips()],
                   'nozzles': [vec(p + self.shift) for p in self.nozzle_points] or None,
                   'nozzleRadius': round(self.nozzle_radius, 3) if self.nozzle_radius else None},
        }
        if self.seats:
            m['pilotSeats'] = [vec(s + self.shift) for s in self.seats]
        if self.pylons:
            m['attachments'] = [{'name': 'Station ' + n.split('_station')[1], 'position': vec(p + self.shift),
                                 'forward': [0, 0, 1], 'own': True} for n, p in self.pylons.items()]
        if self.swing:
            m['swingWings'] = self.swing
        return m


def vec(v, digits: int = 4) -> list[float]:
    return [round(float(c), digits) + 0.0 for c in v]


# ------------------------------------------------------------------------ packs
def write_pack(out_dir: str, base: Aircraft, schemes: list[Aircraft]) -> str:
    """The aircraft, and its paint schemes as liveries that share every file they do not repaint."""
    aid = PREFIX + base.id
    manifest, model = base.manifest(), base.files()
    files = {f'{aid}.glb' if k == 'body' else f'{aid}_{k.split(":")[-1]}.glb': v for k, v in model.items()}
    if schemes:
        manifest['liveries'] = [{'id': 'default', 'name': 'Standard'}]
    for s in schemes:
        if s.surface_entries() != [{**e, 'path': e['path'].replace(aid, PREFIX + s.id, 1)} for e in manifest['surfaces']]:
            raise RuntimeError(f'{s.id}: its moving parts differ from {base.id}, so it cannot be a livery of it')
        lid = s.id.replace(base.id + '-', 'scheme')
        name = re.sub(r'^.* scheme ', 'Scheme ', s.label)
        livery = {'id': lid, 'name': name, 'body': f'{aid}_{lid}.glb'}
        for k, data in s.files().items():
            if k == 'shadow' or (k != 'body' and data == model[k]):
                continue
            fn = f'{aid}_{lid}.glb' if k == 'body' else f'{aid}_{lid}_{k.split(":")[-1]}.glb'
            files[fn] = data
            if k == 'gear':
                livery['gear'] = fn
            elif k != 'body':
                livery.setdefault('surfaces', {})[k.split(':')[1]] = fn
        manifest['liveries'].append(livery)
    files['manifest.json'] = json.dumps(manifest, indent=1).encode()
    path = os.path.join(out_dir, aid + '.aircraft.pack')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for fn in sorted(files):                          # fixed dates: the same input gives the same bytes
            z.writestr(zipfile.ZipInfo(fn, (2000, 1, 1, 0, 0, 0)), files[fn], zipfile.ZIP_DEFLATED)
    return path


def report(a: Aircraft) -> None:
    kinds: dict[str, int] = {}
    for s in a.surfaces:
        kinds[s['control']] = kinds.get(s['control'], 0) + 1
    print(f'{a.id:9} {a.label:28} body {a.body.count():5} tris, {len(a.gear):2} gear parts, surfaces {kinds}, '
          f'worst {a.worst * 1000:.1f} mm, shift {vec(a.shift, 2)}')
    for n in a.notes:
        print('          -', n)
    if a.see_through:
        print('          - see-through faces left out:', a.see_through)


def main() -> None:
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    with_schemes = '--schemes' in argv
    src, out_dir, *wanted = [a for a in argv if a != '--schemes']
    os.makedirs(out_dir, exist_ok=True)
    paths = {}
    for f in sorted(os.listdir(src)):
        m = re.match(r'.+ \((.+)\)\.blend$', f)
        if m:
            paths[m.group(1)] = os.path.join(src, f)
    seen: dict[tuple, str] = {}
    for aid in [i for i in paths if not re.match(r'.+-\d+$', i) and (not wanted or i in wanted)]:
        base = Aircraft(paths[aid])
        report(base)
        same = seen.setdefault(tuple(sorted(base.files().items())), aid)
        if same != aid:
            print(f'          -> not written: the same model as {same}')
            continue
        numbered = sorted((i for i in paths if with_schemes and re.fullmatch(re.escape(aid) + r'-\d+', i)), key=lambda i: int(i.split('-')[1]))
        schemes = [Aircraft(paths[i]) for i in numbered]
        for s in schemes:
            if s.notes or s.worst > MAX_ERROR_M:
                report(s)
        path = write_pack(out_dir, base, schemes)
        digest = hashlib.sha256(open(path, 'rb').read()).hexdigest()[:12]
        print(f'          -> {path} ({os.path.getsize(path) // 1024} KB, {len(schemes)} schemes, {digest})')


if __name__ == '__main__':
    main()
