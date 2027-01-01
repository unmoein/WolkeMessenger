'use strict';

/**
 * Lightweight in-memory sliding-window rate limiter keyed by IP + bucket.
 */
class RateLimiter {
  constructor() {
    this.hits = new Map();
    this.cleanupTimer = setInterval(() => this.cleanup(), 60_000);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  /**
   * Returns true if the request is allowed, false if rate-limited.
   */
  allow(key, maxRequests, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let bucket = this.hits.get(key);
    if (!bucket) {
      bucket = [];
      this.hits.set(key, bucket);
    }
    while (bucket.length > 0 && bucket[0] <= cutoff) {
      bucket.shift();
    }
    if (bucket.length >= maxRequests) {
      return { ok: false, retryAfterMs: bucket[0] + windowMs - now };
    }
    bucket.push(now);
    return { ok: true, retryAfterMs: 0 };
  }

  cleanup() {
    const now = Date.now();
    const maxAge = 15 * 60_000;
    for (const [key, bucket] of this.hits.entries()) {
      while (bucket.length > 0 && now - bucket[0] > maxAge) {
        bucket.shift();
      }
      if (bucket.length === 0) {
        this.hits.delete(key);
      }
    }
  }
}

module.exports = new RateLimiter();
