/**
 * Hand-authored route geometry: permanent way, OLE, signals, stations, tunnel,
 * level crossing and lineside buildings. Everything is placed from the route data
 * (src/data/route.json), not procedurally scattered: sleepers and trees are
 * instanced for draw-call efficiency, but their positions come from authored
 * station/scenery definitions and the survey alignment.
 */

import * as THREE from 'three';
import type { Track } from '../sim/track';
import type { SceneryData, SignalData } from '../sim/types';
import { makeRng } from '../sim/mathx';
import type { Quality } from './environment';

export interface SignalLampSet {
  id: string;
  lampIndices: [number, number, number];
}

export interface TrackSceneResult {
  group: THREE.Group;
  signals: SignalLampSet[];
  lamps: THREE.InstancedMesh;
}

const GAUGE_HALF = 0.7175;
const SLEEPER_SPACING = 0.65;
const CHUNK_LENGTH_M = 200;

interface Frame {
  x: number;
  y: number;
  z: number;
  fx: number;
  fz: number;
  /** Unit lateral vector to the LEFT of the direction of travel. */
  lx: number;
  lz: number;
}

export function frameAt(track: Track, s: number): Frame {
  const p = track.positionAt(s);
  const h = track.headingAt(s);
  const fx = Math.cos(h);
  const fz = Math.sin(h);
  return { x: p.xM, y: p.yM, z: p.zM, fx, fz, lx: -fz, lz: fx };
}

/** Point offset laterally from the track centreline. */
function offsetPoint(frame: Frame, lateralM: number, upM: number): THREE.Vector3 {
  return new THREE.Vector3(
    frame.x + frame.lx * lateralM,
    frame.y + upM,
    frame.z + frame.lz * lateralM,
  );
}

function yawFor(frame: Frame): number {
  return Math.atan2(frame.fz, frame.fx);
}

