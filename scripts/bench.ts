/**
 * Headless simulation benchmark. Reports real microseconds per 1/240 s step for
 * the full 7-car consist, and the number of real-time sim multiples achievable.
 * This is the measured simulation cost quoted in the README (it says nothing
 * about GPU rendering, which is measured separately in the app's FPS meter).
 */

import { createWorld } from '../src/data';

// Assisted mode: the benchmark drives with a static controller, and a live
// vigilance timer would (correctly) apply a penalty brake after 60 s.
const world = createWorld('service', { difficulty: 'assisted' });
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

const dt = 1 / 240;
// Warm up (JIT, route sampling caches).
for (let i = 0; i < 5000; i++) world.step(dt);
const steps = 50_000;
const start = performance.now();
for (let i = 0; i < steps; i++) world.step(dt);
const elapsedMs = performance.now() - start;
const perStepUs = (elapsedMs * 1000) / steps;
const simSeconds = steps * dt;
console.log(`Consist: ${world.cars.length} cars, ${(world.cars.reduce((s, c) => s + c.spec.massKg, 0) / 1000).toFixed(1)} t`);
console.log(`Steps: ${steps} (${simSeconds.toFixed(1)} s of sim time)`);
console.log(`Wall time: ${elapsedMs.toFixed(1)} ms`);
console.log(`Per step: ${perStepUs.toFixed(2)} us`);
console.log(`Real-time multiple at 240 Hz: ${(perStepUs > 0 ? 1_000_000 / perStepUs / 240 : Infinity).toFixed(0)}x`);
console.log(`Speed reached: ${(world.speedKph).toFixed(1)} km/h, energy ${world.energyUsedKWh.toFixed(1)} kWh`);
