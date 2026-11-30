/**
 * Physics test suite. These run entirely headless: no WebGL, no DOM.
 *
 * Each test prints the numbers it measured so the report can quote them; none of
 * the assertions are relaxed to make a run pass.
 */

import { describe, expect, it } from 'vitest';
import { Track, makeSyntheticRoute } from '../src/sim/track';
import { SimWorld } from '../src/sim/world';
import { solveEquilibriumSpeedMps, trainResistanceN } from '../src/sim/consist';
import { forceFromCurve } from '../src/sim/forces';
import { kphToMps, mpsToKph } from '../src/sim/units';
import { COACH_SPEC, CURVES, DIFFICULTIES, LOCO_SPEC, WEATHER } from '../src/data';
import type { ScenarioDef, StationData, WeatherId } from '../src/sim/types';

const DT = 1 / 240;
const TEST_STATION: StationData = {
  id: 'test-start',
  name: 'Test Platform',
  platformStartM: 800,
  platformEndM: 1000,
  stopMarkM: 1000,
};

function syntheticWorld(opts: {
  lengthM: number;
  gradePercent?: number;
  weather?: WeatherId;
  coachCount?: number;
}): SimWorld {
  const track = new Track(
    makeSyntheticRoute({
      lengthM: opts.lengthM,
      gradePercent: opts.gradePercent,
      limitKph: 200,
      stations: [TEST_STATION],
    }),
  );
  const scenario: ScenarioDef = {
    id: 'test',
    title: 'Test run',
    subtitle: '',
    description: 'Headless test scenario',
    difficulty: 'assisted',
    weather: opts.weather ?? 'clear',
    timeOfDay: 'day',
    coachCount: opts.coachCount ?? 6,
    startStationId: TEST_STATION.id,
    stops: [],
    tsrs: [],
    lowAdhesion: [],
    heldRoutes: [],
    traffic: [],
    tutorial: [],
    maxDurationS: 1_000_000,
    referenceEnergyKWh: 100,
  };
  return new SimWorld({
    track,
    scenario,
    loco: LOCO_SPEC,
    coach: COACH_SPEC,
    curves: CURVES,
    difficulty: DIFFICULTIES.assisted,
    weather: WEATHER[opts.weather ?? 'clear'],
  });
}

/** Release the brakes and put the traction supply on, without simulating the lag. */
function prepareForMotion(world: SimWorld): void {
  world.setControls({
    pantographUp: true,
    mcbClosed: true,
    reverser: 1,
    autoBrake: 0,
    independentBrake: 0,
    master: 0,
  });
  for (const car of world.cars) {
    car.brakePipePa = 500_000;
    car.auxReservoirPa = 500_000;
    car.brakeCylinderPa = 0;
    car.independentCylinderPa = 0;
  }
}

function setTrainSpeed(world: SimWorld, speedMps: number): void {
  for (const car of world.cars) car.vMps = speedMps;
}

function run(world: SimWorld, seconds: number): void {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) world.step(DT);
}

function totalBrakeForce(world: SimWorld): number {
  return world.cars.reduce((sum, car) => sum + car.brakeForceN, 0);
}

