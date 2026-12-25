/**
 * Crew who walk (shipCrew.ts): from their post along a way to somewhere else,
 * a while there, and back again, over and over. This moves them; what they do
 * where they stop is crewAct.ts's.
 */
import type { SoloAct } from './crewAct';

/** From the post (its own place is the first stop) by the points of `way` to `to`, and back the same way. */
export interface CrewRound {
    way: readonly (readonly [x: number, z: number])[];
    to: { x: number; z: number; heading: number; solo: SoloAct };
    /** How long at the post and at the other end (s). */
    stayS: readonly [number, number];
}

const PACE_MPS = 1.25;
const ACCEL_MPS2 = 1.8;
const TURN_RAD_S = 3.2;
/** A point on the way is passed within this of it (m): corners are rounded, not turned on. */
const PASS_M = 0.15;
const ARRIVED_M = 0.04;
/** Nobody walks up to someone in front of them nearer than this (m). */
const KEEP_OFF_M = 1.0;
/** Hands go back to work, or down from it, in this long (s). */
const SETTLE_S = 0.7;
const MAX_STEP_S = 0.05;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class CrewWalk {
    x: number;
    z: number;
    heading: number;
    speed = 0;
    /** Standing at a stop (1), or on the way (0), eased. */
    settled = 1;
    private readonly points: { x: number; z: number }[];
    /** The point made for; undefined while at a stop. */
    private next: number | undefined;
    /** The stop they are at, or came from: 0 the post, 1 the other end. */
    private stop: 0 | 1 = 0;
    private wait: number;

    /** `habit` 0..1: how far into the first stay they are found. */
    constructor(private readonly post: { x: number; z: number; heading: number }, private readonly round: CrewRound, habit: number) {
        this.x = post.x;
        this.z = post.z;
        this.heading = post.heading;
        this.points = [{ x: post.x, z: post.z }, ...round.way.map(([x, z]) => ({ x, z })), { x: round.to.x, z: round.to.z }];
        this.wait = round.stayS[0] * habit;
    }

    get walking(): boolean {
        return this.next !== undefined;
    }

    /** At the far end, or on the way back from it: the act there is the round's, not the post's. */
    get away(): boolean {
        return this.stop === 1;
    }

    /** `inWay`: the others about, whom they wait for rather than walk into. */
    update(delta: number, inWay: readonly { x: number; z: number }[] = []): void {
        const steps = Math.min(20, Math.ceil(delta / MAX_STEP_S));
        for (let i = 0; i < steps; i++) this.step(Math.min(delta / steps, MAX_STEP_S), inWay);
    }

    private step(dt: number, inWay: readonly { x: number; z: number }[]): void {
        this.settled = clamp(this.settled + (this.walking ? -dt : dt) / SETTLE_S, 0, 1);
        if (this.next === undefined) {
            this.speed = 0;
            this.turnTo(this.stop === 0 ? this.post.heading : this.round.to.heading, dt);
            this.wait -= dt;
            if (this.wait <= 0) this.next = this.stop === 0 ? 1 : this.points.length - 2;
            return;
        }
        const way = this.stop === 0 ? 1 : -1, end = this.stop === 0 ? this.points.length - 1 : 0;
        let to = this.points[this.next], dist = Math.hypot(to.x - this.x, to.z - this.z);
        if (this.next !== end && dist < PASS_M) {
            this.next += way;
            to = this.points[this.next];
            dist = Math.hypot(to.x - this.x, to.z - this.z);
        }
        if (this.next === end && dist < ARRIVED_M) {
            this.next = undefined;
            this.stop = this.stop === 0 ? 1 : 0;
            this.wait = this.round.stayS[this.stop];
            this.speed = 0;
            return;
        }
        const bearing = Math.atan2(to.x - this.x, to.z - this.z);
        this.turnTo(bearing, dt);
        const off = Math.abs(wrap(bearing - this.heading));
        // Turned round before they set off; slowing to the end.
        let target = off > 0.9 ? 0 : PACE_MPS * Math.cos(off) ** 2;
        if (this.next === end) target = Math.min(target, 0.12 + 1.6 * dist);
        if (inWay.some(o => this.ahead(o))) target = 0;
        this.speed += clamp(target - this.speed, -3 * ACCEL_MPS2 * dt, ACCEL_MPS2 * dt);
        const go = Math.min(this.speed * dt, dist);
        // To the point itself, not where the nose is: they never drift off the way.
        this.x += Math.sin(bearing) * go;
        this.z += Math.cos(bearing) * go;
    }

    private turnTo(heading: number, dt: number): void {
        const d = wrap(heading - this.heading);
        this.heading = wrap(this.heading + clamp(d, -TURN_RAD_S * dt, TURN_RAD_S * dt));
    }

    private ahead(o: { x: number; z: number }): boolean {
        const dx = o.x - this.x, dz = o.z - this.z, d = Math.hypot(dx, dz);
        return d < KEEP_OFF_M && dx * Math.sin(this.heading) + dz * Math.cos(this.heading) > 0.5 * d;
    }
}