export function buildTrackScene(track: Track, quality: Quality): TrackSceneResult {
  const group = new THREE.Group();
  group.name = 'route';

  const materials = makeMaterials();
  group.add(buildTerrain(track, quality));
  group.add(buildBallast(track));
  group.add(buildRails(track));
  group.add(buildSleepers(track, quality));
  group.add(buildOle(track, quality));
  const signalResult = buildSignals(track, materials);
  group.add(signalResult.posts, signalResult.heads, signalResult.lamps);
  group.add(buildStations(track, materials));
  group.add(buildCrossing(track, materials));
  group.add(buildTunnel(track, materials, quality));
  group.add(buildScenery(track, materials, quality));
  group.add(buildTrees(track, quality));

  return { group, signals: signalResult.signalSets, lamps: signalResult.lamps };
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

function makeMaterials() {
  return {
    ballast: new THREE.MeshStandardMaterial({ color: 0x6a645a, roughness: 0.96, flatShading: true }),
    rail: new THREE.MeshStandardMaterial({ color: 0x8d8a82, roughness: 0.36, metalness: 0.75 }),
    sleeper: new THREE.MeshStandardMaterial({ color: 0x4b453d, roughness: 0.92 }),
    mast: new THREE.MeshStandardMaterial({ color: 0x59615d, roughness: 0.7, metalness: 0.3 }),
    wire: new THREE.LineBasicMaterial({ color: 0x2e3532 }),
    platform: new THREE.MeshStandardMaterial({ color: 0xb3ac9d, roughness: 0.9 }),
    platformEdge: new THREE.MeshStandardMaterial({ color: 0xd9b23c, roughness: 0.8 }),
    station: new THREE.MeshStandardMaterial({ color: 0xc9bfa9, roughness: 0.85 }),
    stationTrim: new THREE.MeshStandardMaterial({ color: 0x6e3b32, roughness: 0.8 }),
    roof: new THREE.MeshStandardMaterial({ color: 0x3f4445, roughness: 0.8 }),
    concrete: new THREE.MeshStandardMaterial({ color: 0x9a958a, roughness: 0.95 }),
    brick: new THREE.MeshStandardMaterial({ color: 0x7d5142, roughness: 0.9 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x1b2629, roughness: 0.18, metalness: 0.55 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x2b302e, roughness: 0.6, metalness: 0.5 }),
    white: new THREE.MeshStandardMaterial({ color: 0xe6e0d2, roughness: 0.8 }),
    tunnel: new THREE.MeshStandardMaterial({ color: 0x2c2c2a, roughness: 0.98, side: THREE.BackSide }),
    stone: new THREE.MeshStandardMaterial({ color: 0x8a8377, roughness: 0.96 }),
    signalPost: new THREE.MeshStandardMaterial({ color: 0x4d5350, roughness: 0.7, metalness: 0.4 }),
    signalHead: new THREE.MeshStandardMaterial({ color: 0x242928, roughness: 0.7 }),
    lamp: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    grass: new THREE.MeshStandardMaterial({ color: 0x54603f, roughness: 1, flatShading: true, vertexColors: true }),
    trunk: new THREE.MeshStandardMaterial({ color: 0x4a3d31, roughness: 1 }),
    foliage: new THREE.MeshStandardMaterial({ color: 0x38492f, roughness: 1, flatShading: true }),
    road: new THREE.MeshStandardMaterial({ color: 0x4b4a47, roughness: 0.96 }),
    hill: new THREE.MeshStandardMaterial({ color: 0x46543a, roughness: 1, flatShading: true }),
    yellow: new THREE.MeshStandardMaterial({ color: 0xd7a83c, roughness: 0.6 }),
    red: new THREE.MeshStandardMaterial({ color: 0x9c3029, roughness: 0.6 }),
  };
}

type Materials = ReturnType<typeof makeMaterials>;

// ---------------------------------------------------------------------------
// Terrain + permanent way
// ---------------------------------------------------------------------------

function buildTerrain(track: Track, quality: Quality): THREE.Mesh {
  const stepM = quality === 'low' ? 8 : 4;
  const lateral = [-180, -130, -90, -55, -28, -12, -5, 0, 5, 12, 28, 55, 90, 130, 180];
  const positions: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  const rows = Math.floor(track.lengthM / stepM) + 1;
  const grassA = new THREE.Color(0x59663f);
  const grassB = new THREE.Color(0x414d36);
  const earth = new THREE.Color(0x6a5f4d);

  for (let r = 0; r < rows; r++) {
    const s = Math.min(track.lengthM, r * stepM);
    const frame = frameAt(track, s);
    for (let c = 0; c < lateral.length; c++) {
      const o = lateral[c];
      const away = Math.max(0, Math.abs(o) - 5);
      const roll =
        Math.sin(s * 0.0032 + o * 0.011) * 1.3 * Math.min(1, away / 24) +
        Math.sin(s * 0.0009 + o * 0.031) * 2.2 * Math.min(1, away / 60);
      const y = frame.y - 0.55 + (away > 0 ? away * 0.035 + roll : 0);
      positions.push(frame.x + frame.lx * o, y, frame.z + frame.lz * o);
      const shade = 0.5 + 0.5 * Math.sin(s * 0.0017 + o * 0.05);
      const col = grassA.clone().lerp(grassB, shade);
      if (Math.abs(o) < 8) col.lerp(earth, 0.55);
      colours.push(col.r, col.g, col.b);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < lateral.length - 1; c++) {
      const a = r * lateral.length + c;
      const b = a + 1;
      const d = (r + 1) * lateral.length + c;
      const e = d + 1;
      // Counter-clockwise seen from above: +lateral x +s = up. Getting this
      // backwards culls the whole ground plane from every driver's-eye view.
      indices.push(a, b, d, b, e, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    flatShading: true,
  }));
  mesh.name = 'terrain';
  return mesh;
}

function buildBallast(track: Track): THREE.Mesh {
  const stepM = 2.5;
  const rows = Math.floor(track.lengthM / stepM) + 1;
  const profile = [
    { o: -4.2, y: -0.72 },
    { o: -2.45, y: -0.3 },
    { o: 2.45, y: -0.3 },
    { o: 4.2, y: -0.72 },
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r < rows; r++) {
    const s = Math.min(track.lengthM, r * stepM);
    const frame = frameAt(track, s);
    for (const p of profile) {
      const v = offsetPoint(frame, p.o, p.y);
      positions.push(v.x, v.y, v.z);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < profile.length - 1; c++) {
      const a = r * profile.length + c;
      const b = a + 1;
      const d = (r + 1) * profile.length + c;
      const e = d + 1;
      indices.push(a, b, d, b, e, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x6a645a, roughness: 0.97, flatShading: true }));
  mesh.name = 'ballast';
  return mesh;
}

function buildRails(track: Track): THREE.Mesh {
  const stepM = 2.5;
  const rows = Math.floor(track.lengthM / stepM) + 1;
  const positions: number[] = [];
  const indices: number[] = [];
  const section = [
    { o: -0.035, y: 0 },
    { o: 0.035, y: 0 },
    { o: 0.035, y: -0.05 },
    { o: 0.035, y: -0.17 },
    { o: -0.035, y: -0.17 },
    { o: -0.035, y: -0.05 },
  ];
  const ringSize = 6;
  for (const side of [-GAUGE_HALF, GAUGE_HALF]) {
    const base = positions.length / 3;
    for (let r = 0; r < rows; r++) {
      const s = Math.min(track.lengthM, r * stepM);
      const frame = frameAt(track, s);
      for (const p of section) {
        const v = offsetPoint(frame, side + p.o, p.y);
        positions.push(v.x, v.y, v.z);
      }
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < ringSize; c++) {
        const a = base + r * ringSize + c;
        const b = base + r * ringSize + ((c + 1) % ringSize);
        const d = base + (r + 1) * ringSize + c;
        const e = base + (r + 1) * ringSize + ((c + 1) % ringSize);
        indices.push(a, d, b, b, d, e);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // The rail strip is a closed 6-point section; draw both sides so the polished
  // crown is visible from above regardless of the section winding.
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x8d8a82, roughness: 0.34, metalness: 0.72, side: THREE.DoubleSide }));
  mesh.name = 'rails';
  return mesh;
}

