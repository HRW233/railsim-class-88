/**
 * Data contracts for the simulation layer. Deliberately free of engine types:
 * the whole simulator can be constructed and stepped in Node with no WebGL.
 *
 * All numeric members carry their unit in the name or in a doc comment. JSON data
 * files are authored against these interfaces and validated in src/data/index.ts.
 */

/** Davis running-resistance coefficients, expressed per kN of vehicle weight. */
export interface DavisCoefficients {
  /** Constant term, N per kN of vehicle weight. Bearing + rolling. */
  aNperKN: number;
  /** Speed-proportional term, N per kN per km/h. Flange + suspension friction. */
  bNperKNperKph: number;
  /** Quadratic aerodynamic term, N per kN per (km/h)^2. */
  cNperKNperKph2: number;
}

/**
 * Air brake equipment on one vehicle.
 *
 * The automatic air brake is modelled per car with a real auxiliary reservoir, a
 * brake cylinder, and a triple valve (see src/sim/airbrake.ts).
 */
export interface BrakeEquipment {
  /** Retarding force at the rail at full service (BC at referenceCylinderPa), N. */
  fullServiceForceN: number;
  /** Brake-cylinder pressure at which fullServiceForceN is developed, Pa. */
  referenceCylinderPa: number;
  /** Auxiliary reservoir volume, m^3. */
  auxReservoirM3: number;
  /** Brake cylinder + rigging clearance volume, m^3. */
  cylinderM3: number;
  /** Triple-valve application cracking pressure (AR - BP), Pa. */
  applyCrackPa: number;
  /** Triple-valve release cracking pressure (BP - BC), Pa. */
  releaseCrackPa: number;
  /** Application conductance, Pa/s per sqrt(Pa) of head. */
  applyConductance: number;
  /** Reservoir recharge conductance, Pa/s per sqrt(Pa) of head. */
  chargeConductance: number;
  /** Brake-cylinder exhaust conductance, Pa/s per sqrt(Pa). */
  exhaustConductance: number;
  /** Braked mass ratio (brake force as a fraction of weight) for audit output. */
  brakedWeightPercent: number;
}

/** Electric traction equipment on a locomotive. */
export interface LocoEquipment {
  /** Key into data/tractive-effort.json. */
  tractionCurveId: string;
  /** Key into data/tractive-effort.json (dynamic/regenerative brake). */
  dynamicBrakeCurveId: string;
  /** Maximum tractive effort at the rail, N (also the table's plateau). */
  maxTractiveEffortN: number;
  /** Continuous electrical power at the rail, W. */
  continuousPowerW: number;
  /** Maximum speed, km/h. */
  maxSpeedKph: number;
  /** Direct (independent) brake force at full application, N. */
  independentBrakeForceN: number;
  /** Hotel load + cooling + compressor average draw, W. */
  auxiliaryPowerW: number;
  /** Wheel-to-rail / inverter efficiency, 0..1. */
  driveEfficiency: number;
  /** Wheel diameter, m. */
  wheelDiameterM: number;
  /** Traction motor to axle gear ratio. */
  gearRatio: number;
  /** Motor pole pairs (for audio tone; physics uses gear ratio only). */
  motorPolePairs: number;
  /** True if traction is inhibited until the pantograph is raised and the MCB closed. */
  pantographRequired: boolean;
  /** Share of locomotive mass carried on driving axles, 0..1. */
  adhesionMassFraction: number;
}

export interface VehicleSpec {
  id: string;
  name: string;
  kind: 'locomotive' | 'coach';
  /** Tare mass, kg. */
  massKg: number;
  /** Body length over couplers, m. */
  lengthM: number;
  /**
   * Rotational inertia factor lambda: m_eff = lambda * m.
   * Derivation: lambda = 1 + (n_axles * I_wheel + I_motor * g_ratio^2) / (m * r^2).
   * 1.08 for the loco (4 powered axles + gearboxes), 1.04 for coaches.
   */
  rotationalInertiaFactor: number;
  axleCount: number;
  davis: DavisCoefficients;
  brake: BrakeEquipment;
  /** Maximum permitted speed of the vehicle, km/h. */
  maxSpeedKph: number;
  /** Rigid wheelbase (bogie centres), used by the curve-resistance formula, m. */
  rigidWheelbaseM: number;
  loco?: LocoEquipment;
}

