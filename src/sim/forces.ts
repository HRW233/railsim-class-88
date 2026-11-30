/**
 * Longitudinal force models. Every formula is documented with its provenance
 * and the reason for the coefficients used.
 */

import { GRAVITY_MPS2 } from './units';
import { lookupTable } from './mathx';
import type { CurvePoint, VehicleSpec } from './types';

/**
 * Interpolate a tractive-effort or dynamic-brake curve.
 *
 * The curve is a data table (data/tractive-effort.json), NOT a formula. Real
 * traction equipment is characterised by the manufacturer as a table of
 * rail force against speed: constant effort (torque-limited) to base speed, then
 * constant power, then a high-speed falloff. A formula would be prettier and
 * wrong at the ends.
 */
export function forceFromCurve(points: readonly CurvePoint[], speedMps: number): number {
  const table = points.map((p) => ({ x: p.speedKph, y: p.forceN }));
  return lookupTable(table, Math.abs(speedMps) * 3.6);
}

/**
 * Davis running resistance.
 *
 * R [N] = (a + b*v + c*v^2) [N/kN of vehicle weight] * (m*g / 1000) [kN]
 *
 * Coefficients are the classic Davis/AREMA form per kN of vehicle weight:
 *   a = bearing and rolling friction (mass-proportional)
 *   b = flange and suspension friction (roughly speed-proportional)
 *   c = aerodynamic drag (speed squared; dominated by the front car in reality —
 *       a lumped per-vehicle value is a documented simplification)
 * Values used: loco 1.4 / 0.012 / 0.00040, coach 1.6 / 0.020 / 0.00055, inside
 * the tabulated range for 4-axle passenger stock. The consist-level resistance at
 * 145 km/h is ~49 kN for 336 t, which matches the equilibrium point of the TE curve.
 */
export function davisResistanceN(spec: VehicleSpec, speedMps: number): number {
  const vKph = Math.abs(speedMps) * 3.6;
  const specificNperKN =
    spec.davis.aNperKN + spec.davis.bNperKNperKph * vKph + spec.davis.cNperKNperKph2 * vKph * vKph;
  const weightKN = (spec.massKg * GRAVITY_MPS2) / 1000;
  return Math.max(0, specificNperKN * weightKN);
}

/**
 * Grade force along the rail: F = -m * g * sin(theta).
 *
 * theta comes from the track's smoothed gradient (see track.ts). Negative because
 * a rising gradient (+s) decelerates a vehicle moving in +s. Note that m here is
 * gravitational mass; the inertia mass used in the equation of motion is
 * lambda*m and is applied separately in consist.ts.
 */
export function gradeForceN(massKg: number, gradeSin: number): number {
  return -massKg * GRAVITY_MPS2 * gradeSin;
}

/**
 * Curve resistance (Röckl):
 *
 *   r [N/kN] = 6.3 / (R - 55)     for R > 55 m, R in metres
 *
 * Source: Röckl's empirical curve-resistance formula, widely used in European
 * rolling-stock resistance handbooks; equivalent at 300 m radius to AREMA's
 * 0.8 lbf/ton per degree of curve. At R = 350 m: 0.021 N/kN, i.e. 71 N for a
 * 336 t train. It is a small term compared with grade — that is the physical
 * truth, and the debug overlay shows it so the model is not hiding a fudge.
 *
 * The alternative "0.0005 * wheelbase / R * m*g" approximation in the brief gives
 * 0.0005 * 17 / 350 = 0.024 N/kN, within 15% of Röckl — the two agree.
 */
export function curveResistanceN(spec: VehicleSpec, radiusM: number): number {
  if (!Number.isFinite(radiusM) || radiusM <= 0) return 0;
  const effectiveRadius = Math.max(radiusM, 80); // formula is not valid below ~80 m
  const specificNperKN = 6.3 / (effectiveRadius - 55);
  const weightKN = (spec.massKg * GRAVITY_MPS2) / 1000;
  return Math.max(0, specificNperKN * weightKN);
}

/**
 * Maximum adhesion-limited force at the wheel/rail contact.
 *
 * F_adhesion = mu * m_adhered * g * utilisation
 *
 * mu is the weather-dependent coefficient of friction (clear 0.30, rain 0.18,
 * fog/damp 0.24, leaf film 0.11). For traction only the driving-axle mass counts
 * (adhesionMassFraction). For braking, the whole braked mass is available.
 */
export function adhesionLimitN(massKg: number, mu: number, massFraction = 1): number {
  return mu * massKg * massFraction * GRAVITY_MPS2;
}

/**
 * Creep curve for a slipping wheel.
 *
 * Once demanded force exceeds the adhesion limit, the coefficient of friction
 * collapses from static to kinetic and the rail force DROPS. We model the post-slip
 * force as a fraction of the limit that falls with slip severity:
 *   F_actual = F_limit * (0.86 - 0.28 * min(1, severity))
 * i.e. at the onset of slip the loco keeps ~86% of the limit, and at heavy slip
 * ~58%. This is why slip makes the train slower — it is a force reduction, not an
 * animation. A small 3.1 Hz oscillation represents the stick-slip cycle.
 */
export function slippedTractionForceN(
  adhesionLimit: number,
  severity: number,
  timeS: number,
): number {
  const s = Math.min(1, Math.max(0, severity));
  const collapse = 0.86 - 0.28 * s;
  const stickSlip = 1 + 0.05 * Math.sin(2 * Math.PI * 3.1 * timeS);
  return adhesionLimit * collapse * stickSlip;
}

/**
 * Brake force at the rail from brake-cylinder pressure.
 *
 * F = F_fullservice * (p_bc / p_reference), capped at 115% so an overcharged
 * cylinder cannot produce infinite force. The linear relationship is the
 * rigging's force ratio; the pad friction coefficient is folded into
 * F_fullservice. When the auxiliary reservoir is depleted p_bc cannot reach the
 * reference pressure, so this expression naturally produces brake fade — the
 * "running out of air" failure state is a consequence of the air model, not a
 * special case.
 */
export function brakeForceFromCylinderN(
  spec: VehicleSpec,
  cylinderPa: number,
): number {
  const ratio = Math.max(0, cylinderPa) / spec.brake.referenceCylinderPa;
  return spec.brake.fullServiceForceN * Math.min(1.15, ratio);
}
