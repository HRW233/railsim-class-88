/**
 * Track model: a tangent/transition/circular-arc alignment integrated into an
 * arc-length parameterised cubic Hermite spline.
 *
 * Why an alignment rather than a free-form spline? A railway is designed as
 * straights, clothoid transitions (constant rate of change of curvature) and
 * circular arcs — a Catmull-Rom through waypoints produces curvature the civil
 * engineer never built. Integrating those primitives gives exact arc length,
 * which is what the vehicle dynamics need (s, v, a in SI). The resulting
 * centreline is then stored as a Hermite spline (C1 continuous) so positions,
 * tangents and headings are smooth for rendering and cameras.
 *
 * Gradient is sampled over a 20 m baseline and box-averaged over 60 m (about two
 * coach lengths). Curvature is averaged over 16 m (bogie spacing). This is the
 * "smoothed gradient" the brief asks for: an elevation knot can never inject a
 * one-frame spike into the grade force.
 */

import {
  GRAVITY_MPS2,
  METRES_PER_KM,
} from './units';
import { clamp } from './mathx';
import type {
  LevelCrossingData,
  LimitChange,
  RailType,
  RouteData,
  SceneryData,
  SignalData,
  StationData,
  TracksideCameraData,
  TunnelData,
} from './types';

export interface TrackSample {
  sM: number;
  xM: number;
  yM: number;
  zM: number;
  /** World heading in the x/z plane, radians (from +x toward +z). */
  headingRad: number;
  /** Signed curvature, 1/m. Positive = left-hand curve. */
  curvatureInvM: number;
  /** sin(theta) of the grade; positive = rising in the +s direction. */
  gradeSin: number;
  limitKph: number;
  rail: RailType;
  tunnel: boolean;
}

interface CurvaturePiece {
  startM: number;
  endM: number;
  kappaStart: number;
  kappaEnd: number;
}

const SMOOTH_CURVATURE_HALF_WINDOW_M = 8;
const SMOOTH_GRADE_HALF_WINDOW_M = 30;
const GRADE_BASELINE_HALF_M = 10;

export class Track {
  readonly data: RouteData;
  readonly lengthM: number;
  readonly stations: StationData[];
  readonly signals: SignalData[];
  readonly crossings: LevelCrossingData[];
  readonly tunnels: TunnelData[];
  readonly tracksideCameras: TracksideCameraData[];
  readonly scenery: SceneryData[];
  readonly electrified: boolean;

  readonly stepM = 1;
  private readonly sampleCount: number;
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly zs: Float64Array;
  private readonly headings: Float64Array;
  private curvatures: Float64Array;
  private readonly grades: Float64Array;
  private readonly limits: Float64Array;
  private readonly railJointFlags: Uint8Array;
  private readonly tunnelFlags: Uint8Array;
  private readonly limitsData: LimitChange[];

  constructor(data: RouteData) {
    this.data = data;
    this.stations = [...data.stations].sort((a, b) => a.stopMarkM - b.stopMarkM);
    this.signals = [...data.signals].sort((a, b) => a.sM - b.sM);
    this.crossings = [...data.crossings].sort((a, b) => a.sM - b.sM);
    this.tunnels = [...data.tunnels].sort((a, b) => a.startM - b.startM);
    this.tracksideCameras = [...data.tracksideCameras].sort((a, b) => a.sM - b.sM);
    this.scenery = data.scenery;
    this.electrified = data.electrified;
    this.limitsData = [...data.limits].sort((a, b) => a.sM - b.sM);

    const pieces = buildCurvaturePieces(data.geometry);
    const geometryLengthM = pieces.length > 0 ? pieces[pieces.length - 1].endM : 0;
    this.lengthM = Math.floor(geometryLengthM);
    this.sampleCount = this.lengthM + 1;

    this.xs = new Float64Array(this.sampleCount);
    this.ys = new Float64Array(this.sampleCount);
    this.zs = new Float64Array(this.sampleCount);
    this.headings = new Float64Array(this.sampleCount);
    this.curvatures = new Float64Array(this.sampleCount);
    this.grades = new Float64Array(this.sampleCount);
    this.limits = new Float64Array(this.sampleCount);
    this.railJointFlags = new Uint8Array(this.sampleCount);
    this.tunnelFlags = new Uint8Array(this.sampleCount);

    this.integrateAlignment(pieces, geometryLengthM);
    this.buildElevation(data.elevation);
    this.buildSegmentProperties();
  }

