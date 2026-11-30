/**
 * Exterior train model. Cars are positioned from the simulation's arc-length
 * state, oriented with the track basis. Visual only: nothing here feeds back into
 * the physics.
 */

import * as THREE from 'three';
import { frameAt } from './trackScene';
import type { Track } from '../sim/track';
import type { VehicleSpec } from '../sim/types';

const LOCO_BODY = 0x1d3446;
const LOCO_NOSE = 0xe0b53f;
const ROOF = 0x555a58;
const UNDERFRAME = 0x23272a;
const COACH_BODY = 0x4f2b2b;
const COACH_BAND = 0xd9cdb2;
const GLASS = 0x131d20;

export class TrainView {
  readonly group = new THREE.Group();
  private readonly cars: THREE.Group[] = [];
  private readonly loco: THREE.Group;
  private pantographArm: THREE.Group | null = null;
  private pantographUp = 0;
  private headlight: THREE.SpotLight;
  private readonly carSpecs: VehicleSpec[];

  constructor(locoSpec: VehicleSpec, coachSpec: VehicleSpec, coachCount: number) {
    this.group.name = 'train';
    this.carSpecs = [locoSpec, ...Array.from({ length: coachCount }, () => coachSpec)];
    this.loco = buildLoco(locoSpec);
    this.cars.push(this.loco);
    for (let i = 0; i < coachCount; i++) {
      const coach = buildCoach(coachSpec, i);
      this.cars.push(coach);
      this.group.add(coach);
    }
    this.group.add(this.loco);
    this.headlight = buildHeadlight();
    this.loco.add(this.headlight);
    this.pantographArm = this.loco.getObjectByName('pantograph') as THREE.Group;
  }

  get locoLength(): number {
    return this.carSpecs[0].lengthM;
  }

  setLocoVisible(visible: boolean): void {
    this.loco.visible = visible;
  }

  setPantograph(up: boolean, dtS: number): void {
    const target = up ? 1 : 0;
    this.pantographUp += (target - this.pantographUp) * Math.min(1, dtS * 4.5);
    if (this.pantographArm) {
      this.pantographArm.rotation.z = -this.pantographUp * 1.02;
    }
  }

  setHeadlights(level: number): void {
    this.headlight.intensity = level > 0 ? (level === 2 ? 2600 : 1200) : 0;
  }

  update(track: Track, carPositions: number[]): void {
    for (let i = 0; i < this.cars.length && i < carPositions.length; i++) {
      const car = this.cars[i];
      const s = carPositions[i];
      const frame = frameAt(track, s);
      const grade = track.sample(s).gradeSin;
      const cosP = Math.sqrt(Math.max(0, 1 - grade * grade));
      const forward = new THREE.Vector3(frame.fx * cosP, grade, frame.fz * cosP).normalize();
      const left = new THREE.Vector3(frame.lx, 0, frame.lz);
      const up = new THREE.Vector3().crossVectors(left, forward).normalize();
      const matrix = new THREE.Matrix4().makeBasis(forward, up, left);
      car.quaternion.setFromRotationMatrix(matrix);
      car.position.set(frame.x, frame.y, frame.z);
    }
  }

  /** Pose of the very front of the leading vehicle, for the cab and cameras. */
  frontPose(track: Track, frontSM: number): {
    position: THREE.Vector3;
    forward: THREE.Vector3;
    up: THREE.Vector3;
    left: THREE.Vector3;
  } {
    const frame = frameAt(track, frontSM);
    const grade = track.sample(frontSM).gradeSin;
    const cosP = Math.sqrt(Math.max(0, 1 - grade * grade));
    const forward = new THREE.Vector3(frame.fx * cosP, grade, frame.fz * cosP).normalize();
    const left = new THREE.Vector3(frame.lx, 0, frame.lz);
    const up = new THREE.Vector3().crossVectors(left, forward).normalize();
    return { position: new THREE.Vector3(frame.x, frame.y, frame.z), forward, up, left };
  }
}

