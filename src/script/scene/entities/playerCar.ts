/**
 * The car the player drives (Shift+F7): W/S or ↑/↓ throttle, brake and
 * reverse, A/D or ←/→ steer, Space handbrake.
 *
 * A kinematic bicycle model, not a tyre simulation: the car goes where its
 * front wheels point, as fast as the throttle and the drag allow. It stands
 * on the drawn ground, or on a road where one is drawn under it (roads lie a
 * little above the ground they cross), tilted to the slope under its wheels.
 *
 * The model is "Low Poly Car (Pontiac Le Mans 1971)" by Calipo
 * (https://sketchfab.com/3d-models/low-poly-car-pontiac-le-mans-1971-86ec22eeceee4cd78ef10352c8d0e6d9),
 * CC BY 4.0, scaled to the real car's 5.3 m and recoloured by material name
 * for assets/pontiac_lemans.glb.
 */
import * as THREE from 'three';
import { FrameShift } from '../../terrain/geodesy';
import { Model } from '../models/models';
import { SceneLayers } from '../scene';
import { SimpleEntity } from './simpleEntity';

export const PLAYER_CAR_MODEL_URL = 'assets/pontiac_lemans.glb';

export interface DriveInput {
    /** -1 brake / reverse … 1 full throttle. */
    throttle: number;
    /** -1 full left … 1 full right. */
    steer: number;
    handbrake: boolean;
}

export interface CarState {
    x: number;
    z: number;
    /** Scene heading: 0 = +Z, as atan2(x, z). */
    heading: number;
    /** Along the heading, m/s; negative backwards. */
    speed: number;
    /** Front wheel angle now, rad (eases toward the input). */
    wheel: number;
}

const WHEELBASE_M = 2.9;
const ACCEL_MPS2 = 4.5;
const BRAKE_MPS2 = 9;
const HANDBRAKE_MPS2 = 6;
const REVERSE_MAX_MPS = 8;
/** Air and rolling drag: top speed ≈ ACCEL / DRAG (≈ 180 km/h). */
const DRAG_PER_S = 0.09;
const ROLL_DECEL_MPS2 = 0.6;
/** Full lock at a standstill; less as speed grows, so it stays drivable fast. */
const MAX_WHEEL_RAD = 0.6;
const WHEEL_RATE_PER_S = 3;
/** A road takes the car within this of its centreline (m). */
const ROAD_HALF_WIDTH_M = 5;
/** Half the car's length and width, for the tilt samples (m). */
const HALF_LENGTH_M = 1.6;
const HALF_WIDTH_M = 0.8;

/** One step of the car's motion. Pure, for the tests. */
export function stepCar(s: CarState, input: DriveInput, dt: number): void {
    const throttle = Math.max(-1, Math.min(1, input.throttle));
    // Throttle pushes, the reverse pedal brakes while rolling forward and
    // backs once stopped; the same the other way round.
    if (throttle > 0) {
        s.speed += (s.speed < 0 ? BRAKE_MPS2 : ACCEL_MPS2) * throttle * dt;
    } else if (throttle < 0) {
        s.speed += (s.speed > 0 ? BRAKE_MPS2 : ACCEL_MPS2) * throttle * dt;
        s.speed = Math.max(s.speed, -REVERSE_MAX_MPS);
    }
    const slow = (ROLL_DECEL_MPS2 + (input.handbrake ? HANDBRAKE_MPS2 : 0)) * dt;
    s.speed -= s.speed * DRAG_PER_S * dt;
    s.speed = Math.abs(s.speed) <= slow ? 0 : s.speed - Math.sign(s.speed) * slow;

    const lock = MAX_WHEEL_RAD / (1 + Math.abs(s.speed) / 12);
    const want = Math.max(-1, Math.min(1, input.steer)) * lock;
    s.wheel += (want - s.wheel) * (1 - Math.exp(-WHEEL_RATE_PER_S * dt));

    // Right is clockwise seen from above: the heading falls.
    s.heading -= s.speed / WHEELBASE_M * Math.tan(s.wheel) * dt;
    s.x += Math.sin(s.heading) * s.speed * dt;
    s.z += Math.cos(s.heading) * s.speed * dt;
}

/** The body in plan: circles along its axis, centre offsets (m) and radius (m). */
const BODY_CIRCLES_M = [-1.65, 0, 1.65];
const BODY_RADIUS_M = 1.05;
/** Speed kept, reversed, after hitting a wall head on. */
const WALL_BOUNCE = 0.15;
/** Up to this (sine of the angle into the wall) a hit glances off along the wall. */
const GLANCE_INTO = 0.7;
/** Walls whose foot is this far above the car's wheels pass over it (m). */
const WALL_CLEAR_M = 1.5;

