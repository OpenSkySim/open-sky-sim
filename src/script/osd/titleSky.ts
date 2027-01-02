/**
 * Far-off jets manoeuvring over the title scene, and the contrails they leave.
 *
 * Positions are in km before the picture's camera (titleCamera.ts): x right,
 * y up, z ahead. This flies them and gives their shapes; titleScene.ts draws them.
 */

import { TITLE_FOCAL, TITLE_HORIZON_Y, TITLE_IMAGE_H, TITLE_IMAGE_W, TITLE_SEA_Y, projectToImage } from './titleCamera';

/** The canvas size in CSS px, and the device pixels per CSS px. */
export interface TitleSkyGeometry {
    width: number;
    height: number;
    dpr: number;
}

/** Main thread to worker. */
export type TitleSkyMessage =
    | { t: 'init'; canvas: OffscreenCanvas; reduced: boolean }
    | { t: 'geom'; geom: TitleSkyGeometry };

type Vec3 = [number, number, number];

/**
 * Where the jets are sent: shares of the picture's width and height, and the
 * distance in km. Above the clouds, mostly.
 */
const AREA = { u: [0.1, 0.9], v: [0.05, 0.34], z: [13, 24] } as const;

/** km/s: about twice life, or at this distance the turns barely show. */
const SPEED = 0.6;
/** Hardest turn, rad/s, and how fast a turn builds up, 1/s. */
const TURN_RATE = 0.24;
const TURN_RESPONSE = 1.1;
/** How far behind its quarry a chasing jet aims, s. */
const CHASE_LAG_S = 1.5;
/** And how far to its side and below, km, so their trails do not fall on each other. */
const CHASE_OFFSET: Vec3 = [0.7, -0.45, 0.5];
/** A new point to fly to when this close (km), or after this long (s). */
const WAYPOINT_NEAR_KM = 2;
const WAYPOINT_MAX_S = 11;
/** Jets pull up from here and level off there (shares of the picture's height), and turn away nearer than this, km. */
const FLOOR_V = 0.36;
const CEILING_V = 0.08;
/** No jet sinks below this (share of the height), and the room a dive takes to level out, km. */
const DECK_V = 0.43;
const DIVE_OUT_KM = 2.5;
const NEAR_Z = 12;
/** How far ahead they look for either, s, and how hard they then pull, in TURN_RATE per km. */
const LOOK_AHEAD_S = 4;
const AVOID_GAIN = 1.5;

/** Wing tip to wing tip and nose to tail, km: a few times life, to be seen at all. */
const JET_LENGTH = 0.085;
const JET_SPAN = 0.06;
/** The sun is ahead, behind the jets: they show their shaded side. */
export const JET_COLOUR = '#060a14';

const STEP_S = 1 / 60;
/** A trail point every this many steps, kept this long. */
const TRAIL_EVERY = 8;
const TRAIL_LIFE_S = 26;
/** The vapour starts this far behind the nozzles, s. */
const TRAIL_GAP_S = 0.25;
/** A trail's width when new and its growth, km and km/s. */
const TRAIL_WIDTH = 0.02;
const TRAIL_SPREAD = 0.0032;
/** Flown before the first frame, so the sky opens with trails in it. */
const PREWARM_S = 20;

interface TrailPoint {
    p: Vec3;
    /** Sim time it was laid, s. */
    t: number;
}

interface Jet {
    p: Vec3;
    /** Unit vector along the flight path. */
    dir: Vec3;
    /** Turn rate the jet has built up, rad/s as a vector across the path. */
    turn: Vec3;
    /** Index of the jet it chases; it flies its own waypoints without one. */
    quarry?: number;
    waypoint: Vec3;
    waypointAge: number;
    trail: TrailPoint[];
}

function dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** a + b * s */
function addScaled(a: Vec3, b: Vec3, s: number): Vec3 {
    return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

function normalize(a: Vec3): Vec3 {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
}

/** The jets and their trails, free of any drawing. */
export class TitleSkySim {
    readonly jets: Jet[] = [];
    time = 0;
    private steps = 0;

    constructor(private readonly random: () => number = Math.random) {
        // Two dogfights of a pair each, and one on its own.
        this.addJet();
        this.addJet(0);
        this.addJet();
        this.addJet(2);
        this.addJet();
        for (let t = 0; t < PREWARM_S; t += STEP_S) {
            this.step();
        }
    }

    step(): void {
        this.time += STEP_S;
        this.steps++;
        for (const jet of this.jets) {
            this.fly(jet);
            if (this.steps % TRAIL_EVERY === 0) {
                jet.trail.push({ p: jet.p, t: this.time });
                while (this.time - jet.trail[0].t > TRAIL_LIFE_S) {
                    jet.trail.shift();
                }
            }
        }
    }

    private addJet(quarry?: number): void {
        const leader = quarry === undefined ? undefined : this.jets[quarry];
        const waypoint = this.pickWaypoint();
        const p = leader ? addScaled(leader.p, leader.dir, -1.6) : this.pickWaypoint();
        const dir = leader ? leader.dir : normalize(addScaled(waypoint, p, -1));
        this.jets.push({ p, dir, turn: [0, 0, 0], quarry, waypoint, waypointAge: 0, trail: [] });
    }

    private pickWaypoint(): Vec3 {
        const pick = (r: readonly [number, number]) => r[0] + (r[1] - r[0]) * this.random();
        const z = pick(AREA.z);
        const k = z / (TITLE_FOCAL * TITLE_IMAGE_W);
        return [
            (pick(AREA.u) - 0.5) * TITLE_IMAGE_W * k,
            (TITLE_HORIZON_Y - pick(AREA.v) * TITLE_IMAGE_H) * k,
            z,
        ];
    }

    private fly(jet: Jet): void {
        let aim: Vec3;
        if (jet.quarry !== undefined) {
            const q = this.jets[jet.quarry];
            aim = addScaled(addScaled(q.p, q.dir, -SPEED * CHASE_LAG_S), CHASE_OFFSET, 1);
        } else {
            jet.waypointAge += STEP_S;
            const to = addScaled(jet.waypoint, jet.p, -1);
            if (Math.hypot(...to) < WAYPOINT_NEAR_KM || jet.waypointAge > WAYPOINT_MAX_S) {
                jet.waypoint = this.pickWaypoint();
                jet.waypointAge = 0;
            }
            aim = jet.waypoint;
        }

        // Pull towards the aim: the part of its direction across the path.
        const to = normalize(addScaled(aim, jet.p, -1));
        const ahead = dot(to, jet.dir);
        const across = addScaled(to, jet.dir, -ahead);
        const size = Math.hypot(...across);
        // Behind the wing line it is a full pull, however small the sideways part.
        const rate = TURN_RATE * (ahead < 0 ? 1 : Math.min(1, size * 2));
        let want = size > 1e-4 ? addScaled([0, 0, 0], across, rate / size) : [0, 0, 0] as Vec3;
        // Turns lie mostly flat: a jet pointing straight down is late to pull out.
        want[1] *= 0.45;
        // Out of a dive or a climb in time, and not into the camera.
        const soon = addScaled(jet.p, jet.dir, SPEED * LOOK_AHEAD_S);
        const heightAt = (v: number) => (TITLE_HORIZON_Y - v * TITLE_IMAGE_H) / (TITLE_FOCAL * TITLE_IMAGE_W) * soon[2];
        const climb = Math.max(0, heightAt(FLOOR_V) - soon[1]) - Math.max(0, soon[1] - heightAt(CEILING_V));
        const away: Vec3 = [0, climb, Math.max(0, NEAR_Z - soon[2])];
        want = addScaled(want, addScaled(away, jet.dir, -dot(away, jet.dir)), TURN_RATE * AVOID_GAIN);
        want = addScaled([0, 0, 0], want, Math.min(1, 1.5 * TURN_RATE / (Math.hypot(...want) || 1)));
        const ease = Math.min(1, TURN_RESPONSE * STEP_S);
        jet.turn = addScaled(jet.turn, addScaled(want, jet.turn, -1), ease);
        const dir = addScaled(jet.dir, jet.turn, STEP_S);
        // Whatever the chase asks for, a dive shallows out before the horizon.
        const room = jet.p[1] - (TITLE_HORIZON_Y - DECK_V * TITLE_IMAGE_H) / (TITLE_FOCAL * TITLE_IMAGE_W) * jet.p[2];
        dir[1] = Math.max(dir[1], -Math.max(-0.3, Math.min(0.6, room / DIVE_OUT_KM)));
        jet.dir = normalize(dir);

        // A chaser closes up or hangs back a little, so the pairs stay pairs.
        const gap = jet.quarry === undefined ? 0 : Math.hypot(...addScaled(aim, jet.p, -1));
        const speed = jet.quarry === undefined ? SPEED : SPEED * (0.92 + 0.16 * Math.min(1, gap / 2));
        jet.p = addScaled(jet.p, jet.dir, speed * STEP_S);
    }
}

/** The jets as triangles (x, y, z each), `ahead` s further than the last step. */
export function jetTriangles(sim: TitleSkySim, ahead: number): number[] {
    const out: number[] = [];
    for (const jet of sim.jets) {
        const p = addScaled(jet.p, jet.dir, SPEED * ahead);
        // Lift points into the turn, and up when there is none.
        const lift: Vec3 = [jet.turn[0] * SPEED, jet.turn[1] * SPEED + 0.02, jet.turn[2] * SPEED];
        const right = normalize(cross(lift, jet.dir));
        const up = cross(jet.dir, right);
        const at = (along: number, side: number, high = 0) => addScaled(addScaled(
            addScaled(p, jet.dir, along * JET_LENGTH), right, side * JET_SPAN), up, high * JET_LENGTH);
        const fan = (...points: Vec3[]) => {
            for (let i = 2; i < points.length; i++) {
                out.push(...points[0], ...points[i - 1], ...points[i]);
            }
        };
        for (const s of [1, -1]) {
            fan(at(0.12, 0), at(-0.28, 0.5 * s), at(-0.4, 0.5 * s), at(-0.3, 0));
            fan(at(-0.34, 0), at(-0.5, 0.26 * s), at(-0.58, 0.26 * s), at(-0.5, 0));
        }
        fan(at(-0.25, 0), at(-0.46, 0, 0.17), at(-0.54, 0, 0.17), at(-0.5, 0));
        fan(at(0.5, 0), at(0.1, 0.07), at(-0.5, 0.07), at(-0.5, -0.07), at(0.1, -0.07));
        fan(at(0.5, 0), at(0.1, 0, 0.04), at(-0.5, 0, 0.03), at(-0.5, 0, -0.03), at(0.1, 0, -0.03));
    }
    return out;
}

/**
 * The trails as ribbons of triangles that face the camera. Each vertex looks
 * as: how far across the trail it is (-1 to 1), how dense the trail is there
 * (0 to 1), and how much of the sunset's gold is on it (0 to 1).
 */
export function trailStrip(sim: TitleSkySim, now: number): { positions: number[]; looks: number[] } {
    const positions: number[] = [], looks: number[] = [];
    for (const jet of sim.jets) {
        let last: { a: Vec3; b: Vec3; dense: number; warm: number } | undefined;
        for (let i = 0; i < jet.trail.length; i++) {
            const { p, t } = jet.trail[i];
            const age = now - t - TRAIL_GAP_S;
            if (age <= 0) {
                break;
            }
            const along = addScaled(jet.trail[i + 1]?.p ?? jet.p, jet.trail[i - 1]?.p ?? p, -1);
            const side = normalize(cross(along, p));
            const half = TRAIL_WIDTH + TRAIL_SPREAD * age;
            // In over the first moment, then thinning out to nothing.
            const left = Math.max(0, 1 - age / (TRAIL_LIFE_S - TRAIL_GAP_S));
            const [x, y] = projectToImage(p);
            const next = {
                a: addScaled(p, side, -half), b: addScaled(p, side, half),
                dense: Math.min(1, age / 0.4) * left * Math.sqrt(left),
                // White up high, gold towards the sunset.
                warm: Math.max(0, Math.min(1, y / TITLE_SEA_Y * 1.45 - x / TITLE_IMAGE_W * 0.6)),
            };
            if (last) {
                positions.push(...last.a, ...last.b, ...next.a, ...next.a, ...last.b, ...next.b);
                looks.push(-1, last.dense, last.warm, 1, last.dense, last.warm, -1, next.dense, next.warm,
                    -1, next.dense, next.warm, 1, last.dense, last.warm, 1, next.dense, next.warm);
            }
            last = next;
        }
    }
    return { positions, looks };
}
