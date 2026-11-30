/**
 * The cab. Geometry is fixed in cab space; the group is placed at the front of the
 * locomotive from the interpolated simulation state. Instruments are canvas
 * textures refreshed from simulation values, and every control is pickable.
 */

import * as THREE from 'three';
import type { Track } from '../sim/track';
import type { Aspect, ControlsState } from '../sim/types';
import { clamp } from '../sim/mathx';

export type ControlId =
  | 'master'
  | 'autoBrake'
  | 'independentBrake'
  | 'dynamicBrake'
  | 'reverser'
  | 'pantograph'
  | 'mcb'
  | 'horn'
  | 'lights'
  | 'wipers'
  | 'aws'
  | 'vigilance'
  | 'dra';

export interface CabGaugeState {
  speedKph: number;
  limitKph: number;
  brakePipePa: number;
  brakeCylinderPa: number;
  mainReservoirPa: number;
  tractiveForceN: number;
  notch: number;
  reverser: number;
  dynamicForceN: number;
  penalty: boolean;
  wheelSlip: boolean;
  timeString: string;
}

interface Gauge {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  draw: (ctx: CanvasRenderingContext2D, state: CabGaugeState) => void;
  lastKey: string;
}

interface Lever {
  id: ControlId;
  group: THREE.Group;
  pivot: THREE.Group;
  map: (value: number) => number;
}

const CAB_DARK = 0x1e2624;
const CAB_TRIM = 0x39413d;

export class CabView {
  readonly group = new THREE.Group();
  readonly camera: THREE.PerspectiveCamera;
  private readonly rig: THREE.Group;
  private readonly gauges: Gauge[] = [];
  private readonly levers: Lever[] = [];
  private readonly pickables: THREE.Object3D[] = [];
  private readonly buttonStates = new Map<string, boolean>();
  private buttonCanvas: HTMLCanvasElement;
  private buttonCtx: CanvasRenderingContext2D | null;
  private buttonTexture: THREE.CanvasTexture;
  private wiperPivots: THREE.Group[] = [];
  private lastGaugeDraw = 0;
  private lastButtonKey = '';
  private light: THREE.SpotLight;

