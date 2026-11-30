/**
 * Route, signalling, safety and scoring tests.
 */

import { describe, expect, it } from 'vitest';
import { createWorld, getTrack, routeStats, validateData } from '../src/data';
import type { SimEvent } from '../src/sim/types';
import { Signalling } from '../src/sim/signalling';
import { SafetySystem } from '../src/sim/safety';
import { Scorer } from '../src/sim/scoring';
import { kphToMps } from '../src/sim/units';

describe('Route data', () => {
  const track = getTrack();

  it('is a valid 20-40 km route with the required features', () => {
    const errors = validateData();
    const stats = routeStats(track);
    console.log(
      `[route] ${stats.lengthKm.toFixed(2)} km, ${stats.stationCount} stations, ` +
        `${stats.signalCount} signals, ${stats.tunnelKm.toFixed(2)} km tunnel, ` +
        `${stats.crossingCount} level crossing(s), min radius ${stats.minRadiusM.toFixed(0)} m, ` +
        `grade up ${stats.maxGradePercent.up.toFixed(2)}% / down ${stats.maxGradePercent.down.toFixed(2)}%`,
    );
    expect(errors).toEqual([]);
    expect(track.lengthM).toBeGreaterThan(20_000);
    expect(track.lengthM).toBeLessThan(40_000);
    expect(track.stations.length).toBeGreaterThanOrEqual(4);
    expect(track.tunnels.length).toBeGreaterThanOrEqual(1);
    expect(track.crossings.length).toBeGreaterThanOrEqual(1);
    expect(track.signals.length).toBeGreaterThan(20);
  });

  it('has a significant smoothed gradient through the tunnel section', () => {
    const atClimb = track.sample(15_000);
    const atSummit = track.sample(16_450);
    const gradePercent = atClimb.gradeSin * 100;
    console.log(
      `[route] grade at 15.0 km = ${gradePercent.toFixed(2)}% (1 in ${(100 / gradePercent).toFixed(0)}), ` +
        `elevation ${track.sample(12_590).yM.toFixed(1)} m at Deanmoor -> ` +
        `${atSummit.yM.toFixed(1)} m at the summit`,
    );
    expect(gradePercent).toBeGreaterThan(1.2);
    expect(gradePercent).toBeLessThan(1.7);
  });

  it('smooths gradient and curvature so there are no per-metre spikes', () => {
    let maxGradeJump = 0;
    let maxCurvatureJump = 0;
    for (let s = 100; s < track.lengthM - 100; s += 1) {
      const a = track.sample(s);
      const b = track.sample(s + 1);
      maxGradeJump = Math.max(maxGradeJump, Math.abs(b.gradeSin - a.gradeSin));
      maxCurvatureJump = Math.max(maxCurvatureJump, Math.abs(b.curvatureInvM - a.curvatureInvM));
    }
    console.log(
      `[route] max per-metre change: grade ${(maxGradeJump * 100).toExponential(2)} percentage points, ` +
        `curvature ${maxCurvatureJump.toExponential(2)} 1/m`,
    );
    // The tightest designed clothoid is R=350 m over a 40 m transition, i.e.
    // 1/(350*40) = 7.14e-5 per metre. That is the civil engineer's intended rate,
    // not a spike: the assertion bounds the smoothed curvature to that design rate
    // (with 40% margin for the box filter), rather than a blanket constant.
    expect(maxGradeJump).toBeLessThan(5e-4);
    expect(maxCurvatureJump).toBeLessThan(1.0e-4);
  });

  it('has at least one 350 m curve to exercise curve resistance', () => {
    const radius = track.minRadiusM();
    expect(radius).toBeGreaterThan(330);
    expect(radius).toBeLessThan(380);
    const curveResistanceAt350M = 6.3 / (350 - 55);
    console.log(
      `[route] tightest curve ${radius.toFixed(0)} m; Röckl specific resistance ` +
        `${curveResistanceAt350M.toFixed(4)} N/kN = ${(curveResistanceAt350M * 336 * 9.80665 / 1000 * 1000).toFixed(0)} N for the 336 t train`,
    );
  });
});

