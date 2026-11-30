/**
 * End-to-end drivability check.
 *
 * Not a physics test: a simple autopilot drives the timetabled service from
 * Ashfield to Cranmoor with all four station calls, proving that the route,
 * signalling, air brake, scenario timetable and scoring all work together over
 * the full 26.1 km. The controller is deliberately crude (a speed profile and a
 * handle-rate limit) — stopping accuracy is reported, not asserted, because a
 * real driver is expected to do better than this script.
 *
 * Run: npx tsx scripts/drive-check.ts
 */

import { createWorld } from '../src/data/index';

const DT = 1 / 240;
const HANDLE_RATE_PER_S = 0.7;

const world = createWorld('service', { difficulty: 'standard' });
world.setControls({
  pantographUp: true,
  mcbClosed: true,
  reverser: 1,
  autoBrake: 1,
  independentBrake: 1,
});
// Charge the brake system, then release and wait for the auxiliary reservoirs.
for (let i = 0; i < 240 * 15; i++) world.step(DT);
let t = 15;
world.setControls({ autoBrake: 0, independentBrake: 0 });
for (let i = 0; i < 240 * 12; i++) world.step(DT);
t += 12;

const stops: { name: string; errorM: number | null; atS: number }[] = [];
let lastStopId = world.nextStopInfo()?.stationId ?? null;
let dwellUntil = 0;
let auto = 0;
let indep = 0;
let maxSpeedKph = 0;
let lastLogS = -999;
let lastVigilanceS = t;

while (!world.completed && t < 1800) {
  const stop = world.nextStopInfo();
  const speed = Math.max(0, world.speedMps);
  const limitMps = world.effectiveLimitKph() / 3.6;
  // Look ahead to the next permanent or temporary limit and start braking for it
  // before the board, not on it. v^2 = v_limit^2 + 2 a d.
  const restriction = world.nextRestriction();
  const restrictionMps = restriction.limitKph > 0 ? restriction.limitKph / 3.6 : Infinity;
  const planningLimitMps = Math.min(
    limitMps,
    Math.sqrt(restrictionMps ** 2 + 2 * 0.4 * Math.max(0, restriction.distanceM - 20)),
  );
  maxSpeedKph = Math.max(maxSpeedKph, speed * 3.6);

  let masterTarget = 0;
  let autoTarget = 0;
  const indepTarget = 0;

  if (dwellUntil > t) {
    autoTarget = 1;
  } else if (stop) {
    const d = Math.max(0, stop.distanceM);
    // Comfortable braking profile: v_allowed = sqrt(2 * a * d).
    const allowed = Math.min(planningLimitMps * 0.97, Math.sqrt(2 * 0.45 * Math.max(0, d - 2)));
    if (d < 7 && speed < 3.2) {
      autoTarget = 1; // final stop, platform is 180 m long so this is safe
    } else if (speed > allowed + 0.25) {
      autoTarget = Math.min(1, 0.18 + (speed - allowed) * 0.4);
    } else {
      masterTarget = speed < planningLimitMps * 0.92 ? 1 : 0.55;
    }
  } else {
    masterTarget = speed < planningLimitMps * 0.92 ? 1 : 0.55;
  }

  // Never power against a still-applied brake; the interlock would just heat it.
  if (world.brakeSummary().maxCylinderPa > 20) masterTarget = 0;

  // Handle rate limits (the keyboard does this interactively too).
  const step = HANDLE_RATE_PER_S * DT;
  auto += Math.max(-step, Math.min(step, autoTarget - auto));
  indep += Math.max(-step * 2, Math.min(step * 2, indepTarget - indep));

  world.setControls({ master: masterTarget, autoBrake: auto, independentBrake: indep });
  world.step(DT);
  t += DT;

  for (const ev of world.drainEvents()) {
    if (ev.type === 'railJoint') continue;
    if (process.env.DRIVE_DEBUG) console.log(`[event] t=${t.toFixed(1)} ${JSON.stringify(ev)}`);
  }
  if (world.safety.penaltyActive) {
    const sig = world.signalling.nextSignalAhead(world.headM);
    console.error(
      `[drive] penalty at t=${t.toFixed(1)}s head=${world.headM.toFixed(0)} v=${(speed * 3.6).toFixed(1)}: ` +
        `${world.safety.penaltyReason} (limit ${world.effectiveLimitKph()}, next signal ${sig?.def.id ?? '-'} ${sig?.aspect ?? '-'}, DRA ${world.controls.draSet})`,
    );
    process.exit(2);
  }

  if (process.env.DRIVE_DEBUG && Math.round(t / DT) % (240 * 5) === 0) {
    const bs = world.brakeSummary();
    console.log(
      `[trace] t=${t.toFixed(0)}s head=${world.headM.toFixed(0)} v=${(speed * 3.6).toFixed(1)} ` +
        `d=${stop ? stop.distanceM.toFixed(0) : '-'} auto=${auto.toFixed(2)} master=${masterTarget} ` +
        `BP=${(bs.brakePipePa / 1000).toFixed(0)} BC=${(bs.maxCylinderPa / 1000).toFixed(0)}`,
    );
  }

  // Keep the safety systems happy like a driver would: acknowledge every AWS
  // warning and press the vigilance reset (not a modulo-dodge on floating t).
  world.acknowledgeAws();
  if (t - lastVigilanceS > 20) {
    world.resetVigilance();
    lastVigilanceS = t;
  }

  const nowStop = world.nextStopInfo()?.stationId ?? null;
  if (nowStop !== lastStopId) {
    const prev = lastStopId;
    if (prev) {
      const err = world.stationStopError(prev);
      stops.push({ name: prev, errorM: err, atS: t });
      if (t - lastLogS > 5) {
        console.log(
          `[drive] stop ${stops.length}: ${prev.padEnd(12)} at ${(t / 60).toFixed(2)} min, ` +
            `error ${err === null ? 'n/a' : err.toFixed(1)} m, speed ${(speed * 3.6).toFixed(1)} km/h`,
        );
        lastLogS = t;
      }
    }
    lastStopId = nowStop;
    dwellUntil = t + 20;
  }
}

const score = world.finalScore();
if (!score) {
  console.error('[drive] FAILED: world did not complete, so there is no score');
  process.exit(1);
}
console.log(`[drive] simulated ${(t / 60).toFixed(2)} min, max speed ${maxSpeedKph.toFixed(1)} km/h`);
console.log(`[drive] completed=${world.completed} reason=${world.completionReason ?? 'none'}`);
console.log(
  `[drive] stops: ` +
    stops
      .map((x) => `${x.name} ${x.errorM === null ? 'MISSED' : `${x.errorM >= 0 ? '+' : ''}${x.errorM.toFixed(1)} m`}`)
      .join(', '),
);
console.log(
  `[drive] score ${score.totalPoints.toFixed(1)}/100 = punctuality ${score.punctualityPoints.toFixed(1)}/40, ` +
    `stopping ${score.stoppingPoints.toFixed(1)}/30, discipline ${score.disciplinePoints.toFixed(1)}/20, ` +
    `efficiency ${score.efficiencyPoints.toFixed(1)}/10; overspeeds ${score.overspeedEvents}, ` +
    `SPADs ${score.spads}, penalties ${score.penaltyBrakes}, energy ${score.energyUsedKWh.toFixed(1)} kWh`,
);

if (!world.completed || stops.length < 4) {
  console.error(`[drive] FAILED: completed=${world.completed}, stops called=${stops.length}/4`);
  process.exit(1);
}
console.log('[drive] PASS: full route driven end to end with every station called.');
