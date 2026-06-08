/**
 * MedVision — Cache Service
 * SHA256 in-memory cache to avoid redundant API calls for duplicate images.
 * TTL: session only (no disk persistence).
 */

import { createHash } from "crypto";

class AnalysisCache {
  constructor() {
    /** @type {Map<string, {result: object, timestamp: number}>} */
    this.store = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * Compute SHA256 hash of an image buffer.
   * Includes labels, optional profile view, and clinical context in the key.
   */
  computeKey(imageBuffer, labels, profileBuffer = null, clinicalContext = null) {
    const hash = createHash("sha256");
    hash.update(imageBuffer);
    if (profileBuffer) {
      hash.update(profileBuffer);
    }
    hash.update(JSON.stringify(labels));
    if (clinicalContext) {
      hash.update(JSON.stringify(clinicalContext));
    }
    return hash.digest("hex");
  }

  /**
   * Get cached result if available.
   * @returns {object|null}
   */
  get(imageBuffer, labels, profileBuffer = null, clinicalContext = null) {
    const key = this.computeKey(imageBuffer, labels, profileBuffer, clinicalContext);
    const entry = this.store.get(key);
    if (entry) {
      this.hits++;
      console.log(`[Cache] HIT — key=${key.slice(0, 12)}… (${this.hits} hits / ${this.misses} misses)`);
      return entry.result;
    }
    this.misses++;
    return null;
  }

  /**
   * Store analysis result in cache.
   */
  set(imageBuffer, labels, result, profileBuffer = null, clinicalContext = null) {
    const key = this.computeKey(imageBuffer, labels, profileBuffer, clinicalContext);
    this.store.set(key, { result, timestamp: Date.now() });
    console.log(`[Cache] STORED — key=${key.slice(0, 12)}… (${this.store.size} entries)`);
  }

  /**
   * Get cache statistics.
   */
  stats() {
    return {
      entries: this.store.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: this.hits + this.misses > 0
        ? ((this.hits / (this.hits + this.misses)) * 100).toFixed(1) + "%"
        : "N/A",
    };
  }
}

export const cache = new AnalysisCache();
