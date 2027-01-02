/**
 * Crew who walk (shipCrew.ts): from their post round one or more other places,
 * through the ship's rooms and up and down her ladders, a while at each, and
 * back, over and over. This moves them; what they do where they stop is
 * crewAct.ts's.
 *
 * Some go two or three together (CrewPost.party), in file, whoever stands nearest
 * the way out in front; all have their own place at each stop. The passages and ladders
 * are one person wide. So nobody meets anyone there: a party sets off for the
 * next place only once nobody else's way crosses theirs; of those who wait for
 * a passage, the longest kept waiting goes first.
 */
import type { SoloAct } from './crewAct';
import { GRADE_EASE_PER_S, floorGrade } from './pilotWalkController';
import { stairPace } from './pilotStairs';

/** Points walked through (carrier-local x, z), on whatever deck the way there has come to. */
export type CrewWay = readonly (readonly [x: number, z: number])[];

/** By the points of `way` to `to`, and `stayS` seconds there. */
export interface CrewLeg {
    way: CrewWay;
    to: { x: number; z: number; heading: number; solo: SoloAct };
    stayS: number;
}

/** From the post, after `stayS` there, by each of `legs` in turn, and by the points of `home` back to it. */
export interface CrewRound {
    stayS: number;
    legs: readonly CrewLeg[];
    home: CrewWay;
}

/** The floor at (x, z) for feet at `fromY`, carrier-local. */
export type CrewFloor = (x: number, z: number, fromY: number) => number;

interface Point { x: number; z: number }
interface Spot extends Point { y: number }
/** The floor along a leg; for each of its points, where the part up to it begins, and how far it is from there to the last point of the way (m). */
interface Track { spots: Spot[]; from: number[]; left: number[] }

const PACE_MPS = 1.25;
const ACCEL_MPS2 = 1.8;
const TURN_RAD_S = 3.2;
/** A point on the way is passed within this of it (m). */
const PASS_M = 0.15;
const ARRIVED_M = 0.04;
/** Nobody walks up to someone in front of them nearer than this (m). */
const KEEP_OFF_M = 1.0;
/** Those who follow keep this far behind whoever is in front, along the way (m), and take this much of it to slow down. */
const GAP_M = 1.05;
const GAP_EASE_M = 0.35;
/** With the next one this far behind (m), as after a ladder, one goes at this share of the pace. */
const STRAGGLING_M = 1.7;
const WAIT_FOR_SHARE = 0.55;
/** Two ways nearer than this (m), on one deck, cross; and a way this near someone standing is not free. */
const WAYS_APART_M = 1.1;
const PAST_STANDING_M = 0.65;
const SAME_DECK_M = 1.6;
/** A way is known by its floor every so far (m): less than a ladder's tread. */
const TRACK_STEP_M = 0.1;
/** Of those, every so many are compared. */
const TRACK_COMPARED = 4;
/** With someone in the way, the next look is this much later (s). */
const LOOK_AGAIN_S = 1;
/** Hands go back to work, or down from it, in this long (s). */
const SETTLE_S = 0.7;
const MAX_STEP_S = 0.05;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Whether two ways come nearer to each other than `apart` on one deck. */
function cross(a: readonly Spot[], b: readonly Spot[], apart: number): boolean {
    for (let i = 0; i < a.length; i += TRACK_COMPARED) for (let k = 0; k < b.length; k += TRACK_COMPARED) {
        const dx = a[i].x - b[k].x, dz = a[i].z - b[k].z;
        if (Math.abs(a[i].y - b[k].y) < SAME_DECK_M && dx * dx + dz * dz < apart * apart) return true;
    }
    return false;
}

