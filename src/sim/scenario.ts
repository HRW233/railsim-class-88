/**
 * Scenario definitions: three hand-authored services on the same route.
 * Weather presets and difficulty profiles also live here so the app can present
 * them without a second source of truth.
 */

import type {
  ControlsState,
  DifficultyProfile,
  ScenarioDef,
  WeatherId,
  WeatherProfile,
} from './types';

export const WEATHER: Record<WeatherId, WeatherProfile> = {
  clear: {
    id: 'clear',
    label: 'Clear, dry rail',
    adhesionMu: 0.3,
    visibilityM: 4000,
    rainIntensity: 0,
    lowAdhesionWarning: false,
  },
  rain: {
    id: 'rain',
    label: 'Rain, wet rail',
    adhesionMu: 0.18,
    visibilityM: 1800,
    rainIntensity: 1,
    lowAdhesionWarning: true,
  },
  fog: {
    id: 'fog',
    label: 'Fog, damp rail',
    adhesionMu: 0.24,
    visibilityM: 260,
    rainIntensity: 0,
    lowAdhesionWarning: true,
  },
  night: {
    id: 'night',
    label: 'Clear night',
    adhesionMu: 0.3,
    visibilityM: 3000,
    rainIntensity: 0,
    lowAdhesionWarning: false,
  },
  leaves: {
    id: 'leaves',
    label: 'Leaf fall, contaminated rail',
    adhesionMu: 0.11,
    visibilityM: 2500,
    rainIntensity: 0,
    lowAdhesionWarning: true,
  },
};

export const DIFFICULTIES: Record<DifficultyProfile['id'], DifficultyProfile> = {
  assisted: {
    id: 'assisted',
    label: 'Assisted',
    description: 'Safety systems advisory only. No penalty brakes. Prompts on.',
    safetyEnabled: false,
    overspeedEnforced: false,
    vigilanceIntervalS: 120,
    awsPenaltyDelayS: 999,
    penaltyAffectsScore: false,
  },
  standard: {
    id: 'standard',
    label: 'Standard',
    description: 'AWS, vigilance and overspeed penalties active.',
    safetyEnabled: true,
    overspeedEnforced: true,
    vigilanceIntervalS: 60,
    awsPenaltyDelayS: 3,
    penaltyAffectsScore: true,
  },
  expert: {
    id: 'expert',
    label: 'Expert',
    description: 'Short vigilance timer, penalties count fully, weather bites.',
    safetyEnabled: true,
    overspeedEnforced: true,
    vigilanceIntervalS: 40,
    awsPenaltyDelayS: 2.5,
    penaltyAffectsScore: true,
  },
};

export const INITIAL_CONTROLS: ControlsState = {
  master: 0,
  autoBrake: 1,
  independentBrake: 1,
  dynamicBrake: 0,
  reverser: 0,
  pantographUp: false,
  mcbClosed: false,
  headlights: 1,
  wipersOn: false,
  horn: false,
  draSet: false,
};

/** Station reference positions on the hand-authored route. */
export const STATION_IDS = {
  ashfield: 'ashfield',
  millbrook: 'millbrook',
  deanmoor: 'deanmoor',
  hollowVale: 'hollow-vale',
  cranmoor: 'cranmoor',
} as const;