  constructor() {
    this.group.name = 'cab';
    // The cab is ~3.3 m deep behind the windscreen: eye, desk and console need real
    // spacing or the instruments fill the view and the window ends up overhead.
    // The shell stops at the windscreen bulkhead. Extending it beyond the glass
    // would put a black roof over the view and wall the driver in.
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 0.12, 2.9),
      new THREE.MeshStandardMaterial({ color: 0x1c2220, roughness: 1 }),
    );
    floor.position.set(-5.36, 1.1, 0);
    this.group.add(floor);

    const ceiling = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 0.1, 2.9),
      new THREE.MeshStandardMaterial({ color: 0x9a9d95, roughness: 0.9 }),
    );
    ceiling.position.set(-5.36, 4.02, 0);
    this.group.add(ceiling);

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(3.3, 2.9, 0.08),
        new THREE.MeshStandardMaterial({ color: CAB_DARK, roughness: 0.92 }),
      );
      wall.position.set(-5.36, 2.55, side * 1.44);
      this.group.add(wall);
      const window = new THREE.Mesh(
        new THREE.BoxGeometry(2.8, 1.05, 0.03),
        new THREE.MeshPhysicalMaterial({ color: 0x9fb6b6, transparent: true, opacity: 0.13, roughness: 0.05, metalness: 0 }),
      );
      window.position.set(-5.2, 3.28, side * 1.43);
      this.group.add(window);
    }

    // Front bulkhead below the windscreen, pillars and roof header.
    const lowerFront = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 1.6, 2.9),
      new THREE.MeshStandardMaterial({ color: CAB_DARK, roughness: 0.92 }),
    );
    lowerFront.position.set(-3.72, 1.9, 0);
    this.group.add(lowerFront);
    for (const side of [-1, 1]) {
      const pillar = new THREE.Mesh(
        new THREE.BoxGeometry(0.2, 1.6, 0.28),
        new THREE.MeshStandardMaterial({ color: CAB_TRIM, roughness: 0.8 }),
      );
      pillar.position.set(-3.72, 3.3, side * 1.28);
      this.group.add(pillar);
      const quarter = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 1.5, 0.55),
        new THREE.MeshStandardMaterial({ color: CAB_DARK, roughness: 0.92 }),
      );
      quarter.position.set(-3.72, 3.3, side * 1.26);
      this.group.add(quarter);
    }
    const header = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.42, 2.9),
      new THREE.MeshStandardMaterial({ color: CAB_DARK, roughness: 0.9 }),
    );
    header.position.set(-3.72, 3.98, 0);
    this.group.add(header);
    const centrePillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 1.25, 0.09),
      new THREE.MeshStandardMaterial({ color: CAB_TRIM, roughness: 0.8 }),
    );
    centrePillar.position.set(-3.7, 3.32, 0);
    this.group.add(centrePillar);

    // Two panes of glass.
    for (const side of [-1, 1]) {
      const pane = new THREE.Mesh(
        new THREE.PlaneGeometry(1.18, 1.22),
        new THREE.MeshPhysicalMaterial({
          color: 0xa8bdbd,
          transparent: true,
          opacity: 0.1,
          roughness: 0.04,
          metalness: 0.0,
          side: THREE.DoubleSide,
        }),
      );
      pane.position.set(-3.69, 3.3, side * 0.63);
      pane.rotation.y = Math.PI / 2;
      this.group.add(pane);
    }

    // Rear bulkhead and driver's seat.
    const rear = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 2.9, 2.9),
      new THREE.MeshStandardMaterial({ color: CAB_DARK, roughness: 0.95 }),
    );
    rear.position.set(-7.02, 2.55, 0);
    this.group.add(rear);
    // The driver's eye is at x=-5.0, looking +x over the desk toward the glass.
    const seat = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.14, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x2e3a44, roughness: 0.85 }),
    );
    seat.position.set(-5.15, 1.95, 0.15);
    this.group.add(seat);
    const back = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.95, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x2e3a44, roughness: 0.85 }),
    );
    back.position.set(-5.28, 2.5, 0.15);
    this.group.add(back);

    // Desk.
    const desk = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.1, 2.75),
      new THREE.MeshStandardMaterial({ color: 0x20272a, roughness: 0.7 }),
    );
    desk.position.set(-3.95, 2.3, 0);
    this.group.add(desk);
    // Instrument binnacle, tilted toward the driver and centred on the driving
    // position (z = +0.3) rather than the cab centreline.
    const console = new THREE.Group();
    console.position.set(-4.0, 2.58, 0.15);
    // Top tipped slightly away from the driver so the faces look up at the eye.
    console.rotation.z = -0.35;
    this.group.add(console);
    const face = new THREE.Mesh(
      new THREE.BoxGeometry(0.06, 0.36, 1.55),
      new THREE.MeshStandardMaterial({ color: 0x151b1c, roughness: 0.85 }),
    );
    console.add(face);

    this.addGauge(console, -0.06, -0.45, (ctx, s) => drawSpeedGauge(ctx, s), 256);
    this.addGauge(console, -0.06, 0.0, (ctx, s) => drawBrakeGauge(ctx, s), 256);
    this.addGauge(console, -0.06, 0.45, (ctx, s) => drawTractionGauge(ctx, s), 256);

    // Small status display on the desk between the levers.
    this.buttonCanvas = document.createElement('canvas');
    this.buttonCanvas.width = 512;
    this.buttonCanvas.height = 128;
    this.buttonCtx = this.buttonCanvas.getContext('2d');
    this.buttonTexture = new THREE.CanvasTexture(this.buttonCanvas);
    this.buttonTexture.colorSpace = THREE.SRGBColorSpace;
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.72, 0.3),
      new THREE.MeshBasicMaterial({ map: this.buttonTexture }),
    );
    // Laid on the right-hand desk, turned so the row of buttons reads across the
    // desk rather than running away from the driver.
    panel.position.set(-4.0, 2.355, -0.2);
    panel.rotation.set(-Math.PI / 2, 0, Math.PI / 2);
    this.group.add(panel);
    this.drawButtons(this.defaultButtonStates());
    this.addButtonPicks();

    this.addLever('master', -4.35, 2.35, 0.9, (v) => -0.14 - v * 0.72, 'MSTR');
    this.addLever('autoBrake', -4.35, 2.35, 0.6, (v) => -0.14 - v * 0.62, 'TRAIN');
    this.addLever('independentBrake', -4.35, 2.35, 0.3, (v) => -0.14 - v * 0.62, 'IND');
    this.addLever('dynamicBrake', -4.35, 2.35, -0.3, (v) => -0.14 - v * 0.62, 'DYN');
    this.addLever('reverser', -4.35, 2.35, 0.0, (v) => -0.5 + v * 0.5, 'REV');

    // Wipers on the inside of the windscreen.
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(-3.66, 2.78, side * 0.4);
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(0.018, 0.03, 0.72),
        new THREE.MeshStandardMaterial({ color: 0x0d1010, roughness: 0.8 }),
      );
      arm.position.set(0, 0, 0.36);
      pivot.add(arm);
      pivot.userData.baseZ = side * 0.55;
      this.group.add(pivot);
      this.wiperPivots.push(pivot);
    }

    // Cab light for night work.
    const lamp = new THREE.PointLight(0xffd9a0, 6, 7, 2);
    lamp.position.set(-4.2, 3.7, 0.8);
    this.group.add(lamp);

    this.light = new THREE.SpotLight(0xfff0d0, 0, 340, Math.PI / 5.5, 0.5, 1.1);
    this.light.position.set(-3.6, 2.9, 0);
    this.light.target.position.set(120, 0.0, 0);
    this.group.add(this.light);
    this.group.add(this.light.target);

    // Camera rig: the camera's -Z must look along cab +X.
    this.rig = new THREE.Group();
    this.rig.position.set(-5.0, 2.98, 0.15);
    this.rig.rotation.y = -Math.PI / 2;
    this.group.add(this.rig);
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.03, 16_000);
    this.rig.add(this.camera);
  }

  private addGauge(
    parent: THREE.Object3D,
    x: number,
    z: number,
    draw: (ctx: CanvasRenderingContext2D, s: CabGaugeState) => void,
    size: number,
  ): void {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: texture });
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.11, 40), mat);
    mesh.position.set(x, 0, z);
    // Face the driver: the cab eye sits at smaller x than the console.
    mesh.rotation.y = -Math.PI / 2;
    parent.add(mesh);
    const bezel = new THREE.Mesh(
      new THREE.TorusGeometry(0.113, 0.009, 8, 36),
      new THREE.MeshStandardMaterial({ color: 0x0c1111, roughness: 0.6, metalness: 0.4 }),
    );
    bezel.position.set(x + 0.004, 0, z);
    bezel.rotation.y = -Math.PI / 2;
    parent.add(bezel);
    this.gauges.push({ canvas, ctx, texture, draw, lastKey: '' });
  }

  private addLever(
    id: ControlId,
    x: number,
    y: number,
    z: number,
    map: (value: number) => number,
    label: string,
  ): void {
    const group = new THREE.Group();
    group.position.set(x, y + 0.05, z);
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.062, 0.04, 14),
      new THREE.MeshStandardMaterial({ color: 0x2a312e, roughness: 0.6, metalness: 0.3 }),
    );
    group.add(base);
    const pivot = new THREE.Group();
    pivot.position.y = 0.03;
    pivot.rotation.z = -0.14;
    const arm = new THREE.Mesh(
      new THREE.BoxGeometry(0.028, 0.17, 0.028),
      new THREE.MeshStandardMaterial({ color: 0x9aa3a0, roughness: 0.4, metalness: 0.6 }),
    );
    arm.position.y = 0.085;
    pivot.add(arm);
    const handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.05, 0.07),
      new THREE.MeshStandardMaterial({ color: 0x151918, roughness: 0.5 }),
    );
    handle.position.y = 0.2;
    pivot.add(handle);
    group.add(pivot);

    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 128;
    labelCanvas.height = 32;
    const lctx = labelCanvas.getContext('2d');
    if (lctx) {
      lctx.fillStyle = '#c9c2b2';
      lctx.font = '600 17px system-ui, sans-serif';
      lctx.textAlign = 'center';
      lctx.fillText(label, 64, 22);
    }
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, 0.04),
      new THREE.MeshBasicMaterial({ map: labelTex, transparent: true }),
    );
    plate.position.set(0.0, 0.012, 0.115);
    plate.rotation.x = -Math.PI / 2;
    group.add(plate);

    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.3, 0.24),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.position.y = 0.14;
    hit.userData.control = id;
    group.add(hit);
    this.pickables.push(hit);

    this.group.add(group);
    this.levers.push({ id, group, pivot, map });
  }

  private addButtonPicks(): void {
    const ids: ControlId[] = ['pantograph', 'mcb', 'horn', 'lights', 'wipers', 'aws', 'vigilance', 'dra'];
    ids.forEach((id, i) => {
      const hit = new THREE.Mesh(
        new THREE.BoxGeometry(0.145, 0.02, 0.105),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      // 8 cells across z on the left-hand desk panel.
      hit.position.set(-4.0, 2.37, -0.56 + ((i + 0.5) / 8) * 0.72);
      hit.userData.control = id;
      this.group.add(hit);
      this.pickables.push(hit);
    });
  }

  setPose(track: Track, frontSM: number): void {
    const p = track.positionAt(frontSM);
    const h = track.headingAt(frontSM);
    const grade = track.sample(frontSM).gradeSin;
    const cosP = Math.sqrt(Math.max(0, 1 - grade * grade));
    const forward = new THREE.Vector3(Math.cos(h) * cosP, grade, Math.sin(h) * cosP).normalize();
    const left = new THREE.Vector3(-Math.sin(h), 0, Math.cos(h));
    const up = new THREE.Vector3().crossVectors(left, forward).normalize();
    this.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(forward, up, left));
    this.group.position.set(p.xM, p.yM, p.zM);
  }

  setLook(yaw: number, pitch: number): void {
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = yaw;
    this.camera.rotation.x = pitch;
  }

  setNight(isNight: boolean, headlights: number): void {
    // The headlight is a real scene light, but it only matters after dark; leaving
    // it on in daylight washes the ballast out and hides the route lighting.
    this.light.intensity = !isNight ? 0 : headlights > 0 ? (headlights === 2 ? 900 : 420) : 0;
    const cabLamp = this.group.children.find(
      (c): c is THREE.PointLight => c instanceof THREE.PointLight,
    );
    if (cabLamp) cabLamp.intensity = isNight ? 7.5 : 2.6;
  }

  setWipers(on: boolean, timeS: number): void {
    for (let i = 0; i < this.wiperPivots.length; i++) {
      const pivot = this.wiperPivots[i];
      // Parked straight down, below the sightline, so the blades do not lie across
      // the view when they are switched off.
      pivot.rotation.x = on ? Math.sin(timeS * 4.4 + i * 0.9) * 0.5 - 0.65 : -1.5;
    }
  }

  syncControls(controls: ControlsState, effectiveMaster: number): void {
    const values: Record<ControlId, number> = {
      master: effectiveMaster,
      autoBrake: controls.autoBrake,
      independentBrake: controls.independentBrake,
      dynamicBrake: controls.dynamicBrake,
      reverser: (controls.reverser + 1) / 2,
      pantograph: controls.pantographUp ? 1 : 0,
      mcb: controls.mcbClosed ? 1 : 0,
      horn: 0,
      lights: controls.headlights / 2,
      wipers: controls.wipersOn ? 1 : 0,
      aws: 0,
      vigilance: 0,
      dra: controls.draSet ? 1 : 0,
    };
    for (const lever of this.levers) {
      const v = clamp(values[lever.id], 0, 1);
      lever.pivot.rotation.z = lever.map(v);
    }
    const states = this.defaultButtonStates();
    states.set('pantograph', controls.pantographUp);
    states.set('mcb', controls.mcbClosed);
    states.set('lights', controls.headlights > 0);
    states.set('wipers', controls.wipersOn);
    states.set('dra', controls.draSet);
    const key = [...states.entries()].map(([k, v]) => `${k}${v ? 1 : 0}`).join('');
    if (key !== this.lastButtonKey) {
      this.lastButtonKey = key;
      this.drawButtons(states);
    }
  }

  /** Update the instruments at a modest rate; needles do not need 240 Hz. */
  updateGauges(state: CabGaugeState, nowS: number, force = false): void {
    if (!force && nowS - this.lastGaugeDraw < 0.075) return;
    this.lastGaugeDraw = nowS;
    for (const gauge of this.gauges) {
      const key = `${state.speedKph.toFixed(1)}|${state.limitKph}|${state.brakePipePa}|${state.brakeCylinderPa}|${state.tractiveForceN.toFixed(0)}|${state.penalty}|${state.notch}|${state.reverser}|${state.timeString}`;
      if (!force && key === gauge.lastKey) continue;
      gauge.lastKey = key;
      gauge.ctx.clearRect(0, 0, gauge.canvas.width, gauge.canvas.height);
      gauge.draw(gauge.ctx, state);
      gauge.texture.needsUpdate = true;
    }
  }

  pick(raycaster: THREE.Raycaster): ControlId | null {
    const hits = raycaster.intersectObjects(this.pickables, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.control as ControlId) ?? null;
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  private defaultButtonStates(): Map<string, boolean> {
    if (this.buttonStates.size === 0) {
      for (const id of ['pantograph', 'mcb', 'horn', 'lights', 'wipers', 'aws', 'vigilance', 'dra']) {
        this.buttonStates.set(id, false);
      }
    }
    return new Map(this.buttonStates);
  }

  private drawButtons(states: Map<string, boolean>): void {
    const ctx = this.buttonCtx;
    if (!ctx) return;
    const w = this.buttonCanvas.width;
    const h = this.buttonCanvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#111716';
    ctx.fillRect(0, 0, w, h);
    const ids = ['pantograph', 'mcb', 'horn', 'lights', 'wipers', 'aws', 'vigilance', 'dra'];
    const labels = ['PANTO', 'MCB', 'HORN', 'LIGHTS', 'WIPERS', 'AWS', 'VIGIL', 'DRA'];
    const cellW = w / ids.length;
    ids.forEach((id, i) => {
      const x = i * cellW;
      const on = states.get(id) ?? false;
      ctx.fillStyle = on ? '#2c3a33' : '#1a2120';
      ctx.fillRect(x + 3, 8, cellW - 6, h - 16);
      ctx.strokeStyle = on ? '#ffcf4a' : '#38423e';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 3, 8, cellW - 6, h - 16);
      ctx.fillStyle = on ? '#ffcf4a' : '#8b948e';
      ctx.beginPath();
      ctx.arc(x + cellW / 2, 34, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = on ? '#f4eedf' : '#a8b0ab';
      ctx.font = '600 15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(labels[i], x + cellW / 2, 96);
    });
    this.buttonTexture.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// Instrument faces
// ---------------------------------------------------------------------------

function gaugeBase(ctx: CanvasRenderingContext2D, size: number, label: string): { cx: number; cy: number; r: number } {
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.44;
  ctx.save();
  ctx.fillStyle = '#0b0f0e';
  ctx.beginPath();
  ctx.arc(cx, cy, r + 8, 0, Math.PI * 2);
  ctx.fill();
  const grad = ctx.createRadialGradient(cx - 20, cy - 30, 8, cx, cy, r);
  grad.addColorStop(0, '#f6f0e2');
  grad.addColorStop(1, '#d9d0bd');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3a3a32';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#3d3a31';
  ctx.font = '600 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy + r * 0.52);
  ctx.restore();
  return { cx, cy, r };
}

function drawSpeedGauge(ctx: CanvasRenderingContext2D, s: CabGaugeState): void {
  const size = 256;
  const { cx, cy, r } = gaugeBase(ctx, size, 'km/h');
  const start = Math.PI * 0.78;
  const end = Math.PI * 2.22;
  const max = 160;
  ctx.save();
  for (let v = 0; v <= max; v += 10) {
    const t = v / max;
    const a = start + (end - start) * t;
    const major = v % 20 === 0;
    const r1 = r - 4;
    const r2 = r - (major ? 22 : 13);
    ctx.strokeStyle = v >= 155 ? '#a3342b' : '#3a3a32';
    ctx.lineWidth = major ? 3 : 1.5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
    if (major) {
      ctx.fillStyle = '#3a3a32';
      ctx.font = '600 15px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(v), cx + Math.cos(a) * (r - 38), cy + Math.sin(a) * (r - 38));
    }
  }
  // Limit marker.
  const lt = clamp(s.limitKph / max, 0, 1);
  const la = start + (end - start) * lt;
  ctx.strokeStyle = '#a3342b';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(la) * (r - 2), cy + Math.sin(la) * (r - 2));
  ctx.lineTo(cx + Math.cos(la) * (r - 26), cy + Math.sin(la) * (r - 26));
  ctx.stroke();
  // Needle.
  const v = clamp(s.speedKph, 0, max);
  const a = start + (end - start) * (v / max);
  ctx.strokeStyle = '#b02a20';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(a) * 12, cy - Math.sin(a) * 12);
  ctx.lineTo(cx + Math.cos(a) * (r - 26), cy + Math.sin(a) * (r - 26));
  ctx.stroke();
  ctx.fillStyle = '#1c1c18';
  ctx.beginPath();
  ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#26241f';
  ctx.font = '600 24px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(Math.round(s.speedKph).toString().padStart(3, ' '), cx, cy + 44);
  if (s.wheelSlip) {
    ctx.fillStyle = '#a3342b';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillText('SLIP', cx, cy - 42);
  }
  ctx.restore();
}