  private integrateAlignment(pieces: CurvaturePiece[], geometryLengthM: number): void {
    const stepM = 0.5;
    let s = 0;
    let x = this.data.start.xM;
    let z = this.data.start.zM;
    let heading = this.data.start.headingRad;
    const rawCurvature = new Float64Array(this.sampleCount + 1);
    let pieceIndex = 0;
    let sampleIndex = 0;
    this.xs[0] = x;
    this.zs[0] = z;
    this.headings[0] = heading;

    while (s < geometryLengthM && sampleIndex < this.sampleCount) {
      while (pieceIndex < pieces.length - 1 && s >= pieces[pieceIndex].endM - 1e-9) {
        pieceIndex++;
      }
      const piece = pieces[pieceIndex];
      const localT = piece.endM > piece.startM ? (s - piece.startM) / (piece.endM - piece.startM) : 0;
      const kappa = piece.kappaStart + (piece.kappaEnd - piece.kappaStart) * clamp(localT, 0, 1);
      const nextS = Math.min(s + stepM, geometryLengthM);
      const ds = nextS - s;
      // Midpoint integration: exact for a constant-curvature arc.
      const headingMid = heading + kappa * ds * 0.5;
      x += Math.cos(headingMid) * ds;
      z += Math.sin(headingMid) * ds;
      heading += kappa * ds;
      s = nextS;

      const idx = Math.min(this.sampleCount - 1, Math.round(s / this.stepM));
      if (idx > sampleIndex) {
        for (let k = sampleIndex + 1; k <= idx; k++) {
          this.xs[k] = x;
          this.zs[k] = z;
          this.headings[k] = heading;
          rawCurvature[k] = kappa;
        }
        sampleIndex = idx;
      }
    }
    // Fill any float drift at the tail.
    for (let k = sampleIndex + 1; k < this.sampleCount; k++) {
      this.xs[k] = this.xs[sampleIndex];
      this.zs[k] = this.zs[sampleIndex];
      this.headings[k] = this.headings[sampleIndex];
      rawCurvature[k] = 0;
    }
    // Box-average curvature over the bogie spacing.
    this.curvatures = boxAverage(rawCurvature, SMOOTH_CURVATURE_HALF_WINDOW_M, this.stepM);
  }

  private buildElevation(nodes: { sM: number; yM: number }[]): void {
    const sorted = [...nodes].sort((a, b) => a.sM - b.sM);
    const raw = new Float64Array(this.sampleCount);
    let nodeIndex = 0;
    for (let i = 0; i < this.sampleCount; i++) {
      const s = i * this.stepM;
      while (nodeIndex < sorted.length - 2 && s > sorted[nodeIndex + 1].sM) nodeIndex++;
      const a = sorted[Math.min(nodeIndex, sorted.length - 1)];
      const b = sorted[Math.min(nodeIndex + 1, sorted.length - 1)];
      if (!a || !b) {
        raw[i] = 0;
        continue;
      }
      const t = b.sM === a.sM ? 0 : clamp((s - a.sM) / (b.sM - a.sM), 0, 1);
      raw[i] = a.yM + (b.yM - a.yM) * t;
    }
    const smoothY = boxAverage(raw, SMOOTH_GRADE_HALF_WINDOW_M, this.stepM);
    const slope = new Float64Array(this.sampleCount);
    for (let i = 0; i < this.sampleCount; i++) {
      const lo = Math.max(0, i - GRADE_BASELINE_HALF_M);
      const hi = Math.min(this.sampleCount - 1, i + GRADE_BASELINE_HALF_M);
      const dy = smoothY[hi] - smoothY[lo];
      const ds = (hi - lo) * this.stepM;
      slope[i] = ds > 0 ? dy / ds : 0;
    }
    const smoothSlope = boxAverage(slope, SMOOTH_GRADE_HALF_WINDOW_M, this.stepM);
    for (let i = 0; i < this.sampleCount; i++) {
      this.ys[i] = smoothY[i];
      const m = smoothSlope[i];
      // gradeSin = sin(atan(m)) — the component of gravity along the rail.
      this.grades[i] = m / Math.sqrt(1 + m * m);
    }
  }

  private buildSegmentProperties(): void {
    let limitKph = 40;
    let rail: RailType = 'jointed';
    let limitIndex = 0;
    for (let i = 0; i < this.sampleCount; i++) {
      const s = i * this.stepM;
      while (limitIndex < this.limitsData.length - 1 && s >= this.limitsData[limitIndex + 1].sM) {
        limitIndex++;
      }
      const entry = this.limitsData[limitIndex];
      if (entry) {
        limitKph = entry.limitKph;
        rail = entry.rail;
      }
      this.limits[i] = limitKph;
      this.railJointFlags[i] = rail === 'jointed' ? 1 : 0;
      this.tunnelFlags[i] = this.tunnels.some((t) => s >= t.startM && s <= t.endM) ? 1 : 0;
    }
  }

