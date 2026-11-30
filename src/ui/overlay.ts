/**
 * HUD, menus, results and the physics debug overlay. Pure DOM: no Three.js state
 * is read here beyond what the simulation exposes.
 */

import { SCENARIOS, DIFFICULTIES, WEATHER } from '../sim/scenario';
import type { DifficultyProfile, ScenarioDef, WeatherId } from '../sim/types';
import type { SimWorld } from '../sim/world';
import type { CameraMode } from '../render/view';
import type { Quality } from '../render/environment';
import { clamp } from '../sim/mathx';

export interface Settings {
  difficulty: DifficultyProfile['id'];
  safety: boolean;
  overspeedEnforced: boolean;
  vigilanceIntervalS: number;
  masterVolume: number;
  ambienceVolume: number;
  quality: Quality;
  renderScale: number;
  weatherOverride: WeatherId | 'scenario';
}

export interface OverlayCallbacks {
  onStart: (scenarioId: string, settings: Settings) => void;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
  onSave: () => void;
  onLoad: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onSettingsChange: (settings: Settings) => void;
  onResetPenalty: () => void;
  onCamera: (mode: CameraMode) => void;
}

export interface Telemetry {
  fps: number;
  simMs: number;
  drawCalls: number;
  triangles: number;
  cameraMode: CameraMode;
}

export interface HudEvent {
  kind: 'toast' | 'banner' | 'stationCall';
  text: string;
  sub?: string;
}

const DEFAULT_SETTINGS: Settings = {
  difficulty: 'standard',
  safety: true,
  overspeedEnforced: true,
  vigilanceIntervalS: 60,
  masterVolume: 0.7,
  ambienceVolume: 0.6,
  quality: 'medium',
  renderScale: 1,
  weatherOverride: 'scenario',
};

const SETTINGS_KEY = 'railsim.settings.v1';

const CONTROL_HELP: [string, string][] = [
  ['W / S', 'Master controller up / down (rate-limited)'],
  ['A / D', 'Train (automatic) brake apply / release'],
  ['Q / E', 'Independent locomotive brake apply / release'],
  ['C / V', 'Dynamic / regenerative brake up / down'],
  ['R', 'Reverser: forward / neutral / reverse'],
  ['P', 'Pantograph raise / lower'],
  ['B', 'Main circuit breaker close / open'],
  ['H (hold)', 'Horn'],
  ['L', 'Headlights: off / marker / full'],
  ['J', 'Windscreen wipers'],
  ['X', 'Emergency brake (full pipe dump)'],
  ['Space', 'Acknowledge AWS'],
  ['T', 'Reset vigilance timer'],
  ['F', 'Driver reminder appliance (DRA)'],
  ['1 / 2 / 3', 'Cab / exterior ride / trackside camera'],
  ['Mouse drag', 'Operate a lever; drag empty space to look'],
  ['Right drag', 'Look around from any camera'],
  ['F1 / F2', 'Controls legend / physics debug overlay'],
  ['F5 / F9', 'Quick save / quick load'],
  ['Esc', 'Pause and settings'],
];

export class Overlay {
  private readonly callbacks: OverlayCallbacks;
  settings: Settings;
  private selectedScenario = 'tutorial';
  private toastTimer: number | null = null;
  private bannerTimer: number | null = null;
  private stationTimer: number | null = null;
  private lastHudUpdate = 0;
  private lastDebugUpdate = 0;
  private routeSignature = '';

  private readonly hud = el('hud');
  private readonly title = el('title');
  private readonly menu = el('menu');
  private readonly results = el('results');
  private readonly help = el('help');
  private readonly debug = el('debug');
  private readonly toast = el('toast');
  private readonly banner = el('banner');
  private readonly stationCall = el('station-call');
  private readonly hoverTip = el('hover-tip');
  private readonly scenarioList = el('scenario-list');
  private readonly saveStatus = el('save-status');

