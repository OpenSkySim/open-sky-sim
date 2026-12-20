/**
 * The Kuznetsov's moving parts: the two deck-edge lifts, and the hangar door
 * of each lift opening: the fire bay block beside it, which rolls along the
 * wall in front of the opening. A click on a lift, a door or a button on the
 * control box beside each opening sends it the other way.
 *
 * kuz.glb carries each as its own nodes (tools/build_kuz_hangar.py):
 * 'lift_fwd' and 'lift_aft' lowered to the hangar floor, 'hdoor_<lift>_bay'
 * beside its opening (open), and the control box's buttons
 * 'hctl_<lift>_lift' and 'hctl_<lift>_door'. They are moved from there: a
 * lift up by up to KUZ_LIFT_RISE_M, a door toward its opening by
 * KUZ_DOOR_ROLL_M. Each part's offset is shared with the walk surface
 * (CarrierWalkSurface.addMovingPart), so a pilot rides a lift and a shut door
 * stops them.
 *
 * Everything is carrier-local (kuz.glb frame: y up, bow -z).
 */
import { perCarrier } from '../../state/activeCarrier';
import * as THREE from 'three';
import { Palette } from '../../config/palettes/palette';
import { CanvasPainter } from '../../render/screen/canvasPainter';
import { Entity } from '../entity';
import { Scene } from '../scene';
import { KUZ_HANGAR_FLOOR_Y } from './carrierParkedAircraft';
import { WalkPartOffset } from './carrierWalkSurface';

/** The deck beside the lift holes, carrier-local y: where a raised lift's top stops. */
export const KUZ_DECK_AT_LIFT_Y = perCarrier({ kuznetsov: 14.07, ulyanovsk: 13.5 });
/** How far a lift rises from the hangar floor to the deck (m). */
export const KUZ_LIFT_RISE_M = KUZ_DECK_AT_LIFT_Y - KUZ_HANGAR_FLOOR_Y;
/**
 * Which way a lift moves from as built: the Kuznetsov's are built lowered and
 * rise (+1); the Ulyanovsk's stands at the flight deck, as modelled, and sinks (-1).
 */
const LIFT_TRAVEL_SIGN = perCarrier({ kuznetsov: 1, ulyanovsk: -1 });
/**
 * How far a bay door rolls from open to shut (m): the 15 m opening, the 1 m
 * it stands clear of it (build_kuz_hangar.py FIRE_BAYS_Z) and half a metre
 * past the opening's far end, so it shuts with no gap. The forward bay rolls
 * forward, the aft one aft.
 */
export const KUZ_DOOR_ROLL_M = 16.5;

type LiftName = 'fwd' | 'aft' | 'port';

/**
 * The active carrier's lifts that move, and its bay doors: which way each
 * rolls to shut (+1 aft, -1 forward) and how far. The Kuznetsov's two lifts
 * both work; the Ulyanovsk has three bay doors (tools/build_ulyanovsk.py
 * LIFTS) but only her aft starboard lift moves.
 */
const MACHINES: { lifts: readonly LiftName[]; doors: readonly { lift: LiftName; sign: number; rollM: number }[] } = perCarrier({
    kuznetsov: {
        lifts: ['fwd', 'aft'],
        doors: [{ lift: 'fwd', sign: -1, rollM: KUZ_DOOR_ROLL_M }, { lift: 'aft', sign: 1, rollM: KUZ_DOOR_ROLL_M }],
    },
    ulyanovsk: {
        lifts: ['aft'],
        doors: [
            { lift: 'aft', sign: 1, rollM: 17.05 },
            { lift: 'fwd', sign: -1, rollM: 17.35 },
            { lift: 'port', sign: -1, rollM: 23.3 },
        ],
    },
});
/** A lift's travel, bottom to top (s); the hangar spawn's is the same. */
export const KUZ_LIFT_TRAVEL_S = 12;
/** A door's travel, open to shut (s). */
const DOOR_TRAVEL_S = 10;

export type CarrierMachineId = `lift_${LiftName}` | `door_${LiftName}`;

/** One moving piece: the nodes whose names start with `prefix`, carried along `travel` (m) at full stroke. */
interface MachinePart {
    readonly prefix: string;
    readonly travel: THREE.Vector3;
    readonly offset: WalkPartOffset;
    readonly meshes: THREE.Object3D[];
}

