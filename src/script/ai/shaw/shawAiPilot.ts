import * as THREE from 'three';
import { FORWARD, RIGHT, UP } from '../../utils/math';
import { Combatant } from '../../weapons/combatant';
import { AiFlightPhase, AiPilot, AiPilotOptions, AiRoute } from '../aiPilot';
import { AiPilotController } from '../aiPilotController';
import { PilotableAircraft } from '../aircraftControls';
import { WorldQuery } from '../worldQuery';
import { FighterTacticalFSM } from './fighterTacticalFsm';
import { HEAD_ON_GUN_RANGE } from '../dogfightGeometry';
import { FIGHT_CORNER_SPEED, FlightControlComputer, FlightSetpoint } from './flightControlComputer';
import { gunMissDistance, TargetAccelEstimator } from './gunSolution';
import { setFlightPathAxes } from './shawGeometry';
import { AircraftSnapshot } from './shawTypes';

const FIRE_MISS_SLACK_M = 2;

/** The tactics an {@link FsmAiPilot} flies while engaging. */
export interface TacticalFsm {
    getState(): string;
    update(self: AircraftSnapshot, target: AircraftSnapshot, delta: number): FlightSetpoint & { maneuverName: string };
}

/** What sets one FSM-driven pilot model apart from another. */
export interface FsmDoctrine {
    /** Prefix of the maneuver label while engaging. */
    label: string;
    /** Corner speed (m/s) when the options give no combat speed. */
    combatSpeed: number;
    /**
     * A trigger pull needs the round predicted to pass within the target's hit
     * radius times this, plus {@link FIRE_MISS_SLACK_M}.
     */
    fireMissMult: number;
    makeFsm(options: { bulletSpeed: number; gunRange: number; combatSpeed: number; maxSpeed: number }): TacticalFsm;
}

/**
 * A pilot model that, during ENGAGE, runs a tactical FSM → Flight Control
 * Computer pipeline; all other mission phases delegate to a classic
 * {@link AiPilot} so takeoff/RTB/nav stay shared.
 */
export class FsmAiPilot implements AiPilotController {
    private readonly classic: AiPilot;
    private readonly fsm: TacticalFsm;
    private readonly fcc: FlightControlComputer;

    private phase: AiFlightPhase = AiFlightPhase.NAVIGATE;
    private target: Combatant | undefined;
    private firing = false;
    private readonly gunRange: number;
    private lastManeuver: string;
    private readonly bulletSpeed: number;
    private readonly targetAccel = new TargetAccelEstimator();

    private readonly selfSnap: AircraftSnapshot;
    private readonly tgtSnap: AircraftSnapshot;
    private readonly _tpos = new THREE.Vector3();
    private readonly _tvel = new THREE.Vector3();
    private readonly _fwd = new THREE.Vector3();
    private readonly _right = new THREE.Vector3();
    private readonly _up = new THREE.Vector3();
    private readonly _quat = new THREE.Quaternion();

    constructor(
        private readonly aircraft: PilotableAircraft,
        world: WorldQuery,
        options: AiPilotOptions,
        private readonly doctrine: FsmDoctrine,
    ) {
        this.classic = new AiPilot(aircraft, world, options);
        this.lastManeuver = doctrine.label;
        this.bulletSpeed = options.bulletSpeed ?? 1000;
        const corner = Math.max(options.combatSpeed ?? doctrine.combatSpeed, FIGHT_CORNER_SPEED);
        this.fsm = doctrine.makeFsm({
            bulletSpeed: this.bulletSpeed,
            gunRange: (this.gunRange = options.gunRange ?? 900),
            combatSpeed: corner,
            maxSpeed: options.maxSpeed ?? 240,
        });
        this.fcc = new FlightControlComputer(aircraft, world, {
            maxSpeed: options.maxSpeed ?? 240,
            hardDeck: options.hardDeck ?? 150,
            pitchSlew: options.pitchSlew,
        });

        this.selfSnap = {
            position: new THREE.Vector3(),
            velocity: new THREE.Vector3(),
            forward: new THREE.Vector3(),
            up: new THREE.Vector3(),
            right: new THREE.Vector3(),
            altitude: 0,
            airspeed: 0,
            cornerVelocity: corner,
            maxG: 9,
        };
        this.tgtSnap = {
            position: new THREE.Vector3(),
            velocity: new THREE.Vector3(),
            forward: new THREE.Vector3(),
            up: new THREE.Vector3(0, 1, 0),
            right: new THREE.Vector3(1, 0, 0),
            altitude: 0,
            airspeed: 0,
            cornerVelocity: corner,
            maxG: 9,
            acceleration: new THREE.Vector3(),
        };
    }

    getPhase(): AiFlightPhase {
        return this.phase;
    }

    setPhase(phase: AiFlightPhase): void {
        this.phase = phase;
        this.classic.setPhase(phase);
    }

    setTarget(target: Combatant | undefined): void {
        if (target !== this.target) this.targetAccel.reset();
        this.target = target;
        this.classic.setTarget(target);
    }

