/**
 * What the ship's company do with themselves (shipCrew.ts): those in a group
 * talk, one at a time, looking at each other, the speaker's hands going, the
 * others nodding, now and then all turning to what one of them points at;
 * those alone are at their work. All of them look up at someone who comes near.
 *
 * It is worked out afresh from the time each frame, with nothing kept: a
 * whole group shares one clock, so its members are always in step.
 */
import * as THREE from 'three';

/** What one alone does: at a bench or an engine, at a console, eating, on the radio, waving an aircraft on, writing on a pane of glass before them, or looking about. */
export type SoloAct = 'work' | 'console' | 'eat' | 'radio' | 'signal' | 'plot' | 'watch';

/** One arm as posed: the ways the upper arm and forearm point (figure's frame: +Z ahead, +X its left), and how far from the clip's pose (0..1). */
export interface ArmGesture { upper: THREE.Vector3; lower: THREE.Vector3; share: number }

/** A figure's pose over the clip's: turns to its left and nods down, positive (rad). */
export interface CrewGesture {
    /** The whole figure on its feet. */
    bodyTurn: number;
    trunkYaw: number;
    trunkLean: number;
    headYaw: number;
    headPitch: number;
    /** Left, right. */
    arms: [ArmGesture, ArmGesture];
}

const arm = (): ArmGesture => ({ upper: new THREE.Vector3(), lower: new THREE.Vector3(), share: 0 });
export function newGesture(): CrewGesture {
    return { bodyTurn: 0, trunkYaw: 0, trunkLean: 0, headYaw: 0, headPitch: 0, arms: [arm(), arm()] };
}

export interface ActorPlace { x: number; z: number; heading: number; seated?: boolean }

/** The arm's shapes: upper arm, forearm, for a left arm (a right arm's x is the other way). */
type Shape = readonly [readonly [number, number, number], readonly [number, number, number]];
const OPEN: Shape = [[0.2, -0.93, 0.25], [0.16, 0.12, 0.95]];
const RAISED: Shape = [[0.25, -0.8, 0.5], [0.05, 0.6, 0.78]];
const HIPS: Shape = [[0.52, -0.82, -0.12], [-0.62, -0.52, 0.55]];
const BENCH: Shape = [[0.1, -0.88, 0.45], [-0.22, -0.05, 0.97]];
const TABLE: Shape = [[0.14, -0.74, 0.66], [-0.3, 0.02, 0.95]];
const MOUTH: Shape = [[0.18, -0.68, 0.7], [-0.4, 0.82, 0.2]];
const EAR: Shape = [[0.74, 0.29, 0.59], [-0.86, 0.43, -0.28]];
/** A hand up on the glass, and one that holds what is to be written. */
const GLASS: Shape = [[0.42, -0.42, 0.8], [-0.1, 0.72, 0.69]];
const NOTES: Shape = [[0.12, -0.92, 0.38], [-0.45, 0.35, 0.82]];
/** On the way up and down again: round by the front, not through the shoulder. */
const BY_FRONT: Shape = [[0.35, -0.1, 0.93], [0.2, 0.2, 0.96]];
const UP_HIGH: Shape = [[0.45, 0.8, 0.4], [0.2, 0.97, 0.15]];

/** How long one speaks before the turn may pass on (s), and how long a pose takes to give way to the next. */
const TURN_S = 4.6;
const EASE_S = 1.4;
/** The neck turns this far, and the trunk helps with this share of a look. */
const HEAD_YAW_MAX = 1.0;
const TRUNK_SHARE = 0.25;
/** Standing, the feet turn with this share of a look, at most this much. */
const BODY_SHARE = 0.45;
const BODY_MAX = 0.6;
/** Feet, trunk and neck together. */
const LOOK_MAX = 1.9;

const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
/** 0..1, the same every time for the same numbers. */
function chance(a: number, b: number, c = 0): number {
    const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7 + 1.3) * 43758.5453;
    return s - Math.floor(s);
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The turn (left positive) from `from`'s heading to face a spot. */
export function yawTo(from: ActorPlace, x: number, z: number): number {
    return wrap(Math.atan2(x - from.x, z - from.z) - from.heading);
}