  constructor(callbacks: OverlayCallbacks) {
    this.callbacks = callbacks;
    this.settings = loadSettings();
    // The first card is selected, so its authored difficulty is the honest default
    // on a first visit. A difficulty the driver chose earlier must survive a reload.
    if (!localStorage.getItem(SETTINGS_KEY)) {
      this.settings.difficulty =
        SCENARIOS.find((scenario) => scenario.id === this.selectedScenario)?.difficulty ??
        this.settings.difficulty;
    }
    this.buildScenarioCards();
    this.buildControls('controls-grid');
    this.buildControls('help-controls');
    this.bindTitle();
    this.bindMenu();
    this.bindHelp();
    el<HTMLButtonElement>('btn-continue').addEventListener('click', () => this.callbacks.onLoad());
    el('reset-penalty').addEventListener('click', () => this.callbacks.onResetPenalty());
    el('dbg-close').addEventListener('click', () => this.debug.classList.add('hidden'));
    window.addEventListener('keydown', (event) => {
      if (event.key === 'F1') {
        event.preventDefault();
        this.toggleHelp();
      }
      if (event.key === 'F2') {
        event.preventDefault();
        this.toggleDebug();
      }
    });
    this.syncSettingsInputs();
  }

  setHudVisible(visible: boolean): void {
    this.hud.classList.toggle('hidden', !visible);
  }

  showTitle(hasSave: boolean): void {
    this.title.classList.remove('hidden');
    this.menu.classList.add('hidden');
    this.results.classList.add('hidden');
    this.help.classList.add('hidden');
    this.hud.classList.add('hidden');
    el<HTMLButtonElement>('btn-continue').classList.toggle('hidden', !hasSave);
    this.selectedScenario = this.selectedScenario || 'tutorial';
    this.refreshScenarioSelection();
  }

  showGame(world: SimWorld): void {
    text('hud-scenario', world.scenario.title);
    this.title.classList.add('hidden');
    this.menu.classList.add('hidden');
    this.results.classList.add('hidden');
    this.help.classList.add('hidden');
    this.hud.classList.remove('hidden');
    this.debug.classList.add('hidden');
  }

  showMenu(difficulty: DifficultyProfile): void {
    this.menu.classList.remove('hidden');
    const note = this.menu.querySelector('.note');
    if (note) note.textContent = `Changes to safety systems apply immediately. Current difficulty: ${difficulty.label}.`;
    this.syncSettingsInputs();
  }

  hideMenu(): void {
    this.menu.classList.add('hidden');
  }

  get menuOpen(): boolean {
    return !this.menu.classList.contains('hidden');
  }

  get helpOpen(): boolean {
    return !this.help.classList.contains('hidden');
  }

  toggleHelp(): void {
    this.help.classList.toggle('hidden');
  }

  toggleDebug(): void {
    this.debug.classList.toggle('hidden');
  }

  get debugOpen(): boolean {
    return !this.debug.classList.contains('hidden');
  }