describe('Vehicle dynamics', () => {
  it('holds a stable speed that matches the tractive-effort / resistance balance', () => {
    const world = syntheticWorld({ lengthM: 60_000 });
    prepareForMotion(world);
    world.setControl('master', 1);
    const curve = CURVES['class88-traction'];
    const equilibriumMps = solveEquilibriumSpeedMps(
      world.cars,
      (v) => forceFromCurve(curve.points, v),
      60,
    );
    // Start 28% below the balance point so the test measures convergence.
    setTrainSpeed(world, equilibriumMps * 0.72);
    let averageKph = 0;
    const avgSteps = 1200; // 5 s
    const totalSteps = Math.round(900 / DT);
    for (let i = 0; i < totalSteps; i++) {
      world.step(DT);
      if (i >= totalSteps - avgSteps) averageKph += mpsToKph(world.speedMps) / avgSteps;
    }
    const finalMps = averageKph / 3.6;
    const balanceN =
      forceFromCurve(curve.points, finalMps) - trainResistanceN(world.cars, finalMps);
    console.log(
      `[equilibrium] analytic balance ${mpsToKph(equilibriumMps).toFixed(2)} km/h, ` +
        `simulated ${averageKph.toFixed(2)} km/h, residual TE-resistance ${balanceN.toFixed(0)} N, ` +
        `notch ${world.notch}`,
    );
    expect(world.wheelSlip).toBe(false);
    expect(Math.abs(averageKph - mpsToKph(equilibriumMps))).toBeLessThan(3);
    expect(Math.abs(balanceN)).toBeLessThan(3000);
  });

  it('rolls backward on a 1% grade with the brakes released', () => {
    const world = syntheticWorld({ lengthM: 12_000, gradePercent: 1 });
    prepareForMotion(world);
    const startHeadM = world.headM;
    expect(world.speedMps).toBeCloseTo(0, 6);
    run(world, 10);
    const expectedAccel = -9.80665 * Math.sin(Math.atan(0.01));
    console.log(
      `[grade] after 10 s: v=${world.speedMps.toFixed(3)} m/s, direction=-s, ` +
        `head moved ${(world.headM - startHeadM).toFixed(2)} m, ` +
        `mean a=${(world.speedMps / 10).toFixed(4)} m/s^2 (gravity alone ${expectedAccel.toFixed(4)})`,
    );
    expect(world.speedMps).toBeLessThan(-0.5);
    expect(world.headM).toBeLessThan(startHeadM);
    // Rolling resistance reduces the magnitude but not by more than ~15%.
    expect(world.speedMps / 10).toBeGreaterThan(expectedAccel * 0.85);
    expect(world.speedMps / 10).toBeLessThan(0);
  });

  it('responds to grade in both directions when coasting', () => {
    const results: Record<string, number> = {};
    for (const [label, grade] of [
      ['uphill', 1],
      ['level', 0],
      ['downhill', -1],
    ] as const) {
      const world = syntheticWorld({ lengthM: 20_000, gradePercent: grade });
      prepareForMotion(world);
      setTrainSpeed(world, kphToMps(30));
      run(world, 20);
      results[label] = world.speedMps;
    }
    console.log(
      `[grades] coasting 20 s from 30 km/h: uphill ${mpsToKph(results.uphill).toFixed(1)}, ` +
        `level ${mpsToKph(results.level).toFixed(1)}, downhill ${mpsToKph(results.downhill).toFixed(1)} km/h`,
    );
    expect(results.uphill).toBeLessThan(results.level);
    expect(results.level).toBeLessThan(results.downhill);
    expect(results.downhill).toBeGreaterThan(kphToMps(30));
  });
});