/** Adds poses up by weight. */
class Mix {
    yaw = 0;
    pitch = 0;
    lean = 0;
    constructor(readonly out: CrewGesture) {
        for (const a of out.arms) { a.upper.set(0, 0, 0); a.lower.set(0, 0, 0); a.share = 0; }
    }

    look(yaw: number, pitch: number, w: number): void {
        // No further than they can turn: past that a look from one side to the other is a whirl.
        this.yaw += Math.max(-LOOK_MAX, Math.min(LOOK_MAX, yaw)) * w;
        this.pitch += pitch * w;
    }

    /** `side` 0 left, 1 right; `lift` raises the forearm, `sweep` swings it outward. */
    arm(side: 0 | 1, [u, l]: Shape, w: number, lift = 0, sweep = 0): void {
        if (w <= 0) return;
        const a = this.out.arms[side], out = side === 0 ? 1 : -1;
        a.upper.x += u[0] * out * w; a.upper.y += u[1] * w; a.upper.z += u[2] * w;
        a.lower.x += (l[0] + sweep) * out * w; a.lower.y += (l[1] + lift) * w; a.lower.z += l[2] * w;
        a.share += w;
    }

    /** An arm stretched out at `yaw`, a little down or up. */
    point(yaw: number, w: number): void {
        const side = yaw >= 0 ? 0 : 1, a = Math.min(Math.abs(yaw), 1.3);
        const dir = (y: number): [number, number, number] => [Math.sin(a), y, Math.cos(a)];
        this.arm(side, [dir(-0.12), dir(0.06)], w);
    }

    /** The look shared between feet, trunk and neck. */
    done(seated: boolean): CrewGesture {
        const o = this.out;
        o.bodyTurn = seated ? 0 : Math.max(-BODY_MAX, Math.min(BODY_MAX, this.yaw * BODY_SHARE));
        const rest = this.yaw - o.bodyTurn;
        o.trunkYaw = Math.max(-0.35, Math.min(0.35, rest * TRUNK_SHARE));
        o.headYaw = Math.max(-HEAD_YAW_MAX, Math.min(HEAD_YAW_MAX, rest - o.trunkYaw));
        o.headPitch = this.pitch;
        o.trunkLean = this.lean;
        for (const a of o.arms) {
            if (a.share <= 1e-3) { a.share = 0; continue; }
            a.upper.normalize();
            a.lower.normalize();
            a.share = Math.min(1, a.share);
        }
        return o;
    }
}

/** Who has the word in turn `k` of a group of `n`. */
export function speakerAt(n: number, seed: number, k: number): number {
    // Round the group, now and then a word out of turn.
    return (((k + (chance(seed, k) < 0.25 ? 1 : 0)) % n) + n) % n;
}

/** Whether they point at the group's `focus` in turn `k`. */
function pointsAt(seed: number, k: number): boolean {
    return chance(seed, k, 5) < 0.4;
}

