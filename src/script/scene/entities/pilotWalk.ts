/**
 * The standing, walking pilot and its gait. The figure is the seated pilot's
 * own mesh (assets/pilot.glb) with new arms, stood up in Blender: rigid head,
 * gloves and boots, and the suit as one mesh skinned to them (pilotBody.ts)
 * (blender/pilot/build_walker.py -> pilot_walk.blend, exported to
 * assets/pilot_walk.glb by export_pilot_walk.py).
 *
 * The model's origin is on the ground between the feet, +Z forward, +Y up.
 * Its clips (Idle, Walk, Run) loop and are posed, not played: PilotGait turns
 * the figure's ground speed into clip times and weights for
 * LODHelper.poseClips, so the feet keep pace with the ground at any speed.
 */
import { ClipPose } from '../../render/helpers';

export const PILOT_WALK_MODEL_URL = 'assets/pilot_walk.glb';
/**
 * The same figure without helmet or mask, a bare head of its own
 * (build_walker.py -- bare, blender/pilot/walker_head.py): the same parts and clips.
 */
export const PILOT_WALK_BARE_MODEL_URL = 'assets/pilot_walk_bare.glb';

export const PILOT_CLIP_IDLE = 'Idle';
export const PILOT_CLIP_WALK = 'Walk';
export const PILOT_CLIP_RUN = 'Run';
/**
 * Sitting back in a chair (seat 0.52 m up), at ease: the figure's origin on
 * the floor under its hips, the boots on the floor ahead of it. It changes
 * how it sits every PILOT_CHAIR_POSE_S (hands on the thighs, arms on the
 * armrests, the legs out or drawn in, hands in the lap: build_walker.py
 * CHAIR_POSES), breathing, a look round now and then. Loops.
 */
export const PILOT_CLIP_CHAIR = 'Chair';
/** The Chair clip: each of its poses held and moved on from in this long (s), and all of them. */
export const PILOT_CHAIR_POSE_S = 12;
export const PILOT_CHAIR_CYCLE_S = 60;
/**
 * A still pose: the figure as the seated pilot, in assets/pilot.glb's frame
 * (origin at the eye point), so drawn where that model is drawn its head and
 * boots are where that model has them.
 */
export const PILOT_CLIP_SIT = 'Sit';
/**
 * A still pose: standing, legs straight, arms hanging a little out from the
 * sides, every part unrotated. The suit (pilotBody.ts) is stored in it.
 */
export const PILOT_CLIP_REST = 'Rest';

/**
 * Ground covered by one cycle (two steps) of each clip (m): twice the foot's
 * sweep, 2 x leg length (0.97 m) x sin(hip swing), with the swings in
 * build_walker.py (24° walking, 38° running).
 */
export const PILOT_WALK_STRIDE_M = 1.57;
export const PILOT_RUN_STRIDE_M = 2.38;
/** Speeds the clips were made for (m/s): pure Walk at the first, pure Run from the second. */
export const PILOT_WALK_SPEED_MPS = 1.4;
export const PILOT_RUN_SPEED_MPS = 3.5;
/** Below this (m/s) the figure stands. */
const STAND_SPEED_MPS = 0.05;
/**
 * Turning on the spot steps the feet round: at this turn rate (rad/s) and
 * faster, the Walk clip is blended in by TURN_STEP_WEIGHT (small steps, the
 * feet lifted a little) at TURN_STEP_CYCLES_PER_S (two steps a cycle).
 */
const TURN_STEP_FULL_RAD_S = 1.5;
export const TURN_STEP_WEIGHT = 0.4;
const TURN_STEP_CYCLES_PER_S = 0.9;

export interface PilotClipDurations {
    idle: number;
    walk: number;
    run: number;
}

/**
 * Phase-locked blend of the three clips. Walk and Run start on the same foot
 * at the same phase, so one gait phase drives both and they blend without the
 * legs scissoring; Idle runs on its own clock and fades in as the figure stops.
 */