/** The walks of those of `posts` who have a round (undefined for the rest), those of a party together. */
export function crewWalks<P extends { x: number; y: number; z: number; heading: number; round?: CrewRound; party?: readonly P[] }>(posts: readonly P[]): (CrewWalk | undefined)[] {
    const walks = posts.map((p, i) => p.round && new CrewWalk(p, p.round, (i * 0.37) % 1));
    posts.forEach((p, i) => {
        if (p.party?.[0] === p && walks[i]) CrewWalk.together(p.party.flatMap(m => walks[posts.indexOf(m)] ?? []));
    });
    return walks;
}

/** Where one who walks is and how they go: a CrewWalk now, or as recorded for a replay. */
export interface CrewPace {
    x: number;
    y: number;
    z: number;
    heading: number;
    speed: number;
    grade: number;
    settled: number;
    walking: boolean;
    solo?: SoloAct;
}

/** Floats per recorded CrewPace: x, y, z, heading, speed, grade, settled, walking, stop. */
export const CREW_PACE_FLOATS = 9;
const PACE_HEADING = 3;
/** From here on not blended but taken from the earlier frame. */
const PACE_STEPPED = 7;

/** Recorded paces `k` (0..1) of the way from `a` to `b`, into `out`. */
export function blendCrewPaces(a: Float32Array, b: Float32Array, k: number, out: Float32Array): void {
    for (let i = 0; i < a.length; i++) {
        const f = i % CREW_PACE_FLOATS;
        const d = f >= PACE_STEPPED ? 0 : f === PACE_HEADING ? wrap(b[i] - a[i]) : b[i] - a[i];
        out[i] = a[i] + d * k;
    }
}

export class CrewWalk implements CrewPace {
    x: number;
    y: number;
    z: number;
    heading: number;
    speed = 0;
    /** The floor's rise per metre along the heading, eased, as PilotWalkController's. */
    grade = 0;
    /** Standing at a stop (1), or on the way (0), eased. */
    settled = 1;
    /** From each stop to the next: the points walked through, the next stop's last. */
    private readonly legs: Point[][];
    /** Each stop: the post, then the others. */
    private readonly stops: { heading: number; stayS: number; solo?: SoloAct }[];
    /** The stop they are at, or have left. */
    private stop = 0;
    /** The point of the leg made for; undefined while at a stop. */
    private next: number | undefined;
    private wait: number;
    /** How long those who walk have kept this party from setting off (s). */
    private kept = 0;
    /** The floor along the leg from here, and where each point's part of it begins. */
    private track: Track | undefined;
    /** Those who go together, the one who says when first, and whom this one follows on this leg. */
    private party: readonly CrewWalk[] = [this];
    private front: CrewWalk | undefined;
    private behind: CrewWalk | undefined;

    /** `habit` 0..1: how far into the first stay they are found. */
    constructor(post: { x: number; y: number; z: number; heading: number }, round: CrewRound, habit: number) {
        this.x = post.x;
        this.y = post.y;
        this.z = post.z;
        this.heading = post.heading;
        const points = (way: CrewWay, to: Point) => [...way.map(([x, z]) => ({ x, z })), { x: to.x, z: to.z }];
        this.legs = [...round.legs.map(l => points(l.way, l.to)), points(round.home, post)];
        this.stops = [{ heading: post.heading, stayS: round.stayS }, ...round.legs.map(l => ({ heading: l.to.heading, stayS: l.stayS, solo: l.to.solo }))];
        this.wait = round.stayS * habit;
    }

    /** These go together, when the first of them has stayed long enough. */
    static together(party: readonly CrewWalk[]): void {
        for (const w of party) w.party = party;
    }

    get walking(): boolean {
        return this.next !== undefined;
    }

    /** Which stop they are at, or have left: 0 the post. */
    get at(): number {
        return this.stop;
    }

    /** What they do at that stop; undefined at the post (its own). */
    get solo(): SoloAct | undefined {
        return this.stops[this.stop].solo;
    }

    /** As they are now, into the recording's `out` at `o`. */
    capture(out: Float32Array, o: number): void {
        out.set([this.x, this.y, this.z, this.heading, this.speed, this.grade, this.settled, this.walking ? 1 : 0, this.stop], o);
    }

