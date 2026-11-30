/**
 * Multi-body longitudinal train dynamics.
 *
 * Each vehicle is a point mass on the track spline with one degree of freedom
 * (position s along the track). Vehicles are connected by spring-damper drawgear
 * with free slack, so the classic run-out / buffering of a train is an emergent
 * property rather than an animation.
 *
 * Equation of motion per car (all SI):
 *
 *   (lambda_i * m_i) * a_i = F_tractive_i - F_brake_i - F_resist_i
 *                            - F_grade_i - F_curve_i - F_coupling_i
 *
 * lambda is the rotational inertia factor (1.08 loco, 1.04 coaches) and multiplies
 * only the inertial mass; gravitational and adhesion forces use the true mass.
 */

import { clamp } from './mathx';
import { GRAVITY_MPS2 } from './units';
import {
  adhesionLimitN,
  brakeForceFromCylinderN,
  curveResistanceN,
  davisResistanceN,
  gradeForceN,
} from './forces';
import type { Track } from './track';
import type { VehicleSpec, VehicleState } from './types';

/**
 * Drawgear constants.
 *
 * k = 2.0e7 N/m: a modern tightlock coupler plus draft gear has an effective
 * stiffness of roughly 10-30 MN/m. With 42 t coaches the resulting natural
 * frequency is ~31 rad/s, which is resolved stably at 240 Hz (omega*dt = 0.13).
 *
 * c = 6.0e5 N s/m: damping ratio ~0.27 for the first coach, so a slack run-out is
 * visible but does not ring for ever.
 *
 * slackHalf = 20 mm: couplers and draft gear allow ~25-40 mm total free movement
 * per connection on a passenger train; 40 mm total is representative and clearly
 * visible in the on-screen coupler readout.
 */
export const COUPLER_STIFFNESS_N_PER_M = 2.0e7;
export const COUPLER_DAMPING_N_S_PER_M = 6.0e5;
export const COUPLER_SLACK_HALF_M = 0.02;
export const MAX_COUPLER_FORCE_N = 1.5e6;

export function createConsist(
  loco: VehicleSpec,
  coach: VehicleSpec,
  coachCount: number,
  headPositionM: number,
): VehicleState[] {
  const cars: VehicleState[] = [];
  const specs: VehicleSpec[] = [loco];
  for (let i = 0; i < coachCount; i++) specs.push(coach);
  let front = headPositionM;
  for (const spec of specs) {
    const centre = front - spec.lengthM / 2;
    cars.push({
      spec,
      sM: centre,
      vMps: 0,
      aMps2: 0,
      brakePipePa: 500_000,
      auxReservoirPa: 500_000,
      brakeCylinderPa: 0,
      independentCylinderPa: 0,
      tractiveForceN: 0,
      brakeForceN: 0,
      dynamicBrakeForceN: 0,
      resistanceN: 0,
      gradeForceN: 0,
      curveResistanceN: 0,
      couplerFrontN: 0,
      couplerRearN: 0,
      adhesionAvailableN: 0,
      adhesionUsedN: 0,
      wheelSlip: false,
      wheelSlide: false,
      inertiaFactor: spec.rotationalInertiaFactor,
    });
    front -= spec.lengthM;
  }
  return cars;
}

export function trainHeadM(cars: VehicleState[]): number {
  const lead = cars[0];
  return lead.sM + lead.spec.lengthM / 2;
}

export function trainTailM(cars: VehicleState[]): number {
  const last = cars[cars.length - 1];
  return last.sM - last.spec.lengthM / 2;
}

export function trainLengthM(cars: VehicleState[]): number {
  return cars.reduce((sum, car) => sum + car.spec.lengthM, 0);
}

export function trainMassKg(cars: VehicleState[]): number {
  return cars.reduce((sum, car) => sum + car.spec.massKg, 0);
}

export function trainWeightN(cars: VehicleState[]): number {
  return trainMassKg(cars) * GRAVITY_MPS2;
}

/** Sum of running resistance for the whole train at a speed, N. */
export function trainResistanceN(cars: VehicleState[], speedMps: number): number {
  return cars.reduce((sum, car) => sum + davisResistanceN(car.spec, speedMps), 0);
}

/**
 * Compute the drawgear forces between adjacent vehicles.
 *
 * delta > 0 means the couplers are stretched (tension); delta < 0 means the
 * buffers are compressed. Inside +/- slackHalf there is NO force — that is the
 * free slack, and it is what makes a train "take up" when it starts.
 */
