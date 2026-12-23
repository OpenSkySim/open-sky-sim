/**
 * What stands on a carrier's hangar floor in an aircraft's way: the lift doors,
 * where they are now, and the parked aircraft. Upright boxes, met by an
 * aircraft's outline seen from above.
 */
import * as THREE from 'three';
import type { AircraftCollisionMesh } from '../../scene/entities/aircraftDef';

export interface CarrierBlock {
    /** The middle of its foot, from the ship's origin, scene axes (m). */
    x: number;
    y: number;
    z: number;
    /** 0: its length along +z. */
    heading: number;
    halfWidth: number;
    halfLength: number;
    height: number;
}

/** The way out of a block, the shortest: a unit direction, and how far (m). */
export interface BlockContact {
    x: number;
    z: number;
    depth: number;
}

/** An aircraft seen from above: its convex outline, body (x, z) pairs, and how far down and up it reaches (body y). */
export interface AircraftOutline {
    points: number[];
    minY: number;
    maxY: number;
}

export function outlineFromAbove(mesh: AircraftCollisionMesh): AircraftOutline {
    const points: [number, number][] = [];
    const t = mesh.triangles;
    for (let i = 0; i + 2 < t.length; i += 3) points.push([t[i], t[i + 2]]);
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (from: [number, number][]) => {
        const out: [number, number][] = [];
        for (const p of from) {
            while (out.length >= 2) {
                const [a, b] = [out[out.length - 2], out[out.length - 1]];
                if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        return out;
    };
    return { points: [...half(points), ...half(points.reverse())].flat(), minY: mesh.aabb.min[1], maxY: mesh.aabb.max[1] };
}

const _v = new THREE.Vector3();
const _corners = new Float64Array(8);

/** The outline where the aircraft is: (x, z) pairs in `position`'s frame. */
export function outlineAt(position: { x: number; z: number }, quaternion: THREE.Quaternion, outline: AircraftOutline): Float64Array {
    const hull = new Float64Array(outline.points.length);
    for (let i = 0; i < hull.length; i += 2) {
        _v.set(outline.points[i], 0, outline.points[i + 1]).applyQuaternion(quaternion);
        hull[i] = position.x + _v.x;
        hull[i + 1] = position.z + _v.z;
    }
    return hull;
}

/**
 * How the aircraft at `position` (from the ship's origin) overlaps `block`
 * grown by `margin`, or undefined where they are clear of each other.
 */
export function blockContact(
    position: { x: number; y: number; z: number },
    quaternion: THREE.Quaternion,
    outline: AircraftOutline,
    block: CarrierBlock,
    margin = 0,
): BlockContact | undefined {
    if (position.y + outline.minY > block.y + block.height || position.y + outline.maxY < block.y) return undefined;
    if (outline.points.length < 6) return undefined;
    const hull = outlineAt(position, quaternion, outline);
    const s = Math.sin(block.heading), c = Math.cos(block.heading);
    const w = block.halfWidth + margin, l = block.halfLength + margin;
    [[w, l], [w, -l], [-w, -l], [-w, l]].forEach(([a, b], i) => {
        _corners[i * 2] = block.x + a * c + b * s;
        _corners[i * 2 + 1] = block.z - a * s + b * c;
    });
    let best: BlockContact | undefined;
    /** False where the two are apart along (x, z). */
    const along = (x: number, z: number): boolean => {
        let h0 = Infinity, h1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (let i = 0; i < hull.length; i += 2) {
            const d = hull[i] * x + hull[i + 1] * z;
            h0 = Math.min(h0, d);
            h1 = Math.max(h1, d);
        }
        for (let i = 0; i < 8; i += 2) {
            const d = _corners[i] * x + _corners[i + 1] * z;
            b0 = Math.min(b0, d);
            b1 = Math.max(b1, d);
        }
        const plus = b1 - h0, minus = h1 - b0;
        if (plus <= 0 || minus <= 0) return false;
        const depth = Math.min(plus, minus);
        if (!best || depth < best.depth) best = plus < minus ? { x, z, depth } : { x: -x, z: -z, depth };
        return true;
    };
    if (!along(c, -s) || !along(s, c)) return undefined;
    for (let i = 0; i < hull.length; i += 2) {
        const j = (i + 2) % hull.length;
        const ex = hull[j] - hull[i], ez = hull[j + 1] - hull[i + 1];
        const len = Math.hypot(ex, ez);
        if (len > 1e-6 && !along(ez / len, -ex / len)) return undefined;
    }
    return best;
}