  showResults(world: SimWorld): void {
    const scenario = world.scenario;
    const score = world.finalScore();
    if (!score) return;
    this.results.classList.remove('hidden');
    this.hud.classList.add('hidden');
    el('res-title').textContent = scenario.title;
    el('res-subtitle').textContent =
      world.completionReason === 'timeout'
        ? 'Time expired before the run was completed.'
        : `${scenario.coachCount + 1}-car formation · ${scenario.subtitle}`;
    el('res-total').textContent = score.totalPoints.toFixed(1);
    const bars = [
      { label: 'Punctuality', value: score.punctualityPoints, max: score.maxPunctualityPoints, cls: '' },
      { label: 'Stopping', value: score.stoppingPoints, max: score.maxStoppingPoints, cls: 'b2' },
      { label: 'Discipline', value: score.disciplinePoints, max: score.maxDisciplinePoints, cls: 'b3' },
      { label: 'Efficiency', value: score.efficiencyPoints, max: score.maxEfficiencyPoints, cls: 'b4' },
    ];
    el('res-bars').innerHTML = bars
      .map(
        (b) => `<div class="score-bar ${b.cls}">
          <span>${b.label}</span>
          <div class="track"><i style="width:${clamp((b.value / Math.max(1, b.max)) * 100, 0, 100)}%"></i></div>
          <span class="num">${b.value.toFixed(1)} / ${b.max.toFixed(0)}</span>
        </div>`,
      )
      .join('');
    el('res-events').innerHTML = `
      <div>Overspeed events <b>${score.overspeedEvents}</b></div>
      <div>Signals passed at danger <b>${score.spads}</b></div>
      <div>Penalty brakes <b>${score.penaltyBrakes}</b></div>
      <div>Stops made <b>${score.stops.filter((s) => !s.missed).length} / ${score.stops.length}</b></div>
    `;
    const rows = score.stops
      .map((s) => {
        const sched = clockFromSchedule(s.scheduledArrivalS);
        const actual = s.actualArrivalS === null ? '—' : clockFromSchedule(s.actualArrivalS);
        const err = s.errorM === null ? 'MISSED' : `${s.errorM >= 0 ? '+' : ''}${s.errorM.toFixed(2)} m`;
        const errClass = s.errorM !== null && Math.abs(s.errorM) <= 0.5 ? 'good' : 'bad';
        return `<tr>
          <td class="name">${s.stationName}</td>
          <td>${sched}</td>
          <td>${actual}</td>
          <td class="${errClass}">${err}</td>
          <td>${s.punctualityS === null ? '—' : (s.punctualityS >= 0 ? '+' : '') + s.punctualityS.toFixed(0) + ' s'}</td>
          <td>${s.punctualityPoints.toFixed(1)}</td>
          <td>${s.stoppingPoints.toFixed(1)}</td>
        </tr>`;
      })
      .join('');
    el('res-stops').innerHTML = `
      <thead><tr><th>STATION</th><th>SCHEDULED</th><th>ACTUAL</th><th>STOP ERROR</th><th>PUNCTUALITY</th><th>PTS</th><th>STOP PTS</th></tr></thead>
      <tbody>${rows}</tbody>`;
    const notes = score.notes.length > 0 ? ` ${score.notes.join(' ')}` : '';
    el('res-energy').innerHTML = `
      Traction energy <b>${score.energyUsedKWh.toFixed(1)} kWh</b> ·
      regenerated <b>${score.energyRegenKWh.toFixed(1)} kWh</b> ·
      reference <b>${score.referenceEnergyKWh.toFixed(0)} kWh</b>.
      Efficiency is scored against the reference, not against the clock.${notes}
    `;
  }

  hideResults(): void {
    this.results.classList.add('hidden');
  }