function buildSleepers(track: Track, quality: Quality): THREE.Group {
  const spacing = quality === 'low' ? 1.3 : quality === 'medium' ? 0.8 : SLEEPER_SPACING;
  const group = new THREE.Group();
  group.name = 'sleepers';
  const geometry = new THREE.BoxGeometry(0.26, 0.16, 2.6);
  const material = new THREE.MeshStandardMaterial({ color: 0x4b453d, roughness: 0.92 });
  const count = Math.floor(track.lengthM / spacing);
  const perChunk = Math.min(count, Math.ceil(CHUNK_LENGTH_M / spacing));
  const chunkCount = Math.ceil(count / perChunk);
  const dummy = new THREE.Object3D();
  for (let chunk = 0; chunk < chunkCount; chunk++) {
    const start = chunk * perChunk;
    const n = Math.min(perChunk, count - start);
    if (n <= 0) continue;
    const mesh = new THREE.InstancedMesh(geometry, material, n);
    for (let i = 0; i < n; i++) {
      const s = (start + i) * spacing;
      const frame = frameAt(track, s);
      const p = offsetPoint(frame, 0, -0.19);
      dummy.position.copy(p);
      dummy.rotation.set(0, yawFor(frame), 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.frustumCulled = true;
    group.add(mesh);
  }
  return group;
}

function buildOle(track: Track, quality: Quality): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ole';
  if (!track.electrified) return group;
  const spacing = quality === 'low' ? 90 : 55;
  const mastCount = Math.floor(track.lengthM / spacing);
  const mastGeo = new THREE.CylinderGeometry(0.11, 0.15, 7.2, 6);
  mastGeo.rotateZ(-Math.PI / 2); // lie along x, then orient per mast
  const masts = new THREE.InstancedMesh(mastGeo, new THREE.MeshStandardMaterial({ color: 0x59615d, roughness: 0.7, metalness: 0.3 }), mastCount);
  const armGeo = new THREE.BoxGeometry(0.1, 0.1, 3.1);
  const arms = new THREE.InstancedMesh(armGeo, new THREE.MeshStandardMaterial({ color: 0x59615d, roughness: 0.7, metalness: 0.3 }), mastCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < mastCount; i++) {
    const s = i * spacing + 10;
    const frame = frameAt(track, s);
    const base = offsetPoint(frame, 4.3, 0);
    dummy.position.set(base.x, base.y + 3.6, base.z);
    dummy.rotation.set(0, yawFor(frame), 0);
    dummy.updateMatrix();
    masts.setMatrixAt(i, dummy.matrix);
    const armPos = offsetPoint(frame, 2.9, 6.4);
    dummy.position.copy(armPos);
    dummy.rotation.set(0, yawFor(frame) + Math.PI / 2, 0);
    dummy.updateMatrix();
    arms.setMatrixAt(i, dummy.matrix);
  }
  masts.instanceMatrix.needsUpdate = true;
  arms.instanceMatrix.needsUpdate = true;
  masts.computeBoundingSphere();
  arms.computeBoundingSphere();
  group.add(masts, arms);

  const wirePositions: number[] = [];
  const contact: THREE.Vector3[] = [];
  const catenary: THREE.Vector3[] = [];
  const step = 10;
  for (let s = 0; s <= track.lengthM; s += step) {
    const frame = frameAt(track, s);
    contact.push(offsetPoint(frame, 0, 5.15));
    catenary.push(offsetPoint(frame, 0, 6.35));
  }
  for (let i = 0; i < contact.length - 1; i++) {
    const a = contact[i];
    const b = contact[i + 1];
    wirePositions.push(a.x, a.y, a.z, b.x, b.y, b.z);
    const c = catenary[i];
    const d = catenary[i + 1];
    wirePositions.push(c.x, c.y, c.z, d.x, d.y, d.z);
    if (i % 2 === 0) wirePositions.push(a.x, a.y, a.z, c.x, c.y, c.z);
  }
  const wireGeo = new THREE.BufferGeometry();
  wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
  const wires = new THREE.LineSegments(wireGeo, new THREE.LineBasicMaterial({ color: 0x2e3532 }));
  wires.name = 'ole-wire';
  group.add(wires);
  return group;
}

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

function buildSignals(track: Track, _materials: Materials) {
  const signals = track.signals;
  const n = signals.length;
  const postGeo = new THREE.CylinderGeometry(0.09, 0.12, 4.6, 8);
  postGeo.translate(0, 2.3, 0);
  const headGeo = new THREE.BoxGeometry(0.36, 1.32, 0.3);
  headGeo.translate(0, 0, 0);
  const lampGeo = new THREE.SphereGeometry(0.115, 10, 8);
  const posts = new THREE.InstancedMesh(postGeo, new THREE.MeshStandardMaterial({ color: 0x4d5350, roughness: 0.7, metalness: 0.4 }), n);
  const heads = new THREE.InstancedMesh(headGeo, new THREE.MeshStandardMaterial({ color: 0x242928, roughness: 0.7 }), n);
  const lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), n * 3);
  const dummy = new THREE.Object3D();
  const signalSets: SignalLampSet[] = [];
  const lampColour = new THREE.Color(0x1a1d1c);

  signals.forEach((sig: SignalData, i) => {
    const frame = frameAt(track, sig.sM);
    const base = offsetPoint(frame, 3.1, 0);
    dummy.position.copy(base);
    dummy.rotation.set(0, yawFor(frame), 0);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);

    const headPos = offsetPoint(frame, 3.1, 3.55);
    dummy.position.copy(headPos);
    // Face back down the line toward the approaching train.
    dummy.rotation.set(0, yawFor(frame) + Math.PI, 0);
    dummy.updateMatrix();
    heads.setMatrixAt(i, dummy.matrix);

    const lampIndices: [number, number, number] = [i * 3, i * 3 + 1, i * 3 + 2];
    for (let lamp = 0; lamp < 3; lamp++) {
      const p = offsetPoint(frame, 3.1 - 0.17, 3.15 + lamp * 0.42);
      dummy.position.copy(p);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      lamps.setMatrixAt(i * 3 + lamp, dummy.matrix);
      lamps.setColorAt(i * 3 + lamp, lampColour);
    }
    signalSets.push({ id: sig.id, lampIndices });
  });
  posts.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
  lamps.instanceMatrix.needsUpdate = true;
  if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
  posts.computeBoundingSphere();
  heads.computeBoundingSphere();
  lamps.computeBoundingSphere();
  return { posts, heads, lamps, signalSets };
}

