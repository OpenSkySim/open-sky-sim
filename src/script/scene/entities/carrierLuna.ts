/**
 * The Luna-3 optical landing system, the carriers' "meatball": a tower of
 * five lens boxes between two arms of five green datum lamps, on a platform
 * out past the port deck edge, 50 m forward of wires 2-3, facing aft down the
 * angled deck. Lit day and night. What it shows from where is in lunaSight.ts.
 *
 * Sizes are from the general arrangement drawing of project 1143.5's Luna-3
 * (forums.airbase.ru t57613): 7.6 m between the outer datum lamps, whose row
 * is 1.5 m above the base and level with the middle, green lens. Written in
 * the unit's own frame - x to starboard, y up from the datum row, z aft
 * towards the pilot - and baked into carrier-local metres.
 *
 * Near by, the lit lenses and lamps are shapes. Past some 150 m they are less
 * than a few pixels, and a point over each keeps its colour in sight.
 */
import * as THREE from 'three';
import { perCarrier } from '../../state/activeCarrier';
import { PaletteCategory } from '../../config/palettes/palette';
import { LightPoints, LightSize } from '../airfield/airfieldLights';
import { SceneMaterialManager, SceneMaterialPrimitiveType } from '../materials/materials';
import { updateUniforms } from '../utils';
import {
    ANGLED_DECK_AXIS,
    ANGLED_DECK_RIGHT,
    KUZ_DECK_Y,
    LANDING_AREA_HALF_WIDTH_M,
    angledDeckPoint,
} from './carrierDeckLayout';
import { LUNA_CELLS, LUNA_LIGHT_CATEGORY, LunaColour, lunaAboveDeg, lunaCellLit, lunaFlashOn } from './lunaSight';

/** Where it stands: station along the angled deck, and how far outboard of the foul line (m). */
export const LUNA_STATION_M = perCarrier({ kuznetsov: 114, ulyanovsk: 116.5 });
const LUNA_OUTBOARD_M = perCarrier({ kuznetsov: 14, ulyanovsk: 23.5 });

/** The datum row above the platform, and the platform's top below the deck (m). */
const DATUM_HEIGHT_M = 1.5;
const PLATFORM_BELOW_DECK_M = 0.35;
/** Thick enough to rest on the Kuznetsov's gallery outside the deck edge, 0.75 m under the deck. */
const PLATFORM_THICK_M = 0.6;
/** The brackets' foot below the platform's top (m): on the Ulyanovsk the gallery, 2.5 m under the deck. */
const BRACKET_FOOT_M = perCarrier({ kuznetsov: 3, ulyanovsk: 2.2 });
/** The port deck edge beside it (carrier-local x, from the hull models). */
const DECK_EDGE_X = perCarrier({ kuznetsov: -29.2, ulyanovsk: -45 });

/** Lens boxes: spacing, and the window's size (m). */
const CELL_SPACING_M = 0.39;
const LENS_WIDTH_M = 0.62;
const LENS_HEIGHT_M = 0.2;
/** A flashing box's window is barred: this many dark bars. */
const LENS_BARS = 5;
/** Datum lamps, per arm: how many, the inner one's distance from the middle, and their spacing (m). */
const DATUM_LAMPS = 5;
const DATUM_INNER_M = 1.44;
const DATUM_SPACING_M = 0.59;
/** The wave-off lamps either side of the tower's top (m). */
const WAVE_OFF_AT = { x: 0.75, y: 0.9 };
/** Any lamp: its square case, and its round glass (m). */
const LAMP_CASE_M = 0.46;
const LAMP_RADIUS_M = 0.18;

/**
 * The points over the lights. The ball is solid past the 2.5 km approach
 * start. The datums go before they are a pixel or two from it: their green
 * would mix into a red ball, and stand in for a flashing one between flashes.
 */