describe('Signalling', () => {
  const track = getTrack();

  it('propagates danger backwards as caution then clear', () => {
    const signalling = new Signalling(track);
    const trainHead = 19_000;
    const trainTail = trainHead - 160;
    const traffic = [{ startM: 21_200, endM: 22_500 }];
    signalling.update(trainHead, trainTail, traffic, new Set());
    const h3 = signalling.signalById('H3');
    const h2 = signalling.signalById('H2');
    const h1 = signalling.signalById('H1');
    console.log(
      `[signals] traffic in H3 block -> H1 ${h1?.aspect}, H2 ${h2?.aspect}, H3 ${h3?.aspect}`,
    );
    expect(h3?.aspect).toBe('danger');
    expect(h2?.aspect).toBe('caution');
    expect(h1?.aspect).toBe('clear');

    signalling.update(trainHead, trainTail, [], new Set());
    expect(h3?.aspect).toBe('clear');
    expect(h2?.aspect).toBe('clear');
    expect(h1?.aspect).toBe('clear');
  });

  it('holds a route at danger and keeps permanent signals red', () => {
    const signalling = new Signalling(track);
    signalling.update(19_000, 18_840, [], new Set(['H2']));
    expect(signalling.signalById('H2')?.aspect).toBe('danger');
    expect(signalling.signalById('H1')?.aspect).toBe('caution');
    expect(signalling.signalById('C4')?.aspect).toBe('danger');
    console.log(
      `[signals] held H2 -> H1 ${signalling.signalById('H1')?.aspect}, H2 ${signalling.signalById('H2')?.aspect}, C4 permanent ${signalling.signalById('C4')?.aspect}`,
    );
  });

  it('protects a block occupied by the train itself', () => {
    const signalling = new Signalling(track);
    // Train spans the M2 block; M2 protects [6160, 7350) which the train is inside.
    signalling.update(6_600, 6_450, [], new Set());
    expect(signalling.signalById('M2')?.aspect).toBe('danger');
    expect(signalling.signalById('M1')?.aspect).toBe('caution');
    console.log(
      `[signals] train in M2 block -> M1 ${signalling.signalById('M1')?.aspect}, M2 ${signalling.signalById('M2')?.aspect}`,
    );
  });
});

describe('Movement authority', () => {
  it('enforces a red signal with a penalty brake and records a SPAD', () => {
    const world = createWorld('adverse', { difficulty: 'standard' });
    world.timeS = 1100; // the failed unit is holding H3's block from 1060 to 1190 s
    world.placeTrainAt(20_950, 20);
    world.setControls({
      pantographUp: true,
      mcbClosed: true,
      reverser: 1,
      autoBrake: 0,
      independentBrake: 0,
      master: 0.8,
    });
    for (const car of world.cars) {
      car.brakePipePa = 500_000;
      car.auxReservoirPa = 500_000;
      car.brakeCylinderPa = 0;
    }
    console.log(
      `[authority] approaching H3 at danger? H2=${world.signalling.signalById('H2')?.aspect}, H3=${world.signalling.signalById('H3')?.aspect}`,
    );
    // H3 is red because of the failed unit; H2 is red because our own train is
    // standing inside H2's block. The caution aspect was tested separately with
    // the train still behind H1.
    expect(world.signalling.signalById('H3')?.aspect).toBe('danger');
    expect(world.signalling.signalById('H2')?.aspect).toBe('danger');

    const events: SimEvent[] = [];
    let elapsed = 0;
    while (elapsed < 40 && !events.some((e) => e.type === 'spad')) {
      world.step(1 / 240);
      elapsed += 1 / 240;
      for (const event of world.drainEvents()) {
        events.push(event);
        if (event.type === 'aws') world.acknowledgeAws();
      }
    }
    const spad = events.find((e) => e.type === 'spad');
    console.log(
      `[authority] events: ${events.map((e) => e.type).join(', ')}; penalty=${world.penaltyActive} (${world.safety.penaltyReason})`,
    );
    expect(spad).toBeDefined();
    expect(world.penaltyActive).toBe(true);
    expect(world.scorer.spads).toBe(1);
  });
});