function drawBrakeGauge(ctx: CanvasRenderingContext2D, s: CabGaugeState): void {
  const size = 256;
  const { cx, cy, r } = gaugeBase(ctx, size, 'BRAKE kPa');
  const start = Math.PI * 0.75;
  const end = Math.PI * 2.25;
  const outerMax = 600;
  const innerMax = 400;
  ctx.save();
  for (let v = 0; v <= outerMax; v += 50) {
    const a = start + (end - start) * (v / outerMax);
    ctx.strokeStyle = '#3a3a32';
    ctx.lineWidth = v % 100 === 0 ? 2.5 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
    ctx.lineTo(cx + Math.cos(a) * (r - (v % 100 === 0 ? 18 : 10)), cy + Math.sin(a) * (r - (v % 100 === 0 ? 18 : 10)));
    ctx.stroke();
    if (v % 100 === 0) {
      ctx.fillStyle = '#3a3a32';
      ctx.font = '600 12px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(v), cx + Math.cos(a) * (r - 30), cy + Math.sin(a) * (r - 30));
    }
  }
  // Brake pipe needle (blue) and cylinder needle (red).
  for (const [value, max, colour, length] of [
    [s.brakePipePa / 1000, outerMax, '#2d6d8c', r - 18],
    [s.brakeCylinderPa / 1000, innerMax, '#a3342b', r - 46],
  ] as const) {
    const a = start + (end - start) * clamp(value / max, 0, 1);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(a) * 8, cy - Math.sin(a) * 8);
    ctx.lineTo(cx + Math.cos(a) * length, cy + Math.sin(a) * length);
    ctx.stroke();
  }
  ctx.fillStyle = '#1c1c18';
  ctx.beginPath();
  ctx.arc(cx, cy, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2d6d8c';
  ctx.font = '700 15px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`BP ${Math.round(s.brakePipePa / 1000)}`, cx, cy + 34);
  ctx.fillStyle = '#a3342b';
  ctx.fillText(`BC ${Math.round(s.brakeCylinderPa / 1000)}`, cx, cy + 52);
  ctx.restore();
}

