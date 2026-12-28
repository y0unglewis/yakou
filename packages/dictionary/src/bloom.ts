import { normalizeLookupKey } from '@yakou/japanese-engine';
import { fnv1a32 } from './hash.js';

/**
 * Compact read-only Bloom filter matching scripts/dictionary/build-dictionary.mjs.
 * Eliminates wasted shard loads for non-existent deinflection stems.
 */
export class BloomFilter {
  readonly bits: Uint8Array;
  readonly bitLength: number;
  readonly hashCount: number;
  readonly itemCount: number;

  constructor(bits: Uint8Array, bitLength: number, hashCount: number, itemCount: number) {
    this.bits = bits;
    this.bitLength = bitLength;
    this.hashCount = hashCount;
    this.itemCount = itemCount;
  }

  mightContain(rawKey: string): boolean {
    const norm = normalizeLookupKey(rawKey);
    if (!norm) return false;
    const h1 = fnv1a32(norm, 0x811c9dc5);
    const h2 = (fnv1a32(`${norm}\0`, 0x9e3779b1) | 1) >>> 0;
    for (let i = 0; i < this.hashCount; i++) {
      const bitIdx = ((h1 + Math.imul(i, h2)) >>> 0) % this.bitLength;
      if ((this.bits[bitIdx >>> 3]! & (1 << (bitIdx & 7))) === 0) {
        return false;
      }
    }
    return true;
  }

  get byteLength(): number {
    return this.bits.byteLength;
  }
}