  updateHud(world: SimWorld, telemetry: Telemetry, nowMs: number): void {
    if (nowMs - this.lastHudUpdate < 50) return;
    this.lastHudUpdate = nowMs;
    const speed = Math.round(world.speedKph);
    const limit = Math.round(world.effectiveLimitKph());
    const brake = world.brakeSummary();
    text('hud-speed', String(Math.max(0, speed)));
    text('hud-limit', String(limit));
    text('hud-notch', `N${world.notch}`);
    const rev = world.controls.reverser;
    text('hud-mode', rev > 0 ? 'REV F' : rev < 0 ? 'REV R' : 'REV N');
    text('hud-power', `${Math.round(world.loco.tractiveForceN / 1000)} kN`);
    text('hud-clock', clockFromSchedule(world.timeS));
    text('hud-difficulty', DIFFICULTIES[world.difficulty.id].label.toUpperCase());
    text('hud-weather', WEATHER[world.weather.id].label.toUpperCase());

    toggle('hud-over-speed', speed > limit + 3);
    toggle('hud-slip', world.wheelSlip);
    toggle('hud-slide', world.cars.some((car) => car.wheelSlide));

    const punctuality = this.punctualityTag(world);
    const tag = el('hud-punctuality');
    tag.textContent = punctuality.text;
    tag.className = `tag ${punctuality.cls}`;

    this.updateRouteBar(world);

    const nextSignal = world.signalling.nextSignalAhead(world.headM);
    const signalEl = el('hud-signal');
    if (nextSignal) {
      signalEl.textContent = nextSignal.aspect.toUpperCase();
      signalEl.className = `signal ${nextSignal.aspect}`;
      text('hud-signal-name', nextSignal.def.name);
      text('hud-signal-dist', `${Math.max(0, Math.round(nextSignal.def.sM - world.headM))} m`);
    } else {
      signalEl.textContent = '—';
      signalEl.className = 'signal';
      text('hud-signal-name', 'End of line');
      text('hud-signal-dist', '');
    }

    const stop = world.nextStopInfo();
    if (stop) {
      text('hud-stop', stop.name);
      text('hud-stop-sched', `Scheduled ${clockFromSchedule(stop.scheduledArrivalS)}`);
      text('hud-stop-dist', `${Math.max(0, Math.round(stop.distanceM))} m`);
    } else {
      text('hud-stop', 'All stops made');
      text('hud-stop-sched', '');
      text('hud-stop-dist', '');
    }

    const restriction = world.nextRestriction();
    if (restriction.kind === 'none' || !Number.isFinite(restriction.distanceM)) {
      text('hud-next-limit', '—');
    } else if (restriction.distanceM < 1) {
      text('hud-next-limit', `${restriction.limitKph} NOW`);
    } else {
      text('hud-next-limit', `${restriction.limitKph} in ${Math.round(restriction.distanceM)} m`);
    }

    setBar('hud-bp-bar', ((brake.brakePipePa - 330_000) / (500_000 - 330_000)) * 100);
    setBar('hud-bc-bar', (brake.maxCylinderPa / 400_000) * 100);
    setBar('hud-mr-bar', (world.mainReservoirPa / 900_000) * 100);
    text('hud-bp', String(Math.round(brake.brakePipePa / 1000)));
    text('hud-bc', String(Math.round(brake.maxCylinderPa / 1000)));
    text('hud-mr', String(Math.round(world.mainReservoirPa / 1000)));

    const stateEl = el('hud-brake-state');
    let brakeState = 'RELEASED';
    let brakeClass = '';
    if (brake.emergency) {
      brakeState = 'EMERGENCY';
      brakeClass = 'applied';
    } else if (world.cars[0].dynamicBrakeForceN > 2000 && brake.maxCylinderPa < 30_000) {
      brakeState = 'DYNAMIC BRAKE';
      brakeClass = 'dynamic';
    } else if (brake.maxCylinderPa > 2000) {
      // Percentage of the train's nominal full-service brake force, not of a gauge
      // range: a full application reads ~100%, a parking application ~90%.
      const fullServiceN = world.nominalFullServiceForceN();
      const appliedPct = fullServiceN > 0 ? clamp((brake.brakeForceN / fullServiceN) * 100, 1, 100) : 0;
      brakeState = `APPLIED ${Math.round(appliedPct)}%`;
      brakeClass = 'applied';
    } else if (brake.brakePipePa < 470_000) {
      brakeState = 'RECHARGING';
    }
    stateEl.textContent = brakeState;
    stateEl.className = `brake-state ${brakeClass}`;
    toggle('hud-air', brake.lowAir);
    toggle('hud-recharge', world.emergencyRecoveryActive);

    const sunflower = el('hud-sunflower');
    const awsRestricting = world.safety.awsActive && !world.safety.awsAcknowledged;
    sunflower.classList.toggle('active', awsRestricting || world.penaltyActive);
    setBar('hud-vig-bar', world.safety.vigilanceFraction() * 100);
    el('hud-vig-bar').classList.toggle('warn', world.safety.vigilanceFraction() < 0.18);

    const warning = world.safety.warningText();
    const warningEl = el('hud-warning');
    warningEl.classList.toggle('hidden', !warning || world.penaltyActive);
    if (warning) warningEl.textContent = warning.toUpperCase();

    const penaltyEl = el('hud-penalty');
    penaltyEl.classList.toggle('hidden', !world.penaltyActive);
    if (world.penaltyActive) {
      const resetBtn = el<HTMLButtonElement>('reset-penalty');
      resetBtn.disabled = Math.abs(world.speedMps) > 0.2;
    }

    toggle('hud-horn', world.controls.horn);

    const prompt = world.tutorialPrompt();
    const tutorial = el('tutorial');
    tutorial.classList.toggle('hidden', !prompt);
    if (prompt) {
      text('tutorial-count', `STEP ${prompt.index + 1} / ${prompt.total}`);
      text('tutorial-text', prompt.text);
      text('tutorial-hint', prompt.hint ?? '');
    }

    // Station call chip, driven by a simulation event and timed out by the UI.
    const call = world.nextStopInfo();
    if (call && call.distanceM < 1200 && call.distanceM > 0) {
      this.stationCall.classList.remove('hidden');
      this.stationCall.textContent = `${call.name} — ${Math.round(call.distanceM)} m`;
    } else {
      this.stationCall.classList.add('hidden');
    }

    if (this.debugOpen && nowMs - this.lastDebugUpdate > 200) {
      this.lastDebugUpdate = nowMs;
      this.updateDebug(world, telemetry);
    }
  }