interface Machine {
    readonly id: CarrierMachineId;
    readonly travelS: number;
    readonly parts: MachinePart[];
    /** Stroke 0 (as built: lift down, door open) .. 1 (lift up, door shut), linear in time; shown eased. */
    stroke: number;
    target: number;
    /** Set while something else drives it (the hangar spawn's lift): its stroke, not the target's. */
    held: number | undefined;
}

/** Nodes of kuz.glb that move: kept out of the walk surface's fixed soup. */
export function isCarrierMovingNode(name: string): boolean {
    return name.startsWith('lift_') || name.startsWith('hdoor_');
}

/** Which machine a node belongs to, or answers a click on (its control box buttons). */
export function carrierMachineOfNode(name: string): CarrierMachineId | undefined {
    const m = /^(lift|hdoor|hctl)_(fwd|aft|port)(?:_(lift|door|bay))?/.exec(name);
    if (!m) return undefined;
    const [, kind, lift, which] = m;
    if (kind === 'lift') return `lift_${lift}` as CarrierMachineId;
    if (kind === 'hdoor') return `door_${lift}` as CarrierMachineId;
    if (which === 'lift') return `lift_${lift}` as CarrierMachineId;
    if (which === 'door') return `door_${lift}` as CarrierMachineId;
    return undefined;
}

const smooth = (u: number) => {
    const c = THREE.MathUtils.clamp(u, 0, 1);
    return c * c * (3 - 2 * c);
};

export class CarrierMachinery implements Entity {
    readonly tags: string[] = [];
    enabled = true;
    private readonly machines = new Map<CarrierMachineId, Machine>();
    /** Every node that answers a click (lifts, doors, buttons). */
    private readonly pickable: THREE.Object3D[] = [];
    private readonly baseY = new WeakMap<THREE.Object3D, THREE.Vector3>();
    private readonly box = new THREE.Box3();
    private readonly ray = new THREE.Ray();
    private readonly hitPoint = new THREE.Vector3();
    private readonly bestHit = new THREE.Vector3();
    private readonly ta = new THREE.Vector3();
    private readonly tb = new THREE.Vector3();
    private readonly tc = new THREE.Vector3();

    /** `nodes`: every mesh of the loaded kuz.glb, all levels of detail. */
    constructor(nodes: readonly THREE.Object3D[]) {
        const part = (prefix: string, travel: THREE.Vector3): MachinePart => ({
            prefix, travel, offset: { x: 0, y: 0, z: 0 },
            meshes: nodes.filter(n => n.name.startsWith(prefix)),
        });
        for (const lift of MACHINES.lifts) {
            this.machines.set(`lift_${lift}`, {
                id: `lift_${lift}`, travelS: KUZ_LIFT_TRAVEL_S, stroke: 0, target: 0, held: undefined,
                parts: [part(`lift_${lift}`, new THREE.Vector3(0, LIFT_TRAVEL_SIGN * KUZ_LIFT_RISE_M, 0))],
            });
        }
        for (const { lift, sign, rollM } of MACHINES.doors) {
            this.machines.set(`door_${lift}`, {
                id: `door_${lift}`, travelS: DOOR_TRAVEL_S, stroke: 0, target: 0, held: undefined,
                parts: [part(`hdoor_${lift}_bay`, new THREE.Vector3(0, 0, sign * rollM))],
            });
        }
        for (const n of nodes) {
            const id = carrierMachineOfNode(n.name);
            if (id && this.machines.has(id)) this.pickable.push(n);
        }
    }

    /** Each moving piece's node-name prefix and live offset, for the walk surface. */
    walkParts(): { prefix: string; offset: WalkPartOffset }[] {
        return [...this.machines.values()].flatMap(m => m.parts.map(p => ({ prefix: p.prefix, offset: p.offset })));
    }

    /** 0 (as built) .. 1 (the other way), as shown. */
    position(id: CarrierMachineId): number {
        const m = this.machines.get(id);
        return m ? smooth(m.held ?? m.stroke) : 0;
    }

    /** True while it is on its way. */
    moving(id: CarrierMachineId): boolean {
        const m = this.machines.get(id);
        return m !== undefined && m.held === undefined && m.stroke !== m.target;
    }