const BALL_SIZE: LightSize = { sizeM: 0.45, sizePx: 4, maxPx: 5, fadeM: [3500, 6000] };
const DATUM_SIZE: LightSize = { sizeM: 0.36, sizePx: 2, maxPx: 4, fadeM: [450, 850] };
/** Nearer than this (m) the shapes are big enough alone. */
const POINTS_FROM_M = 60;
/** The structure is under a few pixels past this (m). */
const STRUCTURE_RANGE_M = 5000;

type Paint = { category: PaletteCategory; rawColor?: string };
/** The steelwork is painted as the ship's own flight deck (the deck's material in the hull models). */
const DECK_PAINT = perCarrier<Paint>({
    kuznetsov: { category: PaletteCategory.VEHICLE_PLANE_ENGINE },
    ulyanovsk: { category: PaletteCategory.VEHICLE_PLANE_ENGINE, rawColor: '#3a3a3a' },
});
const plain = (rawColor: string): Paint => ({ category: PaletteCategory.SCENERY_BUILDING_METAL, rawColor });
/** The same glass with no light behind it. */
const DARK_GLASS: Record<LunaColour, string> = { yellow: '#4a4014', green: '#123c1c', red: '#4a1414' };

const cellY = (cell: number) => ((LUNA_CELLS.length - 1) / 2 - cell) * CELL_SPACING_M;

const lunaBase = () => angledDeckPoint(LUNA_STATION_M, -(LANDING_AREA_HALF_WIDTH_M + LUNA_OUTBOARD_M));

/** The objects of the Luna, in carrier-local metres. */
export function buildLuna(materials: SceneMaterialManager): THREE.Object3D[] {
    const base = lunaBase();
    const place = new THREE.Matrix4().makeBasis(
        new THREE.Vector3(ANGLED_DECK_RIGHT.x, 0, ANGLED_DECK_RIGHT.z),
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(-ANGLED_DECK_AXIS.x, 0, -ANGLED_DECK_AXIS.z),
    ).setPosition(base.x, KUZ_DECK_Y - PLATFORM_BELOW_DECK_M + DATUM_HEIGHT_M, base.z);
    const centre = new THREE.Vector3().setFromMatrixPosition(place);
    const out: THREE.Object3D[] = [];

    const solid = (name: string, paint: Paint, shaded: boolean, parts: THREE.BufferGeometry[]) => {
        const mesh = new THREE.Mesh(
            merge(parts).applyMatrix4(place),
            materials.build({
                type: SceneMaterialPrimitiveType.MESH,
                ...paint, shaded, depthWrite: true,
            } as Parameters<SceneMaterialManager['build']>[0]),
        );
        mesh.name = name;
        mesh.onBeforeRender = function (renderer, scene, camera, g, m, group) {
            updateUniforms.call(this as THREE.Mesh, renderer, scene, camera, g, m, group);
            const far = eyeIn(this, camera, _eye).distanceTo(centre) > STRUCTURE_RANGE_M;
            g.setDrawRange(0, far ? 0 : Infinity);
        };
        out.push(mesh);
    };
    const structure = lunaStructure();
    solid('luna:frame', DECK_PAINT, true, structure.frame);
    solid('luna:cases', plain('#24272b'), false, structure.cases);
    for (const colour of ['yellow', 'green', 'red'] as const) {
        solid('luna:glass:' + colour, plain(DARK_GLASS[colour]), false, structure.glass[colour]);
    }

    /** A light: its shape, and its point from afar, both shown while `lit`. */
    const light = (
        name: string, colour: LunaColour, size: LightSize, shape: THREE.BufferGeometry[], at: THREE.Vector3[],
        lit: (aboveDeg: number, timeS: number) => boolean,
    ) => {
        const category = LUNA_LIGHT_CATEGORY[colour];
        const shown = (eye: THREE.Vector3, timeS: number) => {
            const above = lunaAboveDeg(eye.x, eye.y, eye.z);
            return above !== undefined && lit(above, timeS);
        };
        const mesh = new THREE.Mesh(
            merge(shape).applyMatrix4(place),
            materials.build({ type: SceneMaterialPrimitiveType.MESH, category, shaded: false, depthWrite: false }),
        );
        mesh.name = name;
        mesh.onBeforeRender = function (renderer, scene, camera, g, m, group) {
            updateUniforms.call(this as THREE.Mesh, renderer, scene, camera, g, m, group);
            g.setDrawRange(0, shown(eyeIn(this, camera, _eye), performance.now() / 1000) ? Infinity : 0);
        };
        out.push(mesh);

        const points = new LightPoints(
            new THREE.BufferGeometry().setFromPoints(at).applyMatrix4(place),
            materials.build({ type: SceneMaterialPrimitiveType.POINT, category, depthWrite: false, ...size }),
            (p, eye, timeS) => {
                const local = toLocal(p, _eye.copy(eye));
                const on = local.distanceTo(centre) > POINTS_FROM_M && shown(local, timeS);
                p.geometry.setDrawRange(0, on ? Infinity : 0);
            },
            true,
        );
        points.name = name + ':point';
        // The ball over the datums, where they overlap.
        points.renderOrder = size === BALL_SIZE ? 1 : 0;
        out.push(points);
    };
    const datums = datumXs();
    light('luna:datum', 'green', DATUM_SIZE,
        datums.map(x => disc(x, 0, LAMP_FACE_Z + 0.03)),
        datums.map(x => new THREE.Vector3(x, 0, LAMP_FACE_Z + 0.1)),
        () => true);
    LUNA_CELLS.forEach((cell, k) => {
        light('luna:cell:' + k, cell.colour, BALL_SIZE,
            lensWindow(k, LENS_FACE_Z + 0.03),
            [new THREE.Vector3(0, cellY(k), LENS_FACE_Z + 0.12)],
            (above, timeS) => lunaCellLit(k, above) && (!cell.flashing || lunaFlashOn(timeS)));
    });
    for (const o of out) o.frustumCulled = false;
    return out;
}