/** Update signal lamp instances from the signalling state. */
export function updateSignalLamps(
  lamps: THREE.InstancedMesh,
  signalSets: SignalLampSet[],
  aspects: Map<string, 'clear' | 'caution' | 'danger'>,
): void {
  const off = new THREE.Color(0x1a1d1c);
  const green = new THREE.Color(0x37ff6a);
  const yellow = new THREE.Color(0xffc61e);
  const red = new THREE.Color(0xff2f28);
  let changed = false;
  for (const set of signalSets) {
    const aspect = aspects.get(set.id) ?? 'clear';
    const colours = [off, off, off];
    if (aspect === 'danger') colours[2] = red;
    else if (aspect === 'caution') colours[1] = yellow;
    else colours[0] = green;
    set.lampIndices.forEach((idx, i) => {
      lamps.setColorAt(idx, colours[i]);
      changed = true;
    });
  }
  if (changed && lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

function buildStations(track: Track, materials: Materials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'stations';
  for (const station of track.stations) {
    const lengthM = station.platformEndM - station.platformStartM;
    const mid = (station.platformStartM + station.platformEndM) / 2;
    const frame = frameAt(track, mid);
    // Platform on the left-hand side of the direction of travel.
    const platformCentre = offsetPoint(frame, 4.4, 0);
    const platform = new THREE.Mesh(new THREE.BoxGeometry(lengthM, 0.95, 3.4), materials.platform);
    platform.position.set(platformCentre.x, platformCentre.y - 0.32, platformCentre.z);
    platform.rotation.y = yawFor(frame);
    group.add(platform);

    const edge = new THREE.Mesh(new THREE.BoxGeometry(lengthM, 0.03, 0.32), materials.platformEdge);
    const edgePos = offsetPoint(frame, 2.78, 0.15);
    edge.position.copy(edgePos);
    edge.rotation.y = yawFor(frame);
    group.add(edge);

    // Canopy: simple flat roof on eight columns.
    const canopyLen = Math.min(62, lengthM * 0.55);
    const canopyCentre = offsetPoint(frame, 4.8, 0);
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(canopyLen, 0.16, 3.0), materials.roof);
    canopy.position.set(canopyCentre.x, canopyCentre.y + 3.35, canopyCentre.z);
    canopy.rotation.y = yawFor(frame);
    group.add(canopy);
    const columnGeo = new THREE.BoxGeometry(0.12, 3.2, 0.12);
    const columns = new THREE.InstancedMesh(columnGeo, materials.darkMetal, 10);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 10; i++) {
      const s = mid - canopyLen / 2 + 3 + (i % 5) * ((canopyLen - 6) / 4);
      const f = frameAt(track, s);
      const p = offsetPoint(f, 5.9, 1.6);
      dummy.position.copy(p);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      columns.setMatrixAt(i, dummy.matrix);
    }
    columns.instanceMatrix.needsUpdate = true;
    group.add(columns);

    // Nameboard texture.
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#f1ecdf';
      ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#1c2421';
      ctx.font = '600 54px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(station.name, 256, 66);
      ctx.strokeStyle = '#1c2421';
      ctx.lineWidth = 5;
      ctx.strokeRect(4, 4, 504, 120);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(4.2, 1.05),
      new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }),
    );
    const signPos = offsetPoint(frame, 5.3, 2.65);
    sign.position.copy(signPos);
    sign.rotation.y = yawFor(frame) + Math.PI / 2;
    group.add(sign);

    // Stop board on a short post at the stop mark.
    const stopFrame = frameAt(track, station.stopMarkM);
    const stopBase = offsetPoint(stopFrame, 3.2, 0.9);
    const stopPost = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.1, 0.08), materials.darkMetal);
    stopPost.position.set(stopBase.x, stopBase.y + 0.55, stopBase.z);
    group.add(stopPost);
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.06), materials.white);
    board.position.set(stopBase.x, stopBase.y + 1.15, stopBase.z);
    board.rotation.y = yawFor(stopFrame);
    group.add(board);

    // Platform lamps.
    const lampGeo = new THREE.CylinderGeometry(0.055, 0.07, 2.9, 6);
    for (let i = 0; i < 3; i++) {
      const s = mid - 35 + i * 35;
      const f = frameAt(track, s);
      const p = offsetPoint(f, 5.7, 1.9);
      const lamp = new THREE.Mesh(lampGeo, materials.darkMetal);
      lamp.position.copy(p);
      group.add(lamp);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffdda8 }));
      bulb.position.set(p.x, p.y + 1.35, p.z);
      group.add(bulb);
    }
  }
  return group;
}