export class PilotGait {
    /** Gait cycle phase [0, 1), advanced by distance. */
    private phase = 0;
    /** Ground covered by one cycle at the last update (m). */
    private strideM = PILOT_WALK_STRIDE_M;
    private idleTime = 0;
    private readonly poses: ClipPose[] = [
        { clip: PILOT_CLIP_IDLE, time: 0, weight: 1 },
        { clip: PILOT_CLIP_WALK, time: 0, weight: 0 },
        { clip: PILOT_CLIP_RUN, time: 0, weight: 0 },
    ];

    constructor(private readonly durations: PilotClipDurations) { }

    /**
     * Advance by `delta` (s) at ground speed `speedMps`; returns the clip
     * poses (reused array). On a stair the pace is slower (`speedScale` of
     * the flat floor's, so the gait is as it would be at speedMps /
     * speedScale) and the stride `strideScale` of its usual length.
     * Turning at `turnRadPerS` slower than a walk steps the feet round.
     */
    update(delta: number, speedMps: number, strideScale = 1, speedScale = 1, turnRadPerS = 0): readonly ClipPose[] {
        const ground = Math.max(0, speedMps);
        const speed = ground / Math.max(speedScale, 1e-3);
        let { idle, walk } = pilotGaitWeights(speed);
        const { run } = pilotGaitWeights(speed);
        // Turning on the spot (or near it): small steps round, as much as the turn is fast.
        const turning = Math.min(1, Math.abs(turnRadPerS) / TURN_STEP_FULL_RAD_S);
        const stepping = turning * TURN_STEP_WEIGHT;
        if (run === 0 && walk < stepping) {
            idle = Math.max(0, idle - (stepping - walk));
            walk = stepping;
        }
        const stride = PILOT_WALK_STRIDE_M + (PILOT_RUN_STRIDE_M - PILOT_WALK_STRIDE_M) * run / Math.max(walk + run, 1e-9);
        // Walking slower than the walk clip shortens the step, not just the pace.
        const pace = speed / PILOT_WALK_SPEED_MPS;
        const strideNow = (speed < PILOT_WALK_SPEED_MPS ? stride * (0.5 + 0.5 * pace) : stride) * strideScale;
        this.strideM = strideNow;
        const walkRate = speed >= STAND_SPEED_MPS ? ground / strideNow : 0;
        const rate = Math.max(walkRate, turning * TURN_STEP_CYCLES_PER_S);
        if (rate > 0) this.phase = (this.phase + delta * rate) % 1;
        this.idleTime = (this.idleTime + delta) % Math.max(this.durations.idle, 1e-9);
        this.poses[0].time = this.idleTime;
        this.poses[0].weight = idle;
        this.poses[1].time = this.phase * this.durations.walk;
        this.poses[1].weight = walk;
        this.poses[2].time = this.phase * this.durations.run;
        this.poses[2].weight = run;
        return this.poses;
    }

    get gaitPhase(): number {
        return this.phase;
    }

    /** Ground covered by one cycle, two steps, at the last update (m). */
    get stride(): number {
        return this.strideM;
    }
}

/** Clip weights at ground speed `speedMps` (sum 1): Idle to Walk by the walk speed, Walk to Run by the run speed. */
export function pilotGaitWeights(speedMps: number): { idle: number; walk: number; run: number } {
    if (speedMps < STAND_SPEED_MPS) return { idle: 1, walk: 0, run: 0 };
    // Idle fades out over the first half of the walk speed.
    const moving = Math.min(1, speedMps / (0.5 * PILOT_WALK_SPEED_MPS));
    const toRun = Math.min(1, Math.max(0,
        (speedMps - PILOT_WALK_SPEED_MPS) / (PILOT_RUN_SPEED_MPS - PILOT_WALK_SPEED_MPS)));
    return { idle: 1 - moving, walk: moving * (1 - toRun), run: moving * toRun };
}
