export interface AudioSample {
  db: number;
  /** 0..1 for level meters */
  level: number;
  voiceLike: boolean;
  loud: boolean;
}

const VOICE_LOW_HZ = 300;
const VOICE_HIGH_HZ = 3400;

/**
 * Microphone level + a simple voice activity heuristic: energy well above the
 * room's adaptive noise floor, concentrated in the speech band.
 */
export class AudioMonitor {
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private source: MediaStreamAudioSourceNode;
  private time: Float32Array;
  private freq: Float32Array;
  private noiseFloor = -55;

  constructor(stream: MediaStream) {
    this.ctx = new AudioContext();
    this.source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.3;
    this.source.connect(this.analyser);
    this.time = new Float32Array(this.analyser.fftSize);
    this.freq = new Float32Array(this.analyser.frequencyBinCount);
    void this.ctx.resume().catch(() => {});
  }

  sample(): AudioSample {
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    this.analyser.getFloatTimeDomainData(this.time);
    let sum = 0;
    for (const v of this.time) sum += v * v;
    const rms = Math.sqrt(sum / this.time.length);
    const db = 20 * Math.log10(rms + 1e-9);

    this.analyser.getFloatFrequencyData(this.freq);
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    let band = 0;
    let total = 0;
    for (let i = 1; i < this.freq.length && i * binHz < 8000; i++) {
      const p = Math.pow(10, this.freq[i] / 10);
      total += p;
      if (i * binHz >= VOICE_LOW_HZ && i * binHz <= VOICE_HIGH_HZ) band += p;
    }
    const bandRatio = total > 0 ? band / total : 0;

    // Floor drops quickly to quiet levels and rises very slowly, so sustained
    // talking doesn't become the new baseline.
    if (db < this.noiseFloor) this.noiseFloor = this.noiseFloor * 0.7 + db * 0.3;
    else this.noiseFloor += (db - this.noiseFloor) * 0.004;

    return {
      db,
      level: Math.min(1, Math.max(0, (db + 60) / 50)),
      voiceLike: db > -50 && db > this.noiseFloor + 14 && bandRatio > 0.55,
      loud: db > -12,
    };
  }

  close() {
    this.source.disconnect();
    void this.ctx.close().catch(() => {});
  }
}
