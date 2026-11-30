/**
 * SimWorld: the headless, deterministic simulation. No DOM, no Three.js, no timers.
 *
 * The presentation layer drives this with a fixed timestep accumulator; the world
 * itself never reads a clock, so a run can be replayed or tested exactly.
 *
 * Step order matters and is deliberate:
 *   1. brake pipe + reservoirs (pressure must respond before forces)
 *   2. traction controller and adhesion (force demands)
 *   3. longitudinal integration (couplers resolved from the pre-step positions)
 *   4. position-triggered events (AWS magnets, SPADs, joints) using the aspects that
 *      were displayed while approaching
 *   5. signalling occupancy update for the new positions
 *   6. safety (overspeed, vigilance, AWS timers)
 *   7. scenario / timetable / tutorial evaluation
 */

import {
  adhesionLimitN,
  brakeForceFromCylinderN,
  forceFromCurve,
  slippedTractionForceN,
} from './forces';
import {
  brakeHandleToPipePa,
  stepCarAirBrake,
  stepLocoBrakePipe,
} from './airbrake';
import {
  createConsist,
  integrateConsist,
  trainHeadM,
  trainTailM,
  type IntegrateOptions,
} from './consist';
import { clamp, lagAlpha, moveTowards } from './mathx';
import { SafetySystem } from './safety';
import { Scorer } from './scoring';
import { Signalling, summariseSignals, type SignalSummary } from './signalling';
import { INITIAL_CONTROLS, TUTORIAL_PREDICATES, type TutorialContext } from './scenario';
import { JOULES_PER_KWH, mpsToKph } from './units';
import type { Track } from './track';
import type {
  ControlsState,
  DifficultyProfile,
  ForceCurve,
  ScenarioDef,
  SignalState,
  SimEvent,
  StationData,
  TimetabledStop,
  TsrData,
  VehicleSpec,
  VehicleState,
  WeatherProfile,
} from './types';

export interface WorldDeps {
  track: Track;
  scenario: ScenarioDef;
  loco: VehicleSpec;
  coach: VehicleSpec;
  curves: Record<string, ForceCurve>;
  difficulty: DifficultyProfile;
  weather: WeatherProfile;
}

export interface TimetableStopState {
  def: TimetabledStop;
  station: StationData;
  arrived: boolean;
  departed: boolean;
  skipped: boolean;
  actualArrivalS: number | null;
  errorM: number | null;
  stoppedTimerS: number;
  completeTimerS: number;
}

export interface NextRestriction {
  limitKph: number;
  distanceM: number;
  reason: string;
  kind: 'tsr' | 'permanent' | 'none';
}

export interface NextStopInfo {
  stationId: string;
  name: string;
  distanceM: number;
  scheduledArrivalS: number;
  stopMarkM: number;
  errorM: number | null;
}

export interface BrakeSummary {
  brakePipePa: number;
  maxCylinderPa: number;
  locoIndependentPa: number;
  brakeForceN: number;
  brakeForcePercentOfTrainWeight: number;
  dynamicForceN: number;
  emergency: boolean;
  lowAir: boolean;
}

const DRAWGEAR_TICKET_M = 18.288; // one 60 ft rail length, jointed track only
const AWS_MAGNET_OFFSET_M = 190;
/**
 * Low-air warning threshold. The auxiliary reservoir is charged to 500 kPa; below
 * 420 kPa it can no longer deliver a full-service application. A triple valve can
 * never take the reservoir below the brake-pipe pressure, so a full-service
 * application cannot reach zero brakes — the reachable failure is a progressive
 * fade (33% after ten rapid applications here), which is what the real thing does.
 */
const LOW_AUX_RESERVOIR_PA = 420_000;

export class SimWorld {
  readonly track: Track;
  readonly scenario: ScenarioDef;
  readonly difficulty: DifficultyProfile;
  readonly weather: WeatherProfile;
  readonly cars: VehicleState[];
  readonly controls: ControlsState;
  readonly signalling: Signalling;
  readonly safety: SafetySystem;
  readonly scorer: Scorer;
  readonly timetable: TimetableStopState[];
  private readonly curves: Record<string, ForceCurve>;
  private readonly tutorialSteps: ScenarioDef['tutorial'];
  private readonly stopErrors = new Map<string, number>();

  timeS = 0;
  completed = false;
  completionReason: 'finished' | 'timeout' | null = null;
  tutorialIndex = 0;
  note = '';

  private brakePipeLocoPa = 500_000;
  private mainReservoirPressurePa = 800_000;
  private emergencyLatchS = 0;
  /** Post-emergency interlock: brakes cannot release until the pipe has recharged. */
  private emergencyRecoveryHold = false;
  private emergencyRecoveryTimerS = 0;
  private effectiveMaster = 0;
  private effectiveDynamic = 0;
  private slipSeverity = 0;
  private wheelSlipActive = false;
  private prevHeadM: number;
  private prevTunnel: boolean;
  private lastJointIndex: number[];
  private crossingPassed: boolean[];
  private awsTriggered = new Set<string>();
  private spadSignals = new Set<string>();
  private stationCallAnnounced = new Set<string>();
  private carBrakeApplied: boolean[];
  private lowAirWarned = false;
  private overspeedCooldownS = 0;
  private prevPenaltyActive = false;
  private energyUsedJ = 0;
  private energyRegenJ = 0;
  private events: SimEvent[] = [];
  private integrationOpts: IntegrateOptions;