// ---------------------------------------------------------------------------
// Level crossing, tunnel, scenery
// ---------------------------------------------------------------------------

function buildCrossing(track: Track, materials: Materials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'crossings';
  for (const crossing of track.crossings) {
    const frame = frameAt(track, crossing.sM);
    const road = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.08, 46), materials.road);
    const centre = offsetPoint(frame, 0, -0.12);
    road.position.copy(centre);
    road.rotation.y = yawFor(frame) + Math.PI / 2;
    group.add(road);

    for (const side of [-1, 1]) {
      const post = offsetPoint(frame, side * 8.4, 0.6);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 2.4, 6), materials.white);
      mast.position.set(post.x, post.y + 0.5, post.z);
      group.add(mast);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.09, 0.12), new THREE.MeshStandardMaterial({ color: 0xd9d3c4, roughness: 0.6 }));
      const armPivot = new THREE.Group();
      armPivot.position.set(post.x, post.y + 1.45, post.z);
      armPivot.rotation.y = yawFor(frame) + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
      arm.position.set(1.8, 0, 0);
      armPivot.add(arm);
      armPivot.rotation.z = -1.25;
      group.add(armPivot);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3b2e }));
      lamp.position.set(post.x, post.y + 1.9, post.z);
      group.add(lamp);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.7, 0.05), materials.white);
      sign.position.set(post.x, post.y + 2.35, post.z);
      sign.rotation.y = yawFor(frame) + Math.PI / 2;
      group.add(sign);
    }
  }
  return group;
}