    /** As recorded at `from[o]`; this walk itself stays where it is. */
    recorded(from: Float32Array, o: number): CrewPace {
        return {
            x: from[o], y: from[o + 1], z: from[o + 2], heading: from[o + 3], speed: from[o + 4], grade: from[o + 5], settled: from[o + 6],
            walking: from[o + 7] !== 0, solo: this.stops[from[o + 8]]?.solo,
        };
    }

    /** `inWay`: someone on foot, whom they wait for rather than walk into; `others` who walk. */
    update(delta: number, floorAt: CrewFloor, inWay: readonly Point[] = [], others: readonly CrewWalk[] = []): void {
        const steps = Math.min(20, Math.ceil(delta / MAX_STEP_S));
        for (let i = 0; i < steps; i++) this.step(Math.min(delta / steps, MAX_STEP_S), floorAt, inWay, others);
    }

    private step(dt: number, floorAt: CrewFloor, inWay: readonly Point[], others: readonly CrewWalk[]): void {
        this.settled = clamp(this.settled + (this.walking ? -dt : dt) / SETTLE_S, 0, 1);
        if (this.next === undefined) {
            this.speed = 0;
            this.turnTo(this.stops[this.stop].heading, dt);
            this.wait -= dt;
            // Whoever follows is off as soon as the one in front is.
            if (this.left) this.next = 0;
            else if (this.party[0] === this && this.wait <= 0) this.setOff(floorAt, others);
        } else {
            this.go(dt, this.legs[this.stop], this.next, inWay);
        }
        const floor = floorAt(this.x, this.z, this.y);
        if (Math.abs(floor - this.y) < 0.6) this.y = floor;
        const grade = this.walking ? floorGrade(floorAt, this) : 0;
        this.grade += (grade - this.grade) * (1 - Math.exp(-GRADE_EASE_PER_S * dt));
    }

    private go(dt: number, leg: readonly Point[], next: number, inWay: readonly Point[]): void {
        const end = leg.length - 1;
        let to = leg[next], dist = Math.hypot(to.x - this.x, to.z - this.z);
        if (next !== end && dist < PASS_M) {
            this.next = ++next;
            to = leg[next];
            dist = Math.hypot(to.x - this.x, to.z - this.z);
        }
        if (next === end && dist < ARRIVED_M) {
            this.next = undefined;
            this.track = undefined;
            this.stop = (this.stop + 1) % this.stops.length;
            this.wait = this.stops[this.stop].stayS;
            this.speed = 0;
            return;
        }
        const bearing = Math.atan2(to.x - this.x, to.z - this.z);
        this.turnTo(bearing, dt);
        const off = Math.abs(wrap(bearing - this.heading));
        // Turned round before they set off; slower on a stair, and to the end.
        let target = off > 0.9 ? 0 : PACE_MPS * Math.cos(off) ** 2 * stairPace(this.grade);
        if (next === end) target = Math.min(target, 0.12 + 1.6 * dist);
        // In file as far as the way they share; from its last point each goes to their own place.
        if (this.front && this.front.stop === this.stop) {
            const room = this.leftOf() - this.front.leftOf() - GAP_M;
            target = Math.min(target, PACE_MPS * clamp(room / GAP_EASE_M, 0, 1));
        }
        if (this.behind?.walking && this.behind.stop === this.stop && this.behind.leftOf() - this.leftOf() > STRAGGLING_M) {
            target *= WAIT_FOR_SHARE;
        }
        if (inWay.some(o => this.ahead(o))) target = 0;
        this.speed += clamp(target - this.speed, -3 * ACCEL_MPS2 * dt, ACCEL_MPS2 * dt);
        const go = Math.min(this.speed * dt, dist);
        // To the point itself, not where the nose is: they never drift off the way.
        this.x += Math.sin(bearing) * go;
        this.z += Math.cos(bearing) * go;
    }