  /** Interpolated physical + geometric properties at arc length s (m). */
  sample(sM: number): TrackSample {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.floor(s / this.stepM));
    const j = Math.min(this.sampleCount - 1, i + 1);
    const t = s / this.stepM - i;
    const p = this.hermite(i, j, clamp(t, 0, 1));
    return {
      sM: s,
      xM: p.xM,
      yM: p.yM,
      zM: p.zM,
      headingRad: lerpAngle(this.headings[i], this.headings[j], t),
      curvatureInvM: lerp(this.curvatures[i], this.curvatures[j], t),
      gradeSin: lerp(this.grades[i], this.grades[j], t),
      limitKph: lerp(this.limits[i], this.limits[j], t),
      rail: this.railJointFlags[i] ? 'jointed' : 'cwr',
      tunnel: this.tunnelFlags[i] === 1,
    };
  }

  /** Position only (cheaper for the renderer's spline mesh). */
  positionAt(sM: number): { xM: number; yM: number; zM: number } {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.floor(s / this.stepM));
    const j = Math.min(this.sampleCount - 1, i + 1);
    const t = clamp(s / this.stepM - i, 0, 1);
    return this.hermite(i, j, t);
  }

  tangentAt(sM: number): { xM: number; zM: number } {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.floor(s / this.stepM));
    const heading = this.headings[i];
    return { xM: Math.cos(heading), zM: Math.sin(heading) };
  }

  headingAt(sM: number): number {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.floor(s / this.stepM));
    const j = Math.min(this.sampleCount - 1, i + 1);
    const t = s / this.stepM - i;
    return lerpAngle(this.headings[i], this.headings[j], t);
  }

  curvatureAt(sM: number): number {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.floor(s / this.stepM));
    const j = Math.min(this.sampleCount - 1, i + 1);
    const t = s / this.stepM - i;
    return lerp(this.curvatures[i], this.curvatures[j], t);
  }

  /** Radius of curvature in metres; Infinity on straight track. */
  radiusAt(sM: number): number {
    const kappa = this.curvatureAt(sM);
    return Math.abs(kappa) < 1e-7 ? Infinity : Math.abs(1 / kappa);
  }

  gradePercentAt(sM: number): number {
    return this.sample(sM).gradeSin * 100;
  }

  limitAt(sM: number): number {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.round(s / this.stepM));
    return this.limits[i];
  }

  tunnelAt(sM: number): boolean {
    return this.tunnels.some((t) => sM >= t.startM && sM <= t.endM);
  }

  isJointedAt(sM: number): boolean {
    const s = clamp(sM, 0, this.lengthM);
    const i = Math.min(this.sampleCount - 1, Math.round(s / this.stepM));
    return this.railJointFlags[i] === 1;
  }

  stationById(id: string): StationData | undefined {
    return this.stations.find((st) => st.id === id);
  }

  nextSignalAhead(sM: number): SignalData | undefined {
    return this.signals.find((sig) => sig.sM > sM);
  }

  nextStationAhead(sM: number): StationData | undefined {
    return this.stations.find((st) => st.stopMarkM > sM + 1);
  }

  nextLimitChangeAhead(sM: number): LimitChange | undefined {
    return this.limitsData.find((l) => l.sM > sM + 1);
  }

  /** Smallest radius on the route (used for the design note / route report). */
  minRadiusM(): number {
    let min = Infinity;
    for (let i = 0; i < this.sampleCount; i++) {
      const k = Math.abs(this.curvatures[i]);
      if (k > 1e-7) min = Math.min(min, 1 / k);
    }
    return min;
  }

  maxGradePercent(): { up: number; down: number } {
    let up = 0;
    let down = 0;
    for (let i = 0; i < this.sampleCount; i++) {
      up = Math.max(up, this.grades[i]);
      down = Math.min(down, this.grades[i]);
    }
    return { up: up * 100, down: down * 100 };
  }

  /** Gravity component along the rail at s, for documentation / tests. */
  gradeAccelerationAt(sM: number): number {
    return this.sample(sM).gradeSin * GRAVITY_MPS2;
  }

  private hermite(i: number, j: number, t: number): { xM: number; yM: number; zM: number } {
    const p0x = this.xs[i];
    const p0y = this.ys[i];
    const p0z = this.zs[i];
    const p1x = this.xs[j];
    const p1y = this.ys[j];
    const p1z = this.zs[j];
    // Unit tangents scaled by the 1 m sample spacing.
    const m0x = Math.cos(this.headings[i]);
    const m0z = Math.sin(this.headings[i]);
    const m1x = Math.cos(this.headings[j]);
    const m1z = Math.sin(this.headings[j]);
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    return {
      xM: h00 * p0x + h10 * m0x + h01 * p1x + h11 * m1x,
      yM: p0y + (p1y - p0y) * t,
      zM: h00 * p0z + h10 * m0z + h01 * p1z + h11 * m1z,
    };
  }
}

