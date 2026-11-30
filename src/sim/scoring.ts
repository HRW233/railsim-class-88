/**
 * Transparent scenario scoring.
 *
 * 100 points:
 *   punctuality (40)  — arrival at each stop vs the timetable, linear from full
 *                       marks exactly on time to zero at 3 minutes early or late,
 *                       averaged over the stops.
 *   stopping (30)     — full marks inside +/-0.5 m of the stop mark, zero at 20 m.
 *   discipline (20)   — starts at 20, minus 4 per overspeed event, 10 per SPAD,
 *                       5 per penalty brake; floored at 0.
 *   efficiency (10)   — reference traction energy / actual energy, capped at 1.
 *
 * Every component is shown, with the raw numbers that produced it.
 */

import { clamp } from './mathx';
import type { TimetabledStop } from './types';

export interface StopResult {
  stationId: string;
  stationName: string;
  scheduledArrivalS: number;
  actualArrivalS: number | null;
  errorM: number | null;
  punctualityS: number | null;
  punctualityPoints: number;
  maxPunctualityPoints: number;
  stoppingPoints: number;
  maxStoppingPoints: number;
  missed: boolean;
}

export interface ScoreBreakdown {
  punctualityPoints: number;
  maxPunctualityPoints: number;
  stoppingPoints: number;
  maxStoppingPoints: number;
  disciplinePoints: number;
  maxDisciplinePoints: number;
  efficiencyPoints: number;
  maxEfficiencyPoints: number;
  totalPoints: number;
  maxTotalPoints: number;
  stops: StopResult[];
  overspeedEvents: number;
  spads: number;
  penaltyBrakes: number;
  energyUsedKWh: number;
  energyRegenKWh: number;
  referenceEnergyKWh: number;
  notes: string[];
}

export class Scorer {
  readonly stops: TimetabledStop[];
  readonly stationNames: Map<string, string>;
  readonly results: StopResult[] = [];
  overspeedEvents = 0;
  spads = 0;
  penaltyBrakes = 0;
  energyUsedKWh = 0;
  energyRegenKWh = 0;
  private readonly notes: string[] = [];

  constructor(stops: TimetabledStop[], stationNames: Map<string, string>) {
    this.stops = stops;
    this.stationNames = stationNames;
  }

  recordStop(stationId: string, scheduledArrivalS: number, actualArrivalS: number | null, errorM: number | null): void {
    if (this.results.some((r) => r.stationId === stationId)) return;
    const stopCount = this.stops.length;
    const maxPunctuality = stopCount > 0 ? 40 / stopCount : 0;
    const maxStopping = stopCount > 0 ? 30 / stopCount : 0;
    let punctualityS: number | null = null;
    let punctualityPoints = 0;
    let stoppingPoints = 0;
    const missed = actualArrivalS === null || errorM === null;
    if (!missed && actualArrivalS !== null && errorM !== null) {
      punctualityS = actualArrivalS - scheduledArrivalS;
      punctualityPoints = maxPunctuality * clamp(1 - Math.abs(punctualityS) / 180, 0, 1);
      stoppingPoints =
        Math.abs(errorM) <= 0.5
          ? maxStopping
          : maxStopping * clamp(1 - (Math.abs(errorM) - 0.5) / 20, 0, 1);
    } else {
      this.notes.push(`Missed stop at ${this.stationNames.get(stationId) ?? stationId}`);
    }
    this.results.push({
      stationId,
      stationName: this.stationNames.get(stationId) ?? stationId,
      scheduledArrivalS,
      actualArrivalS,
      errorM,
      punctualityS,
      punctualityPoints,
      maxPunctualityPoints: maxPunctuality,
      stoppingPoints,
      maxStoppingPoints: maxStopping,
      missed,
    });
  }

  recordOverspeed(): void {
    this.overspeedEvents += 1;
  }

  recordSpad(signalName: string): void {
    this.spads += 1;
    this.notes.push(`Signal passed at danger: ${signalName}`);
  }

  recordPenalty(reason: string, affectsScore: boolean): void {
    this.penaltyBrakes += 1;
    if (!affectsScore) this.notes.push(`Penalty brake (not scored at this difficulty): ${reason}`);
  }

  setEnergy(usedKWh: number, regenKWh: number): void {
    this.energyUsedKWh = usedKWh;
    this.energyRegenKWh = regenKWh;
  }

  /** Fill in any stops never reached, then produce the full breakdown. */
  finalise(referenceEnergyKWh: number): ScoreBreakdown {
    for (const stop of this.stops) {
      if (!this.results.some((r) => r.stationId === stop.stationId)) {
        this.recordStop(stop.stationId, stop.arriveS, null, null);
      }
    }
    const punctualityPoints = sum(this.results.map((r) => r.punctualityPoints));
    const stoppingPoints = sum(this.results.map((r) => r.stoppingPoints));
    const maxPunctualityPoints = sum(this.results.map((r) => r.maxPunctualityPoints));
    const maxStoppingPoints = sum(this.results.map((r) => r.maxStoppingPoints));
    const disciplinePoints = Math.max(
      0,
      20 - this.overspeedEvents * 4 - this.spads * 10 - this.penaltyBrakes * 5,
    );
    // A train that never moved used no energy and must not collect the efficiency
    // prize; require at least half a kWh of real work before scoring it.
    const efficiencyPoints =
      referenceEnergyKWh > 0 && this.energyUsedKWh > 0.5
        ? 10 * clamp(referenceEnergyKWh / this.energyUsedKWh, 0, 1)
        : 0;
    const total =
      punctualityPoints + stoppingPoints + disciplinePoints + efficiencyPoints;
    return {
      punctualityPoints,
      maxPunctualityPoints,
      stoppingPoints,
      maxStoppingPoints,
      disciplinePoints,
      maxDisciplinePoints: 20,
      efficiencyPoints,
      maxEfficiencyPoints: 10,
      totalPoints: total,
      maxTotalPoints: 100,
      stops: this.results,
      overspeedEvents: this.overspeedEvents,
      spads: this.spads,
      penaltyBrakes: this.penaltyBrakes,
      energyUsedKWh: this.energyUsedKWh,
      energyRegenKWh: this.energyRegenKWh,
      referenceEnergyKWh,
      notes: [...this.notes],
    };
  }
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