    /** The one in front has left the stop this one is still at. */
    private get left(): boolean {
        return !!this.front && (this.front.stop !== this.stop || this.front.walking);
    }

    /** How far it still is to the last point of the way (m); less than none once past it. */
    private leftOf(): number {
        const leg = this.legs[this.stop];
        if (this.next === undefined || !this.track) return Infinity;
        const past = this.next === leg.length - 1 && leg.length > 1, p = leg[past ? leg.length - 2 : this.next];
        const d = Math.hypot(p.x - this.x, p.z - this.z);
        return past ? -d : d + this.track.left[this.next];
    }

    /** Off to the next stop with the whole party, if everyone is here and the way there is free. */
    private setOff(floorAt: CrewFloor, others: readonly CrewWalk[]): void {
        const { party } = this;
        this.wait = LOOK_AGAIN_S;
        if (party.some(m => m.walking || m.stop !== this.stop)) return;
        for (const m of party) m.track ??= m.trackOf(m.legs[m.stop], floorAt);
        const crossed = (theirs: readonly Spot[], apart: number) => party.some(m => m.track && cross(m.track.spots, theirs, apart));
        let taken = false;
        for (const o of others) {
            if (party.includes(o)) continue;
            const theirs = o.wayLeft();
            if (theirs.length > 1) taken ||= crossed(theirs, WAYS_APART_M);
            // Someone stands there, and may be waiting for this one's way: nothing is kept free for them.
            else if (crossed(theirs, PAST_STANDING_M)) { this.kept = 0; return; }
        }
        if (taken) { this.kept += LOOK_AGAIN_S; return; }
        for (const o of others) {
            if (!party.includes(o) && o.party[0].kept > this.kept && o.track && crossed(o.track.spots, WAYS_APART_M)) return;
        }
        this.kept = 0;
        // Nearest the way out goes first: of those in a dead end, the last in.
        const out = (m: CrewWalk) => Math.hypot(m.legs[m.stop][0].x - m.x, m.legs[m.stop][0].z - m.z);
        const file = [...party].sort((a, b) => out(a) - out(b));
        file.forEach((m, i) => { m.front = file[i - 1]; m.behind = file[i + 1]; });
        file[0].next = 0;
    }

    /** Where they still go on this leg, or where they stand. */
    private wayLeft(): readonly Spot[] {
        if (!this.track || (this.next === undefined && !this.left)) return [this];
        return this.track.spots.slice(this.track.from[this.next ?? 0]);
    }

    private trackOf(leg: readonly Point[], floorAt: CrewFloor): Track {
        const spots: Spot[] = [{ x: this.x, y: this.y, z: this.z }], from: number[] = [], left = leg.map(() => 0);
        for (const p of leg) {
            const a = spots[spots.length - 1];
            from.push(spots.length - 1);
            const n = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.z - a.z) / TRACK_STEP_M));
            for (let i = 1; i <= n; i++) {
                const x = a.x + (p.x - a.x) * i / n, z = a.z + (p.z - a.z) * i / n, y = spots[spots.length - 1].y, floor = floorAt(x, z, y);
                spots.push({ x, z, y: Math.abs(floor - y) < 0.6 ? floor : y });
            }
        }
        for (let i = leg.length - 3; i >= 0; i--) left[i] = left[i + 1] + Math.hypot(leg[i + 1].x - leg[i].x, leg[i + 1].z - leg[i].z);
        return { spots, from, left };
    }

    private turnTo(heading: number, dt: number): void {
        const d = wrap(heading - this.heading);
        this.heading = wrap(this.heading + clamp(d, -TURN_RAD_S * dt, TURN_RAD_S * dt));
    }

    private ahead(o: Point): boolean {
        const dx = o.x - this.x, dz = o.z - this.z, d = Math.hypot(dx, dz);
        return d < KEEP_OFF_M && dx * Math.sin(this.heading) + dz * Math.cos(this.heading) > 0.5 * d;
    }
}