  constructor(deps: WorldDeps) {
    this.track = deps.track;
    this.scenario = deps.scenario;
    this.difficulty = deps.difficulty;
    this.weather = deps.weather;
    this.curves = deps.curves;
    this.tutorialSteps = deps.scenario.tutorial;

    const startStation = this.track.stationById(deps.scenario.startStationId);
    if (!startStation) {
      throw new Error(`Scenario ${deps.scenario.id}: unknown start station ${deps.scenario.startStationId}`);
    }
    this.cars = createConsist(
      deps.loco,
      deps.coach,
      deps.scenario.coachCount,
      startStation.stopMarkM,
    );
    this.controls = { ...INITIAL_CONTROLS, independentBrake: 0 };
    this.signalling = new Signalling(this.track);
    this.safety = new SafetySystem({
      enabled: deps.difficulty.safetyEnabled,
      vigilanceIntervalS: deps.difficulty.vigilanceIntervalS,
      awsPenaltyDelayS: deps.difficulty.awsPenaltyDelayS,
      overspeedEnforced: deps.difficulty.overspeedEnforced,
    });
    this.scorer = new Scorer(
      deps.scenario.stops,
      new Map(this.track.stations.map((s) => [s.id, s.name])),
    );
    this.timetable = deps.scenario.stops.map((def) => {
      const station = this.track.stationById(def.stationId);
      if (!station) throw new Error(`Unknown station in timetable: ${def.stationId}`);
      return {
        def,
        station,
        arrived: false,
        departed: false,
        skipped: false,
        actualArrivalS: null,
        errorM: null,
        stoppedTimerS: 0,
        completeTimerS: 0,
      };
    });

    const head = trainHeadM(this.cars);
    this.prevHeadM = head;
    this.prevTunnel = this.track.tunnelAt(head);
    this.lastJointIndex = this.cars.map((car) => Math.floor(car.sM / DRAWGEAR_TICKET_M));
    this.crossingPassed = this.track.crossings.map(() => false);
    this.carBrakeApplied = this.cars.map(() => false);
    this.integrationOpts = { dtS: 1 / 240, muWeather: this.weather.adhesionMu, muFactors: new Map() };
    this.refreshSignalling();
    this.emitInitialStationCall();
  }

  // ---------------------------------------------------------------------------
  // Public control surface
  // ---------------------------------------------------------------------------

  setControl<K extends keyof ControlsState>(key: K, value: ControlsState[K]): void {
    this.controls[key] = value;
  }

  setControls(partial: Partial<ControlsState>): void {
    Object.assign(this.controls, partial);
  }

  /**
   * Put the automatic brake into a stable full-service state before the first step,
   * as a train stabled with the brakes on. Without this the cylinders charge over
   * the first seconds and the train rolls back from a standing start on a grade.
   */
  applyParkingBrake(): void {
    const pipePa = brakeHandleToPipePa(this.controls.autoBrake);
    const startPipePa = 500_000;
    this.brakePipeLocoPa = pipePa;
    for (const car of this.cars) {
      const ratio = car.spec.brake.cylinderM3 / car.spec.brake.auxReservoirM3;
      const cylinderPa =
        Math.max(0, startPipePa - pipePa) / Math.max(0.05, 1 + ratio);
      car.brakePipePa = pipePa;
      car.brakeCylinderPa = cylinderPa;
      car.auxReservoirPa = startPipePa - cylinderPa * ratio;
      car.independentCylinderPa = this.controls.independentBrake * 420_000;
    }
    this.cars[0].brakePipePa = pipePa;
  }

  /** Emergency brake: a full pipe dump that latches for 4 s. */
  triggerEmergency(): void {
    this.emergencyLatchS = Math.max(this.emergencyLatchS, 4);
    this.beginEmergencyRecovery();
  }

  /**
   * Release a safety-induced emergency hold immediately. Used when the driver
   * switches safety systems off: the penalty is gone, so the pipe may recharge
   * at its normal rate. The brakes still release physically as pressure builds.
   */
  releaseSafetyHold(): void {
    this.emergencyLatchS = 0;
    this.emergencyRecoveryHold = false;
    this.emergencyRecoveryTimerS = 0;
  }

  private beginEmergencyRecovery(): void {
    this.emergencyRecoveryHold = true;
    // Real brake systems require a full brake-pipe recharge cycle after an
    // emergency application. 35 s is the authored interlock; it is longer than
    // a normal release and is shown on the HUD while it runs.
    this.emergencyRecoveryTimerS = 35;
  }

  acknowledgeAws(): boolean {
    return this.safety.acknowledge();
  }

  resetVigilance(): void {
    this.safety.resetVigilance();
  }

  resetPenalty(): boolean {
    const reset = this.safety.tryResetPenalty(this.cars[0].vMps);
    if (reset) this.events.push({ type: 'penaltyReset' });
    return reset;
  }

  drainEvents(): SimEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  // ---------------------------------------------------------------------------
  // Main step
  // ---------------------------------------------------------------------------