/** Member `i`'s part in turn `k`, `s` s into it, weighing `w`. */
function talkTurn(m: Mix, group: readonly ActorPlace[], i: number, seed: number, k: number, s: number, w: number, focus?: { x: number; z: number }): void {
    const n = group.length, me = group[i], speaker = speakerAt(n, seed, k);
    const pointing = !!focus && pointsAt(seed, k);
    const rest = (weight: number) => {
        if (me.seated) { m.arm(0, TABLE, weight); m.arm(1, TABLE, weight); }
    };
    if (i === speaker) {
        // To one of the others, then the next.
        const first = 1 + Math.floor(chance(seed, k, 2) * (n - 1));
        const at = (j: number) => { const o = group[(i + j) % n]; return yawTo(me, o.x, o.z); };
        const next = n > 2 ? 1 + (first % (n - 1)) : first;
        const over = smooth((s - TURN_S * 0.45) / 1.4);
        const nod = 0.05 * Math.sin(s * 5.2);
        // Hands up a little after the word is taken, down before it is given away.
        const hands = smooth((s - 0.3) / 0.7) * (1 - smooth((s - TURN_S + 0.4) / 0.8));
        const beat = 0.2 * Math.sin(s * 6.3 + k) * hands, sweep = 0.18 * Math.sin(s * 3.7 + 2 * k);
        const kind = chance(seed, k, 3);
        if (pointing && focus) {
            const yaw = yawTo(me, focus.x, focus.z);
            m.look(at(first) + wrap(yaw - at(first)) * hands, nod, w);
            // The feet turn with the look: the arm makes up the rest.
            m.point(yaw - Math.max(-BODY_MAX, Math.min(BODY_MAX, me.seated ? 0 : yaw * BODY_SHARE)), w * hands);
            rest(w * (1 - hands));
            return;
        }
        m.look(at(first) + wrap(at(next) - at(first)) * over, nod, w);
        rest(w * (1 - hands));
        if (kind < 0.45) {
            m.arm(0, OPEN, w * hands, beat, sweep);
            m.arm(1, OPEN, w * hands, -beat, sweep);
        } else {
            const side = kind < 0.72 ? 1 : 0;
            m.arm(side, RAISED, w * hands, beat, sweep);
            if (me.seated) m.arm(side === 0 ? 1 : 0, TABLE, w * hands);
        }
        return;
    }
    // Listening: to the speaker, or where they point; a nod or two in most turns.
    const o = group[speaker], toSpeaker = yawTo(me, o.x, o.z);
    const turn = pointing && focus ? smooth((s - 0.8) / 1.4) * (1 - smooth((s - TURN_S + 1.2) / 1.4)) : 0;
    const yaw = focus ? toSpeaker + wrap(yawTo(me, focus.x, focus.z) - toSpeaker) * turn : toSpeaker;
    const from = 1.2 + 1.6 * chance(seed, k, 10 + i);
    const nods = chance(seed, k, 20 + i) < 0.6 && s > from && s < from + 1.2 ? 0.16 * Math.sin((s - from) / 1.2 * 2 * Math.PI) ** 2 : 0;
    m.look(yaw, nods, w);
    rest(w);
    // Some stand with their hands on their hips for a while.
    if (!me.seated && chance(seed, Math.floor(k / 4), 30 + i) < 0.3) { m.arm(0, HIPS, w); m.arm(1, HIPS, w); }
}

/** Member `i` of a talking `group` at time `t` (s); `focus` is what they may point at. */
export function talkGesture(group: readonly ActorPlace[], i: number, seed: number, t: number, out: CrewGesture, focus?: { x: number; z: number }): CrewGesture {
    const m = new Mix(out), k = Math.floor(t / TURN_S), s = t - k * TURN_S;
    const now = smooth(s / EASE_S);
    talkTurn(m, group, i, seed, k, s, now, focus);
    if (now < 1) talkTurn(m, group, i, seed, k - 1, s + TURN_S, 1 - now, focus);
    return m.done(!!group[i].seated);
}

/** Up, held and down again, once in `period` s for `length` s, at `t`. */
function spell(t: number, period: number, length: number, edge = 0.8): number {
    const s = ((t % period) + period) % period;
    return smooth(s / edge) * (1 - smooth((s - length + edge) / edge));
}