const _eye = new THREE.Vector3();
const _inv = new THREE.Matrix4();

function toLocal(object: THREE.Object3D, world: THREE.Vector3): THREE.Vector3 {
    return world.applyMatrix4(_inv.copy(object.matrixWorld).invert());
}

/** The camera in `object`'s own frame, which is the ship's. */
function eyeIn(object: THREE.Object3D, camera: THREE.Camera, out: THREE.Vector3): THREE.Vector3 {
    return toLocal(object, camera.getWorldPosition(out));
}

/** The fronts of the lens tower and of the lamps' cases. */
const LENS_FACE_Z = 0.12;
const LAMP_FACE_Z = 0.06;

function datumXs(): number[] {
    const xs: number[] = [];
    for (const side of [-1, 1]) {
        for (let i = 0; i < DATUM_LAMPS; i++) xs.push(side * (DATUM_INNER_M + i * DATUM_SPACING_M));
    }
    return xs;
}

/** Everything that is not lit: steelwork, dark cases and the unlit glass. */
function lunaStructure(): {
    frame: THREE.BufferGeometry[]; cases: THREE.BufferGeometry[]; glass: Record<LunaColour, THREE.BufferGeometry[]>;
} {
    const frame: THREE.BufferGeometry[] = [];
    const cases: THREE.BufferGeometry[] = [];
    const glass: Record<LunaColour, THREE.BufferGeometry[]> = { yellow: [], green: [], red: [] };
    const floor = -DATUM_HEIGHT_M;

    // The lens tower: a dark face in a steel frame, a hood over each window.
    cases.push(box(-0.36, 0.36, -1.1, 1.05, -0.5, LENS_FACE_Z, ['right', 'left', 'top', 'bottom']));
    for (const side of [-1, 1]) {
        frame.push(box(side * 0.4 - 0.05, side * 0.4 + 0.05, floor, 1.15, -0.55, LENS_FACE_Z + 0.03, ['bottom']));
    }
    frame.push(box(-0.45, 0.45, 1.05, 1.17, -0.55, LENS_FACE_Z + 0.03));
    frame.push(box(-0.35, 0.35, -1.2, -1.1, -0.55, LENS_FACE_Z + 0.03));
    LUNA_CELLS.forEach((cell, k) => {
        const y = cellY(k) + LENS_HEIGHT_M / 2 + 0.05;
        frame.push(box(-0.35, 0.35, y, y + 0.03, LENS_FACE_Z, LENS_FACE_Z + 0.1, ['back']));
        glass[cell.colour].push(...lensWindow(k, LENS_FACE_Z + 0.015));
    });

    // The lamps: square case, reflector behind it.
    const lamp = (x: number, y: number) => {
        const h = LAMP_CASE_M / 2;
        cases.push(box(x - h, x + h, y - h, y + h, LAMP_FACE_Z - 0.14, LAMP_FACE_Z));
        // Four-sided, its open end against the case.
        const cone = new THREE.ConeGeometry(0.24, 0.36, 4, 1, true, Math.PI / 4);
        cone.rotateX(-Math.PI / 2).translate(x, y, LAMP_FACE_Z - 0.32);
        frame.push(cone);
    };
    for (const x of datumXs()) {
        lamp(x, 0);
        glass.green.push(disc(x, 0, LAMP_FACE_Z + 0.015));
        frame.push(box(x - 0.05, x + 0.05, -0.36, -0.2, -0.08, 0.02, ['top', 'bottom']));
    }
    const outer = DATUM_INNER_M + (DATUM_LAMPS - 1) * DATUM_SPACING_M;
    for (const side of [-1, 1]) {
        // The arm the datums stand on, and its two legs.
        const from = side * (DATUM_INNER_M - 0.3), to = side * (outer + 0.25);
        frame.push(box(Math.min(from, to), Math.max(from, to), -0.5, -0.36, -0.2, 0.05));
        for (const x of [DATUM_INNER_M + 0.35, outer - 0.5]) {
            frame.push(box(side * x - 0.07, side * x + 0.07, floor, -0.5, -0.15, 0, ['top', 'bottom']));
        }
        lamp(side * WAVE_OFF_AT.x, WAVE_OFF_AT.y);
        glass.red.push(disc(side * WAVE_OFF_AT.x, WAVE_OFF_AT.y, LAMP_FACE_Z + 0.015));
        frame.push(box(side * WAVE_OFF_AT.x - 0.05, side * WAVE_OFF_AT.x + 0.05, floor, 0.67, -0.08, 0.02, ['top', 'bottom']));
        // The trunnion that tilts the tower.
        frame.push(box(Math.min(side * 0.45, side * 1.1), Math.max(side * 0.45, side * 1.1), -0.2, 0.2, -0.6, -0.25, [side > 0 ? 'left' : 'right']));
    }

    // Behind them the base, the wind screen sloping up over it, and the drive's barrel.
    frame.push(box(-1.35, 1.35, floor, -0.25, -2, -0.7, ['bottom']));
    frame.push(prism(1.15, [[-0.7, -0.25], [-0.7, 1.3], [-0.85, 1.3], [-1.7, -0.25]]));
    const barrel = new THREE.CylinderGeometry(0.28, 0.28, 1.1, 6, 1);
    barrel.rotateX(Math.PI / 2).translate(0, 0, -2.1);
    frame.push(barrel);

    // The platform, from the deck edge out past the far arm, and its brackets underneath.
    const outboard = -4.4, fore = -3, aft = 0.8;
    const plan = new THREE.Shape([
        new THREE.Vector2(outboard, -aft), new THREE.Vector2(deckEdgeAt(aft), -aft),
        new THREE.Vector2(deckEdgeAt(fore), -fore), new THREE.Vector2(outboard, -fore),
    ]);
    frame.push(new THREE.ExtrudeGeometry(plan, { depth: PLATFORM_THICK_M, bevelEnabled: false })
        .rotateX(-Math.PI / 2).translate(0, floor - PLATFORM_THICK_M, 0));
    for (const z of [-2.6, 0.3]) {
        const inboard = deckEdgeAt(z + 0.2);
        frame.push(prism2(z, 0.2, [[outboard + 0.5, floor - PLATFORM_THICK_M], [inboard, floor - BRACKET_FOOT_M], [inboard, floor - PLATFORM_THICK_M]]));
    }
    return { frame, cases, glass };
}