function buildTunnel(track: Track, materials: Materials, quality: Quality): THREE.Group {
  const group = new THREE.Group();
  group.name = 'tunnel';
  for (const tunnel of track.tunnels) {
    const mid = (tunnel.startM + tunnel.endM) / 2;
    const length = tunnel.endM - tunnel.startM;
    const frame = frameAt(track, mid);
    const heading = yawFor(frame);

    const tube = new THREE.Mesh(new THREE.CylinderGeometry(5.4, 5.4, length + 8, 18, 1, true), materials.tunnel);
    // Cylinder axis is Y: rotate to X, then align X with the track heading.
    tube.rotation.set(0, heading, Math.PI / 2);
    tube.position.set(frame.x, frame.y + 1.6, frame.z);
    group.add(tube);

    for (const [s, flip] of [[tunnel.startM, 1], [tunnel.endM, -1]] as const) {
      const f = frameAt(track, s);
      const portal = new THREE.Group();
      portal.position.set(f.x, f.y, f.z);
      portal.rotation.y = yawFor(f) + (flip === 1 ? 0 : Math.PI);
      const left = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.2, 4.6), materials.stone);
      left.position.set(0, 2.6, 6.0);
      const right = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.2, 4.6), materials.stone);
      right.position.set(0, 2.6, -6.0);
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 3.4, 16.6), materials.stone);
      top.position.set(0, 6.6, 0);
      portal.add(left, right, top);
      group.add(portal);
    }

    // Tunnel crown lights.
    const lampGeo = new THREE.SphereGeometry(0.09, 6, 5);
    const count = Math.floor(length / 26);
    const lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ color: 0xffc477 }), count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const f = frameAt(track, tunnel.startM + 14 + i * 26);
      const p = offsetPoint(f, 0, 5.0);
      dummy.position.copy(p);
      dummy.updateMatrix();
      lamps.setMatrixAt(i, dummy.matrix);
    }
    lamps.instanceMatrix.needsUpdate = true;
    group.add(lamps);

    // A hill over the bore: the tunnel exists because of the hill.
    if (quality !== 'low') {
      const hill = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), materials.hill);
      hill.scale.set(length * 0.62, 46, 150);
      hill.position.set(frame.x, frame.y - 3, frame.z);
      hill.rotation.y = heading;
      group.add(hill);
    }
  }
  return group;
}