describe('Braking', () => {
  it('stops from 110 km/h in a plausible distance and reports the deceleration', () => {
    const world = syntheticWorld({ lengthM: 60_000 });
    prepareForMotion(world);
    setTrainSpeed(world, kphToMps(110));
    const v0 = world.speedMps;
    const startHeadM = world.headM;
    world.setControl('autoBrake', 1);

    // Measure how long the brakes take to build to half of full service.
    let timeToHalf = 0;
    let maxCylinder = 0;
    let elapsed = 0;
    while (world.speedMps > 0.02 && elapsed < 180) {
      world.step(DT);
      elapsed += DT;
      maxCylinder = Math.max(maxCylinder, world.brakeSummary().maxCylinderPa);
      if (timeToHalf === 0 && maxCylinder > 55_000) timeToHalf = elapsed;
    }
    const distanceM = world.headM - startHeadM;
    const meanDecel = (v0 * v0) / (2 * Math.max(distanceM, 1));
    const brake = world.brakeSummary();
    console.log(
      `[brake] 110 km/h -> 0 in ${distanceM.toFixed(1)} m / ${elapsed.toFixed(1)} s; ` +
        `mean deceleration ${meanDecel.toFixed(3)} m/s^2 (${(meanDecel / 9.80665).toFixed(3)} g); ` +
        `brake build to 50 kPa took ${timeToHalf.toFixed(2)} s; ` +
        `full-service brake force ${brake.brakeForceN.toFixed(0)} N = ` +
        `${brake.brakeForcePercentOfTrainWeight.toFixed(1)}% of train weight`,
    );
    expect(distanceM).toBeGreaterThan(250);
    expect(distanceM).toBeLessThan(900);
    expect(elapsed).toBeGreaterThan(10);
    expect(timeToHalf).toBeGreaterThan(0.4);
    expect(world.speedMps).toBeLessThan(0.05);
  });

  it('makes an emergency application hard to recover from', () => {
    const world = syntheticWorld({ lengthM: 30_000 });
    prepareForMotion(world);
    setTrainSpeed(world, kphToMps(110));
    world.triggerEmergency();
    let t = 0;
    while (world.speedMps > 0.05 && t < 60) {
      world.step(DT);
      t += DT;
    }
    const emergencyCylinderPa = world.cars[0].brakeCylinderPa;
    const stopTime = t;
    world.setControl('autoBrake', 0);
    run(world, 10);
    const heldAt10s = world.cars[0].brakeCylinderPa;
    run(world, 60);
    const releasedAt70s = world.cars[0].brakeCylinderPa;
    console.log(
      `[emergency] stopped in ${stopTime.toFixed(1)} s with ${(emergencyCylinderPa / 1000).toFixed(0)} kPa cylinder; ` +
        `10 s after release still ${(heldAt10s / 1000).toFixed(0)} kPa (interlock), ` +
        `70 s after release ${(releasedAt70s / 1000).toFixed(0)} kPa, ` +
        `recovery active=${world.emergencyRecoveryActive}`,
    );
    expect(emergencyCylinderPa).toBeGreaterThan(300_000);
    expect(heldAt10s).toBeGreaterThan(250_000);
    expect(releasedAt70s).toBeLessThan(20_000);
    expect(world.emergencyRecoveryActive).toBe(false);
  });

  it('propagates brake pipe pressure so rear cars apply measurably later', () => {
    const world = syntheticWorld({ lengthM: 60_000 });
    prepareForMotion(world);
    setTrainSpeed(world, kphToMps(110));
    world.setControl('autoBrake', 1);

    const applyTimes: number[] = world.cars.map(() => -1);
    const dt = DT;
    let elapsed = 0;
    let snapshot = '';
    while (elapsed < 12) {
      world.step(dt);
      elapsed += dt;
      world.cars.forEach((car, i) => {
        if (applyTimes[i] < 0 && car.brakeCylinderPa > 50_000) applyTimes[i] = elapsed;
      });
      if (!snapshot && elapsed >= 1.25) {
        snapshot = world.cars
          .map(
            (c, i) =>
              `${i}:${(c.brakePipePa / 1000).toFixed(0)}/${(c.brakeCylinderPa / 1000).toFixed(0)}`,
          )
          .join('  ');
      }
    }
    const first = applyTimes[0];
    const last = applyTimes[applyTimes.length - 1];
    const lag = last - first;
    console.log(
      `[propagation] 7 cars, cylinder >50 kPa: front ${first.toFixed(3)} s, rear ${last.toFixed(3)} s, lag ${lag.toFixed(3)} s`,
    );
    console.log(
      `[propagation] car brake pipe / cylinder (kPa) at 1.25 s: ${snapshot}`,
    );
    expect(lag).toBeGreaterThan(0.2);
    expect(last).toBeGreaterThan(first);
    // Rear pipe must still be higher than the front pipe at application time.
    expect(world.cars[0].brakePipePa).toBeLessThan(world.cars[world.cars.length - 1].brakePipePa);
  });

  it('depletes the auxiliary reservoirs after repeated applications, then recharges', () => {
    const world = syntheticWorld({ lengthM: 20_000 });
    prepareForMotion(world);
    const applications: { forceN: number; maxCylinderPa: number; auxPa: number }[] = [];
    // A driver "fanning" the brakes: full application, 6 s release, repeat. This is
    // exactly the duty cycle that empties an auxiliary reservoir, because the
    // reservoir cannot recharge through the feed valve in 6 s.
    for (let cycle = 0; cycle < 10; cycle++) {
      world.setControl('autoBrake', 1);
      let peakForce = 0;
      let peakCylinder = 0;
      const steps = Math.round(20 / DT);
      for (let i = 0; i < steps; i++) {
        world.step(DT);
        peakForce = Math.max(peakForce, totalBrakeForce(world));
        peakCylinder = Math.max(peakCylinder, world.brakeSummary().maxCylinderPa);
      }
      applications.push({
        forceN: peakForce,
        maxCylinderPa: peakCylinder,
        auxPa: world.cars[1].auxReservoirPa,
      });
      world.setControl('autoBrake', 0);
      run(world, 6);
    }
    console.log(
      '[depletion] ' +
        applications
          .map(
            (a, i) =>
              `#${i + 1} ${(a.forceN / 1000).toFixed(0)} kN (${(a.maxCylinderPa / 1000).toFixed(0)} kPa, AR ${(a.auxPa / 1000).toFixed(0)} kPa)`,
          )
          .join('  '),
    );
    const first = applications[0].forceN;
    const last = applications[applications.length - 1].forceN;
    console.log(
      `[depletion] brake force fell to ${((last / first) * 100).toFixed(0)}% after 10 applications; ` +
        `AR ${(world.cars[1].auxReservoirPa / 1000).toFixed(0)} kPa; low air = ${world.brakeSummary().lowAir}`,
    );
    // A full-service application equalises the auxiliary reservoir against the
    // brake-pipe pressure, so the reservoir cannot fall below it. The honest
    // failure state is a collapse of available brake force, not an impossible zero.
    expect(applications[0].forceN).toBeGreaterThan(300_000);
    expect(last).toBeLessThan(first * 0.4);
    expect(last).toBeLessThan(first);
    expect(world.brakeSummary().lowAir).toBe(true);
    expect(world.cars[1].auxReservoirPa).toBeLessThan(420_000);

    // A long release must restore the air and the brakes.
    world.setControl('autoBrake', 0);
    run(world, 120);
    world.setControl('autoBrake', 1);
    let rechargedForce = 0;
    for (let i = 0; i < Math.round(25 / DT); i++) {
      world.step(DT);
      rechargedForce = Math.max(rechargedForce, totalBrakeForce(world));
    }
    console.log(
      `[depletion] after 120 s recharge: ${(rechargedForce / 1000).toFixed(0)} kN ` +
        `(${((rechargedForce / first) * 100).toFixed(0)}% of the first application), ` +
        `AR ${(world.cars[1].auxReservoirPa / 1000).toFixed(0)} kPa`,
    );
    expect(rechargedForce).toBeGreaterThan(first * 0.9);
    expect(world.cars[1].auxReservoirPa).toBeGreaterThan(450_000);
  });
});