  private updateRouteBar(world: SimWorld): void {
    const signature = `${world.scenario.id}:${world.track.stations.length}`;
    if (signature !== this.routeSignature) {
      this.routeSignature = signature;
      const container = el('route-stations');
      container.innerHTML = '';
      for (const station of world.track.stations) {
        const pct = (station.stopMarkM / world.track.lengthM) * 100;
        const tick = document.createElement('div');
        tick.className = 'tick';
        tick.style.left = `${pct}%`;
        const label = document.createElement('span');
        label.textContent = station.name.split(' ')[0];
        tick.appendChild(label);
        container.appendChild(tick);
      }
    }
    const pct = clamp((world.headM / world.track.lengthM) * 100, 0, 100);
    setBar('route-fill', pct);
    el('route-train').style.left = `${pct}%`;
    const ticks = el('route-stations').querySelectorAll('.tick');
    world.track.stations.forEach((station, i) => {
      ticks[i]?.classList.toggle('passed', world.headM >= station.stopMarkM);
    });
  }

  private updateDebug(world: SimWorld, telemetry: Telemetry): void {
    const loco = world.cars[0];
    const sample = world.track.sample(loco.sM);
    const radius = world.track.radiusAt(loco.sM);
    const adhesionUsed = world.cars.reduce((m, c) => Math.max(m, c.adhesionUsedN), 0);
    const adhesionAvail = world.cars[0].adhesionAvailableN;
    const brake = world.brakeSummary();
    el('dbg-perf').textContent =
      `${telemetry.fps.toFixed(0)} fps · sim ${telemetry.simMs.toFixed(2)} ms/frame · ` +
      `${telemetry.drawCalls} draws · ${(telemetry.triangles / 1000).toFixed(0)}k tris · ${telemetry.cameraMode}`;
    el('dbg-globals').innerHTML = `
      <div>speed <b>${world.speedKph.toFixed(2)} km/h</b></div>
      <div>accel <b>${loco.aMps2.toFixed(3)} m/s²</b></div>
      <div>gradient <b>${(sample.gradeSin * 100).toFixed(2)} %</b></div>
      <div>curve radius <b>${Number.isFinite(radius) ? radius.toFixed(0) + ' m' : 'straight'}</b></div>
      <div>curve resist <b>${(loco.curveResistanceN / 1000).toFixed(2)} kN</b></div>
      <div>mass λ <b>${loco.spec.rotationalInertiaFactor.toFixed(2)} × ${(loco.spec.massKg / 1000).toFixed(0)} t</b></div>
      <div>tractive effort <b>${(loco.tractiveForceN / 1000).toFixed(1)} kN</b></div>
      <div>notch / handle <b>${world.notch} / ${world.effectiveMasterValue.toFixed(2)}</b></div>
      <div>adhesion used/avail <b>${(adhesionUsed / 1000).toFixed(0)} / ${(adhesionAvail / 1000).toFixed(0)} kN</b></div>
      <div>brake force <b>${(brake.brakeForceN / 1000).toFixed(0)} kN (${brake.brakeForcePercentOfTrainWeight.toFixed(1)}%)</b></div>
      <div>couplers <b>${(loco.couplerFrontN / 1000).toFixed(1)} / ${(loco.couplerRearN / 1000).toFixed(1)} kN</b></div>
      <div>energy <b>${world.energyUsedKWh.toFixed(1)} kWh</b></div>
      <div>MR / BP <b>${(world.mainReservoirPa / 1000).toFixed(0)} / ${(world.brakePipePa / 1000).toFixed(0)} kPa</b></div>
      <div>coupling slack <b>±20 mm</b></div>
      <div>scenario clock <b>${world.timeS.toFixed(1)} s</b></div>
    `;
    const rows = world
      .debugCars()
      .map(
        (c) => `<tr>
          <td>${c.index}</td>
          <td>${c.sM.toFixed(0)}</td>
          <td>${(c.vMps * 3.6).toFixed(1)}</td>
          <td>${(c.brakePipePa / 1000).toFixed(0)}</td>
          <td>${(c.auxReservoirPa / 1000).toFixed(0)}</td>
          <td>${(c.brakeCylinderPa / 1000).toFixed(0)}</td>
          <td>${(c.independentCylinderPa / 1000).toFixed(0)}</td>
          <td>${(c.brakeForceN / 1000).toFixed(0)}</td>
          <td>${(c.tractiveForceN / 1000).toFixed(0)}</td>
          <td>${(c.couplerRearN / 1000).toFixed(0)}</td>
          <td>${(c.adhesionAvailableN / 1000).toFixed(0)}</td>
          <td class="${c.wheelSlip ? 'slip' : ''}">${c.wheelSlip ? 'SLIP' : c.wheelSlide ? 'SLIDE' : '—'}</td>
        </tr>`,
      )
      .join('');
    el('dbg-cars').innerHTML = `
      <thead><tr><th>#</th><th>s m</th><th>km/h</th><th>BP</th><th>AR</th><th>BC</th><th>IND</th><th>brk kN</th><th>TE kN</th><th>rear kN</th><th>adh kN</th><th>slip</th></tr></thead>
      <tbody>${rows}</tbody>`;
    el('dbg-note').textContent =
      'Pressures kPa. m_eff = λ × m. Coupling spring 20 MN/m, damping 0.6 MN·s/m, slack ±20 mm. ' +
      'Brake pipe wave speed 180 m/s (250 m/s emergency).';
  }

