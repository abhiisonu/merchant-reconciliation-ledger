/**
 * Memory-bounded Bloom Filter using Kirsch-Mitzenmacher double hashing
 * (two independent 32-bit FNV-1a / Murmur-style passes) backed by Uint32Array.
 */
export class BloomFilter {
  private readonly bits: Uint32Array;
  private readonly mBits: number;
  private readonly kHashes: number;

  constructor(expectedItems = 10_000, falsePositiveRate = 0.01) {
    const n = Math.max(16, expectedItems);
    const p = Math.min(0.5, Math.max(1e-6, falsePositiveRate));
    const ln2 = Math.LN2;
    this.mBits = Math.max(64, Math.ceil(-(n * Math.log(p)) / (ln2 * ln2)));
    this.kHashes = Math.max(1, Math.min(16, Math.round((this.mBits / n) * ln2)));
    this.bits = new Uint32Array(Math.ceil(this.mBits / 32));
  }

  private hashPair(value: string): [number, number] {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < value.length; i++) {
      const ch = value.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
    }
    h1 >>>= 0;
    h2 = (h2 >>> 0) | 1;
    return [h1, h2];
  }

  add(value: string): void {
    const [h1, h2] = this.hashPair(value);
    for (let i = 0; i < this.kHashes; i++) {
      const bitIdx = ((h1 + Math.imul(i, h2)) >>> 0) % this.mBits;
      this.bits[bitIdx >>> 5]! |= 1 << (bitIdx & 31);
    }
  }

  mightContain(value: string): boolean {
    const [h1, h2] = this.hashPair(value);
    for (let i = 0; i < this.kHashes; i++) {
      const bitIdx = ((h1 + Math.imul(i, h2)) >>> 0) % this.mBits;
      if ((this.bits[bitIdx >>> 5]! & (1 << (bitIdx & 31))) === 0) {
        return false;
      }
    }
    return true;
  }

  get bitSize(): number {
    return this.mBits;
  }

  get hashCount(): number {
    return this.kHashes;
  }
}

export function normalizeReference(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}
