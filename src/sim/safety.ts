/**
 * AWS (Automatic Warning System) and driver vigilance.
 *
 * AWS: a track magnet 185-200 m before each signal. A restricting aspect rings the
 * horn and shows the sunflower; the driver has 3 s to acknowledge or a penalty
 * brake is applied. A clear aspect rings the bell and needs no acknowledgement.
 *
 * Vigilance: a repeating timer reset by any driver activity (a control change) or
 * by the vigilance button. A warning appears 10 s before expiry; expiry applies a
 * penalty brake. Both systems are configurable off for beginners.
 */

import { clamp } from './mathx';
import type { Aspect } from './types';

export interface SafetyOptions {
  enabled: boolean;
  vigilanceIntervalS: number;
  awsPenaltyDelayS: number;
  overspeedEnforced: boolean;
}

export interface SafetyUpdateInput {
  speedMps: number;
  limitMps: number;
  controlSignature: string;
  dtS: number;
}

export class SafetySystem {
  enabled: boolean;
  vigilanceIntervalS: number;
  awsPenaltyDelayS: number;
  overspeedEnforced: boolean;

  vigilanceRemainingS: number;
  vigilanceWarning = false;
  awsActive = false;
  awsAspect: Aspect | null = null;
  awsSignalId: string | null = null;
  awsAcknowledged = true;
  awsTimerS = 0;
  penaltyActive = false;
  penaltyReason = '';
  penaltyNeedsReset = false;
  overspeedWarning = false;
  overspeedDurationS = 0;
  lastControlSignature = '';

  constructor(opts: SafetyOptions) {
    this.enabled = opts.enabled;
    this.vigilanceIntervalS = opts.vigilanceIntervalS;
    this.awsPenaltyDelayS = opts.awsPenaltyDelayS;
    this.overspeedEnforced = opts.overspeedEnforced;
    this.vigilanceRemainingS = opts.vigilanceIntervalS;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.vigilanceWarning = false;
      this.awsActive = false;
      this.awsAcknowledged = true;
      this.overspeedWarning = false;
      this.overspeedDurationS = 0;
      // Turning safety off must release a latched penalty too, otherwise the
      // pipe stays dumped with no system left to explain or clear it.
      this.penaltyActive = false;
      this.penaltyReason = '';
      this.penaltyNeedsReset = false;
    }
  }

  update(input: SafetyUpdateInput): void {
    if (!this.enabled) {
      this.overspeedWarning = input.speedMps > input.limitMps + 3 / 3.6;
      return;
    }
    const dt = input.dtS;

    // Any control movement counts as driver activity and resets vigilance.
    if (input.controlSignature !== this.lastControlSignature) {
      this.lastControlSignature = input.controlSignature;
      this.vigilanceRemainingS = this.vigilanceIntervalS;
      this.vigilanceWarning = false;
    } else {
      this.vigilanceRemainingS = Math.max(0, this.vigilanceRemainingS - dt);
      this.vigilanceWarning = this.vigilanceRemainingS <= 10;
      if (this.vigilanceRemainingS <= 0 && !this.penaltyActive) {
        this.applyPenalty('Vigilance timer expired');
      }
    }

    // AWS acknowledgement timer.
    if (this.awsActive && !this.awsAcknowledged) {
      this.awsTimerS += dt;
      if (this.awsTimerS > this.awsPenaltyDelayS && !this.penaltyActive) {
        this.applyPenalty('AWS warning not acknowledged');
      }
    }

    // Overspeed: warn at +3 km/h, penalise at +8 km/h sustained for 1.5 s.
    const limitMps = input.limitMps;
    const overspeedKph = (input.speedMps - limitMps) * 3.6;
    this.overspeedWarning = overspeedKph > 3;
    if (overspeedKph > 8) {
      this.overspeedDurationS += dt;
      if (this.overspeedEnforced && this.overspeedDurationS > 1.5 && !this.penaltyActive) {
        this.applyPenalty('Overspeed');
      }
    } else {
      this.overspeedDurationS = 0;
    }
  }

  triggerAws(signalId: string, aspect: Aspect): void {
    this.awsActive = true;
    this.awsAspect = aspect;
    this.awsSignalId = signalId;
    this.awsTimerS = 0;
    this.awsAcknowledged = aspect === 'clear';
  }

  acknowledge(): boolean {
    if (!this.awsActive || this.awsAcknowledged) return false;
    this.awsAcknowledged = true;
    this.awsActive = false;
    this.awsAspect = null;
    this.awsTimerS = 0;
    return true;
  }

  resetVigilance(): void {
    this.vigilanceRemainingS = this.vigilanceIntervalS;
    this.vigilanceWarning = false;
  }

  applyPenalty(reason: string): void {
    if (!this.enabled) return;
    if (this.penaltyActive) return;
    this.penaltyActive = true;
    this.penaltyReason = reason;
    this.penaltyNeedsReset = true;
  }

  /** Penalty brake can only be reset with the train at a stand. */
  tryResetPenalty(speedMps: number): boolean {
    if (!this.penaltyActive) return false;
    if (Math.abs(speedMps) > 0.2) return false;
    this.penaltyActive = false;
    this.penaltyNeedsReset = false;
    this.penaltyReason = '';
    this.overspeedDurationS = 0;
    this.awsActive = false;
    this.awsAcknowledged = true;
    this.resetVigilance();
    return true;
  }

  /** Nearest dangerous condition, for the HUD. */
  warningText(): string | null {
    if (this.penaltyActive) return `PENALTY BRAKE — ${this.penaltyReason}`;
    if (this.awsActive && !this.awsAcknowledged) return 'AWS: acknowledge';
    if (this.overspeedWarning) return 'Overspeed';
    if (this.vigilanceWarning) return 'Vigilance';
    return null;
  }

  /** 0..1 for the sunflower indicator: 1 = restricting aspect received. */
  sunflowerLevel(): number {
    return this.awsActive && !this.awsAcknowledged ? 1 : 0;
  }

  vigilanceFraction(): number {
    return clamp(this.vigilanceRemainingS / this.vigilanceIntervalS, 0, 1);
  }
}