  toastMessage(textValue: string, durationMs = 2600): void {
    this.toast.textContent = textValue;
    this.toast.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('show'), durationMs);
  }

  bannerMessage(textValue: string, sub = '', durationMs = 2400): void {
    this.banner.innerHTML = `${textValue}${sub ? `<small>${sub}</small>` : ''}`;
    this.banner.classList.remove('hidden');
    if (this.bannerTimer !== null) window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.banner.classList.add('hidden'), durationMs);
  }

  stationCallMessage(textValue: string): void {
    this.stationCall.textContent = textValue;
    this.stationCall.classList.remove('hidden');
    if (this.stationTimer !== null) window.clearTimeout(this.stationTimer);
    this.stationTimer = window.setTimeout(() => this.stationCall.classList.add('hidden'), 5000);
  }

  hoverTipMessage(textValue: string | null, x: number, y: number): void {
    if (!textValue) {
      this.hoverTip.classList.add('hidden');
      return;
    }
    this.hoverTip.textContent = textValue;
    this.hoverTip.classList.remove('hidden');
    this.hoverTip.style.left = `${x}px`;
    this.hoverTip.style.top = `${y}px`;
  }

  notifyLowAir(): void {
    this.bannerMessage('LOW AIR', 'Auxiliary reservoirs depleted — braking degraded', 3400);
  }

  setSaveStatus(textValue: string): void {
    this.saveStatus.textContent = textValue;
  }

  setContinueAvailable(available: boolean): void {
    el<HTMLButtonElement>('btn-continue').classList.toggle('hidden', !available);
  }

  private punctualityTag(world: SimWorld): { text: string; cls: string } {
    const stop = world.nextStopInfo();
    if (!stop) return { text: 'TIMETABLE', cls: 'ghost' };
    const dueIn = stop.scheduledArrivalS - world.timeS;
    if (dueIn > 30) return { text: 'ON TIME', cls: '' };
    if (dueIn > -30) return { text: 'STOP DUE', cls: 'late' };
    const late = -dueIn;
    const m = Math.floor(late / 60);
    const s = Math.floor(late % 60);
    return { text: `LATE +${m}:${String(s).padStart(2, '0')}`, cls: 'late' };
  }

  private buildScenarioCards(): void {
    this.scenarioList.innerHTML = '';
    for (const scenario of SCENARIOS) {
      const card = document.createElement('button');
      card.className = 'scenario-card';
      card.dataset.id = scenario.id;
      card.innerHTML = `
        <div class="num">${scenario.id.toUpperCase()}</div>
        <h3>${scenario.title}</h3>
        <p>${scenario.description}</p>
        <div class="meta">
          <span class="tag ghost">${scenario.stops.length} STOP${scenario.stops.length === 1 ? '' : 'S'}</span>
          <span class="tag ghost">${WEATHER[scenario.weather].label.toUpperCase()}</span>
          <span class="tag ghost">${scenario.timeOfDay.toUpperCase()}</span>
        </div>`;
      card.addEventListener('click', () => {
        this.selectedScenario = scenario.id;
        // Selecting a scenario must not silently change an explicit difficulty
        // choice; the title/menu select is the single authority.
        this.syncSettingsInputs();
        this.refreshScenarioSelection();
      });
      this.scenarioList.appendChild(card);
    }
    this.refreshScenarioSelection();
  }

  private refreshScenarioSelection(): void {
    for (const card of this.scenarioList.querySelectorAll<HTMLElement>('.scenario-card')) {
      card.classList.toggle('selected', card.dataset.id === this.selectedScenario);
    }
  }

  private bindTitle(): void {
    el<HTMLSelectElement>('opt-difficulty').addEventListener('change', (e) => {
      this.settings.difficulty = (e.target as HTMLSelectElement).value as Settings['difficulty'];
      this.persist();
    });
    el<HTMLSelectElement>('opt-weather').addEventListener('change', (e) => {
      this.settings.weatherOverride = (e.target as HTMLSelectElement).value as Settings['weatherOverride'];
      this.persist();
    });
    el<HTMLInputElement>('opt-safety').addEventListener('change', (e) => {
      this.settings.safety = (e.target as HTMLInputElement).checked;
      this.persist();
    });
    el<HTMLButtonElement>('btn-start').addEventListener('click', () => {
      this.persist();
      this.callbacks.onStart(this.selectedScenario, this.settings);
    });
    el<HTMLButtonElement>('btn-resume').addEventListener('click', () => this.callbacks.onResume());
    el<HTMLButtonElement>('btn-restart').addEventListener('click', () => this.callbacks.onRestart());
    el<HTMLButtonElement>('btn-quit').addEventListener('click', () => this.callbacks.onQuit());
    el<HTMLButtonElement>('btn-again').addEventListener('click', () => this.callbacks.onRestart());
    el<HTMLButtonElement>('btn-res-menu').addEventListener('click', () => this.callbacks.onQuit());
  }

  private bindMenu(): void {
    el<HTMLButtonElement>('btn-help-close').addEventListener('click', () => this.help.classList.add('hidden'));
    for (const tab of document.querySelectorAll<HTMLButtonElement>('#menu-tabs button')) {
      tab.addEventListener('click', () => {
        for (const other of document.querySelectorAll('#menu-tabs button')) other.classList.remove('active');
        tab.classList.add('active');
        for (const panel of document.querySelectorAll<HTMLElement>('.tab-panel')) panel.classList.add('hidden');
        el(`tab-${tab.dataset.tab}`).classList.remove('hidden');
      });
    }
    el<HTMLInputElement>('set-safety').addEventListener('change', (e) => {
      this.settings.safety = (e.target as HTMLInputElement).checked;
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLInputElement>('set-overspeed').addEventListener('change', (e) => {
      this.settings.overspeedEnforced = (e.target as HTMLInputElement).checked;
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLSelectElement>('set-difficulty').addEventListener('change', (e) => {
      this.settings.difficulty = (e.target as HTMLSelectElement).value as Settings['difficulty'];
      this.persist();
    });
    el<HTMLSelectElement>('set-vigilance').addEventListener('change', (e) => {
      this.settings.vigilanceIntervalS = Number((e.target as HTMLSelectElement).value);
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLInputElement>('set-volume').addEventListener('input', (e) => {
      this.settings.masterVolume = Number((e.target as HTMLInputElement).value) / 100;
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLInputElement>('set-ambience').addEventListener('input', (e) => {
      this.settings.ambienceVolume = Number((e.target as HTMLInputElement).value) / 100;
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLSelectElement>('set-quality').addEventListener('change', (e) => {
      this.settings.quality = (e.target as HTMLSelectElement).value as Quality;
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLSelectElement>('set-scale').addEventListener('change', (e) => {
      this.settings.renderScale = Number((e.target as HTMLSelectElement).value);
      this.persist();
      this.callbacks.onSettingsChange(this.settings);
    });
    el<HTMLButtonElement>('btn-save').addEventListener('click', () => this.callbacks.onSave());
    el<HTMLButtonElement>('btn-load').addEventListener('click', () => this.callbacks.onLoad());
    el<HTMLButtonElement>('btn-export').addEventListener('click', () => this.callbacks.onExport());
    el<HTMLInputElement>('btn-import').addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) this.callbacks.onImport(file);
    });
  }

  private bindHelp(): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-close-help]')) {
      button.addEventListener('click', () => this.help.classList.add('hidden'));
    }
  }

  private buildControls(containerId: string): void {
    const container = el(containerId);
    container.innerHTML = CONTROL_HELP.map(
      ([keys, desc]) =>
        `<div class="control-row"><span class="desc">${desc}</span><span class="keys">${keys
          .split(' / ')
          .map((k) => `<kbd>${k}</kbd>`)
          .join('')}</span></div>`,
    ).join('');
  }

  private syncSettingsInputs(): void {
    el<HTMLSelectElement>('opt-difficulty').value = this.settings.difficulty;
    el<HTMLSelectElement>('opt-weather').value = this.settings.weatherOverride;
    el<HTMLInputElement>('opt-safety').checked = this.settings.safety;
    el<HTMLInputElement>('set-safety').checked = this.settings.safety;
    el<HTMLInputElement>('set-overspeed').checked = this.settings.overspeedEnforced;
    el<HTMLSelectElement>('set-vigilance').value = String(this.settings.vigilanceIntervalS);
    el<HTMLSelectElement>('set-difficulty').value = this.settings.difficulty;
    el<HTMLInputElement>('set-volume').value = String(this.settings.masterVolume * 100);
    el<HTMLInputElement>('set-ambience').value = String(this.settings.ambienceVolume * 100);
    el<HTMLSelectElement>('set-quality').value = this.settings.quality;
    el<HTMLSelectElement>('set-scale').value = String(this.settings.renderScale);
  }

  private persist(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Private browsing may refuse localStorage; settings remain in memory.
    }
  }

  scenarioById(id: string): ScenarioDef | undefined {
    return SCENARIOS.find((s) => s.id === id);
  }
}

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

function text(id: string, value: string): void {
  el(id).textContent = value;
}

function toggle(id: string, visible: boolean): void {
  el(id).classList.toggle('hidden', !visible);
}

function setBar(id: string, percent: number): void {
  el(id).style.width = `${clamp(percent, 0, 100)}%`;
}

function clockFromSchedule(seconds: number): string {
  const total = 9 * 3600 + Math.floor(seconds);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    // fall through
  }
  return { ...DEFAULT_SETTINGS };
}

export { DEFAULT_SETTINGS };
