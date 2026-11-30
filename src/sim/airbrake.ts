/**
 * Automatic air brake: brake pipe, auxiliary reservoir, triple valve, brake cylinder.
 *
 * The model is a lumped isothermal air system per vehicle: pressure * volume is
 * conserved (pV = mRT with constant T), which is accurate enough over the 2-5 s
 * of a brake application and keeps the state observable and deterministic.
 *
 * Brake pipe propagation: the driver's valve changes pressure at the locomotive.
 * Each vehicle's brake pipe follows the vehicle ahead with a first-order lag whose
 * time constant is the pipe length divided by the pressure-wave speed:
 *
 *   tau_i = L_car / c + choke        (c = 180 m/s normal, 250 m/s emergency)
 *
 * An 84 t loco + 6 x 23.5 m coaches gives ~0.8 s from the leading coach to the
 * rear — measurable, and the on-screen debug table shows it per car.
 *
 * Triple valve:
 *   - apply  when (p_aux - p_pipe) > applyCrack; flow into the cylinder until
 *     p_cyl equalises to p_aux - p_pipe (this is why the brake "laps").
 *   - release when the brake pipe has been RESTORED above the auxiliary reservoir
 *     pressure (the triple valve only sees a release when the pipe pressure beats
 *     the reservoir); the cylinder then exhausts to atmosphere and the auxiliary
 *     reservoir recharges from the brake pipe. Comparing the pipe with the cylinder
 *     instead would release the brake during every normal application, because the
 *     pipe is always above the cylinder while air is flowing into it.
 *
 * Emergency: every vehicle also vents its own brake pipe locally (real emergency
 * valves do this), so the pressure wave does not have to travel the full train length.
 */

import { clamp, lagAlpha } from './mathx';
import type { BrakeEquipment } from './types';

export const BRAKE_PIPE_RELEASE_PA = 500_000;
export const BRAKE_PIPE_FULL_SERVICE_PA = 350_000;
export const MAIN_RESERVOIR_NOMINAL_PA = 800_000;
export const NORMAL_WAVE_SPEED_MPS = 180;
export const EMERGENCY_WAVE_SPEED_MPS = 250;
/** Local emergency venting per vehicle, Pa/s, once the pipe is falling fast. */
const EMERGENCY_VENT_PA_PER_S = 120_000;

export interface AirCarState {
  brakePipePa: number;
  auxReservoirPa: number;
  brakeCylinderPa: number;
}

export interface AirBrakeUpdate {
  applied: boolean;
  released: boolean;
  /** Pipe pressure change in this step, Pa (used for the air-hiss trigger). */
  pipeDeltaPa: number;
}

/**
 * Advance one vehicle's air brake by dt.
 *
 * @param upstreamPa brake pipe pressure at the vehicle ahead (the locomotive's
 *        feed pressure for the leading coach).
 */
export function stepCarAirBrake(
  spec: { brake: BrakeEquipment; lengthM: number },
  state: AirCarState,
  upstreamPa: number,
  dtS: number,
  emergency: boolean,
  holdRelease = false,
): AirBrakeUpdate {
  const brake = spec.brake;
  const waveSpeed = emergency ? EMERGENCY_WAVE_SPEED_MPS : NORMAL_WAVE_SPEED_MPS;
  const tauS = spec.lengthM / waveSpeed + 0.02;
  const startPipe = state.brakePipePa;

  // 1. Pipe propagation (exact first-order step, unconditionally stable).
  state.brakePipePa += (upstreamPa - state.brakePipePa) * lagAlpha(dtS, tauS);
  // 2. Emergency local vent at every vehicle.
  if (emergency && state.brakePipePa < 350_000) {
    state.brakePipePa = Math.max(0, state.brakePipePa - EMERGENCY_VENT_PA_PER_S * dtS);
  }
  state.brakePipePa = clamp(state.brakePipePa, 0, 550_000);

  // 3. Recharge the auxiliary reservoir whenever the pipe is above it.
  if (state.brakePipePa > state.auxReservoirPa) {
    const headPa = state.brakePipePa - state.auxReservoirPa;
    const flowPa = brake.chargeConductance * Math.sqrt(headPa) * dtS;
    state.auxReservoirPa = Math.min(state.brakePipePa, state.auxReservoirPa + flowPa);
  }

  // 4. Triple valve: apply / lap.
  let applied = false;
  const crackHeadPa = state.auxReservoirPa - state.brakePipePa;
  if (crackHeadPa > brake.applyCrackPa) {
    // Driving head across the triple valve: AR pressure pushes, pipe and cylinder oppose.
    const headPa = state.auxReservoirPa - state.brakePipePa - state.brakeCylinderPa;
    if (headPa > 0) {
      const flowPa = brake.applyConductance * Math.sqrt(headPa) * dtS;
      const delta = Math.min(flowPa, headPa);
      if (delta > 1) {
        state.brakeCylinderPa += delta;
        // Isothermal pV conservation: cylinder air comes out of the reservoir.
        state.auxReservoirPa -= delta * (brake.cylinderM3 / brake.auxReservoirM3);
        applied = true;
      }
    }
  }

  // 5. Release: only once the pipe pressure has been restored above the
  // auxiliary reservoir. holdRelease implements the post-emergency recharge
  // interlock (the brakes stay applied until the pipe and reservoirs are full).
  let released = false;
  if (!holdRelease && state.brakePipePa > state.auxReservoirPa + 500 && state.brakeCylinderPa > 0) {
    const flowPa = brake.exhaustConductance * Math.sqrt(state.brakeCylinderPa) * dtS;
    if (flowPa > 1) {
      state.brakeCylinderPa = Math.max(0, state.brakeCylinderPa - flowPa);
      released = true;
    }
  }

  state.auxReservoirPa = Math.max(0, state.auxReservoirPa);
  state.brakeCylinderPa = Math.max(0, state.brakeCylinderPa);
  return { applied, released, pipeDeltaPa: state.brakePipePa - startPipe };
}

/**
 * Locomotive brake valve + feed valve: the brake pipe at the loco follows the
 * handle set point. Application is fast (the valve exhausts the pipe directly);
 * release is limited by the feed valve's capacity, so releasing a full application
 * takes several seconds and the rear vehicles lag further behind.
 */
export function stepLocoBrakePipe(
  currentPa: number,
  targetPa: number,
  dtS: number,
): number {
  const applying = targetPa < currentPa;
  const tauS = applying ? 0.45 : 2.2;
  return currentPa + (targetPa - currentPa) * lagAlpha(dtS, tauS);
}

/** Convert a driver's automatic brake handle (0 release .. 1 full service) to pipe pressure. */
export function brakeHandleToPipePa(handle: number): number {
  return BRAKE_PIPE_RELEASE_PA - clamp(handle, 0, 1) * (BRAKE_PIPE_RELEASE_PA - BRAKE_PIPE_FULL_SERVICE_PA);
}

/** Reference full-service reduction used for documentation and tests. */
export const FULL_SERVICE_REDUCTION_PA = BRAKE_PIPE_RELEASE_PA - BRAKE_PIPE_FULL_SERVICE_PA;