/**
 * Keep the car's body out of `walls` (six floats each, start x y z then end
 * x y z; only the plan counts), those with their foot below `maxFootY`.
 * Pushes it out of any it has run into and takes the speed into the wall
 * away. True when it touched one. Pure, for the tests.
 */
export function collideWalls(s: CarState, walls: Float32Array, maxFootY = Infinity): boolean {
    let hit = false;
    const sh = Math.sin(s.heading), ch = Math.cos(s.heading);
    // Two passes: a corner pushed out of one wall into the next.
    for (let pass = 0; pass < 2; pass++) {
        let nx = 0, nz = 0;
        for (const along of BODY_CIRCLES_M) {
            for (let i = 0; i + 5 < walls.length; i += 6) {
                const cx = s.x + sh * along, cz = s.z + ch * along;
                const ax = walls[i], az = walls[i + 2];
                const bx = walls[i + 3], bz = walls[i + 5];
                // Cheap reject on the wall's box.
                if (cx + BODY_RADIUS_M < Math.min(ax, bx) || cx - BODY_RADIUS_M > Math.max(ax, bx)
                    || cz + BODY_RADIUS_M < Math.min(az, bz) || cz - BODY_RADIUS_M > Math.max(az, bz)
                    || walls[i + 1] > maxFootY) {
                    continue;
                }
                const ex = bx - ax, ez = bz - az;
                const k = Math.min(1, Math.max(0, ((cx - ax) * ex + (cz - az) * ez) / (ex * ex + ez * ez)));
                let dx = cx - (ax + ex * k), dz = cz - (az + ez * k);
                const d = Math.hypot(dx, dz);
                if (d >= BODY_RADIUS_M) {
                    continue;
                }
                if (d < 1e-6) {
                    // On the line itself: out the way the car came from.
                    dx = -sh * Math.sign(s.speed || 1);
                    dz = -ch * Math.sign(s.speed || 1);
                } else {
                    dx /= d;
                    dz /= d;
                }
                const push = BODY_RADIUS_M - d;
                s.x += dx * push;
                s.z += dz * push;
                nx += dx;
                nz += dz;
                hit = true;
            }
        }
        if (pass === 0 && (nx !== 0 || nz !== 0)) {
            meetSurface(s, nx, nz);
        }
    }
    return hit;
}

/**
 * The car has met a surface whose normal (nx, nz) points away from it, into
 * the free side: the speed into it goes. Head on, it stops with a little
 * bounce; a glancing blow turns it along the surface.
 */
function meetSurface(s: CarState, nx: number, nz: number): void {
    const sh = Math.sin(s.heading), ch = Math.cos(s.heading);
    const n = Math.hypot(nx, nz);
    const into = (sh * nx + ch * nz) / n * Math.sign(s.speed);
    if (into < -GLANCE_INTO) {
        s.speed = -s.speed * WALL_BOUNCE;
    } else if (into < 0) {
        const tx = -nz / n, tz = nx / n;
        const dir = Math.sign(s.speed) * (sh * tx + ch * tz) >= 0 ? 1 : -1;
        const back = s.speed < 0 ? Math.PI : 0;
        s.heading = Math.atan2(tx * dir, tz * dir) + back;
        s.speed *= Math.sqrt(1 - into * into);
        s.wheel = 0;
    }
}

export class PlayerCarEntity extends SimpleEntity {

    readonly state: CarState;
    readonly input: DriveInput = { throttle: 0, steer: 0, handbrake: false };

    private readonly fwd = new THREE.Vector3();
    private readonly side = new THREE.Vector3();
    private readonly up = new THREE.Vector3();
    private readonly basis = new THREE.Matrix4();

    constructor(
        model: Model,
        x: number, z: number, heading: number,
        /** Height of the drawn ground, undefined where none is drawn. */
        private readonly groundAt: (x: number, z: number) => number | undefined,
        /** Road pieces around (RoadStrokes.roadSegmentsNear), six floats each; scene frame. */
        private roads: Float32Array,
        /** Building walls around (BuildingMeshes.wallSegmentsNear), six floats each; scene frame. */
        private walls: Float32Array = new Float32Array(0),
    ) {
        super(model, SceneLayers.EntityFlats, SceneLayers.EntityVolumes);
        this.state = { x, z, heading, speed: 0, wheel: 0 };
        this.settle();
    }

    /** New road pieces round where the car has got to. */
    setRoads(roads: Float32Array): void {
        this.roads = roads;
    }

    /** New building walls round where the car has got to. */
    setWalls(walls: Float32Array): void {
        this.walls = walls;
    }