function buildLoco(spec: VehicleSpec): THREE.Group {
  const g = new THREE.Group();
  g.name = 'loco';
  const L = spec.lengthM;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(L - 0.7, 2.9, 2.85),
    new THREE.MeshStandardMaterial({ color: LOCO_BODY, roughness: 0.62, metalness: 0.18 }),
  );
  body.position.set(0, 2.45, 0);
  g.add(body);

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(L - 2.2, 0.28, 2.6),
    new THREE.MeshStandardMaterial({ color: ROOF, roughness: 0.8 }),
  );
  roof.position.set(0, 3.98, 0);
  g.add(roof);

  // Yellow cab front.
  const nose = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 2.1, 2.8),
    new THREE.MeshStandardMaterial({ color: LOCO_NOSE, roughness: 0.55 }),
  );
  nose.position.set(L / 2 - 0.35, 2.0, 0);
  g.add(nose);

  // Cab windows, both sides of the front and along the body.
  const frontGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.85, 1.9),
    new THREE.MeshStandardMaterial({ color: GLASS, roughness: 0.12, metalness: 0.7 }),
  );
  frontGlass.position.set(L / 2 - 0.08, 3.25, 0);
  g.add(frontGlass);
  for (const side of [-1, 1]) {
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(L - 3.6, 0.72, 0.06),
      new THREE.MeshStandardMaterial({ color: GLASS, roughness: 0.15, metalness: 0.6 }),
    );
    band.position.set(-0.6, 3.3, side * 1.44);
    g.add(band);
    const sideWindow = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 0.7, 0.06),
      new THREE.MeshStandardMaterial({ color: GLASS, roughness: 0.15 }),
    );
    sideWindow.position.set(L / 2 - 2.3, 3.3, side * 1.44);
    g.add(sideWindow);
  }

  // Headlight discs.
  for (const side of [-0.9, 0.9]) {
    const lamp = new THREE.Mesh(
      new THREE.CircleGeometry(0.13, 12),
      new THREE.MeshBasicMaterial({ color: 0xfff2cf }),
    );
    lamp.position.set(L / 2 - 0.06, 1.85, side);
    lamp.rotation.y = Math.PI / 2;
    g.add(lamp);
  }

  // Underframe + bogies.
  const frame = new THREE.Mesh(
    new THREE.BoxGeometry(L - 1.4, 0.45, 2.5),
    new THREE.MeshStandardMaterial({ color: UNDERFRAME, roughness: 0.9 }),
  );
  frame.position.set(0, 0.98, 0);
  g.add(frame);
  for (const bx of [-5.7, 5.4]) {
    g.add(buildBogie(bx));
  }

  // Pantograph, hinged at the roof.
  const panto = new THREE.Group();
  panto.name = 'pantograph';
  panto.position.set(-1.6, 4.12, 0);
  const lower = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 0.07, 0.07),
    new THREE.MeshStandardMaterial({ color: 0x868d8a, metalness: 0.6, roughness: 0.4 }),
  );
  lower.position.set(0.8, 0, 0);
  panto.add(lower);
  const upper = new THREE.Mesh(
    new THREE.BoxGeometry(1.7, 0.06, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x868d8a, metalness: 0.6, roughness: 0.4 }),
  );
  upper.position.set(1.6, 0.35, 0);
  upper.rotation.z = 0.35;
  panto.add(upper);
  const shoe = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.05, 1.7),
    new THREE.MeshStandardMaterial({ color: 0x2a2d2c, metalness: 0.5 }),
  );
  shoe.position.set(2.3, 0.7, 0);
  panto.add(shoe);
  panto.rotation.z = 0;
  g.add(panto);

  addShadow(g, L);
  return g;
}

function buildCoach(spec: VehicleSpec, index: number): THREE.Group {
  const g = new THREE.Group();
  g.name = `coach-${index}`;
  const L = spec.lengthM;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(L, 2.85, 2.8),
    new THREE.MeshStandardMaterial({ color: COACH_BODY, roughness: 0.7 }),
  );
  body.position.set(0, 2.42, 0);
  g.add(body);

  // Cream band at window level.
  const band = new THREE.Mesh(
    new THREE.BoxGeometry(L + 0.02, 0.95, 2.84),
    new THREE.MeshStandardMaterial({ color: COACH_BAND, roughness: 0.75 }),
  );
  band.position.set(0, 3.15, 0);
  g.add(band);

  // Individual windows give the coach a human scale.
  const glassMat = new THREE.MeshStandardMaterial({ color: GLASS, roughness: 0.14, metalness: 0.6 });
  const windowCount = 9;
  for (let i = 0; i < windowCount; i++) {
    const x = -L / 2 + 2.4 + i * ((L - 4.8) / (windowCount - 1));
    for (const side of [-1, 1]) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.72, 0.05), glassMat);
      win.position.set(x, 3.2, side * 1.43);
      g.add(win);
    }
  }

  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      const door = new THREE.Mesh(
        new THREE.BoxGeometry(0.85, 2.1, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x2e2a26, roughness: 0.8 }),
      );
      door.position.set(end * (L / 2 - 1.1), 2.05, side * 1.425);
      g.add(door);
    }
  }

  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(L - 1.2, 0.22, 2.55),
    new THREE.MeshStandardMaterial({ color: ROOF, roughness: 0.85 }),
  );
  roof.position.set(0, 3.9, 0);
  g.add(roof);

  for (const bx of [-8.0, 8.0]) {
    g.add(buildBogie(bx));
  }
  addShadow(g, L);
  return g;
}

function buildBogie(x: number): THREE.Group {
  const g = new THREE.Group();
  const frameMesh = new THREE.Mesh(
    new THREE.BoxGeometry(3.1, 0.5, 2.2),
    new THREE.MeshStandardMaterial({ color: 0x1d2022, roughness: 0.9 }),
  );
  frameMesh.position.set(x, 0.66, 0);
  g.add(frameMesh);
  const wheelGeo = new THREE.CylinderGeometry(0.44, 0.44, 0.16, 14);
  for (const dx of [-0.95, 0.95]) {
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(
        wheelGeo,
        new THREE.MeshStandardMaterial({ color: 0x33383a, roughness: 0.5, metalness: 0.6 }),
      );
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(x + dx, 0.44, side * 0.76);
      g.add(wheel);
    }
  }
  return g;
}

function addShadow(g: THREE.Group, lengthM: number): void {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 32;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(64, 16, 2, 64, 16, 62);
    gradient.addColorStop(0, 'rgba(0,0,0,0.55)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 32);
  }
  const tex = new THREE.CanvasTexture(canvas);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(lengthM * 1.05, 3.4),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.7 }),
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.02;
  g.add(plane);
}

function buildHeadlight(): THREE.SpotLight {
  const light = new THREE.SpotLight(0xfff1d0, 0, 260, Math.PI / 7, 0.55, 1.2);
  light.position.set(9.0, 2.0, 0);
  light.target.position.set(80, 0.2, 0);
  light.castShadow = false;
  return light;
}