    /** Send it the other way: up or down, shut or open (turning back if under way). False if something else holds it. */
    toggle(id: CarrierMachineId): boolean {
        const m = this.machines.get(id);
        if (!m || m.held !== undefined) return false;
        m.target = m.target > 0.5 ? 0 : 1;
        return true;
    }

    /**
     * The hangar spawn bringing its aircraft up: the forward lift held at
     * `riseM` above the hangar floor, or let go again with undefined (it then
     * stays where it was left until clicked).
     */
    holdLift(id: 'lift_fwd' | 'lift_aft', riseM: number | undefined): void {
        const m = this.machines.get(id);
        if (!m) return;
        if (riseM === undefined) {
            if (m.held !== undefined) m.stroke = m.target = m.held;
            m.held = undefined;
        } else {
            m.held = THREE.MathUtils.clamp(riseM / KUZ_LIFT_RISE_M, 0, 1);
        }
    }

    init(_scene: Scene): void {
        //
    }

    render3D(_w: number, _h: number, _camera: THREE.Camera, _lists: Map<string, THREE.Scene>, _palette: Palette): void {
        // Its parts are kuz.glb's own nodes, drawn with the ship.
    }

    render2D(_w: number, _h: number, _camera: THREE.Camera, _lists: Set<string>, _painter: CanvasPainter, _palette: Palette): void {
        //
    }

    update(delta: number): void {
        for (const m of this.machines.values()) {
            if (m.held === undefined && m.stroke !== m.target) {
                const step = delta / m.travelS;
                m.stroke = m.target > m.stroke ? Math.min(m.target, m.stroke + step) : Math.max(m.target, m.stroke - step);
            }
            // The hold is the lift's height itself (the spawn eases it), not a stroke to ease again.
            const u = m.held !== undefined ? m.held : smooth(m.stroke);
            for (const p of m.parts) {
                p.offset.x = p.travel.x * u;
                p.offset.y = p.travel.y * u;
                p.offset.z = p.travel.z * u;
                for (const mesh of p.meshes) {
                    let base = this.baseY.get(mesh);
                    if (!base) this.baseY.set(mesh, base = mesh.position.clone());
                    mesh.position.set(base.x + p.offset.x, base.y + p.offset.y, base.z + p.offset.z);
                    mesh.updateMatrix();
                }
            }
        }
    }

    /**
     * The machine a ray clicks, all carrier-local: the nearest face of a
     * lift, a door leaf or a control button it meets (where each is now), if
     * `inSight` says nothing of the ship stands between `origin` and that point.
     */
    pick(origin: THREE.Vector3, direction: THREE.Vector3, inSight: (hit: THREE.Vector3) => boolean): CarrierMachineId | undefined {
        this.ray.set(origin, direction);
        let best = Infinity;
        let found: CarrierMachineId | undefined;
        for (const n of this.pickable) {
            const g = (n as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
            const pos = g?.getAttribute('position');
            if (!g || !pos) continue;
            if (!g.boundingBox) g.computeBoundingBox();
            if (!g.boundingBox) continue;
            // The node's vertices are carrier-local, moved by its position (update()).
            this.box.copy(g.boundingBox).translate(n.position);
            if (!this.ray.intersectBox(this.box, this.hitPoint)) continue;
            const index = g.index;
            const count = index ? index.count : pos.count;
            for (let i = 0; i + 2 < count; i += 3) {
                const ia = index ? index.getX(i) : i, ib = index ? index.getX(i + 1) : i + 1, ic = index ? index.getX(i + 2) : i + 2;
                this.ta.fromBufferAttribute(pos, ia).add(n.position);
                this.tb.fromBufferAttribute(pos, ib).add(n.position);
                this.tc.fromBufferAttribute(pos, ic).add(n.position);
                if (!this.ray.intersectTriangle(this.ta, this.tb, this.tc, false, this.hitPoint)) continue;
                const d = this.hitPoint.distanceTo(origin);
                if (d < best) {
                    best = d;
                    found = carrierMachineOfNode(n.name);
                    this.bestHit.copy(this.hitPoint);
                }
            }
        }
        return found && inSight(this.bestHit) ? found : undefined;
    }
}