/** How far to starboard the deck edge is at `z`: it runs along the keel, the unit along the angled deck. */
function deckEdgeAt(z: number): number {
    const base = lunaBase();
    return (DECK_EDGE_X - base.x + ANGLED_DECK_AXIS.x * z) / ANGLED_DECK_RIGHT.x;
}

/** A box's faces, in BoxGeometry's order: +x, −x, +y, −y, +z, −z. */
const FACES = ['right', 'left', 'top', 'bottom', 'front', 'back'] as const;

/** A box without the faces in `buried`: those that lie against another part. */
function box(
    x0: number, x1: number, y0: number, y1: number, z0: number, z1: number,
    buried: readonly (typeof FACES)[number][] = [],
): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0)
        .translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const index = Array.from(g.index!.array);
    g.setIndex(FACES.flatMap((face, i) => (buried.includes(face) ? [] : index.slice(6 * i, 6 * i + 6))));
    return g;
}

/** A side view, points (z, y), stretched `halfWidth` either way across. */
function prism(halfWidth: number, side: [number, number][]): THREE.BufferGeometry {
    // Extruded along z in (−z, y), then turned so that its depth lies across.
    const shape = new THREE.Shape(side.map(([z, y]) => new THREE.Vector2(-z, y)));
    return new THREE.ExtrudeGeometry(shape, { depth: 2 * halfWidth, bevelEnabled: false })
        .translate(0, 0, -halfWidth).rotateY(Math.PI / 2);
}