  step(dtS: number): void {
    if (this.completed || dtS <= 0) return;
    this.timeS += dtS;
    this.emergencyLatchS = Math.max(0, this.emergencyLatchS - dtS);
    this.overspeedCooldownS = Math.max(0, this.overspeedCooldownS - dtS);

    this.updateBrakeSystem(dtS);
    this.updateTraction(dtS);
    this.integrate(dtS);

    this.updatePositionEvents();
    this.refreshSignalling();
    this.updateSafety(dtS);
    this.updateScenario(dtS);
    this.updateEnergy(dtS);

    const penalty = this.safety.penaltyActive;
    if (penalty && !this.prevPenaltyActive) {
      this.events.push({ type: 'penalty', reason: this.safety.penaltyReason });
      this.scorer.recordPenalty(this.safety.penaltyReason, this.difficulty.penaltyAffectsScore);
    }
    this.prevPenaltyActive = penalty;
  }

  private updateBrakeSystem(dtS: number): void {
    const emergency = this.emergencyLatchS > 0 || this.safety.penaltyActive;
    if (emergency && this.brakePipeLocoPa < 250_000) this.beginEmergencyRecovery();
    if (this.emergencyRecoveryHold) {
      this.emergencyRecoveryTimerS = Math.max(0, this.emergencyRecoveryTimerS - dtS);
      const recharged =
        this.brakePipeLocoPa > 490_000 &&
        this.cars.every((car) => car.auxReservoirPa > 485_000);
      if (this.emergencyRecoveryTimerS <= 0 && recharged) this.emergencyRecoveryHold = false;
    }
    const targetPa = emergency ? 0 : brakeHandleToPipePa(this.controls.autoBrake);
    this.brakePipeLocoPa = stepLocoBrakePipe(this.brakePipeLocoPa, targetPa, dtS);
    this.cars[0].brakePipePa = this.brakePipeLocoPa;
    this.cars[0].independentCylinderPa +=
      (this.controls.independentBrake * 420_000 - this.cars[0].independentCylinderPa) *
      lagAlpha(dtS, 0.35);

    // The locomotive has its own auxiliary reservoir and triple valve too: it is
    // not exempt from the automatic brake, it simply sits at the head of the pipe.
    const locoAuxBeforePa = this.cars[0].auxReservoirPa;
    const locoAir = stepCarAirBrake(
      this.cars[0].spec,
      this.cars[0],
      this.brakePipeLocoPa,
      dtS,
      emergency,
      this.emergencyRecoveryHold,
    );
    this.emitBrakeEvents(0, locoAir.applied, locoAir.released);

    let rechargePaM3 =
      Math.max(0, this.cars[0].auxReservoirPa - locoAuxBeforePa) *
      this.cars[0].spec.brake.auxReservoirM3;
    for (let i = 1; i < this.cars.length; i++) {
      const car = this.cars[i];
      const beforeAux = car.auxReservoirPa;
      const update = stepCarAirBrake(
        car.spec,
        car,
        this.cars[i - 1].brakePipePa,
        dtS,
        emergency,
        this.emergencyRecoveryHold,
      );
      rechargePaM3 += Math.max(0, car.auxReservoirPa - beforeAux) * car.spec.brake.auxReservoirM3;
      this.emitBrakeEvents(i, update.applied, update.released);
    }
    // Lumped main reservoir: compressor with a governor, drain from reservoir recharge.
    const mrDrain = rechargePaM3 / 0.9; // 900 L main reservoir
    if (this.mainReservoirPressurePa < 790_000) this.mainReservoirPressurePa += 3_500 * dtS;
    this.mainReservoirPressurePa = clamp(this.mainReservoirPressurePa - mrDrain, 0, 900_000);

    const lowAir = this.cars.some((car) => car.auxReservoirPa < LOW_AUX_RESERVOIR_PA);
    if (lowAir && !this.lowAirWarned) {
      this.lowAirWarned = true;
      this.events.push({ type: 'lowAir' });
    }
    if (!lowAir) this.lowAirWarned = false;
  }

  private emitBrakeEvents(carIndex: number, applied: boolean, released: boolean): void {
    const car = this.cars[carIndex];
    const isApplied = car.brakeCylinderPa > 25_000;
    if (isApplied && !this.carBrakeApplied[carIndex]) {
      this.events.push({ type: 'brakeApply', carIndex });
    }
    if (!isApplied && this.carBrakeApplied[carIndex]) {
      this.events.push({ type: 'brakeRelease', carIndex });
    }
    if (applied || released) this.carBrakeApplied[carIndex] = isApplied;
  }

