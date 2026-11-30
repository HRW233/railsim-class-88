/**
 * Absolute-block signalling.
 *
 * The line is single track, one train on the section, signalled as absolute block:
 * each signal protects the block from its own post to the next signal. A block is
 * occupied if any part of our train, or scripted other traffic, is inside it.
 *
 * Aspect propagation is computed from the far end of the line backwards:
 *   danger  = block ahead occupied, route not set, signal held, or permanent red
 *   caution = block ahead clear but the NEXT signal is at danger
 *   clear   = block ahead clear and the next signal is clear (or caution beyond)
 * Three aspects therefore produce the correct red / yellow / green / green sequence.
 */

import { clamp } from './mathx';
import type { Aspect, SignalData, SignalState } from './types';
import type { Track } from './track';

export interface BlockOccupancy {
  startM: number;
  endM: number;
}

export class Signalling {
  readonly signals: SignalState[];

  constructor(track: Track) {
    this.signals = track.signals.map((def, index) => {
      const next = track.signals[index + 1];
      return {
        def,
        aspect: def.permanentDanger ? 'danger' : 'clear',
        routeSet: !def.permanentDanger,
        blockStartM: def.sM,
        blockEndM: next ? next.sM : track.lengthM,
      };
    });
  }

  /**
   * Recompute every signal aspect.
   *
   * @param trainStartM leading end of the train (higher s)
   * @param trainEndM trailing end
   * @param traffic scripted block occupancies (another train on the line)
   * @param heldSignalIds signals whose route is NOT set
   */
  update(
    trainStartM: number,
    trainEndM: number,
    traffic: BlockOccupancy[],
    heldSignalIds: Set<string>,
  ): void {
    const trainLo = Math.min(trainEndM, trainStartM);
    const trainHi = Math.max(trainEndM, trainStartM);
    const occupied = (startM: number, endM: number): boolean => {
      if (trainHi >= startM && trainLo < endM) return true;
      return traffic.some((t) => Math.max(t.startM, startM) < Math.min(t.endM, endM));
    };

    for (const sig of this.signals) {
      sig.routeSet = !heldSignalIds.has(sig.def.id) && !sig.def.permanentDanger;
    }

    for (let i = this.signals.length - 1; i >= 0; i--) {
      const sig = this.signals[i];
      if (sig.def.permanentDanger) {
        sig.aspect = 'danger';
        continue;
      }
      if (!sig.routeSet) {
        sig.aspect = 'danger';
        continue;
      }
      if (occupied(sig.blockStartM, sig.blockEndM)) {
        sig.aspect = 'danger';
        continue;
      }
      const next = this.signals[i + 1];
      sig.aspect = next && next.aspect === 'danger' ? 'caution' : 'clear';
    }
  }

  /** Nearest signal strictly ahead of the train's leading end. */
  nextSignalAhead(headM: number): SignalState | undefined {
    return this.signals.find((sig) => sig.def.sM > headM + 1);
  }

  signalById(id: string): SignalState | undefined {
    return this.signals.find((sig) => sig.def.id === id);
  }

  /** Signal immediately beyond a position, used for the AWS magnet and SPAD checks. */
  signalAt(sM: number, tolM = 2): SignalState | undefined {
    return this.signals.find((sig) => Math.abs(sig.def.sM - sM) <= tolM);
  }

  /** Number of blocks currently at danger, for the debug panel. */
  dangerCount(): number {
    return this.signals.filter((s) => s.aspect === 'danger').length;
  }

  /** Distance from head to the next signal, m (clamped at 0). */
  distanceToNextSignalM(headM: number): number {
    const next = this.nextSignalAhead(headM);
    return next ? clamp(next.def.sM - headM, 0, Infinity) : Infinity;
  }
}

export interface SignalSummary {
  id: string;
  name: string;
  sM: number;
  aspect: Aspect;
  distanceM: number;
}

export function summariseSignals(signals: SignalState[], headM: number, count = 3): SignalSummary[] {
  return signals
    .filter((s) => s.def.sM > headM + 1)
    .slice(0, count)
    .map((s) => ({
      id: s.def.id,
      name: s.def.name,
      sM: s.def.sM,
      aspect: s.aspect,
      distanceM: s.def.sM - headM,
    }));
}

export function aspectLabel(aspect: Aspect): string {
  switch (aspect) {
    case 'clear':
      return 'CLEAR';
    case 'caution':
      return 'CAUTION';
    case 'danger':
      return 'DANGER';
  }
}

export type { SignalData };
