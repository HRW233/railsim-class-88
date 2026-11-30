/**
 * Application shell: fixed-step simulation, input (keyboard + mouse), camera
 * modes, audio, scenario lifecycle and save/resume. Nothing here computes train
 * dynamics; it only drives SimWorld and shows what it reports.
 */

import { createWorld, getTrack, WEATHER } from './data';
import type { SimWorld } from './sim/world';
import type { SimEvent, TimeOfDay, WeatherId } from './sim/types';
import { clamp } from './sim/mathx';
import { RailView, type CameraMode } from './render/view';
import type { ControlId } from './render/cabView';
import { AudioEngine, type AudioState } from './audio/engine';
import { Overlay, type Settings, DEFAULT_SETTINGS } from './ui/overlay';

const SIM_HZ = 240;
const DT_SIM_S = 1 / SIM_HZ;
const SAVE_KEY = 'railsim.save.v1';

interface SaveFile {
  version: 1;
  savedAtIso: string;
  settings: Settings;
  world: ReturnType<SimWorld['exportSave']>;
}

const CONTROL_LABELS: Record<ControlId, string> = {
  master: 'Master controller',
  autoBrake: 'Train (automatic) brake',
  independentBrake: 'Independent locomotive brake',
  dynamicBrake: 'Dynamic / regenerative brake',
  reverser: 'Reverser',
  pantograph: 'Pantograph',
  mcb: 'Main circuit breaker',
  horn: 'Horn',
  lights: 'Headlights',
  wipers: 'Wipers',
  aws: 'AWS acknowledge',
  vigilance: 'Vigilance reset',
  dra: 'Driver reminder appliance',
};

export class App {
  private readonly canvas: HTMLCanvasElement;
  private readonly view: RailView;
  private readonly overlay: Overlay;
  private readonly audio = new AudioEngine();
  private settings: Settings;
  private scenarioId = 'tutorial';
  private world: SimWorld | null = null;
  private running = false;
  private paused = false;
  private mode: CameraMode = 'cab';

  private readonly keys = new Set<string>();
  // Default cab view is pitched slightly down so the desk, gauges and all five
  // levers sit inside a 16:9 1080p frame (the eye is 0.6 m above the desk).
  private look = { yaw: 0, pitch: -0.22 };
  private drag: { id: ControlId; startY: number; startValue: number } | null = null;
  private looking = false;
  private lookLast = { x: 0, y: 0 };
  private hoverId: ControlId | null = null;
  private lastPickTime = 0;

