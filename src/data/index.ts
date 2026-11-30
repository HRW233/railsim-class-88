/**
 * Data loading and validation. The JSON files in this folder are the editable
 * assets: vehicle specs, the tractive-effort table and the route definition.
 */

import routeJson from './route.json';
import vehiclesJson from './vehicles.json';
import curvesJson from './tractive-effort.json';
import { Track } from '../sim/track';
import { SimWorld } from '../sim/world';
import { DIFFICULTIES, WEATHER, getScenario } from '../sim/scenario';
import type {
  DifficultyProfile,
  ForceCurve,
  RouteData,
  ScenarioDef,
  VehicleSpec,
  WeatherId,
} from '../sim/types';

export const ROUTE_DATA = routeJson as unknown as RouteData;
export const LOCO_SPEC = vehiclesJson.locomotive as unknown as VehicleSpec;
export const COACH_SPEC = vehiclesJson.coach as unknown as VehicleSpec;
export const CURVES = curvesJson as unknown as Record<string, ForceCurve>;

let cachedTrack: Track | null = null;

export function getTrack(): Track {
  if (!cachedTrack) {
    const errors = validateData();
    if (errors.length > 0) {
      throw new Error(`Route data invalid:\n${errors.join('\n')}`);
    }
    cachedTrack = new Track(ROUTE_DATA);
  }
  return cachedTrack;
}

export interface CreateWorldOptions {
  difficulty?: DifficultyProfile['id'];
  /** Force safety systems on/off regardless of the difficulty preset. */
  safetyOverride?: boolean;
  /** Override the scenario's weather for both physics and presentation. */
  weatherOverride?: WeatherId;
}

export function createWorld(scenarioId: string, opts: CreateWorldOptions = {}): SimWorld {
  const scenario = getScenario(scenarioId);
  const base = DIFFICULTIES[opts.difficulty ?? scenario.difficulty];
  const difficulty: DifficultyProfile =
    opts.safetyOverride === undefined
      ? base
      : {
          ...base,
          safetyEnabled: opts.safetyOverride,
          overspeedEnforced: opts.safetyOverride ? base.overspeedEnforced : false,
        };
  return new SimWorld({
    track: getTrack(),
    scenario,
    loco: LOCO_SPEC,
    coach: COACH_SPEC,
    curves: CURVES,
    difficulty,
    weather: WEATHER[opts.weatherOverride ?? scenario.weather],
  });
}

export function validateData(): string[] {
  const errors: string[] = [];
  const geometryLength = ROUTE_DATA.geometry.reduce((s, g) => s + g.lengthM, 0);
  if (geometryLength < 20_000 || geometryLength > 40_000) {
    errors.push(`Route must be 20-40 km, got ${geometryLength.toFixed(0)} m`);
  }
  for (const station of ROUTE_DATA.stations) {
    if (station.platformEndM <= station.platformStartM) {
      errors.push(`Station ${station.id} platform end <= start`);
    }
    if (
      station.stopMarkM < station.platformStartM ||
      station.stopMarkM > station.platformEndM
    ) {
      errors.push(`Station ${station.id} stop mark outside platform`);
    }
  }
  if (ROUTE_DATA.stations.length < 4) errors.push('Need at least 4 stations');
  if (ROUTE_DATA.tunnels.length < 1) errors.push('Need at least one tunnel');
  if (ROUTE_DATA.crossings.length < 1) errors.push('Need at least one level crossing');
  const lastElevation = ROUTE_DATA.elevation[ROUTE_DATA.elevation.length - 1];
  if (!lastElevation || lastElevation.sM < geometryLength - 50) {
    errors.push('Elevation profile does not cover the route length');
  }
  const stationIds = new Set(ROUTE_DATA.stations.map((s) => s.id));
  for (const scenario of [getScenario('tutorial'), getScenario('service'), getScenario('adverse')]) {
    if (!stationIds.has(scenario.startStationId)) {
      errors.push(`Scenario ${scenario.id} starts at unknown station ${scenario.startStationId}`);
    }
    for (const stop of scenario.stops) {
      if (!stationIds.has(stop.stationId)) {
        errors.push(`Scenario ${scenario.id} stops at unknown station ${stop.stationId}`);
      }
    }
    for (const tsr of scenario.tsrs) {
      if (tsr.endM <= tsr.startM) errors.push(`Scenario ${scenario.id} has an empty TSR`);
      if (tsr.endM > geometryLength) errors.push(`Scenario ${scenario.id} TSR beyond route`);
    }
  }
  const loco = LOCO_SPEC.loco;
  if (!loco) errors.push('Locomotive spec has no loco equipment');
  else if (!CURVES[loco.tractionCurveId]) errors.push('Missing traction curve');
  else if (!CURVES[loco.dynamicBrakeCurveId]) errors.push('Missing dynamic brake curve');
  return errors;
}

/** Route facts printed by the design note and the debug panel. */
export function routeStats(track: Track): {
  lengthKm: number;
  stationCount: number;
  signalCount: number;
  tunnelKm: number;
  minRadiusM: number;
  maxGradePercent: { up: number; down: number };
  crossingCount: number;
} {
  return {
    lengthKm: track.lengthM / 1000,
    stationCount: track.stations.length,
    signalCount: track.signals.length,
    tunnelKm: track.tunnels.reduce((s, t) => s + (t.endM - t.startM), 0) / 1000,
    minRadiusM: track.minRadiusM(),
    maxGradePercent: track.maxGradePercent(),
    crossingCount: track.crossings.length,
  };
}

export { DIFFICULTIES, WEATHER, getScenario };
export type { ScenarioDef, VehicleSpec, ForceCurve };
