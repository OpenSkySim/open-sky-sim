import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { ActorPlace, CrewGesture, SoloAct, attend, newGesture, soloGesture, speakerAt, talkGesture, yawTo } from './crewAct';
import { ARM_LIMITS, limitLimb } from './pilotJoints';
import { AIRCRAFT_CREW_POSTS, crewGesture } from './shipCrew';

const SOLO: SoloAct[] = ['work', 'console', 'eat', 'radio', 'signal', 'plot', 'watch'];
const PAIR: ActorPlace[] = [{ x: 0, z: 0, heading: 0.3 }, { x: 0.4, z: 1.4, heading: Math.PI }];
const THREE_UP: ActorPlace[] = [{ x: 0, z: 0, heading: 0.4 }, { x: 1.3, z: 0.6, heading: -1.4 }, { x: 0.1, z: 1.6, heading: 2.6 }];
const FOCUS = { x: 8, z: 3 };
const DT = 1 / 30;

/** Every act there is, as a function of time. */
const ACTS: [string, (t: number, out: CrewGesture) => CrewGesture][] = [
    ...SOLO.flatMap(a => [false, true].map(seated => [`${a}${seated ? ' seated' : ''}`, (t: number, o: CrewGesture) => soloGesture(a, 3, t, seated, o)] as [string, (t: number, o: CrewGesture) => CrewGesture])),
    ...[PAIR, THREE_UP, PAIR.map(p => ({ ...p, seated: true }))].flatMap((g, n) => g.map((_, i) =>
        [`group ${n} member ${i}`, (t: number, o: CrewGesture) => talkGesture(g, i, 7, t, o, FOCUS)] as [string, (t: number, o: CrewGesture) => CrewGesture])),
];

/** Where an arm hanging straight goes under a gesture (as poseArm blends it). */
const posed = (dir: THREE.Vector3, share: number) => new THREE.Vector3(0, -1, 0.05).normalize().lerp(dir, share).normalize();

describe('what the crew do', () => {
    it('moves without a jump, whatever they are at', () => {
        for (const [name, act] of ACTS) {
            let a = act(0, newGesture());
            for (let t = DT; t < 150; t += DT) {
                const b = act(t, newGesture());
                for (const k of ['bodyTurn', 'trunkYaw', 'trunkLean', 'headYaw', 'headPitch'] as const) {
                    assert.ok(Math.abs(b[k] - a[k]) < 0.15, `${name} at ${t.toFixed(2)}: ${k} by ${(b[k] - a[k]).toFixed(2)}`);
                }
                for (const s of [0, 1]) for (const part of ['upper', 'lower'] as const) {
                    const by = posed(a.arms[s][part], a.arms[s].share).angleTo(posed(b.arms[s][part], b.arms[s].share));
                    assert.ok(by < 0.35, `${name} at ${t.toFixed(2)}: arm ${s} ${part} by ${by.toFixed(2)}`);
                }
                a = b;
            }
        }
    });

    it('keeps heads, trunks and arms to what a body can do', () => {
        for (const [name, act] of ACTS) {
            for (let t = 0; t < 120; t += 0.1) {
                const g = act(t, newGesture());
                assert.ok(Math.abs(g.headYaw) <= 1.0 && Math.abs(g.headPitch) < 0.6 && Math.abs(g.trunkYaw) <= 0.35, name);
                g.arms.forEach((a, s) => {
                    if (a.share < 0.99) return;
                    const u = a.upper.clone(), l = a.lower.clone();
                    limitLimb(u, l, s === 0 ? 1 : -1, ARM_LIMITS);
                    assert.ok(u.angleTo(a.upper) < 0.12 && l.angleTo(a.lower) < 0.12, `${name} at ${t.toFixed(1)}: arm ${s} past its joints`);
                });
            }
        }
    });

    it('has everyone in a group get a word in, and the others look at whoever speaks', () => {
        for (const group of [PAIR, THREE_UP]) {
            const n = group.length, spoke = new Set<number>();
            for (let k = 0; k < 20; k++) {
                const speaker = speakerAt(n, 7, k);
                spoke.add(speaker);
                group.forEach((me, i) => {
                    if (i === speaker) return;
                    // Mid-turn, with nothing to point at.
                    const g = talkGesture(group, i, 7, k * 4.6 + 2, newGesture());
                    const off = yawTo(me, group[speaker].x, group[speaker].z) - (g.bodyTurn + g.trunkYaw + g.headYaw);
                    assert.ok(Math.abs(off) < 0.6, `turn ${k}: ${i} looks ${off.toFixed(2)} off ${speaker}`);
                });
            }
            assert.equal(spoke.size, n);
        }
    });

    it('turns them to someone who comes up to them, but not from right behind', () => {
        const me: ActorPlace = { x: 0, z: 0, heading: 0 };
        const looks = (x: number, z: number) => { const g = soloGesture('work', 1, 5, false, newGesture()); attend(g, me, x, z, 1); return g.bodyTurn + g.trunkYaw + g.headYaw; };
        assert.ok(looks(1.5, 1) > 0.8 && looks(-1.5, 1) < -0.8);
        assert.ok(Math.abs(looks(0.01, -1.5)) < 0.6);
    });

    it('gives everyone round the aircraft someone to talk to or something to do', () => {
        assert.ok(AIRCRAFT_CREW_POSTS.filter(p => p.group).length >= 14);
        for (const p of AIRCRAFT_CREW_POSTS) {
            assert.ok(p.group || p.solo, `${p.room} ${p.x}, ${p.z}`);
            if (p.group) assert.ok(p.group.members.includes(p) && p.group.members.length > 1);
            for (const o of p.group?.members ?? []) {
                if (o === p) continue;
                assert.ok(Math.hypot(o.x - p.x, o.z - p.z) < 3, 'within talking distance');
                assert.ok(Math.abs(yawTo(p, o.x, o.z)) < 2.2, `${p.room} ${p.x.toFixed(1)}, ${p.z.toFixed(1)}: ${yawTo(p, o.x, o.z).toFixed(2)} round to the other`);
            }
            crewGesture(p, 12, newGesture());
        }
    });
});
