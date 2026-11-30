/**
 * Procedural audio, driven entirely by simulation state and simulation events.
 * No sample files: every sound is synthesised with WebAudio. Nothing here uses a
 * timer that ignores the physics — rail-joint clatter fires from distance events,
 * traction pitch from wheel speed, brake squeal from cylinder pressure and speed.
 */

import type { SimEvent } from '../sim/types';

export interface AudioState {
  speedMps: number;
  tractiveForceN: number;
  brakeCylinderPa: number;
  emergencyBrake: boolean;
  dynamicForceN: number;
  inTunnel: boolean;
  wheelSlip: boolean;
  rainIntensity: number;
  motorPolePairs: number;
  gearRatio: number;
  wheelDiameterM: number;
  carCount: number;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private ambienceBus: GainNode | null = null;
  private fxBus: GainNode | null = null;

  private tractionOscA: OscillatorNode | null = null;
  private tractionOscB: OscillatorNode | null = null;
  private tractionGain: GainNode | null = null;
  private tractionFilter: BiquadFilterNode | null = null;
  private motorGain: GainNode | null = null;

  private rollingGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private tunnelGain: GainNode | null = null;
  private squealGain: GainNode | null = null;
  private squealFilter: BiquadFilterNode | null = null;
  private hornGain: GainNode | null = null;
  private hornWet: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private started = false;
  private hornActive = false;
  private lastSqueal = 0;
  private masterVolume = 0.7;
  private ambienceVolume = 0.6;

  async start(): Promise<void> {
    if (this.started) {
      await this.ctx?.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.noiseBuffer = makeNoiseBuffer(ctx, 2);

    const master = ctx.createGain();
    master.gain.value = this.masterVolume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    master.connect(comp).connect(ctx.destination);
    this.master = master;
    this.ambienceBus = ctx.createGain();
    this.ambienceBus.gain.value = this.ambienceVolume;
    this.ambienceBus.connect(master);
    this.fxBus = ctx.createGain();
    this.fxBus.gain.value = 0.9;
    this.fxBus.connect(master);

    this.buildTraction(ctx, master);
    this.buildRolling(ctx);
    this.buildRain(ctx);
    this.buildSqueal(ctx);
    this.buildHorn(ctx);

    this.started = true;
  }

  private buildTraction(ctx: AudioContext, master: GainNode): void {
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 60;
    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 120;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    filter.Q.value = 1.2;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(gain).connect(master);
    oscA.start();
    oscB.start();
    this.tractionOscA = oscA;
    this.tractionOscB = oscB;
    this.tractionFilter = filter;
    this.tractionGain = gain;

    // Low cooling-fan / transformer hum, present whenever the auxiliaries are live.
    const hum = ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 100;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.0;
    hum.connect(humGain).connect(master);
    hum.start();
    this.motorGain = humGain;
  }

  private buildRolling(ctx: AudioContext): void {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 260;
    bp.Q.value = 0.7;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1400;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(bp).connect(lp).connect(gain).connect(this.ambienceBus!);
    src.start();
    this.rollingGain = gain;

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.noiseBuffer;
    rumbleSrc.loop = true;
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 110;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;
    rumbleSrc.connect(rumbleLp).connect(rumbleGain).connect(this.ambienceBus!);
    rumbleSrc.start();
    this.tunnelGain = rumbleGain;
  }

  private buildRain(ctx: AudioContext): void {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(hp).connect(gain).connect(this.ambienceBus!);
    src.start();
    this.rainGain = gain;
  }

  private buildSqueal(ctx: AudioContext): void {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 2400;
    filter.Q.value = 14;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.fxBus!);
    src.start();
    this.squealGain = gain;
    this.squealFilter = filter;
  }

  private buildHorn(ctx: AudioContext): void {
    const out = ctx.createGain();
    out.gain.value = 0;
    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.value = 311;
    const oscB = ctx.createOscillator();
    oscB.type = 'sawtooth';
    oscB.frequency.value = 370;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1800;
    const env = ctx.createGain();
    env.gain.value = 0.22;
    const dry = ctx.createGain();
    dry.gain.value = 0.55;
    const wet = ctx.createGain();
    wet.gain.value = 0.18;
    const verb = ctx.createConvolver();
    verb.buffer = makeImpulse(ctx, 2.6, 0.45);
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(env);
    env.connect(dry).connect(out);
    env.connect(verb).connect(wet).connect(out);
    out.connect(this.fxBus!);
    oscA.start();
    oscB.start();
    void dry;
    this.hornGain = out;
    this.hornWet = wet;
  }

  setVolumes(master: number, ambience: number): void {
    this.masterVolume = master;
    this.ambienceVolume = ambience;
    if (this.master) this.master.gain.setTargetAtTime(master, this.ctx!.currentTime, 0.05);
    if (this.ambienceBus) this.ambienceBus.gain.setTargetAtTime(ambience, this.ctx!.currentTime, 0.05);
  }

  horn(on: boolean): void {
    if (!this.ctx || !this.hornGain) return;
    if (on === this.hornActive) return;
    this.hornActive = on;
    const now = this.ctx.currentTime;
    this.hornGain.gain.cancelScheduledValues(now);
    this.hornGain.gain.setTargetAtTime(on ? 0.5 : 0, now, on ? 0.02 : 0.09);
  }

