// ScoutAhead service worker v2: asks the relay, caches final answers, polls unfinished scans and
// prefetches visible links (fast tier + existing reports only; the relay never starts a sandbox
// scan or AI call for a prefetch).
const DEFAULTS = { relayUrl: "https://scoutahead.jayren1121.workers.dev", siteUrl: "https://scoutahead.jayren1121.workers.dev/", delayMs: 1000, enabled: true, prefetch: true, prefetchMax: 30 };
const memory = new Map();
const TTL = { final: 30 * 60 * 1000, other: 60 * 1000 };
const stats = { prefetchQueued: 0, prefetchSent: 0, prefetchSkippedCached: 0, hover: 0, polls: 0 };

async function settings() { return { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) }; }

async function cached(url) {
  const key = "r:" + url;
  let hit = memory.get(key);
  if (!hit) { hit = (await chrome.storage.session.get(key))[key]; if (hit) memory.set(key, hit); }
  if (!hit) return null;
  const ttl = hit.value.status === "final" ? TTL.final : TTL.other;
  return Date.now() - hit.at < ttl ? hit.value : null;
}

async function store(url, value) {
  if (!value || value.ok === false) return;
  const entry = { at: Date.now(), value };
  memory.set("r:" + url, entry);
  try { await chrome.storage.session.set({ ["r:" + url]: entry }); } catch {}
}

async function relay(path, url, mode) {
  const { relayUrl } = await settings();
  try {
    const r = await fetch(relayUrl.replace(/\/$/, "") + path + "?url=" + encodeURIComponent(url) + (mode ? "&mode=" + mode : ""));
    return await r.json();
  } catch { return { ok: false, reason: "ScoutAhead relay not reachable at " + relayUrl + "." }; }
}

const inflight = new Map();
async function check(url, mode) {
  const hit = await cached(url);
  if (hit && (hit.status === "final" || hit.status === "scanning" || mode === "prefetch")) return { ...hit, fromCache: true };
  const key = mode + ":" + url;
  if (inflight.has(key)) return inflight.get(key);
  const p = relay("/api/check", url, mode).then(async (v) => { await store(url, v); return v; }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function result(url) {
  stats.polls++;
  const hit = await cached(url);
  if (hit && hit.status === "final") return hit;
  const v = await relay("/api/result", url);
  if (v && v.status === "final") await store(url, v);
  return v;
}

async function summary(url) {
  const hit = memory.get("s:" + url);
  if (hit) return hit;
  const v = await relay("/api/summary", url);
  if (v && v.ok) memory.set("s:" + url, v);
  return v;
}

// ---- prefetch queue: 2 at a time, newest page first, links already in view first ----
const queue = [];
let running = 0;
function pump() {
  while (running < 2 && queue.length) {
    const url = queue.shift();
    running++;
    cached(url).then((hit) => {
      if (hit) { stats.prefetchSkippedCached++; return; }
      stats.prefetchSent++;
      return check(url, "prefetch");
    }).finally(() => { running--; pump(); });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === "linkscout:check") { stats.hover++; check(msg.url, "hover").then(reply); return true; }
  if (msg?.type === "linkscout:result") { result(msg.url).then(reply); return true; }
  if (msg?.type === "linkscout:summary") { summary(msg.url).then(reply); return true; }
  if (msg?.type === "linkscout:settings") { settings().then(reply); return true; }
  if (msg?.type === "linkscout:stats") { reply({ ...stats, queued: queue.length }); return false; }
  if (msg?.type === "linkscout:prefetch") {
    settings().then((s) => {
      if (!s.prefetch) return reply({ queued: 0 });
      const fresh = msg.urls.filter((u) => !queue.includes(u)).slice(0, s.prefetchMax);
      queue.unshift(...fresh);           // the page the person is looking at goes first
      queue.length = Math.min(queue.length, 200);
      stats.prefetchQueued += fresh.length;
      pump();
      reply({ queued: fresh.length });
    });
    return true;
  }
  return false;
});
