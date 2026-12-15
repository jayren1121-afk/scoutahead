// Shared result cache. On Cloudflare Workers it uses a KV namespace (binding LINKSCOUT_KV), so one
// person's check serves everyone. Locally it keeps an in-memory map and can persist it to a file
// (relay/server.mjs passes load/save). KV is eventually consistent; counters are approximate.

export const TTL = {
  safe: 12 * 3600,        // well-known or verified-safe links
  caution: 2 * 3600,
  danger: 7 * 24 * 3600,  // dangerous links stay flagged longer
  scanning: 120,          // interim "scanning" marker
  unscanned: 15 * 60,     // prefetch result for an unfamiliar link that was not scanned
  domain: 24 * 3600,      // rank + age facts per domain
  rate: 2 * 86400,
};

export class SharedCache {
  constructor({ kv = null, load = null, save = null } = {}) {
    this.kv = kv;
    this.mem = new Map();
    this.save = save;
    this.dirty = false;
    this.timer = null;
    if (!kv && load) {
      try { for (const [k, v] of Object.entries(load() || {})) if (v.exp > Date.now()) this.mem.set(k, v); } catch {}
    }
  }

  get backend() { return this.kv ? "workers-kv" : this.save ? "memory+file" : "memory"; }

  async get(key) {
    if (this.kv) { try { return await this.kv.get(key, "json"); } catch { return null; } }
    const hit = this.mem.get(key);
    if (!hit) return null;
    if (hit.exp < Date.now()) { this.mem.delete(key); return null; }
    return hit.value;
  }

  async set(key, value, ttlSec) {
    if (this.kv) { try { await this.kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSec) }); } catch {} return; }
    this.mem.set(key, { exp: Date.now() + ttlSec * 1000, value });
    if (this.save) this.flushSoon();
  }

  async incr(key, ttlSec) {
    const n = ((await this.get(key)) || 0) + 1;
    await this.set(key, n, ttlSec);
    return n;
  }

  flushSoon() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const out = {};
      for (const [k, v] of this.mem) if (v.exp > Date.now()) out[k] = v;
      try { this.save(out); } catch {}
    }, 500);
  }
}

/** Fixed-window rate limiter over the shared cache, e.g. VirusTotal free: 4/min, 500/day. */
export class RateLimiter {
  constructor(cache) { this.cache = cache; }
  async take(name, { perMinute, perDay, reserveForHover = 0, mode = "hover" }) {
    const now = new Date();
    const mKey = "rl:" + name + ":m:" + now.toISOString().slice(0, 16);
    const dKey = "rl:" + name + ":d:" + now.toISOString().slice(0, 10);
    const [m, d] = await Promise.all([this.cache.get(mKey), this.cache.get(dKey)]);
    const minuteCap = mode === "prefetch" ? perMinute - reserveForHover : perMinute;
    if ((m || 0) >= minuteCap || (d || 0) >= perDay) return false;
    await Promise.all([this.cache.set(mKey, (m || 0) + 1, 120), this.cache.set(dKey, (d || 0) + 1, 2 * 86400)]);
    return true;
  }
}