export interface CurvePoint {
  speedKph: number;
  forceN: number;
}

/** A named lookup curve (tractive effort or dynamic brake force vs speed). */
export interface ForceCurve {
  id: string;
  description: string;
  points: CurvePoint[];
}

export type RailType = 'cwr' | 'jointed';

export interface TrackSection {
  type: 'straight' | 'curve';
  lengthM: number;
  /** Signed radius: positive = left-hand curve. Required for type 'curve'. */
  radiusM?: number;
  /** Clothoid transition length at each end, m. */
  transitionM?: number;
}

export interface ElevationNode {
  sM: number;
  yM: number;
}

export interface LimitChange {
  sM: number;
  limitKph: number;
  rail: RailType;
}

export interface StationData {
  id: string;
  name: string;
  /** Platform leading edge, m. */
  platformStartM: number;
  /** Platform trailing edge, m. */
  platformEndM: number;
  /** Stop board position for the train's leading end, m. */
  stopMarkM: number;
  isTerminus?: boolean;
  /** Scheduled dwell, s (informational for the timetable). */
  dwellS?: number;
}

export interface SignalData {
  id: string;
  name: string;
  sM: number;
  /** Signals that never clear (buffer stops, possession limits). */
  permanentDanger?: boolean;
}

export interface LevelCrossingData {
  id: string;
  sM: number;
  name: string;
}

export interface TunnelData {
  id: string;
  name: string;
  startM: number;
  endM: number;
}

export interface TracksideCameraData {
  sM: number;
  side: 'left' | 'right';
  /** Lateral distance from the track centreline, m. */
  offsetM: number;
  heightM: number;
}

export type SceneryKind =
  | 'stationBuilding'
  | 'goodsShed'
  | 'signalBox'
  | 'farmhouse'
  | 'barn'
  | 'depot'
  | 'footbridge'
  | 'overbridge'
  | 'relayCabin'
  | 'treeCluster';

export interface SceneryData {
  kind: SceneryKind;
  sM: number;
  side: 'left' | 'right';
  offsetM: number;
  /** Footprint, m. */
  widthM: number;
  depthM: number;
  heightM: number;
  rotationDeg?: number;
  /** For treeCluster: number of trees. */
  count?: number;
  seed?: number;
}

export interface RouteData {
  id: string;
  name: string;
  description: string;
  start: { xM: number; zM: number; headingRad: number };
  geometry: TrackSection[];
  elevation: ElevationNode[];
  limits: LimitChange[];
  stations: StationData[];
  signals: SignalData[];
  crossings: LevelCrossingData[];
  tunnels: TunnelData[];
  tracksideCameras: TracksideCameraData[];
  scenery: SceneryData[];
  /** Electrified throughout this route; OLE is rendered everywhere. */
  electrified: boolean;
}

export type WeatherId = 'clear' | 'rain' | 'fog' | 'night' | 'leaves';

export interface WeatherProfile {
  id: WeatherId;
  label: string;
  /**
   * Wheel/rail adhesion coefficient mu. Measured dry rail with clean wheels is
   * 0.30-0.40; rain washes the rail and halves it; leaf film can drop it to 0.10.
   */
  adhesionMu: number;
  /** Visibility distance for rendering, m. */
  visibilityM: number;
  /** Relative rain particle density, 0..1. */
  rainIntensity: number;
  /** Rail is polished and greasy: used for audio and HUD warnings. */
  lowAdhesionWarning: boolean;
}

export interface TsrData {
  startM: number;
  endM: number;
  limitKph: number;
  reason: string;
}

export interface LowAdhesionSection {
  startM: number;
  endM: number;
  /** Multiplier applied to the weather mu, 0..1. */
  muFactor: number;
  reason: string;
}

export interface TimetabledStop {
  stationId: string;
  /** Seconds after scenario start. */
  arriveS: number;
  /** Seconds after scenario start (arrive + dwell). */
  departS: number;
}

export interface HeldRoute {
  signalId: string;
  /** Scenario time window, s. */
  fromS: number;
  untilS: number;
  reason: string;
}

export interface OtherTraffic {
  /** Occupied block extent, m. */
  startM: number;
  endM: number;
  fromS: number;
  untilS: number;
  description: string;
}

export interface TutorialStep {
  id: string;
  text: string;
  hint?: string;
}