export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'tutorial',
    title: 'First Departure',
    subtitle: 'Tutorial — Class 88, Ashfield Central',
    description:
      'Learn the start-up sequence, take power, and stop at Millbrook platform within 0.5 m. Prompts guide every step; the difficulty selected on the title screen sets the safety penalties.',
    difficulty: 'assisted',
    weather: 'clear',
    timeOfDay: 'day',
    coachCount: 6,
    startStationId: STATION_IDS.ashfield,
    stops: [{ stationId: STATION_IDS.millbrook, arriveS: 620, departS: 680 }],
    tsrs: [],
    lowAdhesion: [],
    heldRoutes: [],
    traffic: [],
    tutorial: [
      { id: 'pantograph', text: 'Raise the pantograph (P).', hint: 'Watch the OLE indicator light.' },
      { id: 'mcb', text: 'Close the main circuit breaker (B).', hint: 'Traction is interlocked until the MCB is closed.' },
      { id: 'reverser', text: 'Set the reverser to Forward (R).', hint: 'Centre is off. Forward is one notch clockwise.' },
      { id: 'release-brake', text: 'Release the automatic brake (D) and wait for the pipe to recharge.', hint: 'The brake pipe must reach 450 kPa before the brakes come off.' },
      { id: 'power', text: 'Take power gently — press W three or four times.', hint: 'The controller ramps over about 1.5 s; no wheelspin needed.' },
      { id: 'approach', text: 'Approaching Millbrook. Watch the limit board and the next signal.', hint: 'Speed 100 km/h here; the platform is at 6.1 km.' },
      { id: 'brake', text: 'Brake early: press A to apply the train brake.', hint: 'A full service stop from 110 km/h needs about 650 m.' },
      { id: 'stop', text: 'Stop with the cab at the stop board.', hint: 'The target is within +/-0.5 m. Release brake pressure to roll the last few metres.' },
    ],
    maxDurationS: 1200,
    referenceEnergyKWh: 120,
  },
  {
    id: 'service',
    title: '09:00 to Cranmoor',
    subtitle: 'Timetabled service — 4 station stops',
    description:
      'Four stops against the clock. Punctuality and stopping accuracy are scored, along with overspeeds, penalty brakes and traction energy.',
    difficulty: 'standard',
    weather: 'clear',
    timeOfDay: 'day',
    coachCount: 6,
    startStationId: STATION_IDS.ashfield,
    stops: [
      { stationId: STATION_IDS.millbrook, arriveS: 300, departS: 345 },
      { stationId: STATION_IDS.deanmoor, arriveS: 620, departS: 665 },
      { stationId: STATION_IDS.hollowVale, arriveS: 975, departS: 1020 },
      { stationId: STATION_IDS.cranmoor, arriveS: 1310, departS: 1310 },
    ],
    tsrs: [],
    lowAdhesion: [],
    heldRoutes: [],
    traffic: [],
    tutorial: [],
    maxDurationS: 1800,
    referenceEnergyKWh: 340,
  },
  {
    id: 'adverse',
    title: 'Night Rain',
    subtitle: 'Adverse conditions — TSR and a signal at caution',
    description:
      'Run the same service at night in rain. A temporary speed restriction at 23 km, leaf contamination in the cutting after Millbrook, and a failed train holding the block beyond Hollow Vale. Braking discipline is everything.',
    difficulty: 'standard',
    weather: 'rain',
    timeOfDay: 'night',
    coachCount: 6,
    startStationId: STATION_IDS.ashfield,
    stops: [
      { stationId: STATION_IDS.millbrook, arriveS: 330, departS: 375 },
      { stationId: STATION_IDS.deanmoor, arriveS: 640, departS: 685 },
      { stationId: STATION_IDS.hollowVale, arriveS: 1015, departS: 1060 },
      { stationId: STATION_IDS.cranmoor, arriveS: 1420, departS: 1420 },
    ],
    tsrs: [
      {
        startM: 22900,
        endM: 23400,
        limitKph: 40,
        reason: 'TSR 40 — track renewal, 23.0 to 23.4 km',
      },
    ],
    lowAdhesion: [
      {
        startM: 9000,
        endM: 10600,
        muFactor: 0.55,
        reason: 'Leaf film in the cutting (adhesion reduced)',
      },
    ],
    heldRoutes: [],
    traffic: [
      {
        startM: 21200,
        endM: 22500,
        fromS: 1060,
        untilS: 1190,
        description: 'Failed unit in the block beyond Hollow Vale',
      },
    ],
    tutorial: [],
    maxDurationS: 1900,
    referenceEnergyKWh: 365,
  },
];

export function getScenario(id: string): ScenarioDef {
  const found = SCENARIOS.find((s) => s.id === id);
  if (!found) throw new Error(`Unknown scenario ${id}`);
  return found;
}

export interface TutorialContext {
  speedMps: number;
  headM: number;
  controls: ControlsState;
  brakePipePa: number;
  stopErrors: Map<string, number>;
  completed: boolean;
}

/** Predicates that mark each tutorial step complete. Keyed by TutorialStep.id. */
export const TUTORIAL_PREDICATES: Record<string, (ctx: TutorialContext) => boolean> = {
  pantograph: (ctx) => ctx.controls.pantographUp,
  mcb: (ctx) => ctx.controls.mcbClosed,
  reverser: (ctx) => ctx.controls.reverser === 1,
  'release-brake': (ctx) => ctx.controls.autoBrake < 0.03 && ctx.brakePipePa > 450_000,
  power: (ctx) => ctx.controls.master > 0.1 && ctx.speedMps > 0.5,
  approach: (ctx) => ctx.headM > 4300,
  brake: (ctx) => ctx.controls.autoBrake > 0.06 && ctx.speedMps < 20,
  stop: (ctx) => {
    const err = ctx.stopErrors.get(STATION_IDS.millbrook);
    return ctx.speedMps < 0.05 && err !== undefined && Math.abs(err) <= 0.5;
  },
};