/** One alone, at `act`, at time `t` (s). */
export function soloGesture(act: SoloAct, seed: number, t: number, seated: boolean, out: CrewGesture): CrewGesture {
    const m = new Mix(out), s = t + 40 * chance(seed, 1);
    // Up from it for a look round, now and then.
    const round = 13 + 5 * chance(seed, 2), pause = spell(s, round, 3.2), at = 1 - pause;
    const glance = pause * (Math.floor(s / round) % 2 ? 0.5 : -0.5);
    switch (act) {
        case 'work': {
            m.arm(0, BENCH, at, 0.1 * Math.sin(s * 2.1), 0.06 * Math.sin(s * 1.3));
            m.arm(1, BENCH, at, 0.13 * Math.sin(s * 4.4), 0.14 * Math.sin(s * 2.9));
            m.lean = 0.14 * at;
            m.look(glance + 0.12 * at * Math.sin(s * 0.7), 0.38 * at, 1);
            break;
        }
        case 'console': {
            m.arm(0, TABLE, 1, 0.05 * Math.sin(s * 5.1) * at);
            m.arm(1, TABLE, 1, 0.06 * Math.sin(s * 6.7) * at, 0.12 * Math.sin(s * 0.9));
            m.look(glance * 0.6 + 0.2 * Math.sin(s * 0.45), 0.1 + 0.22 * spell(s, 7, 3), 1);
            break;
        }
        case 'eat': {
            const bite = spell(s, 5.5, 2.4);
            m.arm(0, TABLE, 1);
            m.arm(1, TABLE, 1 - bite, 0.05 * Math.sin(s * 3) * at);
            m.arm(1, MOUTH, bite);
            m.look(glance * (1 - bite), 0.3 * at + 0.05 * bite, 1);
            break;
        }
        case 'radio': {
            if (seated) m.arm(0, TABLE, 1, 0.04 * Math.sin(s * 5));
            const ear = spell(s, 12, 7);
            m.arm(1, EAR, ear);
            if (seated) m.arm(1, TABLE, 1 - ear);
            m.look(0.25 * Math.sin(s * 0.5), 0.12 + 0.05 * Math.sin(s * 4) * ear, 1);
            break;
        }
        case 'signal': {
            // The arm up and round, waving the aircraft on; then a hand to the ear cup.
            const up = spell(s, 12, 6.4, 1.7), ear = spell(s - 7, 12, 4, 1.1);
            m.arm(1, UP_HIGH, up, 0, 0.3 * Math.sin(s * 5));
            m.arm(1, BY_FRONT, 2.5 * up * (1 - up));
            m.arm(0, EAR, ear);
            m.look(0.3 * Math.sin(s * 0.6) * (1 - up), -0.05 * up, 1);
            break;
        }
        case 'plot': {
            // A line or two along the glass, then a look at the notes in the other hand.
            const look = spell(s, 9, 3), up = 1 - look;
            m.arm(1, GLASS, up, 0.05 * Math.sin(s * 7.3) + 0.12 * Math.sin(s * 0.6), 0.04 * Math.sin(s * 9.1) + 0.22 * Math.sin(s * 0.9));
            m.arm(1, BENCH, look);
            m.arm(0, NOTES, 1);
            m.look(-0.2 * up + 0.12 * Math.sin(s * 0.9) * up + 0.25 * look, 0.42 * look - 0.08 * up, 1);
            break;
        }
        case 'watch': {
            if (chance(seed, Math.floor(s / 20)) < 0.5) {
                const w = spell(s, 20, 20);
                m.arm(0, HIPS, w);
                m.arm(1, HIPS, w);
            }
            m.look(0.7 * Math.sin(s * 0.31) * Math.sin(s * 0.13 + 1), 0.05, 1);
            break;
        }
    }
    return m.done(seated);
}

/** `g` taken back to the clip's pose, but for `share` (0..1) of it: someone who walks swings their arms. */
export function fade(g: CrewGesture, share: number): void {
    g.bodyTurn *= share;
    g.trunkYaw *= share;
    g.trunkLean *= share;
    g.headYaw *= share;
    g.headPitch *= share;
    for (const a of g.arms) a.share *= share;
}

/** `g` turned to look at someone at (x, z) by `share` (0..1): eyes and a nod for them, the hands left at what they do. */
export function attend(g: CrewGesture, me: ActorPlace, x: number, z: number, share: number): void {
    if (share <= 0) return;
    const yaw = yawTo(me, x, z);
    // Not over the shoulder: whoever comes from right behind is not noticed.
    const seen = smooth((2.5 - Math.abs(yaw)) / 0.5);
    const w = share * seen;
    const body = me.seated ? 0 : Math.max(-BODY_MAX, Math.min(BODY_MAX, yaw * BODY_SHARE));
    const trunk = Math.max(-0.35, Math.min(0.35, (yaw - body) * TRUNK_SHARE));
    const head = Math.max(-HEAD_YAW_MAX, Math.min(HEAD_YAW_MAX, yaw - body - trunk));
    g.bodyTurn += (body - g.bodyTurn) * w;
    g.trunkYaw += (trunk - g.trunkYaw) * w;
    g.headYaw += (head - g.headYaw) * w;
    // One nod as the look settles.
    g.headPitch += (0.14 * Math.sin(Math.PI * Math.min(1, w)) - g.headPitch) * w;
    g.trunkLean *= 1 - w;
}