function buildScenery(track: Track, materials: Materials, quality: Quality): THREE.Group {
  const group = new THREE.Group();
  group.name = 'scenery';
  for (const item of track.scenery) {
    if (item.kind === 'treeCluster') continue;
    if (quality === 'low' && (item.kind === 'relayCabin' || item.kind === 'barn')) continue;
    const frame = frameAt(track, item.sM);
    const base = offsetPoint(frame, item.offsetM, 0);
    if (item.kind === 'overbridge' || item.kind === 'footbridge') {
      const g = buildBridge(item, materials);
      g.position.set(base.x, base.y, base.z);
      g.rotation.y = yawFor(frame) + Math.PI / 2;
      group.add(g);
      continue;
    }
    const g = buildBuilding(item, materials);
    g.position.set(base.x, base.y - 0.2, base.z);
    g.rotation.y = ((item.rotationDeg ?? 0) * Math.PI) / 180 + yawFor(frame);
    group.add(g);
  }
  return group;
}

function buildBuilding(item: SceneryData, materials: Materials): THREE.Group {
  const g = new THREE.Group();
  const w = item.widthM;
  const d = item.depthM;
  const h = item.heightM;
  const wall =
    item.kind === 'stationBuilding'
      ? materials.station
      : item.kind === 'goodsShed' || item.kind === 'depot'
        ? materials.brick
        : materials.station;
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wall);
  body.position.y = h / 2;
  g.add(body);

  if (item.kind === 'stationBuilding') {
    const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.2, 0.35, d + 0.2), materials.stationTrim);
    trim.position.y = h - 0.2;
    g.add(trim);
  }

  const roof =
    item.kind === 'barn' || item.kind === 'farmhouse'
      ? new THREE.Mesh(new THREE.CylinderGeometry(0.01, Math.max(w, d) * 0.72, 2.6, 4), materials.roof)
      : new THREE.Mesh(new THREE.BoxGeometry(w + 0.5, 0.28, d + 0.5), materials.roof);
  roof.position.y = h + (item.kind === 'barn' || item.kind === 'farmhouse' ? 1.1 : 0.15);
  roof.rotation.y = Math.PI / 4;
  g.add(roof);

  // Windows: a band of dark panes on the long side.
  const paneCount = Math.max(3, Math.floor(w / 2.4));
  for (let i = 0; i < paneCount; i++) {
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.05, 0.06), materials.glass);
    pane.position.set(-w / 2 + 1.4 + i * ((w - 2.8) / Math.max(1, paneCount - 1)), h * 0.55, d / 2 + 0.01);
    g.add(pane);
  }
  if (item.kind === 'depot' || item.kind === 'goodsShed') {
    const door = new THREE.Mesh(new THREE.BoxGeometry(Math.min(5, w * 0.4), Math.min(4.5, h * 0.7), 0.1), materials.darkMetal);
    door.position.set(0, Math.min(4.5, h * 0.7) / 2, d / 2 + 0.04);
    g.add(door);
  }
  return g;
}