function drawTractionGauge(ctx: CanvasRenderingContext2D, s: CabGaugeState): void {
  const size = 256;
  const { cx, cy, r } = gaugeBase(ctx, size, 'kN');
  const start = Math.PI * 0.8;
  const end = Math.PI * 2.2;
  const max = 160;
  ctx.save();
  for (let v = -120; v <= max; v += 20) {
    const t = (v + 120) / (max + 120);
    const a = start + (end - start) * t;
    const major = v % 40 === 0;
    ctx.strokeStyle = v < 0 ? '#2d6d8c' : '#3a3a32';
    ctx.lineWidth = major ? 2.5 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
    ctx.lineTo(cx + Math.cos(a) * (r - (major ? 18 : 10)), cy + Math.sin(a) * (r - (major ? 18 : 10)));
    ctx.stroke();
    if (major) {
      ctx.fillStyle = v < 0 ? '#2d6d8c' : '#3a3a32';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.abs(v)), cx + Math.cos(a) * (r - 32), cy + Math.sin(a) * (r - 32));
    }
  }
  // The traction gauge doubles as the regenerative-brake gauge: when the
  // dynamic brake is producing force, show it as a negative (blue) reading.
  const displayedForceN = s.dynamicForceN > 500 ? -s.dynamicForceN : s.tractiveForceN;
  const value = clamp(displayedForceN / 1000, -120, max);
  const a = start + (end - start) * ((value + 120) / (max + 120));
  ctx.strokeStyle = value < 0 ? '#2d6d8c' : '#a3342b';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(a) * 8, cy - Math.sin(a) * 8);
  ctx.lineTo(cx + Math.cos(a) * (r - 24), cy + Math.sin(a) * (r - 24));
  ctx.stroke();
  ctx.fillStyle = '#1c1c18';
  ctx.beginPath();
  ctx.arc(cx, cy, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#26241f';
  ctx.font = '600 17px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${value < 0 ? '-' : ''}${Math.round(Math.abs(value))}`, cx, cy + 38);
  const label = s.dynamicForceN > 500 ? 'REGEN' : s.tractiveForceN < -200 ? 'BRAKE' : 'TRACTION';
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.fillStyle = '#5a5548';
  ctx.fillText(label, cx, cy + 58);
  ctx.restore();
}

/** Shared canvas face for the next-signal indicator, used by the HUD if needed. */
export function aspectColour(aspect: Aspect | null): string {
  if (aspect === 'danger') return '#ff4b3e';
  if (aspect === 'caution') return '#ffcc33';
  if (aspect === 'clear') return '#3ee06e';
  return '#5b625e';
}