    /** The waypoint editor's route, flown by the classic pilot this one hands its non-combat phases to. */
    setRoute(route: AiRoute | undefined): void {
        this.classic.setRoute(route);
    }

    setFormationLead(lead: Combatant | undefined): void {
        // Formation is a non-ENGAGE phase, flown by the delegated classic pilot.
        this.classic.setFormationLead(lead);
    }

    seedPitchStick(stick: number): void {
        this.classic.seedPitchStick(stick);
    }

    get isFiring(): boolean {
        return this.firing;
    }

    getManeuverLabel(): string {
        if (this.phase !== AiFlightPhase.ENGAGE) {
            return this.classic.getManeuverLabel();
        }
        return `${this.doctrine.label}:${this.lastManeuver}`;
    }

    /** Test hook: the tactical posture while engaging. */
    getTacticalState(): string {
        return this.fsm.getState();
    }

    update(delta: number): void {
        this.firing = false;
        if (this.aircraft.isCrashed()) {
            this.aircraft.setThrottle(0);
            this.aircraft.setWheelBrakes(true);
            return;
        }

        // Non-combat phases: classic takeoff / nav / RTB / landing.
        if (this.phase !== AiFlightPhase.ENGAGE || !this.target || !this.target.isAlive()) {
            this.classic.setPhase(this.phase);
            this.classic.setTarget(this.target);
            this.classic.update(delta);
            this.phase = this.classic.getPhase();
            this.firing = this.classic.isFiring;
            this.lastManeuver = this.classic.getManeuverLabel();
            return;
        }

        this.fillSnapshots(delta);
        const command = this.fsm.update(this.selfSnap, this.tgtSnap, delta);
        this.lastManeuver = command.maneuverName;
        const preempted = this.fcc.applyCommand(command, delta, this.tgtSnap);
        if (this.fcc.gunPass) {
            this.lastManeuver = 'GUN_PASS';
        }
        // Any shot the nose gives is taken, whatever the maneuver: a round
        // costs nothing but ammunition.
        const maxRange = this.fcc.gunPass ? HEAD_ON_GUN_RANGE : this.gunRange;
        this.firing = !preempted
            && this.selfSnap.position.distanceTo(this.tgtSnap.position) <= maxRange
            && gunMissDistance(this.selfSnap, this.tgtSnap, this.bulletSpeed)
                <= this.target.getHitRadius() * this.doctrine.fireMissMult + FIRE_MISS_SLACK_M;
    }

    private fillSnapshots(delta: number): void {
        const ac = this.aircraft;
        this.selfSnap.position.copy(ac.getPosition());
        this.selfSnap.velocity.copy(ac.getVelocity());
        this._quat.copy(ac.getQuaternion());
        this._fwd.copy(FORWARD).applyQuaternion(this._quat);
        this._right.copy(RIGHT).applyQuaternion(this._quat);
        this._up.copy(UP).applyQuaternion(this._quat);
        this.selfSnap.forward.copy(this._fwd);
        // Flight-path axes, not body axes: see setFlightPathAxes.
        setFlightPathAxes(this.selfSnap, this._right);
        this.selfSnap.altitude = ac.getAltitude();
        this.selfSnap.airspeed = ac.getAirspeed();

        this.target!.readPosition(this._tpos);
        this.target!.readVelocity(this._tvel);
        this.tgtSnap.position.copy(this._tpos);
        this.tgtSnap.velocity.copy(this._tvel);
        this.tgtSnap.altitude = this._tpos.y;
        this.tgtSnap.airspeed = this._tvel.length();
        this.targetAccel.update(this.tgtSnap.acceleration!, this._tvel, delta);
        if (this._tvel.lengthSq() > 1e-6) {
            this.tgtSnap.forward.copy(this._tvel).normalize();
        } else {
            this.tgtSnap.forward.set(0, 0, 1);
        }
        // Approximate target body axes from velocity for scissors / lead-turn / reversal.
        this.tgtSnap.up.set(0, 1, 0);
        this.tgtSnap.right.crossVectors(this.tgtSnap.up, this.tgtSnap.forward);
        if (this.tgtSnap.right.lengthSq() < 1e-6) {
            this.tgtSnap.right.set(1, 0, 0);
        } else {
            this.tgtSnap.right.normalize();
        }
        this.tgtSnap.up.crossVectors(this.tgtSnap.forward, this.tgtSnap.right).normalize();
    }
}

/**
 * Shaw Fighter Combat AI pilot model: the doctrinal {@link FighterTacticalFSM}.
 * Its trigger is tighter than the classic pilot's (x 1.35 + 3 m): every valid
 * shot is taken, whatever the tactical FSM is flying, and the miss is solved
 * exactly.
 */
export class ShawAiPilot extends FsmAiPilot {
    constructor(aircraft: PilotableAircraft, world: WorldQuery, options: AiPilotOptions = {}) {
        super(aircraft, world, options, {
            label: 'SHAW',
            combatSpeed: 200,
            fireMissMult: 0.85,
            makeFsm: o => new FighterTacticalFSM({ ...o, overshootVc: 80 }),
        });
    }
}
