/**
 * Renderer, camera modes and per-frame presentation. The simulation is stepped by
 * the app; this module only reads state and interpolates between the last two
 * fixed steps so motion is smooth at any display refresh rate.
 */

import * as THREE from 'three';
import type { Track } from '../sim/track';
import type { SimWorld } from '../sim/world';
import type { Aspect, TimeOfDay, WeatherProfile } from '../sim/types';
import { clamp } from '../sim/mathx';
import { Environment, type Quality } from './environment';
import { buildTrackScene, frameAt, updateSignalLamps, type SignalLampSet } from './trackScene';
import { TrainView } from './trainView';
import { CabView, type CabGaugeState, type ControlId } from './cabView';

export type CameraMode = 'cab' | 'ride' | 'trackside';

const CLOCK_ORIGIN_S = 9 * 3600; // 09:00:00 scenario clock

export interface ViewUpdateOptions {
  world: SimWorld;
  prevCarS: number[];
  alpha: number;
  dtS: number;
  timeS: number;
  mode: CameraMode;
  look: { yaw: number; pitch: number };
  pixelRatio: number;
}

export class RailView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly cab: CabView;
  readonly track: Track;
  readonly environment: Environment;
  readonly worldCamera: THREE.PerspectiveCamera;
  private train: TrainView | null = null;
  private readonly signalLamps: THREE.InstancedMesh;
  private readonly signalSets: SignalLampSet[];
  private tracksideIndex = 0;
  private lastSignalUpdate = 0;
  private quality: Quality;
  private lampAspects = new Map<string, Aspect>();

  constructor(canvas: HTMLCanvasElement, track: Track, weather: WeatherProfile, timeOfDay: TimeOfDay, quality: Quality) {
    this.track = track;
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    this.scene = new THREE.Scene();
    this.environment = new Environment(this.scene);
    this.environment.initialise(weather, timeOfDay, quality);

    const trackScene = buildTrackScene(track, quality);
    this.scene.add(trackScene.group);
    this.signalLamps = trackScene.lamps;
    this.signalSets = trackScene.signals;

    this.cab = new CabView();
    this.cab.group.visible = false;
    this.scene.add(this.cab.group);

    this.worldCamera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 14_000);
    this.scene.add(this.worldCamera);
    this.resize(window.innerWidth, window.innerHeight);
    this.placeTitleCamera();
  }

  /** A fixed three-quarter view of the line, used behind the title card. */
  private placeTitleCamera(): void {
    const frame = frameAt(this.track, 240);
    this.worldCamera.position.set(frame.x + frame.lx * 9, frame.y + 6.5, frame.z + frame.lz * 9);
    const ahead = this.track.positionAt(520);
    this.worldCamera.up.set(0, 1, 0);
    this.worldCamera.lookAt(ahead.xM, ahead.yM + 2.5, ahead.zM);
  }

  clearWorld(): void {
    if (this.train) {
      this.scene.remove(this.train.group);
      this.train = null;
    }
    this.cab.group.visible = false;
    this.placeTitleCamera();
  }

  setWorld(world: SimWorld): void {
    if (this.train) {
      this.scene.remove(this.train.group);
      this.train = null;
    }
    const loco = world.cars[0]?.spec;
    const coach = world.cars[1]?.spec;
    if (!loco || !coach) return;
    this.train = new TrainView(loco, coach, world.cars.length - 1);
    this.scene.add(this.train.group);
    this.tracksideIndex = 0;
    this.lampAspects.clear();
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    const aspect = width / Math.max(1, height);
    this.worldCamera.aspect = aspect;
    this.worldCamera.updateProjectionMatrix();
    this.cab.resize(aspect);
  }

  setPixelRatio(ratio: number): void {
    this.renderer.setPixelRatio(clamp(ratio, 0.5, 2));
  }

  setQuality(quality: Quality, weather: WeatherProfile, timeOfDay: TimeOfDay): void {
    this.quality = quality;
    this.environment.setQuality(quality, weather);
    this.environment.initialise(weather, timeOfDay, quality);
  }

  update(opts: ViewUpdateOptions): void {
    const { world, prevCarS, alpha, dtS, timeS, mode, look } = opts;
    if (!this.train) return;
    const positions = world.cars.map((car, i) => {
      const prev = prevCarS[i] ?? car.sM;
      return prev + (car.sM - prev) * alpha;
    });
    this.train.update(this.track, positions);
    this.train.setPantograph(world.controls.pantographUp, dtS);
    this.train.setLocoVisible(mode !== 'cab');
    const night = this.environment.isNight;
    const headlightLevel = world.controls.headlights > 0 ? world.controls.headlights : 0;
    this.train.setHeadlights(night ? headlightLevel : 0);

    const frontS = positions[0] + world.cars[0].spec.lengthM / 2;
    this.cab.setPose(this.track, frontS);
    this.cab.syncControls(world.controls, world.effectiveMasterValue);
    this.cab.setNight(night, world.controls.headlights);
    this.cab.setWipers(world.controls.wipersOn, timeS);
    this.cab.group.visible = mode === 'cab';
    if (mode === 'cab') {
      this.cab.setLook(look.yaw, look.pitch);
    }

    const activeCamera = this.chooseCamera(world, frontS, mode);
    this.environment.update(activeCamera, dtS, this.track.tunnelAt(world.headM));

    const gaugeState = this.gaugeState(world);
    this.cab.updateGauges(gaugeState, timeS);

    if (timeS - this.lastSignalUpdate > 0.2) {
      this.lastSignalUpdate = timeS;
      this.updateSignals(world);
    }
  }

  private updateSignals(world: SimWorld): void {
    for (const sig of world.signalling.signals) this.lampAspects.set(sig.def.id, sig.aspect);
    updateSignalLamps(this.signalLamps, this.signalSets, this.lampAspects);
  }

  private chooseCamera(world: SimWorld, frontS: number, mode: CameraMode): THREE.Camera {
    if (mode === 'cab') return this.cab.camera;
    if (mode === 'ride') {
      const pose = this.train!.frontPose(this.track, Math.max(2, frontS - 1.2));
      const pos = pose.position.clone().addScaledVector(pose.up, 4.16);
      // A touch of forward motion lean makes the ride camera feel mounted, not floating.
      this.worldCamera.position.copy(pos);
      const ahead = Math.min(this.track.lengthM - 2, world.headM + 190);
      const target = this.track.positionAt(ahead);
      this.worldCamera.up.copy(pose.up);
      this.worldCamera.lookAt(target.xM, target.yM + 2.0, target.zM);
      return this.worldCamera;
    }
    const cameras = this.track.tracksideCameras;
    let authored: (typeof cameras)[number] | null = null;
    if (cameras.length > 0) {
      while (
        this.tracksideIndex < cameras.length - 1 &&
        cameras[this.tracksideIndex].sM < world.headM - 30
      ) {
        this.tracksideIndex++;
      }
      const candidate = cameras[this.tracksideIndex];
      // Only use an authored camera when it is close enough to the train to read;
      // otherwise a fixed 70 m virtual viewpoint keeps the shot useful on the long
      // gaps between the authored positions.
      if (candidate.sM > world.headM - 40 && candidate.sM < world.headM + 260) {
        authored = candidate;
      }
    }
    if (authored) {
      const frame = frameAt(this.track, authored.sM);
      const lateral = authored.side === 'left' ? authored.offsetM : -authored.offsetM;
      this.worldCamera.position.set(
        frame.x + frame.lx * lateral,
        frame.y + authored.heightM,
        frame.z + frame.lz * lateral,
      );
    } else {
      const aheadM = Math.min(this.track.lengthM - 5, world.headM + 70);
      const inTunnel = this.track.tunnelAt(aheadM);
      // Stand on the outside of the curve so the train comes toward the camera.
      const side = this.track.curvatureAt(aheadM) > 1e-5 ? -1 : 1;
      const lateral = inTunnel ? 2.0 : side * 13;
      const frame = frameAt(this.track, aheadM);
      this.worldCamera.position.set(
        frame.x + frame.lx * lateral,
        frame.y + (inTunnel ? 2.6 : 3.4),
        frame.z + frame.lz * lateral,
      );
    }
    const head = this.track.positionAt(world.headM);
    this.worldCamera.up.set(0, 1, 0);
    this.worldCamera.lookAt(head.xM, head.yM + 2.2, head.zM);
    return this.worldCamera;
  }

  private gaugeState(world: SimWorld): CabGaugeState {
    return {
      speedKph: world.speedKph,
      limitKph: world.effectiveLimitKph(),
      brakePipePa: world.brakeSummary().brakePipePa,
      brakeCylinderPa: world.brakeSummary().maxCylinderPa,
      mainReservoirPa: world.mainReservoirPa,
      tractiveForceN: world.loco.tractiveForceN,
      notch: world.notch,
      reverser: world.controls.reverser,
      dynamicForceN: world.loco.dynamicBrakeForceN,
      penalty: world.penaltyActive,
      wheelSlip: world.wheelSlip,
      timeString: formatClock(world.timeS),
    };
  }

  pick(ndcX: number, ndcY: number, mode: CameraMode): ControlId | null {
    if (mode !== 'cab') return null;
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.cab.camera);
    this.scene.updateMatrixWorld(true);
    return this.cab.pick(raycaster);
  }

  render(): void {
    const camera =
      this.cab.group.visible
        ? this.cab.camera
        : this.worldCamera;
    this.renderer.render(this.scene, camera);
  }

  get modeCamera(): THREE.Camera {
    return this.cab.group.visible ? this.cab.camera : this.worldCamera;
  }

  get drawCalls(): number {
    return this.renderer.info.render.calls;
  }

  get triangles(): number {
    return this.renderer.info.render.triangles;
  }

  get qualityLevel(): Quality {
    return this.quality;
  }
}

export function formatClock(timeS: number): string {
  const total = Math.floor(CLOCK_ORIGIN_S + timeS);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatScheduleClock(scenarioSeconds: number): string {
  return formatClock(scenarioSeconds);
}

export function formatDuration(seconds: number): string {
  const sign = seconds < 0 ? '-' : '+';
  const abs = Math.abs(Math.round(seconds));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, '0')}`;
}