  private updateTraction(dtS: number): void {
    const loco = this.cars[0];
    const equipment = loco.spec.loco;
    if (!equipment) {
      loco.tractiveForceN = 0;
      return;
    }
    const tractionCurve = this.curves[equipment.tractionCurveId];
    if (!tractionCurve) throw new Error(`Missing traction curve ${equipment.tractionCurveId}`);

    const supplyOk =
      !equipment.pantographRequired || (this.controls.pantographUp && this.controls.mcbClosed);
    const cut = this.safety.penaltyActive || this.emergencyLatchS > 0;
    const canPower = supplyOk && !cut && this.controls.reverser !== 0;
    const targetMaster = canPower ? clamp(this.controls.master, 0, 1) : 0;
    // Jerk limit: full handle travel in ~1.4 s, then the equipment's own ramp.
    this.effectiveMaster = moveTowards(this.effectiveMaster, targetMaster, dtS * 0.72);

    const speedKph = Math.abs(loco.vMps) * 3.6;
    let demandN = forceFromCurve(tractionCurve.points, loco.vMps) * this.effectiveMaster;
    if (speedKph > equipment.maxSpeedKph + 0.5) demandN = 0;
    if (this.controls.reverser < 0) demandN = Math.min(demandN, 60_000);

    const mu = this.muAt(loco.sM);
    const adhesionN = adhesionLimitN(
      loco.spec.massKg,
      mu,
      equipment.adhesionMassFraction,
    );
    const slipping = demandN > adhesionN * 1.001;
    if (slipping) {
      this.slipSeverity = clamp(demandN / Math.max(adhesionN, 1) - 1, 0, 1);
    } else if (demandN < adhesionN * 0.9) {
      this.slipSeverity = 0;
    }
    if (slipping && !this.wheelSlipActive) {
      this.wheelSlipActive = true;
      this.events.push({ type: 'wheelSlipStart' });
    } else if (!slipping && this.wheelSlipActive) {
      this.wheelSlipActive = false;
      this.events.push({ type: 'wheelSlipEnd' });
    }
    const railForceN =
      slipping && adhesionN > 0
        ? slippedTractionForceN(adhesionN, this.slipSeverity, this.timeS)
        : demandN;
    loco.tractiveForceN = railForceN * (this.controls.reverser < 0 ? -1 : 1);
    loco.wheelSlip = slipping;

    // Dynamic / regenerative brake.
    const dynCurve = this.curves[equipment.dynamicBrakeCurveId];
    this.effectiveDynamic = moveTowards(this.effectiveDynamic, clamp(this.controls.dynamicBrake, 0, 1), dtS * 1.4);
    loco.dynamicBrakeForceN = dynCurve
      ? forceFromCurve(dynCurve.points, loco.vMps) * this.effectiveDynamic
      : 0;
  }

  private integrate(dtS: number): void {
    const muFactors = new Map<number, number>();
    for (let i = 0; i < this.cars.length; i++) {
      muFactors.set(i, this.lowAdhesionFactorAt(this.cars[i].sM));
    }
    this.integrationOpts = {
      dtS,
      muWeather: this.weather.adhesionMu,
      muFactors,
    };
    integrateConsist(this.cars, this.track, this.integrationOpts);
    for (const car of this.cars) car.sM = clamp(car.sM, 0, this.track.lengthM);
    // Recompute the loco's adhesion display values with the same mu used in the step.
    const loco = this.cars[0];
    const mu = this.muAt(loco.sM);
    loco.adhesionAvailableN = adhesionLimitN(
      loco.spec.massKg,
      mu,
      loco.spec.loco?.adhesionMassFraction ?? 1,
    );
  }

  private refreshSignalling(): void {
    const head = trainHeadM(this.cars);
    const tail = trainTailM(this.cars);
    const held = new Set<string>();
    for (const route of this.scenario.heldRoutes) {
      if (this.timeS >= route.fromS && this.timeS <= route.untilS) held.add(route.signalId);
    }
    const traffic = this.scenario.traffic
      .filter((t) => this.timeS >= t.fromS && this.timeS <= t.untilS)
      .map((t) => ({ startM: t.startM, endM: t.endM }));
    this.signalling.update(head, tail, traffic, held);
  }

  private updateSafety(dtS: number): void {
    const limitKph = this.effectiveLimitKph();
    const signature = [
      this.controls.master,
      this.controls.autoBrake,
      this.controls.independentBrake,
      this.controls.dynamicBrake,
      this.controls.reverser,
      this.controls.pantographUp ? 1 : 0,
      this.controls.mcbClosed ? 1 : 0,
      this.controls.headlights,
      this.controls.wipersOn ? 1 : 0,
      this.controls.draSet ? 1 : 0,
    ]
      .map((v) => (typeof v === 'number' ? v.toFixed(3) : v))
      .join('|');
    this.safety.update({
      speedMps: this.cars[0].vMps,
      limitMps: limitKph / 3.6,
      controlSignature: signature,
      dtS,
    });

    if (this.controls.draSet && Math.abs(this.cars[0].vMps) > 0.5) {
      this.safety.applyPenalty('Driver reminder appliance set with train moving');
    }

    if (mpsToKph(this.cars[0].vMps) > limitKph + 5 && this.overspeedCooldownS <= 0) {
      this.overspeedCooldownS = 10;
      this.scorer.recordOverspeed();
      this.events.push({ type: 'overspeed' });
    }
  }

