/**
 * Fast real-time onset autocorrelation BPM detector for live audio streams
 * (locks on within ~0.9s and adapts quickly to tempo transitions).
 */
export class RealtimeBpmTracker {
  private readonly maxSamples = 240; // ~4.0s @ 60fps
  private energies: number[] = [];
  private timestamps: number[] = [];
  private prevBass = 0;
  private lastComputeMs = 0;
  private smoothedBpm: number | null = null;
  private confidence = 0;

  public reset(): void {
    this.energies = [];
    this.timestamps = [];
    this.prevBass = 0;
    this.lastComputeMs = 0;
    this.smoothedBpm = null;
    this.confidence = 0;
  }

  public push(spectrumDb: Float32Array, active: boolean, nowMs: number): { bpm: number | null; confidence: number } {
    if (!active) {
      if (this.energies.length > 0 && nowMs - (this.timestamps[this.timestamps.length - 1] || 0) > 2500) {
        this.reset();
      }
      return { bpm: this.smoothedBpm, confidence: this.confidence };
    }

    // Kick + bass + snare fundamental band (~40Hz..320Hz -> bins 3..42)
    let sumLin = 0;
    const end = Math.min(42, spectrumDb.length);
    for (let i = 3; i < end; i++) {
      const db = spectrumDb[i] ?? -60;
      sumLin += Math.pow(10, db / 20);
    }
    const bass = sumLin / Math.max(1, end - 3);
    const onset = Math.max(0, bass - this.prevBass * 0.85);
    this.prevBass = this.prevBass * 0.58 + bass * 0.42;

    this.energies.push(onset);
    this.timestamps.push(nowMs);
    if (this.energies.length > this.maxSamples) {
      this.energies.shift();
      this.timestamps.shift();
    }

    // Fast lock-on (~0.8s) and responsive 450ms refresh cadence
    if (this.energies.length >= 45 && nowMs - this.lastComputeMs >= 450) {
      this.lastComputeMs = nowMs;
      this.estimate();
    }

    return { bpm: this.smoothedBpm, confidence: this.confidence };
  }

  private estimate(): void {
    const n = this.energies.length;
    const spanSec = (this.timestamps[n - 1] - this.timestamps[0]) / 1000;
    if (spanSec < 1.1) return;
    const fps = (n - 1) / spanSec;

    let mean = 0;
    for (let i = 0; i < n; i++) mean += this.energies[i];
    mean /= n;

    const x = new Float32Array(n);
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const v = this.energies[i] - mean;
      x[i] = v;
      varSum += v * v;
    }
    if (varSum < 1e-8) return;

    const minLag = Math.max(2, Math.round((fps * 60) / 186));
    const maxLag = Math.min(Math.floor(n * 0.62), Math.round((fps * 60) / 60));
    if (maxLag <= minLag) return;

    const ac = new Float32Array(maxLag + 2);
    let bestScore = -1;
    let bestLag = minLag;
    let bestBpm = 0;
    let bestRaw = 0;

    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0;
      const count = n - lag;
      for (let i = 0; i < count; i++) {
        acc += x[i] * x[i + lag];
      }
      const norm = acc / (varSum * (count / n) + 1e-9);
      ac[lag] = norm;
      const bpm = (60 * fps) / lag;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.65, 2));
      const score = norm * prior;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
        bestRaw = norm;
        bestBpm = bpm;
      }
    }

    // Harmonic disambiguation (mirrors original `go = [3/4, 4/3, 2/3, 3/2]`):
    // Prevent locking onto 2/3 subharmonic (e.g. 78 BPM instead of 117 BPM) when faster harmonic has strong energy.
    if (bestRaw > 0.12 && bestBpm < 96) {
      for (const ratio of [2 / 3, 3 / 4, 0.5]) {
        const candLag = Math.round(bestLag * ratio);
        if (candLag < minLag || candLag > maxLag) continue;
        let peakAc = ac[candLag];
        if (candLag > minLag && ac[candLag - 1] > peakAc) peakAc = ac[candLag - 1];
        if (candLag < maxLag && ac[candLag + 1] > peakAc) peakAc = ac[candLag + 1];
        const candBpm = (60 * fps) / candLag;
        if (candBpm >= 95 && candBpm <= 186 && peakAc >= bestRaw * 0.62) {
          bestBpm = candBpm;
          bestRaw = Math.max(bestRaw, peakAc);
          break;
        }
      }
    }

    if (bestRaw > 0.12 && bestBpm >= 62 && bestBpm <= 188) {
      if (this.smoothedBpm === null) {
        this.smoothedBpm = Math.round(bestBpm);
      } else {
        const diff = Math.abs(bestBpm - this.smoothedBpm);
        this.smoothedBpm =
          diff > 14
            ? Math.round(bestBpm)
            : Math.round(this.smoothedBpm * 0.55 + bestBpm * 0.45);
      }
      this.confidence = Math.max(0, Math.min(1, bestRaw));
    }
  }
}