function buildBridge(item: SceneryData, materials: Materials): THREE.Group {
  const g = new THREE.Group();
  const deck = new THREE.Mesh(new THREE.BoxGeometry(item.depthM, 0.8, item.widthM), materials.concrete);
  deck.position.y = item.heightM;
  g.add(deck);
  for (const side of [-1, 1]) {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(item.depthM, item.heightM, 1.1), materials.concrete);
    pier.position.set(0, item.heightM / 2, side * (item.widthM / 2 - 1));
    g.add(pier);
  }
  const parapet = new THREE.Mesh(new THREE.BoxGeometry(item.depthM + 0.2, 0.55, 0.2), materials.white);
  parapet.position.set(0, item.heightM + 0.6, item.widthM / 2 - 0.2);
  g.add(parapet);
  return g;
}

function buildTrees(track: Track, quality: Quality): THREE.Group {
  const group = new THREE.Group();
  group.name = 'trees';
  const density = quality === 'low' ? 0.35 : quality === 'medium' ? 0.7 : 1;
  const trunkGeo = new THREE.CylinderGeometry(0.12, 0.18, 2.2, 5);
  trunkGeo.translate(0, 1.1, 0);
  const foliageGeo = new THREE.ConeGeometry(1.5, 5.2, 6);
  foliageGeo.translate(0, 4.0, 0);
  const instances: { x: number; y: number; z: number; scale: number; shade: number }[] = [];
  for (const item of track.scenery) {
    if (item.kind !== 'treeCluster') continue;
    const rng = makeRng(item.seed ?? 1);
    const count = Math.floor((item.count ?? 20) * density);
    for (let i = 0; i < count; i++) {
      const s = item.sM + (rng() - 0.5) * 90;
      if (s < 5 || s > track.lengthM - 5) continue;
      const frame = frameAt(track, s);
      const lateral = (item.offsetM + rng() * 26) * (rng() > 0.5 ? 1 : -1);
      if (Math.abs(lateral) < 9) continue;
      const p = offsetPoint(frame, lateral, -0.4);
      instances.push({
        x: p.x,
        y: p.y,
        z: p.z,
        scale: 0.65 + rng() * 0.75,
        shade: rng(),
      });
    }
  }
  if (instances.length === 0) return group;
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x4a3d31, roughness: 1 }), instances.length);
  const foliage = new THREE.InstancedMesh(
    foliageGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true, vertexColors: false }),
    instances.length,
  );
  const dummy = new THREE.Object3D();
  const dark = new THREE.Color(0x2f4028);
  const light = new THREE.Color(0x4c5c36);
  instances.forEach((t, i) => {
    dummy.position.set(t.x, t.y, t.z);
    dummy.scale.setScalar(t.scale);
    dummy.rotation.set(0, t.shade * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    foliage.setMatrixAt(i, dummy.matrix);
    foliage.setColorAt(i, dark.clone().lerp(light, t.shade));
  });
  trunks.instanceMatrix.needsUpdate = true;
  foliage.instanceMatrix.needsUpdate = true;
  if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
  trunks.computeBoundingSphere();
  foliage.computeBoundingSphere();
  group.add(trunks, foliage);
  return group;
}
