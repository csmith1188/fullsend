// AudioWorklet processor for the per-engine exhaust voice (audio only, browser only).
// Wraps PulseEngineSynth from engine-synth.js; audio.js (PulseEngineVoice) loads it with
// audioWorklet.addModule, sends the mixed profile over the port and drives the k-rate params.
import { MAX_SPEED_NORM, PulseEngineSynth } from './engine-synth.js';

class FullSendEngineProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 0, minValue: 0, maxValue: 1.1, automationRate: 'k-rate' },
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'boost', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'speed', defaultValue: 0, minValue: 0, maxValue: MAX_SPEED_NORM, automationRate: 'k-rate' },
      { name: 'damage', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'pitch', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' },
      { name: 'muffle', defaultValue: 1, minValue: 0.1, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor(options) {
    super();
    const seed = (options && options.processorOptions && options.processorOptions.seed) || 1;
    this.synth = new PulseEngineSynth(sampleRate, seed);
    this.controls = { rpm: 0, throttle: 0, boost: 0, speed: 0, damage: 0, pitch: 1, muffle: 1 };
    this.port.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'profile') this.synth.setProfile(msg.profile || null);
    };
  }

  process(inputs, outputs, params) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const c = this.controls;
    c.rpm = params.rpm[0];
    c.throttle = params.throttle[0];
    c.boost = params.boost[0] > 0.5 ? 1 : 0;
    c.speed = params.speed[0];
    c.damage = params.damage[0];
    c.pitch = params.pitch[0];
    c.muffle = params.muffle[0];
    this.synth.render(out, 0, out.length, c);
    return true;
  }
}

registerProcessor('fullsend-engine', FullSendEngineProcessor);
