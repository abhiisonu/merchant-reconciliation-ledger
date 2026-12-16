/**
 * Numerically stable Welford's online algorithm for computing streaming mean,
 * sample variance, standard deviation, and z-score in O(1) memory & time.
 */
export class StreamingStats {
  private n = 0;
  private meanVal = 0;
  private m2 = 0;

  update(x: number): void {
    this.n += 1;
    const delta = x - this.meanVal;
    this.meanVal += delta / this.n;
    const delta2 = x - this.meanVal;
    this.m2 += delta * delta2;
  }

  get count(): number {
    return this.n;
  }

  get mean(): number {
    return this.meanVal;
  }

  get variance(): number {
    return this.n > 1 ? this.m2 / (this.n - 1) : 0;
  }

  get stddev(): number {
    return Math.sqrt(this.variance);
  }

  zScore(x: number): number {
    const s = this.stddev;
    if (s <= 1e-9 || this.n < 2) return 0;
    return (x - this.meanVal) / s;
  }
}

export interface FeeSample {
  externalId: string;
  grossPaise: bigint;
  feePaise: bigint;
}

export interface FeeAnomaly {
  externalId: string;
  feeBps: number;
  meanBps: number;
  zScore: number;
}

/**
 * Evaluates effective gateway fee rates in basis points using Welford streaming moments.
 * Emits outliers only after building a baseline (N >= 5) and when |z| >= 2.5 and delta >= 50 bps.
 */
export function detectFeeAnomalies(samples: FeeSample[]): FeeAnomaly[] {
  const stats = new StreamingStats();
  const anomalies: FeeAnomaly[] = [];

  for (const sample of samples) {
    if (sample.grossPaise <= 0n || sample.feePaise <= 0n) continue;
    const bps = Number((sample.feePaise * 10_000n) / sample.grossPaise);

    if (stats.count >= 5) {
      const z = stats.zScore(bps);
      const meanBps = stats.mean;
      if (z >= 2.5 && bps - meanBps >= 50) {
        anomalies.push({
          externalId: sample.externalId,
          feeBps: bps,
          meanBps: Math.round(meanBps * 100) / 100,
          zScore: Math.round(z * 100) / 100,
        });
      }
    }
    stats.update(bps);
  }

  return anomalies;
}