describe('Safety systems', () => {
  it('applies a penalty brake for sustained overspeed', () => {
    const safety = new SafetySystem({
      enabled: true,
      vigilanceIntervalS: 60,
      awsPenaltyDelayS: 3,
      overspeedEnforced: true,
    });
    let t = 0;
    const signature = 'static';
    while (t < 3) {
      safety.update({
        speedMps: kphToMps(120),
        limitMps: kphToMps(100),
        controlSignature: signature,
        dtS: 1 / 60,
      });
      t += 1 / 60;
    }
    console.log(`[safety] overspeed penalty=${safety.penaltyActive} reason="${safety.penaltyReason}" after ${t.toFixed(1)} s`);
    expect(safety.penaltyActive).toBe(true);
    expect(safety.penaltyReason).toContain('Overspeed');
  });

  it('applies a penalty when AWS is not acknowledged in time', () => {
    const safety = new SafetySystem({
      enabled: true,
      vigilanceIntervalS: 60,
      awsPenaltyDelayS: 3,
      overspeedEnforced: true,
    });
    safety.triggerAws('H2', 'caution');
    let t = 0;
    while (t < 3.5) {
      safety.update({
        speedMps: kphToMps(80),
        limitMps: kphToMps(100),
        controlSignature: 'static',
        dtS: 1 / 60,
      });
      t += 1 / 60;
    }
    console.log(`[safety] AWS penalty=${safety.penaltyActive} reason="${safety.penaltyReason}"`);
    expect(safety.penaltyActive).toBe(true);
    expect(safety.penaltyReason).toContain('AWS');
  });

  it('applies a penalty when the vigilance timer expires, and reset needs a standstill', () => {
    const safety = new SafetySystem({
      enabled: true,
      vigilanceIntervalS: 2,
      awsPenaltyDelayS: 3,
      overspeedEnforced: true,
    });
    for (let t = 0; t < 2.5; t += 1 / 60) {
      safety.update({
        speedMps: kphToMps(50),
        limitMps: kphToMps(100),
        controlSignature: 'static',
        dtS: 1 / 60,
      });
    }
    console.log(`[safety] vigilance penalty=${safety.penaltyActive} reason="${safety.penaltyReason}"`);
    expect(safety.penaltyActive).toBe(true);
    expect(safety.tryResetPenalty(kphToMps(10))).toBe(false);
    expect(safety.tryResetPenalty(0)).toBe(true);
    expect(safety.penaltyActive).toBe(false);
  });

  it('is inert when disabled, so beginners are not punished', () => {
    const safety = new SafetySystem({
      enabled: false,
      vigilanceIntervalS: 1,
      awsPenaltyDelayS: 1,
      overspeedEnforced: true,
    });
    safety.triggerAws('A1', 'danger');
    for (let t = 0; t < 5; t += 1 / 60) {
      safety.update({
        speedMps: kphToMps(160),
        limitMps: kphToMps(50),
        controlSignature: 'static',
        dtS: 1 / 60,
      });
    }
    expect(safety.penaltyActive).toBe(false);
  });

  it('releases a latched penalty when safety is switched off', () => {
    const safety = new SafetySystem({
      enabled: true,
      vigilanceIntervalS: 60,
      awsPenaltyDelayS: 3,
      overspeedEnforced: true,
    });
    safety.applyPenalty('Latched test penalty');
    expect(safety.penaltyActive).toBe(true);
    safety.setEnabled(false);
    expect(safety.penaltyActive).toBe(false);
    expect(safety.penaltyReason).toBe('');
    expect(safety.warningText()).toBeNull();
  });

  it('releases the emergency hold and lets the brakes come off when safety is disabled', () => {
    const world = createWorld('tutorial', { difficulty: 'standard' });
    world.applyParkingBrake();
    for (let i = 0; i < 240 * 5; i++) world.step(1 / 240);
    world.safety.applyPenalty('Test penalty');
    for (let i = 0; i < 240 * 5; i++) world.step(1 / 240);
    expect(world.emergencyRecoveryActive).toBe(true);
    world.safety.setEnabled(false);
    world.releaseSafetyHold();
    world.setControls({ autoBrake: 0, independentBrake: 0 });
    expect(world.emergencyRecoveryActive).toBe(false);
    for (let i = 0; i < 240 * 35; i++) world.step(1 / 240);
    console.log(
      `[safety-off] hold=${world.emergencyRecoveryActive}, ` +
        `BC ${(world.brakeSummary().maxCylinderPa / 1000).toFixed(0)} kPa, ` +
        `BP ${(world.brakeSummary().brakePipePa / 1000).toFixed(0)} kPa`,
    );
    expect(world.brakeSummary().maxCylinderPa).toBeLessThan(20_000);
    expect(world.brakeSummary().brakePipePa).toBeGreaterThan(480_000);
  });

  it('includes the independent locomotive brake in the brake summary', () => {
    const world = createWorld('tutorial', { difficulty: 'assisted' });
    world.setControls({ autoBrake: 0, independentBrake: 0 });
    for (let i = 0; i < 240 * 6; i++) world.step(1 / 240);
    world.setControls({ independentBrake: 1 });
    for (let i = 0; i < 240 * 3; i++) world.step(1 / 240);
    const summary = world.brakeSummary();
    console.log(
      `[independent] loco cylinder ${(summary.locoIndependentPa / 1000).toFixed(0)} kPa, ` +
        `combined max ${(summary.maxCylinderPa / 1000).toFixed(0)} kPa, force ${(summary.brakeForceN / 1000).toFixed(0)} kN`,
    );
    expect(summary.locoIndependentPa).toBeGreaterThan(100_000);
    expect(summary.maxCylinderPa).toBeGreaterThan(100_000);
    expect(summary.brakeForceN).toBeGreaterThan(50_000);
  });
});

