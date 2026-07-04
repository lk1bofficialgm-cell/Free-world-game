// All sound is synthesized with WebAudio — no audio assets to download.
// Engine (two detuned oscillators through a lowpass), tire skid (filtered
// noise), wind/road noise, and a quiet ambient bed. Toggleable in settings.

export class GameAudio {
  constructor() {
    this.enabled = true;
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    // engine
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    const filt = ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 900;
    this.engineFilter = filt;
    this.osc1 = ctx.createOscillator();
    this.osc1.type = 'sawtooth';
    this.osc2 = ctx.createOscillator();
    this.osc2.type = 'square';
    const og2 = ctx.createGain(); og2.gain.value = 0.4;
    this.osc1.connect(filt);
    this.osc2.connect(og2).connect(filt);
    filt.connect(this.engineGain).connect(this.master);
    this.osc1.start(); this.osc2.start();

    // noise buffer (skid + wind + ambience)
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02; // pink-ish
      d[i] = last * 3.5;
    }
    const mkNoise = (freq, q, gain0) => {
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
      const g = ctx.createGain(); g.gain.value = gain0;
      src.connect(f).connect(g).connect(this.master);
      src.start();
      return { f, g };
    };
    this.skid = mkNoise(950, 1.2, 0);
    this.wind = mkNoise(420, 0.4, 0);
    this.ambient = mkNoise(260, 0.3, 0.012); // quiet town bed

    if (ctx.state === 'suspended') ctx.resume();
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.55 : 0;
  }

  update(vehicle, input) {
    if (!this.started || !this.enabled) return;
    const speed = Math.abs(vehicle.speed);
    const rpm = 0.25 + Math.min(1, speed / 40) * 0.75 +
      (input.throttle * 0.18) * (speed < 30 ? 1 : 0.3);
    const base = 42 + rpm * 175;
    this.osc1.frequency.value = base;
    this.osc2.frequency.value = base * 1.5 + 3;
    this.engineFilter.frequency.value = 380 + rpm * 2400;
    this.engineGain.gain.value = 0.045 + rpm * 0.075 + input.throttle * 0.03;
    this.skid.g.gain.value = vehicle.drifting ? Math.min(0.16, speed * 0.006) : 0;
    this.wind.g.gain.value = Math.min(0.1, (speed / 55) ** 2 * 0.1);
  }
}