  private updatePositionEvents(): void {
    const head = trainHeadM(this.cars);
    const prev = this.prevHeadM;

    // AWS magnets sit 190 m before each signal and are approached once.
    for (const sig of this.signalling.signals) {
      const magnetM = sig.def.sM - AWS_MAGNET_OFFSET_M;
      if (magnetM > 0 && prev < magnetM && head >= magnetM && !this.awsTriggered.has(sig.def.id)) {
        this.awsTriggered.add(sig.def.id);
        const restricting = sig.aspect !== 'clear';
        this.events.push({
          type: 'aws',
          signalId: sig.def.id,
          aspect: sig.aspect,
          restricting,
        });
        this.safety.triggerAws(sig.def.id, sig.aspect);
      }
    }

    // SPAD: uses the aspects displayed while approaching (pre-move signalling state).
    for (const sig of this.signalling.signals) {
      if (prev < sig.def.sM && head >= sig.def.sM && sig.aspect === 'danger' && !this.spadSignals.has(sig.def.id)) {
        this.spadSignals.add(sig.def.id);
        this.events.push({ type: 'spad', signalId: sig.def.id, name: sig.def.name });
        this.scorer.recordSpad(sig.def.name);
        this.safety.applyPenalty('Signal passed at danger');
      }
      if (prev < sig.def.sM && head >= sig.def.sM) {
        this.events.push({
          type: 'signalPassed',
          signalId: sig.def.id,
          name: sig.def.name,
          aspect: sig.aspect,
        });
      }
    }

    // Rail joints: a distance event, so clatter always matches ground speed.
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (!this.track.isJointedAt(car.sM) || Math.abs(car.vMps) < 0.4) continue;
      const jointIndex = Math.floor(car.sM / DRAWGEAR_TICKET_M);
      if (jointIndex !== this.lastJointIndex[i]) {
        this.lastJointIndex[i] = jointIndex;
        this.events.push({ type: 'railJoint', carIndex: i, sM: car.sM, speedMps: car.vMps });
      }
    }

    const inTunnel = this.track.tunnelAt(head);
    if (inTunnel !== this.prevTunnel) {
      this.prevTunnel = inTunnel;
      this.events.push({ type: inTunnel ? 'tunnelEnter' : 'tunnelExit' });
    }

    for (let i = 0; i < this.track.crossings.length; i++) {
      const crossing = this.track.crossings[i];
      if (!this.crossingPassed[i] && prev < crossing.sM && head >= crossing.sM) {
        this.crossingPassed[i] = true;
        this.events.push({ type: 'crossing' });
      }
    }

    const nextStop = this.timetable.find((t) => !t.arrived && !t.skipped);
    if (nextStop && !this.stationCallAnnounced.has(nextStop.station.id)) {
      const distance = nextStop.station.stopMarkM - head;
      if (distance < 1500 && distance > 0) {
        this.stationCallAnnounced.add(nextStop.station.id);
        this.events.push({
          type: 'stationCall',
          stationId: nextStop.station.id,
          name: nextStop.station.name,
          distanceM: distance,
        });
      }
    }