describe('Scoring', () => {
  it('scores punctuality, stopping accuracy, discipline and energy transparently', () => {
    const scorer = new Scorer(
      [
        { stationId: 'a', arriveS: 100, departS: 140 },
        { stationId: 'b', arriveS: 300, departS: 340 },
      ],
      new Map([
        ['a', 'Alpha'],
        ['b', 'Beta'],
      ]),
    );
    scorer.recordStop('a', 100, 130, 0.2);
    scorer.recordStop('b', 300, 480, 3.4);
    scorer.recordOverspeed();
    scorer.recordPenalty('Overspeed', true);
    scorer.setEnergy(350, 20);
    const score = scorer.finalise(340);
    console.log(
      `[score] total ${score.totalPoints.toFixed(1)}/100 ` +
        `(punctuality ${score.punctualityPoints.toFixed(1)}/${score.maxPunctualityPoints}, ` +
        `stopping ${score.stoppingPoints.toFixed(1)}/${score.maxStoppingPoints}, ` +
        `discipline ${score.disciplinePoints}/${score.maxDisciplinePoints}, ` +
        `efficiency ${score.efficiencyPoints.toFixed(1)}/${score.maxEfficiencyPoints}); ` +
        `overspeeds ${score.overspeedEvents}, penalties ${score.penaltyBrakes}, energy ${score.energyUsedKWh} kWh`,
    );
    expect(score.stops).toHaveLength(2);
    expect(score.stops[0].stoppingPoints).toBeCloseTo(15, 6);
    expect(score.stops[0].punctualityPoints).toBeGreaterThan(0);
    expect(score.disciplinePoints).toBe(11);
    expect(score.maxTotalPoints).toBe(100);
    expect(score.totalPoints).toBeGreaterThan(50);
    expect(score.totalPoints).toBeLessThan(100);

    // A train that never turned a wheel must not collect the efficiency prize.
    const idle = new Scorer([], new Map());
    idle.setEnergy(0, 0);
    expect(idle.finalise(340).efficiencyPoints).toBe(0);
  });
});