    /**
     * How far along the line from the car to (toX, toZ), 0..1, before the
     * first building wall on it, less `marginM`: a chase camera put there is
     * not inside a house.
     */
    clearTo(toX: number, toZ: number, marginM: number): number {
        const fx = this.state.x, fz = this.state.z;
        const dx = toX - fx, dz = toZ - fz;
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) return 1;
        let t = 1;
        const w = this.walls;
        const maxFoot = this.position.y + WALL_CLEAR_M;
        for (let i = 0; i + 5 < w.length; i += 6) {
            if (w[i + 1] > maxFoot) continue;
            const ex = w[i + 3] - w[i], ez = w[i + 5] - w[i + 2];
            const den = dx * ez - dz * ex;
            if (Math.abs(den) < 1e-9) continue;
            const qx = w[i] - fx, qz = w[i + 2] - fz;
            const u = (qx * ez - qz * ex) / den; // along the sight line
            const v = (qx * dz - qz * dx) / den; // along the wall
            if (u > 0 && u < t && v >= 0 && v <= 1) t = u;
        }
        return t >= 1 ? 1 : Math.max(0, t - marginM / len);
    }

    /** Speed in km/h, for the HUD line. */
    get kmh(): number {
        return Math.abs(this.state.speed) * 3.6;
    }

    override update(delta: number): void {
        const dt = Math.min(delta, 0.1);
        if (dt <= 0) {
            return;
        }
        stepCar(this.state, this.input, dt);
        collideWalls(this.state, this.walls, this.position.y + WALL_CLEAR_M);
        this.settle();
    }

    /** The surface under (x, z): the road where one is drawn, else the ground. */
    surfaceAt(x: number, z: number): number | undefined {
        const ground = this.groundAt(x, z);
        let road: number | undefined;
        let best = ROAD_HALF_WIDTH_M * ROAD_HALF_WIDTH_M;
        const s = this.roads;
        for (let i = 0; i + 5 < s.length; i += 6) {
            const ex = s[i + 3] - s[i], ez = s[i + 5] - s[i + 2];
            const len2 = ex * ex + ez * ez;
            const k = Math.min(1, Math.max(0, ((x - s[i]) * ex + (z - s[i + 2]) * ez) / len2));
            const d2 = (s[i] + ex * k - x) ** 2 + (s[i + 2] + ez * k - z) ** 2;
            if (d2 < best) {
                best = d2;
                road = s[i + 1] + (s[i + 4] - s[i + 1]) * k;
            }
        }
        if (road === undefined) return ground;
        return ground === undefined ? road : Math.max(road, ground);
    }

    /** Stand on the surface, tilted to it, facing the heading. */
    private settle(): void {
        const { x, z, heading } = this.state;
        const sh = Math.sin(heading), ch = Math.cos(heading);
        const at = (along: number, across: number) => {
            // Across is to the car's left (+X of the model when heading 0).
            const px = x + sh * along + ch * across;
            const pz = z + ch * along - sh * across;
            return this.surfaceAt(px, pz);
        };
        const front = at(HALF_LENGTH_M, 0);
        const back = at(-HALF_LENGTH_M, 0);
        const left = at(0, HALF_WIDTH_M);
        const right = at(0, -HALF_WIDTH_M);
        const centre = at(0, 0);
        if (centre === undefined) {
            this.position.set(x, this.position.y, z);
            return;
        }
        const pitchRise = front !== undefined && back !== undefined ? front - back : 0;
        const rollRise = left !== undefined && right !== undefined ? left - right : 0;
        // The lower of centre and the mean of the wheels' ground: never
        // sunk at the wheels on a crest, never floating in a dip.
        const wheels = [front, back, left, right].filter((v): v is number => v !== undefined);
        const mean = wheels.length > 0 ? wheels.reduce((a, b) => a + b, 0) / wheels.length : centre;
        this.position.set(x, Math.max(centre, mean), z);

        this.fwd.set(sh * 2 * HALF_LENGTH_M, pitchRise, ch * 2 * HALF_LENGTH_M).normalize();
        this.side.set(ch * 2 * HALF_WIDTH_M, rollRise, -sh * 2 * HALF_WIDTH_M).normalize();
        this.up.crossVectors(this.fwd, this.side).normalize();
        this.side.crossVectors(this.up, this.fwd).normalize();
        // Model axes: +X left, +Y up, +Z along its length.
        this.basis.makeBasis(this.side, this.up, this.fwd);
        this.quaternion.setFromRotationMatrix(this.basis);
    }

    rebase(shift: FrameShift): void {
        shift.object(this.obj);
        shift.points(this.roads, 0, this.roads.length / 3);
        shift.points(this.walls, 0, this.walls.length / 3);
        this.state.x = this.obj.position.x;
        this.state.z = this.obj.position.z;
        this.state.heading = shift.heading(this.state.heading);
    }
}