    this.prevHeadM = head;
  }

  private updateScenario(dtS: number): void {
    const head = trainHeadM(this.cars);
    const speed = this.cars[0].vMps;

    for (const stop of this.timetable) {
      if (stop.arrived && !stop.departed && Math.abs(speed) > 0.5) {
        stop.departed = true;
        this.events.push({ type: 'departure', stationId: stop.station.id });
      }
      if (stop.arrived || stop.skipped) continue;
      const withinPlatform =
        head >= stop.station.platformStartM - 30 && head <= stop.station.platformEndM + 20;
      if (Math.abs(speed) < 0.05 && withinPlatform) {
        stop.stoppedTimerS += dtS;
        if (stop.stoppedTimerS >= 1.5) {
          stop.arrived = true;
          stop.actualArrivalS = this.timeS;
          stop.errorM = head - stop.station.stopMarkM;
          this.stopErrors.set(stop.station.id, stop.errorM);
          this.scorer.recordStop(
            stop.station.id,
            stop.def.arriveS,
            this.timeS,
            stop.errorM,
          );
          this.events.push({
            type: 'stopArrival',
            stationId: stop.station.id,
            errorM: stop.errorM,
          });
        }
      } else {
        stop.stoppedTimerS = 0;
      }
      if (!stop.arrived && head > stop.station.stopMarkM + 45 && speed > 1) {
        stop.skipped = true;
        this.scorer.recordStop(stop.station.id, stop.def.arriveS, null, null);
      }
    }

    // Tutorial progress.
    if (this.tutorialSteps.length > 0 && this.tutorialIndex < this.tutorialSteps.length) {
      const step = this.tutorialSteps[this.tutorialIndex];
      const predicate = TUTORIAL_PREDICATES[step.id];
      const ctx: TutorialContext = {
        speedMps: speed,
        headM: head,
        controls: this.controls,
        brakePipePa: this.brakePipeLocoPa,
        stopErrors: this.stopErrors,
        completed: this.completed,
      };
      if (predicate && predicate(ctx)) {
        this.tutorialIndex += 1;
        if (this.tutorialIndex >= this.tutorialSteps.length) {
          this.complete('finished');
          return;
        }
      }
    }

    // Service completion: all calls made and stopped at the final stop mark.
    const last = this.timetable[this.timetable.length - 1];
    if (last && last.arrived && Math.abs(speed) < 0.05) {
      last.completeTimerS += dtS;
      if (last.completeTimerS >= 2) {
        this.complete('finished');
        return;
      }
    }

    if (this.timeS >= this.scenario.maxDurationS) {
      this.complete('timeout');
    }
  }

  private complete(reason: 'finished' | 'timeout'): void {
    if (this.completed) return;
    this.completed = true;
    this.completionReason = reason;
    this.scorer.setEnergy(this.energyUsedJ / JOULES_PER_KWH, this.energyRegenJ / JOULES_PER_KWH);
    this.scorer.finalise(this.scenario.referenceEnergyKWh);
    this.events.push({ type: 'scenarioComplete', reason });
  }

  private updateEnergy(dtS: number): void {
    const loco = this.cars[0];
    const equipment = loco.spec.loco;
    if (!equipment) return;
    const supplyOk =
      !equipment.pantographRequired || (this.controls.pantographUp && this.controls.mcbClosed);
    const tractionPowerW = Math.abs(loco.tractiveForceN) * Math.abs(loco.vMps);
    this.energyUsedJ +=
      (tractionPowerW / Math.max(0.5, equipment.driveEfficiency) +
        (supplyOk ? equipment.auxiliaryPowerW : 0)) *
      dtS;
    this.energyRegenJ += Math.abs(loco.dynamicBrakeForceN) * Math.abs(loco.vMps) * 0.65 * dtS;
  }

  private emitInitialStationCall(): void {
    const first = this.timetable[0];
    if (first && this.tutorialSteps.length === 0) {
      this.events.push({
        type: 'stationCall',
        stationId: first.station.id,
        name: first.station.name,
        distanceM: Math.max(0, first.station.stopMarkM - trainHeadM(this.cars)),
      });
      this.stationCallAnnounced.add(first.station.id);
    }
  }

  // ---------------------------------------------------------------------------
  // Queries for the presentation layer
  // ---------------------------------------------------------------------------

  get headM(): number {
    return trainHeadM(this.cars);
  }

  get tailM(): number {
    return trainTailM(this.cars);
  }

  get speedMps(): number {
    return this.cars[0].vMps;
  }

  get speedKph(): number {
    return mpsToKph(this.cars[0].vMps);
  }

  get loco(): VehicleState {
    return this.cars[0];
  }

  get brakePipePa(): number {
    return this.brakePipeLocoPa;
  }

  get mainReservoirPa(): number {
    return this.mainReservoirPressurePa;
  }

  get notch(): number {
    return Math.round(this.effectiveMaster * 8);
  }

  get effectiveMasterValue(): number {
    return this.effectiveMaster;
  }

  get effectiveDynamicValue(): number {
    return this.effectiveDynamic;
  }

  get wheelSlip(): boolean {
    return this.wheelSlipActive;
  }

  get slipRatio(): number {
    return this.slipSeverity;
  }

  get emergencyRecoveryActive(): boolean {
    return this.emergencyRecoveryHold;
  }

  get emergencyActive(): boolean {
    return this.emergencyLatchS > 0 || this.safety.penaltyActive;
  }

  get penaltyActive(): boolean {
    return this.safety.penaltyActive;
  }

  get energyUsedKWh(): number {
    return this.energyUsedJ / JOULES_PER_KWH;
  }

  get energyRegenKWh(): number {
    return this.energyRegenJ / JOULES_PER_KWH;
  }

  muAt(sM: number): number {
    return this.weather.adhesionMu * this.lowAdhesionFactorAt(sM);
  }

  lowAdhesionFactorAt(sM: number): number {
    for (const section of this.scenario.lowAdhesion) {
      if (sM >= section.startM && sM <= section.endM) return section.muFactor;
    }
    return 1;
  }

  activeTsrAt(sM: number): TsrData | null {
    for (const tsr of this.scenario.tsrs) {
      if (sM >= tsr.startM && sM <= tsr.endM) return tsr;
    }
    return null;
  }

  effectiveLimitKph(): number {
    const head = this.headM;
    let limit = this.track.limitAt(head);
    const tsr = this.activeTsrAt(head);
    if (tsr) limit = Math.min(limit, tsr.limitKph);
    return limit;
  }

  nextRestriction(): NextRestriction {
    const head = this.headM;
    const active = this.activeTsrAt(head);
    if (active) {
      return {
        limitKph: active.limitKph,
        distanceM: 0,
        reason: active.reason,
        kind: 'tsr',
      };
    }
    let best: NextRestriction = { limitKph: 0, distanceM: Infinity, reason: '', kind: 'none' };
    for (const tsr of this.scenario.tsrs) {
      if (tsr.startM > head) {
        const d = tsr.startM - head;
        if (d < best.distanceM) best = { limitKph: tsr.limitKph, distanceM: d, reason: tsr.reason, kind: 'tsr' };
      }
    }
    const change = this.track.nextLimitChangeAhead(head);
    if (change) {
      const d = change.sM - head;
      if (d < best.distanceM) {
        best = {
          limitKph: change.limitKph,
          distanceM: d,
          reason: `Line speed ${change.limitKph} km/h`,
          kind: 'permanent',
        };
      }
    }
    return best;
  }

  nextStopInfo(): NextStopInfo | null {
    const next = this.timetable.find((t) => !t.arrived && !t.skipped);
    if (!next) return null;
    return {
      stationId: next.station.id,
      name: next.station.name,
      distanceM: next.station.stopMarkM - this.headM,
      scheduledArrivalS: next.def.arriveS,
      stopMarkM: next.station.stopMarkM,
      errorM: next.errorM,
    };
  }

  signalSummaries(count = 3): SignalSummary[] {
    return summariseSignals(this.signalling.signals, this.headM, count);
  }

  nextSignal(): SignalState | undefined {
    return this.signalling.nextSignalAhead(this.headM);
  }

  brakeSummary(): BrakeSummary {
    // The driver feels the highest brake cylinder on the train, whether it is fed
    // by the automatic valve or by the independent locomotive brake. Reporting
    // only the automatic cylinder hides Q/E entirely.
    const maxCylinder = Math.max(
      ...this.cars.map((c) => Math.max(c.brakeCylinderPa, c.independentCylinderPa)),
      0,
    );
    const totalBrake = this.cars.reduce((s, c) => s + c.brakeForceN, 0);
    const weight = this.cars.reduce((s, c) => s + c.spec.massKg, 0) * 9.80665;
    return {
      brakePipePa: this.brakePipeLocoPa,
      maxCylinderPa: maxCylinder,
      locoIndependentPa: this.cars[0].independentCylinderPa,
      brakeForceN: totalBrake,
      brakeForcePercentOfTrainWeight: weight > 0 ? (totalBrake / weight) * 100 : 0,
      dynamicForceN: this.cars[0].dynamicBrakeForceN,
      emergency: this.emergencyActive,
      lowAir: this.cars.some((c) => c.auxReservoirPa < LOW_AUX_RESERVOIR_PA),
    };
  }

  tutorialPrompt(): { index: number; total: number; text: string; hint?: string } | null {
    if (this.tutorialSteps.length === 0) return null;
    const step = this.tutorialSteps[Math.min(this.tutorialIndex, this.tutorialSteps.length - 1)];
    if (!step || this.tutorialIndex >= this.tutorialSteps.length) return null;
    return {
      index: this.tutorialIndex,
      total: this.tutorialSteps.length,
      text: step.text,
      hint: step.hint,
    };
  }

  finalScore() {
    return this.completed ? this.scorer.finalise(this.scenario.referenceEnergyKWh) : null;
  }

  liveScore() {
    return this.scorer.finalise(this.scenario.referenceEnergyKWh);
  }

  stationStopError(stationId: string): number | null {
    return this.stopErrors.get(stationId) ?? null;
  }

  /** Next scheduled event for the HUD's "distance to next event" line. */
  nextEvent(): { label: string; distanceM: number } | null {
    const head = this.headM;
    const candidates: { label: string; distanceM: number }[] = [];
    const stop = this.nextStopInfo();
    if (stop && stop.distanceM >= 0) {
      candidates.push({ label: `Stop: ${stop.name}`, distanceM: stop.distanceM });
    }
    const signal = this.nextSignal();
    if (signal) {
      candidates.push({ label: `Signal ${signal.def.name}`, distanceM: signal.def.sM - head });
    }
    const limit = this.nextRestriction();
    if (Number.isFinite(limit.distanceM) && limit.kind !== 'none') {
      candidates.push({ label: limit.reason, distanceM: limit.distanceM });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.distanceM - b.distanceM);
    return candidates[0];
  }

  // ---------------------------------------------------------------------------
  // Save / resume
  // ---------------------------------------------------------------------------

  exportSave() {
    return {
      version: 1 as const,
      scenarioId: this.scenario.id,
      savedAtIso: new Date().toISOString(),
      timeS: this.timeS,
      completed: this.completed,
      completionReason: this.completionReason,
      tutorialIndex: this.tutorialIndex,
      controls: { ...this.controls },
      brakePipeLocoPa: this.brakePipeLocoPa,
      mainReservoirPa: this.mainReservoirPressurePa,
      emergencyLatchS: this.emergencyLatchS,
      emergencyRecoveryHold: this.emergencyRecoveryHold,
      emergencyRecoveryTimerS: this.emergencyRecoveryTimerS,
      effectiveMaster: this.effectiveMaster,
      effectiveDynamic: this.effectiveDynamic,
      slipSeverity: this.slipSeverity,
      wheelSlipActive: this.wheelSlipActive,
      energyUsedJ: this.energyUsedJ,
      energyRegenJ: this.energyRegenJ,
      cars: this.cars.map((c) => ({
        sM: c.sM,
        vMps: c.vMps,
        brakePipePa: c.brakePipePa,
        auxReservoirPa: c.auxReservoirPa,
        brakeCylinderPa: c.brakeCylinderPa,
        independentCylinderPa: c.independentCylinderPa,
      })),
      timetable: this.timetable.map((t) => ({
        stationId: t.station.id,
        arrived: t.arrived,
        departed: t.departed,
        skipped: t.skipped,
        actualArrivalS: t.actualArrivalS,
        errorM: t.errorM,
      })),
      safety: {
        vigilanceRemainingS: this.safety.vigilanceRemainingS,
        penaltyActive: this.safety.penaltyActive,
        penaltyReason: this.safety.penaltyReason,
      },
      score: {
        overspeedEvents: this.scorer.overspeedEvents,
        spads: this.scorer.spads,
        penaltyBrakes: this.scorer.penaltyBrakes,
        stations: this.scorer.results.map((r) => ({
          stationId: r.stationId,
          scheduledArrivalS: r.scheduledArrivalS,
          actualArrivalS: r.actualArrivalS,
          errorM: r.errorM,
        })),
      },
    };
  }

  importSave(save: ReturnType<SimWorld['exportSave']>): void {
    this.timeS = save.timeS;
    this.completed = save.completed;
    this.completionReason = save.completionReason;
    this.tutorialIndex = save.tutorialIndex;
    Object.assign(this.controls, save.controls);
    this.brakePipeLocoPa = save.brakePipeLocoPa;
    this.mainReservoirPressurePa = save.mainReservoirPa;
    this.emergencyLatchS = save.emergencyLatchS;
    this.emergencyRecoveryHold = save.emergencyRecoveryHold;
    this.emergencyRecoveryTimerS = save.emergencyRecoveryTimerS;
    this.effectiveMaster = save.effectiveMaster;
    this.effectiveDynamic = save.effectiveDynamic;
    this.slipSeverity = save.slipSeverity;
    this.wheelSlipActive = save.wheelSlipActive;
    this.energyUsedJ = save.energyUsedJ;
    this.energyRegenJ = save.energyRegenJ;
    save.cars.forEach((c, i) => {
      const car = this.cars[i];
      if (!car) return;
      car.sM = c.sM;
      car.vMps = c.vMps;
      car.brakePipePa = c.brakePipePa;
      car.auxReservoirPa = c.auxReservoirPa;
      car.brakeCylinderPa = c.brakeCylinderPa;
      car.independentCylinderPa = c.independentCylinderPa;
    });
    this.prevHeadM = trainHeadM(this.cars);
    this.safety.penaltyActive = save.safety.penaltyActive;
    this.safety.penaltyReason = save.safety.penaltyReason;
    this.safety.vigilanceRemainingS = save.safety.vigilanceRemainingS;
    this.timetable.forEach((t) => {
      const saved = save.timetable.find((s) => s.stationId === t.station.id);
      if (!saved) return;
      t.arrived = saved.arrived;
      t.departed = saved.departed;
      t.skipped = saved.skipped;
      t.actualArrivalS = saved.actualArrivalS;
      t.errorM = saved.errorM;
      if (saved.errorM !== null) this.stopErrors.set(t.station.id, saved.errorM);
    });
    this.scorer.overspeedEvents = save.score.overspeedEvents;
    this.scorer.spads = save.score.spads;
    this.scorer.penaltyBrakes = save.score.penaltyBrakes;
    for (const station of save.score.stations) {
      this.scorer.recordStop(
        station.stationId,
        station.scheduledArrivalS,
        station.actualArrivalS,
        station.errorM,
      );
    }
    // A completed save has already been finalised; restore the energy that the
    // results panel reports so a resumed run does not show a zero-energy summary.
    this.scorer.setEnergy(this.energyUsedJ / JOULES_PER_KWH, this.energyRegenJ / JOULES_PER_KWH);
    this.refreshSignalling();
  }

  /**
   * Test / debug helper: place the leading end of the train at a position with a
   * given speed. Resets the approach-trigger state so magnets and signals that are
   * now behind the train do not fire.
   */
  placeTrainAt(headM: number, speedMps = 0): void {
    let front = headM;
    for (const car of this.cars) {
      car.sM = front - car.spec.lengthM / 2;
      car.vMps = speedMps;
      front -= car.spec.lengthM;
    }
    this.prevHeadM = headM;
    this.prevTunnel = this.track.tunnelAt(headM);
    this.lastJointIndex = this.cars.map((car) => Math.floor(car.sM / DRAWGEAR_TICKET_M));
    this.awsTriggered.clear();
    this.spadSignals.clear();
    this.crossingPassed = this.track.crossings.map((c) => headM > c.sM);
    this.refreshSignalling();
  }

  /** Full per-car debug snapshot for the physics overlay. */
  debugCars() {
    return this.cars.map((car, index) => ({
      index,
      name: car.spec.name,
      sM: car.sM,
      vMps: car.vMps,
      brakePipePa: car.brakePipePa,
      auxReservoirPa: car.auxReservoirPa,
      brakeCylinderPa: car.brakeCylinderPa,
      independentCylinderPa: car.independentCylinderPa,
      brakeForceN: car.brakeForceN,
      tractiveForceN: car.tractiveForceN,
      couplerFrontN: car.couplerFrontN,
      couplerRearN: car.couplerRearN,
      adhesionAvailableN: car.adhesionAvailableN,
      adhesionUsedN: car.adhesionUsedN,
      wheelSlip: car.wheelSlip,
      wheelSlide: car.wheelSlide,
      inertiaFactor: car.spec.rotationalInertiaFactor,
    }));
  }

  /** Brake cylinder pressure at full service without depletion, for the debug panel. */
  nominalFullServiceForceN(): number {
    return this.cars.reduce((sum, car) => {
      return sum + brakeForceFromCylinderN(car.spec, car.spec.brake.referenceCylinderPa);
    }, 0);
  }
}
