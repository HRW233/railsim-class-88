/**
 * Physical constants and unit conversions.
 *
 * SIMULATION UNITS (SI, no exceptions inside src/sim):
 *   distance m | speed m/s | time s | mass kg | force N | power W | pressure Pa
 *   energy J | temperature K | volume m^3
 *
 * Display conversion happens only in src/ui and src/render.
 */

/** Standard gravity, ISO 80000-3 / CGPM. m/s^2 */
export const GRAVITY_MPS2 = 9.80665;

export const SECONDS_PER_HOUR = 3600;
export const SECONDS_PER_MINUTE = 60;
export const METRES_PER_KM = 1000;
export const JOULES_PER_KWH = 3.6e6;
export const PA_PER_KPA = 1000;

export function kphToMps(kph: number): number {
  return kph / 3.6;
}

export function mpsToKph(mps: number): number {
  return mps * 3.6;
}

/** Convert a speed in m/s to the distance covered in one hour, in km. */
export function mpsToKmhDistance(mps: number): number {
  return (mps * SECONDS_PER_HOUR) / METRES_PER_KM;
}