  private accumulator = 0;
  private prevCarS: number[] = [];
  private lastNow = performance.now();
  private wallTimeS = 0;
  private fps = 60;
  private simMs = 0.15;
  private frameEvents: SimEvent[] = [];
  private revIndex = 0;
  private pixelRatio = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.settings = { ...DEFAULT_SETTINGS, ...loadSettings() };
    const track = getTrack();
    this.view = new RailView(
      canvas,
      track,
      WEATHER.clear,
      'day',
      this.settings.quality,
    );
    this.applyPixelRatio();
    this.overlay = new Overlay({
      onStart: (id, settings) => {
        this.settings = settings;
        this.startRun(id, settings);
      },
      onResume: () => this.resume(),
      onRestart: () => this.startRun(this.scenarioId, this.settings),
      onQuit: () => this.quitToMenu(),
      onSave: () => this.saveNow(),
      onLoad: () => this.loadNow(),
      onExport: () => this.exportSave(),
      onImport: (file) => void this.importSave(file),
      onSettingsChange: (settings) => this.applySettings(settings),
      onResetPenalty: () => {
        if (this.world && this.world.resetPenalty()) this.overlay.toastMessage('Penalty brake reset');
      },
      onCamera: (mode) => this.setCamera(mode),
    });
    this.settings = this.overlay.settings;
    this.overlay.showTitle(this.hasSave());
    this.bindInput();
    this.bindResize();
    window.addEventListener('beforeunload', () => {
      if (this.world && !this.world.completed) this.writeSave();
    });
    this.lastNow = performance.now();
    requestAnimationFrame(this.frame);
  }

  // ---------------------------------------------------------------------------
  // Session lifecycle
  // ---------------------------------------------------------------------------

  private startRun(scenarioId: string, settings: Settings): void {
    this.scenarioId = scenarioId;
    const weatherOverride = settings.weatherOverride === 'scenario' ? undefined : settings.weatherOverride;
    const world = createWorld(scenarioId, {
      difficulty: settings.difficulty,
      safetyOverride: settings.safety,
      weatherOverride,
    });
    this.world = world;
    // A new run must not inherit the previous run's R-key cycle position.
    this.revIndex =
      world.controls.reverser === 1 ? 1 : world.controls.reverser === -1 ? 3 : 0;
    // The scenario starts with the automatic brake fully applied and stable.
    world.applyParkingBrake();
    this.settings = settings;
    this.applySettingsToWorld(world, settings);
    this.view.setWorld(world);
    this.view.setQuality(settings.quality, world.weather, this.timeOfDayFor(world, settings));
    this.mode = 'cab';
    this.look = { yaw: 0, pitch: -0.22 };
    this.prevCarS = world.cars.map((car) => car.sM);
    this.accumulator = 0;
    this.paused = false;
    this.running = true;
    this.overlay.showGame(world);
    (document.activeElement as HTMLElement | null)?.blur();
    this.audio.start().then(() => {
      this.audio.setVolumes(settings.masterVolume, settings.ambienceVolume);
    });
    this.overlay.toastMessage(
      scenarioId === 'tutorial'
        ? 'Raise the pantograph (P), close the MCB (B), then select Forward (R).'
        : 'Automatic brake is applied. Release it with D, select Forward with R.',
      5200,
    );
  }

  private resume(): void {
    if (!this.world) return;
    this.paused = false;
    this.overlay.hideMenu();
    this.accumulator = 0;
    this.lastNow = performance.now();
    this.audio.resume();
  }

  private quitToMenu(): void {
    this.running = false;
    this.paused = false;
    this.world = null;
    this.overlay.hideResults();
    this.view.clearWorld();
    this.audio.horn(false);
    this.overlay.showTitle(this.hasSave());
  }

  private finishRun(world: SimWorld): void {
    this.running = false;
    this.paused = false;
    this.keys.clear();
    this.audio.horn(false);
    this.overlay.showResults(world);
  }

  private timeOfDayFor(world: SimWorld, settings: Settings): TimeOfDay {
    if (settings.weatherOverride === 'night') return 'night';
    return world.scenario.timeOfDay;
  }

  // ---------------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------------

  private frame = (now: number): void => {
    const dtWall = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    this.wallTimeS += dtWall;
    this.fps += ((dtWall > 0 ? 1 / dtWall : 60) - this.fps) * 0.08;
    const world = this.world;

    if (world && this.running && !this.paused) {
      this.applyHeldControls(dtWall);
      this.accumulator += dtWall;
      const start = performance.now();
      let steps = 0;
      while (this.accumulator >= DT_SIM_S && steps < 96) {
        for (let i = 0; i < world.cars.length; i++) this.prevCarS[i] = world.cars[i].sM;
        world.step(DT_SIM_S);
        for (const event of world.drainEvents()) this.frameEvents.push(event);
        this.accumulator -= DT_SIM_S;
        steps += 1;
      }
      if (steps > 0) {
        const measured = performance.now() - start;
        this.simMs += (measured / steps - this.simMs) * 0.15;
      }
      // Audio must see this frame's discrete events before processEvents clears
      // them (rail joints, brake hiss, AWS chimes, slip squeal, buzzers).
      if (this.running) this.applyAudio(world);
      this.processEvents(world);
    }

    if (world) {
      const alpha = this.running && !this.paused ? clamp(this.accumulator / DT_SIM_S, 0, 1) : 1;
      this.view.update({
        world,
        prevCarS: this.prevCarS,
        alpha,
        dtS: dtWall,
        timeS: this.wallTimeS,
        mode: this.mode,
        look: this.look,
        pixelRatio: this.pixelRatio,
      });
      this.overlay.updateHud(
        world,
        {
          fps: this.fps,
          simMs: this.simMs,
          drawCalls: this.view.drawCalls,
          triangles: this.view.triangles,
          cameraMode: this.mode,
        },
        now,
      );
    }
    this.view.render();
    requestAnimationFrame(this.frame);
  };

  private processEvents(world: SimWorld): void {
    for (const event of this.frameEvents) {
      switch (event.type) {
        case 'stopArrival': {
          const station = world.track.stationById(event.stationId);
          const metres = Math.abs(event.errorM);
          const side = event.errorM >= 0 ? 'past' : 'short of';
          const tail =
            metres <= 0.5 ? 'within the ±0.5 m target' : 'outside the ±0.5 m target';
          this.overlay.toastMessage(
            `${station?.name ?? 'Station'}: stopped ${metres.toFixed(2)} m ${side} the mark — ${tail}.`,
            5200,
          );
          break;
        }
        case 'stationCall':
          this.overlay.stationCallMessage(`${event.name} — ${Math.round(event.distanceM)} m`);
          break;
        case 'spad':
          this.overlay.bannerMessage('SIGNAL PASSED AT DANGER', event.name, 4200);
          break;
        case 'penalty':
          this.overlay.bannerMessage('PENALTY BRAKE', event.reason, 3600);
          break;
        case 'aws':
          if (event.restricting) {
            this.overlay.toastMessage(`AWS: ${event.aspect.toUpperCase()} aspect — acknowledge with Space.`, 3600);
          }
          break;
        case 'wheelSlipStart':
          this.overlay.toastMessage('Wheel slip — reduce power or wait for adhesion.', 2600);
          break;
        case 'lowAir':
          this.overlay.notifyLowAir();
          break;
        case 'scenarioComplete':
          this.finishRun(world);
          break;
        default:
          break;
      }
    }
    this.frameEvents = [];
  }

  private applyAudio(world: SimWorld): void {
    const equipment = world.loco.spec.loco;
    if (!equipment) return;
    const brake = world.brakeSummary();
    const state: AudioState = {
      speedMps: world.speedMps,
      tractiveForceN: world.loco.tractiveForceN,
      brakeCylinderPa: brake.maxCylinderPa,
      emergencyBrake: brake.emergency,
      dynamicForceN: world.loco.dynamicBrakeForceN,
      inTunnel: world.track.tunnelAt(world.headM),
      wheelSlip: world.wheelSlip,
      rainIntensity: world.weather.rainIntensity,
      motorPolePairs: equipment.motorPolePairs,
      gearRatio: equipment.gearRatio,
      wheelDiameterM: equipment.wheelDiameterM,
      carCount: world.cars.length,
    };
    this.audio.handle(this.frameEvents, state);
    this.audio.update(state);
    this.audio.horn(world.controls.horn);
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------

  private bindInput(): void {
    window.addEventListener('keydown', (event) => this.onKeyDown(event));
    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
      if (event.code === 'KeyH' && this.world) this.world.controls.horn = false;
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      if (this.world) this.world.controls.horn = false;
    });
    this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    this.canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    window.addEventListener('pointermove', (event) => this.onPointerMove(event));
    window.addEventListener('pointerup', (event) => this.onPointerUp(event));
    window.addEventListener('pointercancel', () => this.endPointer());
  }

  private isFormTarget(event: Event): boolean {
    const element = event.target as HTMLElement | null;
    if (!element) return false;
    const tag = element.tagName;
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.isFormTarget(event) && event.code !== 'Escape') return;
    const world = this.world;
    const handled = new Set([
      'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'KeyV', 'KeyR', 'KeyP', 'KeyB',
      'KeyH', 'KeyL', 'KeyJ', 'KeyF', 'KeyT', 'KeyX', 'Space', 'Escape', 'Digit1', 'Digit2',
      'Digit3', 'F1', 'F2', 'F5', 'F9',
    ]);
    if (handled.has(event.code)) event.preventDefault();
    if (event.repeat && !['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'KeyV'].includes(event.code)) {
      return;
    }
    this.keys.add(event.code);

    if (event.code === 'Escape') {
      if (this.overlay.helpOpen) {
        this.overlay.toggleHelp();
      } else if (this.overlay.menuOpen) {
        this.resume();
      } else if (this.running && world) {
        this.paused = true;
        this.overlay.showMenu(world.difficulty);
        this.audio.suspend();
      }
      return;
    }
    if (!world || !this.running || this.paused) return;

    switch (event.code) {
      case 'KeyR':
        this.cycleReverser(world);
        break;
      case 'KeyP':
        this.togglePantograph(world);
        break;
      case 'KeyB':
        this.toggleMcb(world);
        break;
      case 'KeyL': {
        const next = ((world.controls.headlights + 1) % 3) as 0 | 1 | 2;
        world.controls.headlights = next;
        this.overlay.toastMessage(`Headlights: ${next === 0 ? 'off' : next === 1 ? 'marker' : 'full'}`);
        break;
      }
      case 'KeyJ':
        world.controls.wipersOn = !world.controls.wipersOn;
        break;
      case 'KeyF':
        world.controls.draSet = !world.controls.draSet;
        break;
      case 'KeyT':
        world.resetVigilance();
        break;
      case 'Space':
        if (world.acknowledgeAws()) this.overlay.toastMessage('AWS acknowledged');
        else world.resetVigilance();
        break;
      case 'KeyX':
        world.triggerEmergency();
        this.overlay.bannerMessage('EMERGENCY BRAKE', 'Full brake pipe dump', 2600);
        break;
      case 'KeyH':
        world.controls.horn = true;
        break;
      case 'Digit1':
        this.setCamera('cab');
        break;
      case 'Digit2':
        this.setCamera('ride');
        break;
      case 'Digit3':
        this.setCamera('trackside');
        break;
      case 'F5':
        this.saveNow();
        break;
      case 'F9':
        this.loadNow();
        break;
      default:
        break;
    }
  }

  private applyHeldControls(dtS: number): void {
    const world = this.world;
    if (!world) return;
    const controls = world.controls;
    if (this.keys.has('KeyW')) controls.master = clamp(controls.master + dtS * 0.55, 0, 1);
    if (this.keys.has('KeyS')) controls.master = clamp(controls.master - dtS * 0.7, 0, 1);
    if (this.keys.has('KeyA')) controls.autoBrake = clamp(controls.autoBrake + dtS * 0.34, 0, 1);
    if (this.keys.has('KeyD')) controls.autoBrake = clamp(controls.autoBrake - dtS * 0.34, 0, 1);
    if (this.keys.has('KeyQ')) controls.independentBrake = clamp(controls.independentBrake + dtS * 0.7, 0, 1);
    if (this.keys.has('KeyE')) controls.independentBrake = clamp(controls.independentBrake - dtS * 0.7, 0, 1);
    if (this.keys.has('KeyC')) controls.dynamicBrake = clamp(controls.dynamicBrake + dtS * 0.7, 0, 1);
    if (this.keys.has('KeyV')) controls.dynamicBrake = clamp(controls.dynamicBrake - dtS * 0.7, 0, 1);
  }

  private cycleReverser(world: SimWorld): void {
    if (Math.abs(world.speedMps) > 0.3) {
      this.overlay.toastMessage('Reverser interlocked while moving.');
      return;
    }
    const sequence: Array<-1 | 0 | 1> = [1, 0, -1, 0];
    const value = sequence[this.revIndex % sequence.length];
    this.revIndex += 1;
    world.controls.reverser = value;
    this.overlay.toastMessage(`Reverser: ${value > 0 ? 'forward' : value < 0 ? 'reverse' : 'neutral'}`);
  }

  private togglePantograph(world: SimWorld): void {
    if (world.controls.pantographUp) {
      world.controls.pantographUp = false;
      world.controls.mcbClosed = false;
      this.overlay.toastMessage('Pantograph lowered, MCB open.');
    } else if (Math.abs(world.speedMps) < 1) {
      world.controls.pantographUp = true;
      this.overlay.toastMessage('Pantograph raising…');
    } else {
      this.overlay.toastMessage('Cannot raise the pantograph while moving.');
    }
  }

  private toggleMcb(world: SimWorld): void {
    if (!world.controls.pantographUp) {
      this.overlay.toastMessage('Raise the pantograph before closing the MCB.');
      return;
    }
    world.controls.mcbClosed = !world.controls.mcbClosed;
    this.overlay.toastMessage(`Main circuit breaker ${world.controls.mcbClosed ? 'closed' : 'open'}.`);
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button === 2 || (this.mode === 'cab' && event.button === 0)) {
      const control = this.pickControl(event);
      if (event.button === 0 && control && this.world) {
        this.beginControl(control, event);
        return;
      }
      this.looking = true;
      this.lookLast = { x: event.clientX, y: event.clientY };
      this.canvas.setPointerCapture(event.pointerId);
    }
  }

  private beginControl(control: ControlId, event: PointerEvent): void {
    const world = this.world;
    if (!world || this.mode !== 'cab') return;
    const controls = world.controls;
    switch (control) {
      case 'pantograph':
        this.togglePantograph(world);
        return;
      case 'mcb':
        this.toggleMcb(world);
        return;
      case 'horn':
        controls.horn = true;
        return;
      case 'lights':
        controls.headlights = ((controls.headlights + 1) % 3) as 0 | 1 | 2;
        return;
      case 'wipers':
        controls.wipersOn = !controls.wipersOn;
        return;
      case 'aws':
        if (world.acknowledgeAws()) this.overlay.toastMessage('AWS acknowledged');
        return;
      case 'vigilance':
        world.resetVigilance();
        return;
      case 'dra':
        controls.draSet = !controls.draSet;
        return;
      default:
        break;
    }
    const startValue =
      control === 'reverser' ? (controls.reverser + 1) / 2 : controls[control];
    this.drag = { id: control, startY: event.clientY, startValue };
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grabbing';
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.drag && this.world) {
      const dy = (this.drag.startY - event.clientY) / 150;
      const value = clamp(this.drag.startValue + dy, 0, 1);
      const controls = this.world.controls;
      if (this.drag.id === 'reverser') {
        controls.reverser = value > 0.66 ? 1 : value < 0.33 ? -1 : 0;
        // Keep the R-key cycle in step with a mouse-set reverser: the next R
        // must always go to neutral, never repeat the notch we are already in.
        this.revIndex = controls.reverser === 1 ? 1 : controls.reverser === -1 ? 3 : this.revIndex;
      } else if (this.drag.id === 'master') {
        controls.master = value;
      } else if (this.drag.id === 'autoBrake') {
        controls.autoBrake = value;
      } else if (this.drag.id === 'independentBrake') {
        controls.independentBrake = value;
      } else if (this.drag.id === 'dynamicBrake') {
        controls.dynamicBrake = value;
      }
      this.overlay.hoverTipMessage(
        `${CONTROL_LABELS[this.drag.id]}: ${Math.round(value * 100)}%`,
        event.clientX + 14,
        event.clientY - 10,
      );
      return;
    }
    if (this.looking) {
      const dx = event.clientX - this.lookLast.x;
      const dy = event.clientY - this.lookLast.y;
      this.lookLast = { x: event.clientX, y: event.clientY };
      this.look.yaw = clamp(this.look.yaw - dx * 0.0045, -2.2, 2.2);
      this.look.pitch = clamp(this.look.pitch - dy * 0.0035, -0.7, 0.6);
      return;
    }
    if (this.mode !== 'cab' || !this.running) return;
    const now = performance.now();
    if (now - this.lastPickTime < 90) return;
    this.lastPickTime = now;
    const control = this.pickControl(event);
    if (control !== this.hoverId) {
      this.hoverId = control;
      this.overlay.hoverTipMessage(
        control ? CONTROL_LABELS[control] : null,
        event.clientX + 14,
        event.clientY - 10,
      );
      this.canvas.style.cursor = control ? 'grab' : 'default';
    }
  }

  private onPointerUp(event: PointerEvent): void {
    if (this.drag && this.world) {
      const controls = this.world.controls;
      if (this.drag.id === 'reverser') {
        const value = (controls.reverser + 1) / 2;
        controls.reverser = value > 0.66 ? 1 : value < 0.33 ? -1 : 0;
      }
    }
    this.endPointer();
    if (event.button === 0 && this.world) this.world.controls.horn = false;
  }

  private endPointer(): void {
    this.drag = null;
    this.looking = false;
    this.canvas.style.cursor = 'default';
    if (this.overlay) this.overlay.hoverTipMessage(null, 0, 0);
  }

  private pickControl(event: PointerEvent): ControlId | null {
    if (this.mode !== 'cab') return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    return this.view.pick(x, y, this.mode);
  }

  private setCamera(mode: CameraMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.look = { yaw: 0, pitch: -0.22 };
    this.canvas.style.cursor = 'default';
    this.overlay.hoverTipMessage(null, 0, 0);
    this.overlay.toastMessage(
      mode === 'cab' ? 'Cab camera' : mode === 'ride' ? 'Exterior ride camera' : 'Trackside camera',
      1400,
    );
  }

  private bindResize(): void {
    window.addEventListener('resize', () => {
      this.view.resize(window.innerWidth, window.innerHeight);
      this.applyPixelRatio();
    });
  }

  private applyPixelRatio(): void {
    const device = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = device * this.settings.renderScale;
    this.view.setPixelRatio(this.pixelRatio);
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  private applySettings(settings: Settings): void {
    this.settings = settings;
    this.audio.setVolumes(settings.masterVolume, settings.ambienceVolume);
    this.applyPixelRatio();
    if (this.world) {
      this.applySettingsToWorld(this.world, settings);
      this.view.setQuality(
        settings.quality,
        this.world.weather,
        this.timeOfDayFor(this.world, settings),
      );
    }
  }

  private applySettingsToWorld(world: SimWorld, settings: Settings): void {
    world.safety.setEnabled(settings.safety);
    // Disabling safety must release an emergency hold as well as the penalty
    // flag, or the brakes stay latched for the full 35 s recharge with no banner.
    if (!settings.safety) world.releaseSafetyHold();
    world.safety.overspeedEnforced = settings.overspeedEnforced;
    world.safety.vigilanceIntervalS = settings.vigilanceIntervalS;
    world.safety.vigilanceRemainingS = Math.min(
      world.safety.vigilanceRemainingS,
      settings.vigilanceIntervalS,
    );
  }

  // ---------------------------------------------------------------------------
  // Save / resume — browser only
  // ---------------------------------------------------------------------------

  private hasSave(): boolean {
    try {
      return localStorage.getItem(SAVE_KEY) !== null;
    } catch {
      return false;
    }
  }

  private writeSave(): SaveFile | null {
    if (!this.world) return null;
    const file: SaveFile = {
      version: 1,
      savedAtIso: new Date().toISOString(),
      settings: this.settings,
      world: this.world.exportSave(),
    };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(file));
      return file;
    } catch {
      return null;
    }
  }

  private saveNow(): void {
    if (!this.world) return;
    const saved = this.writeSave();
    if (!saved) {
      this.overlay.setSaveStatus('Could not write the save (browser storage may be full).');
      return;
    }
    const clock = new Date().toLocaleTimeString();
    this.overlay.setSaveStatus(
      `Saved at ${clock} — scenario time ${this.world.timeS.toFixed(0)} s, ${this.world.cars.length} cars.`,
    );
    this.overlay.setContinueAvailable(true);
    this.overlay.toastMessage('Run saved in this browser.');
  }

  private loadNow(): void {
    let file: SaveFile | null = null;
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) file = JSON.parse(raw) as SaveFile;
    } catch {
      file = null;
    }
    if (!file || file.version !== 1 || !file.world) {
      this.overlay.toastMessage('No saved run found in this browser.');
      return;
    }
    this.restore(file);
  }

  private restore(file: SaveFile): void {
    try {
      this.settings = { ...DEFAULT_SETTINGS, ...file.settings };
      const weatherOverride =
        this.settings.weatherOverride === 'scenario'
          ? undefined
          : (this.settings.weatherOverride as WeatherId);
      const world = createWorld(file.world.scenarioId, {
        difficulty: this.settings.difficulty,
        safetyOverride: this.settings.safety,
        weatherOverride,
      });
      world.importSave(file.world);
      this.world = world;
      this.scenarioId = file.world.scenarioId;
      this.view.setWorld(world);
      this.view.setQuality(this.settings.quality, world.weather, this.timeOfDayFor(world, this.settings));
      this.mode = 'cab';
      this.look = { yaw: 0, pitch: -0.22 };
      this.prevCarS = world.cars.map((car) => car.sM);
      this.accumulator = 0;
      this.paused = false;
      this.running = !world.completed;
      this.revIndex =
        world.controls.reverser === 1 ? 1 : world.controls.reverser === -1 ? 3 : 0;
      this.overlay.showGame(world);
      (document.activeElement as HTMLElement | null)?.blur();
      void this.audio.start().then(() => this.audio.setVolumes(this.settings.masterVolume, this.settings.ambienceVolume));
      if (world.completed) {
        this.overlay.showResults(world);
      } else {
        this.overlay.toastMessage(`Resumed: ${world.scenario.title}, ${world.timeS.toFixed(0)} s elapsed.`, 3200);
      }
      this.overlay.setSaveStatus(`Loaded save from ${new Date(file.savedAtIso).toLocaleString()}.`);
    } catch (error) {
      this.overlay.toastMessage(
        `That save could not be loaded: ${error instanceof Error ? error.message : 'unknown error'}`,
        4000,
      );
    }
  }

  private exportSave(): void {
    if (!this.world) return;
    const file = this.writeSave();
    if (!file) {
      this.overlay.toastMessage('Could not build the save file.');
      return;
    }
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `railsim-${this.scenarioId}-${Math.round(this.world.timeS)}s.json`;
    link.click();
    URL.revokeObjectURL(url);
    this.overlay.setSaveStatus('Exported a JSON save. It can be imported on any machine.');
  }

  private async importSave(file: File): Promise<void> {
    try {
      const parsed = JSON.parse(await file.text()) as SaveFile;
      if (parsed.version !== 1 || !parsed.world) throw new Error('Not a Railsim save');
      this.restore(parsed);
    } catch (error) {
      this.overlay.toastMessage(
        `Import failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        4000,
      );
    }
  }
}

function loadSettings(): Partial<Settings> {
  try {
    const raw = localStorage.getItem('railsim.settings.v1');
    if (raw) return JSON.parse(raw) as Partial<Settings>;
  } catch {
    // Settings remain at defaults.
  }
  return {};
}