export interface DifficultyProfile {
  id: 'assisted' | 'standard' | 'expert';
  label: string;
  description: string;
  /** AWS and vigilance functional. */
  safetyEnabled: boolean;
  /** Overspeed leads to a penalty brake rather than a warning only. */
  overspeedEnforced: boolean;
  vigilanceIntervalS: number;
  awsPenaltyDelayS: number;
  /** Penalty brakes count against the score. */
  penaltyAffectsScore: boolean;
}

export type TimeOfDay = 'day' | 'dusk' | 'night';

export interface ScenarioDef {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  difficulty: DifficultyProfile['id'];
  weather: WeatherId;
  timeOfDay: TimeOfDay;
  coachCount: number;
  startStationId: string;
  stops: TimetabledStop[];
  tsrs: TsrData[];
  lowAdhesion: LowAdhesionSection[];
  heldRoutes: HeldRoute[];
  traffic: OtherTraffic[];
  /** Tutorial step order; the scenario engine evaluates predicates by id. */
  tutorial: TutorialStep[];
  /** Sim time at which the scenario ends if not otherwise completed, s. */
  maxDurationS: number;
  /** Reference traction energy for the efficiency score, kWh. */
  referenceEnergyKWh: number;
}

export interface ControlsState {
  /** Master controller target, 0..1. */
  master: number;
  /** Automatic (train) brake handle: 0 = release, 1 = full service. */
  autoBrake: number;
  /** Independent (locomotive) brake, 0..1. */
  independentBrake: number;
  /** Dynamic/regenerative brake, 0..1. */
  dynamicBrake: number;
  reverser: -1 | 0 | 1;
  pantographUp: boolean;
  mcbClosed: boolean;
  headlights: 0 | 1 | 2;
  wipersOn: boolean;
  horn: boolean;
  draSet: boolean;
}

export interface VehicleState {
  spec: VehicleSpec;
  /** Centre-of-vehicle position along the track spline, m. */
  sM: number;
  /** Longitudinal velocity, m/s (positive = direction of increasing s). */
  vMps: number;
  /** Longitudinal acceleration from the last integration step, m/s^2. */
  aMps2: number;
  brakePipePa: number;
  auxReservoirPa: number;
  brakeCylinderPa: number;
  independentCylinderPa: number;
  tractiveForceN: number;
  brakeForceN: number;
  dynamicBrakeForceN: number;
  resistanceN: number;
  gradeForceN: number;
  curveResistanceN: number;
  couplerFrontN: number;
  couplerRearN: number;
  /** Adhesion available at the wheel/rail contact for this car's braked mass, N. */
  adhesionAvailableN: number;
  /** Adhesion actually used (traction or braking), N. */
  adhesionUsedN: number;
  wheelSlip: boolean;
  wheelSlide: boolean;
  /** Effective rotational inertia factor used for this step. */
  inertiaFactor: number;
}

export type Aspect = 'clear' | 'caution' | 'danger';

export interface SignalState {
  def: SignalData;
  aspect: Aspect;
  routeSet: boolean;
  /** Block protected by this signal: [blockStartM, blockEndM). */
  blockStartM: number;
  blockEndM: number;
}

export type SimEvent =
  | { type: 'railJoint'; carIndex: number; sM: number; speedMps: number }
  | { type: 'brakeApply'; carIndex: number }
  | { type: 'brakeRelease'; carIndex: number }
  | { type: 'aws'; signalId: string; aspect: Aspect; restricting: boolean }
  | { type: 'signalPassed'; signalId: string; name: string; aspect: Aspect }
  | { type: 'wheelSlipStart' }
  | { type: 'wheelSlipEnd' }
  | { type: 'penalty'; reason: string }
  | { type: 'penaltyReset' }
  | { type: 'spad'; signalId: string; name: string }
  | { type: 'stopArrival'; stationId: string; errorM: number }
  | { type: 'departure'; stationId: string }
  | { type: 'stationCall'; stationId: string; name: string; distanceM: number }
  | { type: 'tunnelEnter' }
  | { type: 'tunnelExit' }
  | { type: 'crossing' }
  | { type: 'scenarioComplete'; reason: 'finished' | 'timeout' }
  | { type: 'overspeed' }
  | { type: 'lowAir' }
  | { type: 'milestone'; name: string };
