import { AiPilotOptions } from '../aiPilot';
import { PilotableAircraft } from '../aircraftControls';
import { WorldQuery } from '../worldQuery';
import { FsmAiPilot } from '../shaw/shawAiPilot';
import { AggressiveTacticalFSM } from './aggressiveTacticalFsm';

/**
 * "Berserker" AI pilot model: a maximally aggressive fighter doctrine built
 * on the same FSM -> FlightCommand -> FlightControlComputer pipeline as
 * {@link ShawAiPilot} (see {@link AggressiveTacticalFSM} for the tactics —
 * it never disengages to rebuild energy and never breaks defensively off a
 * tracking threat, converting it into a scissors counter-attack instead).
 *
 * Its trigger is looser than Shaw's 0.85: snap-shooting for pressure, but no
 * longer spraying at a nose 14 deg off.
 */
export class AggressiveAiPilot extends FsmAiPilot {
    constructor(aircraft: PilotableAircraft, world: WorldQuery, options: AiPilotOptions = {}) {
        super(aircraft, world, options, {
            label: 'AGGRESSIVE',
            combatSpeed: 210,
            fireMissMult: 1.1,
            makeFsm: o => new AggressiveTacticalFSM({ ...o, overshootVc: 110 }),
        });
    }
}