describe('Adhesion', () => {
  it('slips when demanded tractive effort exceeds the leaf-fall adhesion limit', () => {
    const world = syntheticWorld({ lengthM: 20_000, weather: 'leaves' });
    prepareForMotion(world);
    world.setControl('master', 1);
    run(world, 6);
    const loco = world.loco;
    const demandN = forceFromCurve(CURVES['class88-traction'].points, loco.vMps) * 1;
    const actualN = Math.abs(loco.tractiveForceN);
    console.log(
      `[slip] mu=${world.weather.adhesionMu}, adhesion limit ${(loco.adhesionAvailableN / 1000).toFixed(1)} kN, ` +
        `demanded ${(demandN / 1000).toFixed(1)} kN, actual ${(actualN / 1000).toFixed(1)} kN, ` +
        `slip severity ${world.slipRatio.toFixed(2)}, speed ${world.speedKph.toFixed(1)} km/h`,
    );
    expect(world.wheelSlip).toBe(true);
    expect(actualN).toBeLessThan(demandN * 0.8);
    expect(actualN).toBeLessThanOrEqual(loco.adhesionAvailableN + 1);
    expect(world.slipRatio).toBeGreaterThan(0);
  });

  it('does not slip at full power on dry rail', () => {
    const world = syntheticWorld({ lengthM: 20_000, weather: 'clear' });
    prepareForMotion(world);
    world.setControl('master', 1);
    run(world, 6);
    console.log(
      `[slip] dry: adhesion limit ${(world.loco.adhesionAvailableN / 1000).toFixed(1)} kN, ` +
        `TE ${(Math.abs(world.loco.tractiveForceN) / 1000).toFixed(1)} kN, slip=${world.wheelSlip}`,
    );
    expect(world.wheelSlip).toBe(false);
  });
});

describe('Save / resume', () => {
  it('round-trips a running simulation exactly', () => {
    const world = syntheticWorld({ lengthM: 30_000 });
    prepareForMotion(world);
    world.setControl('master', 0.6);
    run(world, 30);
    const save = world.exportSave();
    const json = JSON.stringify(save);
    const restored = syntheticWorld({ lengthM: 30_000 });
    restored.importSave(JSON.parse(json) as ReturnType<SimWorld['exportSave']>);
    console.log(
      `[save] t=${world.timeS.toFixed(2)} s v=${world.speedKph.toFixed(2)} km/h head=${world.headM.toFixed(2)} m -> ` +
        `restored t=${restored.timeS.toFixed(2)} v=${restored.speedKph.toFixed(2)} head=${restored.headM.toFixed(2)} m`,
    );
    expect(restored.timeS).toBeCloseTo(world.timeS, 9);
    expect(restored.speedMps).toBeCloseTo(world.speedMps, 9);
    expect(restored.headM).toBeCloseTo(world.headM, 9);
    expect(restored.cars[6].brakeCylinderPa).toBeCloseTo(world.cars[6].brakeCylinderPa, 6);
    run(restored, 10);
    run(world, 10);
    expect(restored.speedMps).toBeCloseTo(world.speedMps, 6);
  });
});