export function buildCurvaturePieces(geometry: TrackSectionLike[]): CurvaturePiece[] {
  const pieces: CurvaturePiece[] = [];
  let s = 0;
  for (const section of geometry) {
    if (section.lengthM <= 0) continue;
    if (section.type === 'straight') {
      pieces.push({ startM: s, endM: s + section.lengthM, kappaStart: 0, kappaEnd: 0 });
      s += section.lengthM;
      continue;
    }
    const radius = section.radiusM ?? 0;
    if (!Number.isFinite(radius) || Math.abs(radius) < 1) {
      throw new Error(`Curve section needs a finite radius, got ${radius}`);
    }
    const kappa = 1 / radius;
    const transition = Math.min(section.transitionM ?? 0, section.lengthM / 2);
    if (transition > 0) {
      pieces.push({ startM: s, endM: s + transition, kappaStart: 0, kappaEnd: kappa });
      s += transition;
    }
    const arc = section.lengthM - transition * 2;
    pieces.push({ startM: s, endM: s + arc, kappaStart: kappa, kappaEnd: kappa });
    s += arc;
    if (transition > 0) {
      pieces.push({ startM: s, endM: s + transition, kappaStart: kappa, kappaEnd: 0 });
      s += transition;
    }
  }
  return pieces;
}

type TrackSectionLike = {
  type: 'straight' | 'curve';
  lengthM: number;
  radiusM?: number;
  transitionM?: number;
};

function boxAverage(values: Float64Array, halfWindow: number, stepM: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  const radius = Math.max(0, Math.round(halfWindow / stepM));
  let sum = 0;
  let count = 0;
  // Prefix sums are simple and stable for these sizes (<= 30 km at 1 m).
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + values[i];
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    sum = prefix[hi + 1] - prefix[lo];
    count = hi - lo + 1;
    out[i] = count > 0 ? sum / count : values[i];
  }
  return out;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/** Convenience: build a minimal synthetic route for tests and benchmarks. */
export function makeSyntheticRoute(opts: {
  lengthM: number;
  gradePercent?: number;
  radiusM?: number;
  limitKph?: number;
  stations?: StationData[];
}): RouteData {
  const lengthM = opts.lengthM;
  const grade = (opts.gradePercent ?? 0) / 100;
  const geometry: TrackSectionLike[] =
    opts.radiusM && opts.radiusM !== 0
      ? [
          { type: 'straight', lengthM: 20 },
          { type: 'curve', lengthM: lengthM * 1.5, radiusM: opts.radiusM, transitionM: 40 },
        ]
      : [{ type: 'straight', lengthM }];
  return {
    id: 'synthetic',
    name: 'Synthetic test line',
    description: 'Fixture route',
    start: { xM: 0, zM: 0, headingRad: 0 },
    geometry,
    elevation: [
      { sM: 0, yM: 0 },
      { sM: lengthM, yM: grade * lengthM },
    ],
    limits: [{ sM: 0, limitKph: opts.limitKph ?? 160, rail: 'cwr' }],
    stations: opts.stations ?? [],
    signals: [],
    crossings: [],
    tunnels: [],
    tracksideCameras: [],
    scenery: [],
    electrified: true,
  };
}

export function routeLengthKmLimits(data: RouteData): { lengthM: number; limitMin: number } {
  let length = 0;
  for (const g of data.geometry) length += g.lengthM;
  const min = data.limits.reduce((m, l) => Math.min(m, l.limitKph), Infinity);
  return { lengthM: length, limitMin: min };
}

/** km marker helper used by the HUD. */
export function metresToKmLabel(sM: number): string {
  const km = sM / METRES_PER_KM;
  return `${km.toFixed(3)} km`;
}