/** A front view, points (x, y), `thick` deep from `z` aft. */
function prism2(z: number, thick: number, front: [number, number][]): THREE.BufferGeometry {
    const shape = new THREE.Shape(front.map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false }).translate(0, 0, z);
}

/** A lamp's round glass, facing the pilot. */
function disc(x: number, y: number, z: number): THREE.BufferGeometry {
    return new THREE.CircleGeometry(LAMP_RADIUS_M, 8, Math.PI / 8).translate(x, y, z);
}

/** Box `cell`'s window, its ends half octagons; a flashing one's is cut up by its bars. */
function lensWindow(cell: number, z: number): THREE.BufferGeometry[] {
    const r = LENS_HEIGHT_M / 2;
    const cos = r * Math.cos(Math.PI / 8), sin = r * Math.sin(Math.PI / 8);
    /** The corners right of the middle: where the end begins to drop, and its tip. */
    const shoulder = LENS_WIDTH_M / 2 - r + sin, tip = LENS_WIDTH_M / 2 - r + cos;
    const heightAt = (x: number) => cos - Math.max(0, Math.abs(x) - shoulder) / (tip - shoulder) * (cos - sin);
    const strips = LUNA_CELLS[cell].flashing ? 2 * LENS_BARS + 1 : 1;
    const width = (2 * tip) / strips;
    const out: THREE.BufferGeometry[] = [];
    for (let i = 0; i < strips; i += 2) {
        const x0 = -tip + i * width, x1 = x0 + width;
        const xs = [x0, ...[-shoulder, shoulder].filter(x => x > x0 + 1e-6 && x < x1 - 1e-6), x1];
        out.push(new THREE.ShapeGeometry(new THREE.Shape([
            ...xs.map(x => new THREE.Vector2(x, -heightAt(x))),
            ...xs.reverse().map(x => new THREE.Vector2(x, heightAt(x))),
        ])).translate(0, cellY(cell), z));
    }
    return out;
}

/** One flat-shaded geometry of positions and normals. */
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
    const soups = parts.map(g => (g.index ? g.toNonIndexed() : g).getAttribute('position').array);
    const all = new Float32Array(soups.reduce((n, s) => n + s.length, 0));
    let at = 0;
    for (const s of soups) {
        all.set(s, at);
        at += s.length;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(all, 3));
    g.computeVertexNormals();
    return g;
}