export function computeCouplerForces(cars: VehicleState[]): void {
  for (const car of cars) {
    car.couplerFrontN = 0;
    car.couplerRearN = 0;
  }
  for (let i = 0; i < cars.length - 1; i++) {
    const a = cars[i];
    const b = cars[i + 1];
    const naturalM = (a.spec.lengthM + b.spec.lengthM) / 2;
    const delta = a.sM - b.sM - naturalM;
    const relativeV = a.vMps - b.vMps;
    let tension = 0;
    let buffer = 0;
    if (delta > COUPLER_SLACK_HALF_M) {
      tension =
        COUPLER_STIFFNESS_N_PER_M * (delta - COUPLER_SLACK_HALF_M) +
        COUPLER_DAMPING_N_S_PER_M * relativeV;
      tension = clamp(tension, 0, MAX_COUPLER_FORCE_N);
    } else if (delta < -COUPLER_SLACK_HALF_M) {
      buffer =
        COUPLER_STIFFNESS_N_PER_M * (-delta - COUPLER_SLACK_HALF_M) +
        COUPLER_DAMPING_N_S_PER_M * -relativeV;
      buffer = clamp(buffer, 0, MAX_COUPLER_FORCE_N);
    }
    const netOnRearOfA = tension - buffer; // positive = pulled forward
    a.couplerRearN = -netOnRearOfA;
    b.couplerFrontN = netOnRearOfA;
  }
}

export interface IntegrateOptions {
  dtS: number;
  muWeather: number;
  muFactors: Map<number, number>;
}

/**
 * Compute resistance / grade / brake / coupler forces and integrate one step with
 * a semi-implicit scheme plus a friction clamp that lets brakes hold a train
 * stationary on a grade without jitter or creep.
 */
export function integrateConsist(
  cars: VehicleState[],
  track: Track,
  opts: IntegrateOptions,
): void {
  const dt = opts.dtS;
  computeCouplerForces(cars);

  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const sample = track.sample(car.sM);
    const mu = opts.muWeather * (opts.muFactors.get(i) ?? 1);

    const resistance = davisResistanceN(car.spec, car.vMps);
    const curve = curveResistanceN(car.spec, track.radiusAt(car.sM));
    const grade = gradeForceN(car.spec.massKg, sample.gradeSin);
    const coupling = car.couplerFrontN + car.couplerRearN;

    // Brake force from air + independent cylinder, limited by adhesion at the rail.
    const cylinder = car.brakeCylinderPa + car.independentCylinderPa;
    const demandedBrakeN = brakeForceFromCylinderN(car.spec, cylinder);
    const brakeAdhesionN = adhesionLimitN(car.spec.massKg, mu, 1.0);
    const brakeN = Math.min(demandedBrakeN, brakeAdhesionN);
    car.wheelSlide = demandedBrakeN > brakeAdhesionN * 1.001;
    car.adhesionAvailableN =
      car.spec.kind === 'locomotive'
        ? adhesionLimitN(car.spec.massKg, mu, car.spec.loco?.adhesionMassFraction ?? 1)
        : brakeAdhesionN;
    car.adhesionUsedN = Math.max(
      Math.abs(car.tractiveForceN),
      demandedBrakeN,
    );

    const inertiaMassKg = car.spec.massKg * car.spec.rotationalInertiaFactor;
    // Forces that can change the direction of motion.
    const propulsiveN = car.tractiveForceN + grade + coupling;
    const v = car.vMps;

    let vNew = v + (propulsiveN / inertiaMassKg) * dt;
    // Running + curve resistance always opposes motion (magnitude clamp at zero).
    const rollingN = resistance + curve;
    const dvRoll = (rollingN / inertiaMassKg) * dt;
    vNew = reduceTowardsZero(vNew, dvRoll);
    // Brake force opposes motion and can hold the train at rest.
    const dvBrake = brakeN / inertiaMassKg * dt;
    vNew = reduceTowardsZero(vNew, dvBrake);
    // Dynamic brake acts like the air brake but on the loco only.
    const dvDynamic = (car.dynamicBrakeForceN / inertiaMassKg) * dt;
    vNew = reduceTowardsZero(vNew, dvDynamic);

    // Numerical guard: the train is not a projectile.
    if (!Number.isFinite(vNew)) vNew = 0;
    car.aMps2 = (vNew - v) / dt;
    car.brakeForceN = brakeN;
    car.resistanceN = resistance;
    car.gradeForceN = grade;
    car.curveResistanceN = curve;
    car.sM += 0.5 * (v + vNew) * dt;
    car.vMps = vNew;
  }
}

function reduceTowardsZero(value: number, maxDelta: number): number {
  if (maxDelta <= 0) return value;
  if (Math.abs(value) <= maxDelta) return 0;
  return value - Math.sign(value) * maxDelta;
}

/**
 * Analytic equilibrium speed on level track with a fixed tractive effort curve.
 * Used by the HUD's "balance" readout and by the physics test.
 */
export function solveEquilibriumSpeedMps(
  cars: VehicleState[],
  tractiveEffortAtSpeed: (speedMps: number) => number,
  limitMps = 90,
): number {
  let lo = 0;
  let hi = limitMps;
  const netAt = (v: number) => tractiveEffortAtSpeed(v) - trainResistanceN(cars, v);
  if (netAt(0) <= 0) return 0;
  if (netAt(hi) > 0) return hi;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (netAt(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function clampSpeedToTrackLimit(speedMps: number, limitKph: number): number {
  return clamp(speedMps, -limitKph / 3.6, limitKph / 3.6);
}
