/** Soft wind plus a distant falls bed. Unlocks on the first gesture. */
export class ValleyAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private wind: GainNode | null = null;
  private falls: GainNode | null = null;
  private rumble: GainNode | null = null;
  muted = false;

  unlock(): void {
    if (!this.ctx) this.build();
    void this.ctx?.resume();
  }

  private build(): void {
    const ctx = new AudioContext();
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.2;
    master.connect(ctx.destination);

    const seconds = 2;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.02 * white) / 1.02;
      data[i] = white * 0.65 + brown * 0.8;
    }

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buffer;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 480;
    windFilter.Q.value = 0.55;
    const wind = ctx.createGain();
    wind.gain.value = 0.05;
    windSrc.connect(windFilter);
    windFilter.connect(wind);
    wind.connect(master);
    windSrc.start();

    const fallSrc = ctx.createBufferSource();
    fallSrc.buffer = buffer;
    fallSrc.loop = true;
    const fallFilter = ctx.createBiquadFilter();
    fallFilter.type = "lowpass";
    fallFilter.frequency.value = 780;
    const falls = ctx.createGain();
    falls.gain.value = 0.02;
    fallSrc.connect(fallFilter);
    fallFilter.connect(falls);
    falls.connect(master);
    fallSrc.start();

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = 92;
    const rumble = ctx.createGain();
    rumble.gain.value = 0;
    osc.connect(rumble);
    rumble.connect(falls);
    osc.start();

    this.ctx = ctx;
    this.master = master;
    this.wind = wind;
    this.falls = falls;
    this.rumble = rumble;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.master || !this.ctx) return;
    this.master.gain.setTargetAtTime(muted ? 0 : 0.2, this.ctx.currentTime, 0.06);
  }

  update(speed: number, fallDistance: number): void {
    if (!this.ctx || !this.wind || !this.falls || !this.rumble || this.muted) return;
    const t = this.ctx.currentTime;
    const windAmt = 0.03 + Math.min(0.16, speed / 200);
    this.wind.gain.setTargetAtTime(windAmt, t, 0.12);
    const near = Math.max(0, 1 - fallDistance / 780);
    this.falls.gain.setTargetAtTime(0.03 + near * 0.28, t, 0.15);
    this.rumble.gain.setTargetAtTime(near * 0.12, t, 0.15);
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
