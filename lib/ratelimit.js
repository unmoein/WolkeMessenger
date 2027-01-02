'use strict';

/**
 * Lightweight in-memory sliding-window rate limiter keyed by IP + bucket.
 */
class RateLimiter {
  constructor(maxKeys = 10_000) {
    this.hits = new Map();
    this.maxKeys = maxKeys;
    this.cleanupTimer = setInterval(() => this.cleanup(), 60_000);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  /**
   * Returns { ok, retryAfterMs } for the sliding window.
   */
  allow(key, maxRequests, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let entry = this.hits.get(key);
    if (!entry) {
      if (this.hits.size >= this.maxKeys) {
        this.cleanup();
        if (this.hits.size >= this.maxKeys) {
          const oldestKey = this.hits.keys().next().value;
          if (oldestKey !== undefined) this.hits.delete(oldestKey);
        }
      }
      entry = { timestamps: [], windowMs };
      this.hits.set(key, entry);
    } else {
      entry.windowMs = Math.max(entry.windowMs, windowMs);
    }
    const bucket = entry.timestamps;
    while (bucket.length > 0 && bucket[0] <= cutoff) {
      bucket.shift();
    }
    if (bucket.length >= maxRequests) {
      return { ok: false, retryAfterMs: Math.max(1000, bucket[0] + windowMs - now) };
    }
    bucket.push(now);
    return { ok: true, retryAfterMs: 0 };
  }

  cleanup() {
    const now = Date.now();
    for (const [key, entry] of this.hits.entries()) {
      const bucket = entry.timestamps;
      const cutoff = now - entry.windowMs;
      while (bucket.length > 0 && bucket[0] <= cutoff) {
        bucket.shift();
      }
      if (bucket.length === 0) {
        this.hits.delete(key);
      }
    }
  }
}

module.exports = new RateLimiter();