  update(state: AudioState): void {
    if (!this.ctx || !this.tractionOscA || !this.tractionOscB || !this.tractionGain) return;
    const now = this.ctx.currentTime;
    const v = Math.abs(state.speedMps);
    const wheelRps = v / (Math.PI * state.wheelDiameterM);
    const motorHz = wheelRps * state.gearRatio * state.motorPolePairs;
    const f = Math.max(18, motorHz);
    this.tractionOscA.frequency.setTargetAtTime(f, now, 0.08);
    this.tractionOscB.frequency.setTargetAtTime(f * 2.01, now, 0.08);
    const load = Math.min(1, Math.abs(state.tractiveForceN) / 180_000);
    const moving = Math.min(1, v / 38);
    const tractionLevel = (0.012 + load * 0.09 + moving * 0.035) * (state.tractiveForceN !== 0 ? 1 : 0.55);
    this.tractionGain.gain.setTargetAtTime(tractionLevel, now, 0.12);
    if (this.tractionFilter) {
      this.tractionFilter.frequency.setTargetAtTime(500 + motorHz * 5 + load * 600, now, 0.1);
    }

    if (this.rollingGain) this.rollingGain.gain.setTargetAtTime(Math.min(0.2, 0.004 + v * 0.006), now, 0.15);
    if (this.tunnelGain) this.tunnelGain.gain.setTargetAtTime(state.inTunnel ? 0.16 : 0.02 + v * 0.001, now, 0.2);
    if (this.rainGain) this.rainGain.gain.setTargetAtTime(state.rainIntensity * 0.075, now, 0.4);

    // Brake squeal: low speed + brake pressure, physically where the noise comes from.
    if (this.squealGain && this.squealFilter) {
      const squeal =
        v < 5.5 && state.brakeCylinderPa > 45_000
          ? Math.min(0.045, ((state.brakeCylinderPa - 45_000) / 90_000) * 0.05) * (1 - v / 6)
          : 0;
      this.squealGain.gain.setTargetAtTime(Math.max(0, squeal), now, 0.08);
      this.squealFilter.frequency.setTargetAtTime(2100 + v * 90, now, 0.1);
    }

    if (this.hornWet) this.hornWet.gain.setTargetAtTime(state.inTunnel ? 0.55 : 0.16, now, 0.5);
    if (this.motorGain) this.motorGain.gain.setTargetAtTime(state.tractiveForceN !== 0 ? 0.012 : 0.004, now, 0.3);
  }

  /** Discrete physics events become one-shot sounds. */
  handle(events: SimEvent[], state: AudioState): void {
    if (!this.ctx) return;
    for (const event of events) {
      switch (event.type) {
        case 'railJoint':
          this.jointClatter(Math.min(1, Math.abs(event.speedMps) / 35), event.carIndex);
          break;
        case 'brakeApply':
          this.airHiss(0.16, 0.16);
          break;
        case 'brakeRelease':
          this.airHiss(0.4, 0.22);
          break;
        case 'aws':
          this.awsChime(event.restricting);
          break;
        case 'wheelSlipStart':
          this.slipSqueal();
          break;
        case 'penalty':
          this.buzzer(0.7);
          break;
        case 'overspeed':
          this.buzzer(0.25);
          break;
        case 'lowAir':
          this.buzzer(0.5);
          break;
        case 'crossing':
          this.jointClatter(0.6, 0);
          this.jointClatter(0.5, 1);
          break;
        case 'tunnelEnter':
          this.airHiss(0.25, 0.08);
          break;
        default:
          break;
      }
    }
    if (state.wheelSlip && this.ctx.currentTime - this.lastSqueal > 0.6) {
      this.lastSqueal = this.ctx.currentTime;
      this.slipSqueal();
    }
  }

  private airHiss(duration: number, level: number): void {
    if (!this.ctx || !this.noiseBuffer || !this.fxBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500;
    bp.Q.value = 0.6;
    const gain = this.ctx.createGain();
    const now = this.ctx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(bp).connect(gain).connect(this.fxBus);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  private jointClatter(strength: number, carIndex: number): void {
    if (!this.ctx || !this.noiseBuffer || !this.fxBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 720 + (carIndex % 3) * 130;
    bp.Q.value = 1.4;
    const gain = this.ctx.createGain();
    const now = this.ctx.currentTime;
    const level = 0.02 + strength * 0.05 * (carIndex === 0 ? 1 : 0.55);
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    src.connect(bp).connect(gain).connect(this.fxBus);
    src.start(now);
    src.stop(now + 0.1);
  }

  private awsChime(restricting: boolean): void {
    if (!this.ctx || !this.fxBus) return;
    const now = this.ctx.currentTime;
    const freqs = restricting ? [660, 660, 660] : [1180, 1560];
    freqs.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const gain = this.ctx!.createGain();
      const t0 = now + i * (restricting ? 0.18 : 0.12);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(restricting ? 0.06 : 0.04, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + (restricting ? 0.12 : 0.5));
      osc.connect(gain).connect(this.fxBus!);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    });
  }

  private slipSqueal(): void {
    if (!this.ctx || !this.noiseBuffer || !this.fxBus) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1800;
    bp.Q.value = 9;
    const gain = this.ctx.createGain();
    const now = this.ctx.currentTime;
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    src.connect(bp).connect(gain).connect(this.fxBus);
    src.start(now);
    src.stop(now + 0.5);
  }

  private buzzer(level: number): void {
    if (!this.ctx || !this.fxBus) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 220;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(level * 0.05, now);
    gain.gain.setValueAtTime(level * 0.05, now + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
    osc.connect(gain).connect(this.fxBus);
    osc.start(now);
    osc.stop(now + 0.42);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }

  get ready(): boolean {
    return this.started;
  }
}

function makeNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    // Slightly pinked white noise: closer to rolling and air noise than pure white.
    last = 0.97 * last + 0.03 * white;
    data[i] = white * 0.5 + last * 1.5;
  }
  return buffer;
}

function makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}
