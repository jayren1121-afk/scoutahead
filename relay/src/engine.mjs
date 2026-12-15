// ScoutAhead v2 engine: speed tiers, shared cache, existing-report look-ups, deep scan, AI judge.
import { isEstablished, normaliseUrl, domainFacts, safeBrowsing, trancoRank, domainAge, probe, pageText, verdictFrom, popularityText,
  virusTotalLookup, urlscanSearch, urlscanSubmit, summarizeUrl, httpPlain } from "./scout.mjs";
import { collectScripts, codeSignals, brandCues } from "./signals.mjs";
import { callJudge, evidenceFloor, applyFloor, resolveProvider } from "./judge.mjs";
import { TTL, RateLimiter } from "./cache.mjs";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const HEAD = {
  safe: "This link looks safe", caution: "Be careful with this link", danger: "Suspected dangerous link — don't open",
  scanning: "Unfamiliar site — don't click yet, scanning…", unscanned: "Unfamiliar site — not scanned yet",
};

function track(p) { const box = { done: false, value: undefined }; box.promise = p.then((v) => { box.done = true; box.value = v; return v; }); return box; }

function ageText(age, ofDomain) {
  if (age?.status === "ok") return { created: age.created, days: age.days, text: age.days < 365 ? age.days + " days old" : Math.floor(age.days / 365) + " years old (since " + age.created + ")", ofDomain };
  return { text: { "not-found": "No registry record", "n/a": "IP address (no age)", "no-date": "Age not published", pending: "Checking age…" }[age?.status] || "Age unknown", ofDomain };
}

const popUnknown = (r) => r && r.popularity && /unknown/i.test(r.popularity.label || "");
const src = (s) => s && ({ name: s.name, kind: s.kind || "real", status: s.status, link: s.url || s.resultUrl, note: s.note });


// Results cached before the Safe Browsing flag was stored still carry the Safe Browsing reason.
function withSbFlag(r) {
  if (!r || r.safeBrowsing || r.status !== "final") return r;
  const reason = (r.reasons || []).find((x) => /^Google Safe Browsing lists this link as /.test(x));
  if (!reason) return r;
  const t = reason.replace(/^Google Safe Browsing lists this link as /, "");
  const threats = ["social engineering", "phishing"].some((w) => t.includes(w)) ? ["SOCIAL_ENGINEERING"] : [t.split(/[,.(]/)[0].trim().toUpperCase().replace(/ /g, "_")];
  return { ...r, safeBrowsing: { listed: true, threats, kind: /demo data/.test(reason) ? "demo" : "real" } };
}


// Structured facts for the card and report rows (lists, page contents). Older cached results lack
// them; the UI then falls back to the source statuses and reasons.
function listsInfo(sb, vt) {
  const s = !sb ? "unavailable" : sb.status === "ok" ? ((sb.matches || []).length ? "flagged" : "clean") : sb.status;
  const v = !vt ? "not-checked" : vt.status;
  return { safeBrowsing: s, virusTotal: { status: v, malicious: vt?.malicious ?? null, suspicious: vt?.suspicious ?? null, engines: vt?.engines ?? null } };
}

export class Engine {
  constructor(cfg, cache) {
    this.cfg = cfg;
    this.cache = cache;
    this.limiter = new RateLimiter(cache);
    this.jobs = new Map();
    this.recent = [];
    this.stats = { checks: 0, cacheHits: 0, fastSafe: 0, fastDanger: 0, interim: 0, prefetch: 0, deepScans: 0, scansSubmitted: 0, vtLookups: 0, vtRateLimited: 0, urlscanLookups: 0, aiCalls: 0, aiFailures: 0 };
  }

  /** Rank + age for a domain: shared-cached for a day; returns within the fast budget. */
  async domainInfo(df) {
    const key = "dom:" + df.domain;
    const hit = await this.cache.get(key);
    if (hit) return { ...hit, cached: true };
    const rank = track(trancoRank(df.domain));
    const age = track(domainAge(df.ageDomain));
    const both = Promise.all([rank.promise, age.promise]).then(async ([r, a]) => {
      if (r.status !== "unavailable" && a.status !== "unavailable") await this.cache.set(key, { rank: r, age: a }, TTL.domain);
      return { rank: r, age: a };
    });
    const first = await Promise.race([both, sleep(Number(this.cfg.fastBudgetMs) || 850).then(() => null)]);
    if (first) return first;
    return { rank: rank.done ? rank.value : { name: "Tranco top-sites list", kind: "real", status: "pending" }, age: age.done ? age.value : { name: "RDAP (domain registry)", kind: "real", status: "pending" }, partial: true, later: both };
  }

  base(url, df, sb, dom) {
    return {
      ok: true, url: url.href, host: df.host, domain: df.domain, checkedAt: new Date().toISOString(),
      domainAge: ageText(dom.age, df.ageDomain), popularity: popularityText(dom.rank, { status: "no-key" }),
      lookalike: df.look,
    };
  }

  remember(r) {
    this.recent.unshift({ url: r.url, verdict: r.verdict, status: r.status, at: r.checkedAt });
    this.recent.length = Math.min(this.recent.length, 50);
  }

  /** Fast tier. mode "hover" may start a deep scan; mode "prefetch" never does. */
  async fast(input, { mode = "hover", ctx = {} } = {}) {
    const n = normaliseUrl(input);
    if (n.error) return { ok: false, reason: n.error };
    const url = n.url;
    const key = "res3:" + url.href;
    const t0 = Date.now();
    this.stats.checks++;
    if (mode === "prefetch") this.stats.prefetch++;
    const hit = await this.cache.get(key);
    if (hit && popUnknown(hit) && hit.status === "final" && Date.now() - Date.parse(hit.checkedAt) > 60000) {
      // popularity lookup failed when this was saved: check again instead of serving "unknown"
    } else if (hit && (hit.status === "final" || hit.status === "scanning" || (hit.status === "unscanned" && mode === "prefetch"))) {
      this.stats.cacheHits++;
      if (hit.status === "scanning" && !this.jobs.has(url.href) && mode === "hover" && Date.now() - Date.parse(hit.checkedAt) > 90000) {
        // a scan that died with its instance: start again below
      } else { const h = withSbFlag(hit); return { ...h, ...(h.verdict === "danger" && h.status === "final" ? { headline: HEAD.danger } : {}), cached: true, fastMs: Date.now() - t0 }; }
    }
    const df = domainFacts(url.hostname);
    const [sb, dom0] = await Promise.all([
      Promise.race([safeBrowsing(url.href, this.cfg), sleep(900).then(() => ({ name: "Google Safe Browsing", kind: "real", status: "unavailable", note: "slow" }))]),
      this.domainInfo(df),
    ]);
    let dom = dom0;
    // A look-alike match is only trusted once we know the site is not a popular, long-standing one.
    if (df.look && dom.partial) { const full = await Promise.race([dom.later, sleep(2500).then(() => null)]); if (full) dom = full; }
    if (df.look) {
      if (isEstablished(dom.rank, dom.age)) df.look = null;
      else if (dom.rank.status === "pending" || dom.rank.status === "unavailable") { df.pendingLook = df.look; df.look = null; }
    }
    const base = this.base(url, df, sb, dom);
    const pr = { status: "skipped", hops: [] };
    const rules = verdictFrom({ url, sb, vt: { status: "skipped" }, us: { status: "skipped" }, age: dom.age, rank: dom.rank, radar: { status: "no-key" }, look: df.look, pr, restricted: df.restricted, freeHost: df.freeHost, riskyTld: df.riskyTld });
    const sources = [src(sb), src(dom.age), src(dom.rank)].filter(Boolean);
    const hardDanger = (sb.status === "ok" && sb.matches?.length) || df.look;
    const rank = dom.rank, age = dom.age;
    const wellKnown = !df.freeHost && rank.status === "ok" && (rank.rank <= 10000 || (rank.rank <= 100000 && age.status === "ok" && age.days >= 730));
    let result;
    if (hardDanger) {
      this.stats.fastDanger++;
      result = { ...base, status: "final", tier: "fast", verdict: "danger", headline: HEAD.danger, reasons: rules.reasons,
        judge: { mode: "rules", label: "Fast check: known-bad signal (no deep scan needed)" }, sources };
      if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
      result.lists = listsInfo(sb, typeof vt !== "undefined" ? vt : null);
        await this.cache.set(key, result, popUnknown(result) ? 60 : TTL.danger);
    } else if (wellKnown && rules.level === "safe") {
      this.stats.fastSafe++;
      result = { ...base, status: "final", tier: "fast", verdict: "safe", headline: HEAD.safe, reasons: rules.good.length ? rules.good : rules.reasons,
        judge: { mode: "fast", label: "Fast check: well-known site, deep scan skipped" }, sources };
      if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
      result.lists = listsInfo(sb, typeof vt !== "undefined" ? vt : null);
        await this.cache.set(key, result, popUnknown(result) ? 60 : TTL.safe);
    } else if (mode === "prefetch") {
      // Existing reports only. Never a new sandbox scan, and VirusTotal keeps 2/min for hovers.
      const [vt, us] = await Promise.all([this.vtLookup(url.href, "prefetch"), this.usLookup(url.href, df.domain)]);
      await this.cache.set("pre:" + url.href, { vt, us }, TTL.unscanned);
      const r2 = verdictFrom({ url, sb, vt, us, age, rank, radar: { status: "no-key" }, look: df.look, pr, restricted: df.restricted, freeHost: df.freeHost, riskyTld: df.riskyTld });
      if (r2.level === "danger") {
        result = { ...base, status: "final", tier: "existing-reports", verdict: "danger", headline: HEAD.danger, reasons: r2.reasons, judge: { mode: "rules", label: "Existing scanner reports" }, sources: [...sources, src(vt), src(us)] };
        if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
        result.lists = listsInfo(sb, typeof vt !== "undefined" ? vt : null);
        await this.cache.set(key, result, popUnknown(result) ? 60 : TTL.danger);
      } else {
        result = { ...base, status: "unscanned", tier: "interim", verdict: "caution", headline: HEAD.unscanned, reasons: r2.reasons, judge: { mode: "pending", label: "Not scanned yet — rest on the link to scan" }, sources: [...sources, src(vt), src(us)] };
        if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
        result.lists = listsInfo(sb, typeof vt !== "undefined" ? vt : null);
        await this.cache.set(key, result, popUnknown(result) ? 60 : TTL.unscanned);
      }
    } else {
      this.stats.interim++;
      result = { ...base, status: "scanning", tier: "interim", verdict: "caution", headline: HEAD.scanning, reasons: rules.reasons,
        judge: { mode: "pending", label: "Deep scan and AI verdict running…" }, sources };
      if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
      result.lists = listsInfo(sb, typeof vt !== "undefined" ? vt : null);
        await this.cache.set(key, result, popUnknown(result) ? 60 : TTL.scanning);
      this.startDeep(url, df, sb, dom, base, ctx);
    }
    result.fastMs = Date.now() - t0;
    this.remember(result);
    return result;
  }

  async vtLookup(url, mode) {
    if (!this.cfg.VIRUSTOTAL_KEY) return virusTotalLookup(url, this.cfg); // skipped or demo, no quota used
    if (!(await this.limiter.take("vt", { perMinute: 4, perDay: 500, reserveForHover: 2, mode }))) {
      this.stats.vtRateLimited++;
      return { name: "VirusTotal (70+ scanners)", kind: "real", status: "rate-limited", note: "Free quota (4/min, 500/day) in use; try again shortly." };
    }
    this.stats.vtLookups++;
    return virusTotalLookup(url, this.cfg);
  }

  async usLookup(url, domain) {
    if (this.cfg.URLSCAN_KEY) this.stats.urlscanLookups++;
    return urlscanSearch(url, domain, this.cfg);
  }

  startDeep(url, df, sb, dom, base, ctx) {
    if (this.jobs.has(url.href)) return;
    const p = this.deep(url, df, sb, dom, base).catch(async (e) => {
      const r = { ...base, status: "final", tier: "deep", verdict: "caution", headline: HEAD.caution, reasons: ["The deep scan could not finish (" + String(e.message || e).slice(0, 80) + "). Treat this site with care."], judge: { mode: "rules", label: "Scan error" } };
      await this.cache.set("res3:" + url.href, r, TTL.scanning);
    }).finally(() => this.jobs.delete(url.href));
    this.jobs.set(url.href, p);
    if (ctx.waitUntil) ctx.waitUntil(p);
  }

  async deep(url, df, sb, dom, base) {
    const t0 = Date.now();
    this.stats.deepScans++;
    if (dom.partial) dom = (await Promise.race([dom.later, sleep(6000).then(() => null)])) || dom;
    if (df.pendingLook) { df.look = df.pendingLook; df.pendingLook = null; }
    const established = isEstablished(dom.rank, dom.age) && !df.freeHost;
    if (established) df.look = null;
    const pre = await this.cache.get("pre:" + url.href);
    const [vt, us0, pr] = await Promise.all([
      pre?.vt && pre.vt.status !== "rate-limited" ? pre.vt : this.vtLookup(url.href, "hover"),
      pre?.us || this.usLookup(url.href, df.domain),
      probe(url.href),
    ]);
    const finalUrl = pr.finalUrl || url.href;
    const page = pr.html && pr.httpStatus < 400 ? pageText(pr.html) : null;
    const scripts = pr.html ? await collectScripts(pr.html, finalUrl) : { inline: [], external: [], srcHosts: [], totalExternal: 0 };
    const code = pr.html ? codeSignals(pr.html, scripts, finalUrl) : {};
    const brand = page ? brandCues(page, pr.html, new URL(finalUrl).hostname) : null;
    let us = us0;
    if (us0.status === "not-seen" && (this.cfg.URLSCAN_KEY || this.cfg.mock)) { this.stats.scansSubmitted++; us = await urlscanSubmit(url.href, this.cfg); }
    const rules = verdictFrom({ url, sb, vt, us, age: dom.age, rank: dom.rank, radar: { status: "no-key" }, look: df.look, pr, restricted: df.restricted, freeHost: df.freeHost, riskyTld: df.riskyTld, code, brand });
    const evidence = {
      url: url.href, finalUrl, domain: df.domain, restrictedEnding: df.restricted, freeHosting: df.freeHost, riskyEnding: df.riskyTld,
      blocklist: { source: "Google Safe Browsing", kind: sb.kind, status: sb.status, matches: sb.matches || [] },
      virustotal: { kind: vt.kind, status: vt.status, malicious: vt.malicious ?? null, suspicious: vt.suspicious ?? null, engines: vt.engines ?? null, flaggedBy: vt.flaggedBy || [] },
      urlscan: { kind: us.kind, status: us.status, existingScan: !!us.existing, newScan: !!us.submitted, malicious: us.malicious ?? null, score: us.score ?? null, downloads: us.downloads || [], redirectedTo: us.redirectedTo || null, contactedDomains: us.contactedDomains ?? null, domainsSample: us.domainsSample || [] },
      domainAge: dom.age.status === "ok" ? { days: dom.age.days, created: dom.age.created } : { status: dom.age.status },
      popularity: dom.rank.status === "ok" ? { trancoRank: dom.rank.rank } : { status: dom.rank.status },
      visit: { status: pr.status, httpStatus: pr.httpStatus ?? null, https: finalUrl.startsWith("https:"), redirects: (pr.hops || []).map((h) => h.to), download: !!pr.download, contentType: pr.contentType || null, metaRefresh: pr.metaRefresh || null, error: pr.error || null },
      forms: { passwordBox: !!page?.passwordField, cardFields: !!page?.cardField },
      code, lookalike: df.look, brandImpersonation: brand, established,
      rules: { verdict: rules.level, reasons: rules.reasons },
      page: page ? { title: page.title, description: page.description, language: page.lang } : null,
    };
    const prov = resolveProvider(this.cfg);
    let verdict, headline, reasons, summary, judge;
    const ai = prov ? (this.stats.aiCalls++, await callJudge(evidence, page?.text || "", this.cfg)) : { ok: false, reason: "no-key" };
    if (ai.ok) {
      const floor = evidenceFloor(evidence);
      const v = applyFloor(ai.value, floor);
      verdict = v.verdict;
      // Danger headlines never state danger as certain (Google Safe Browsing warning guidelines).
      headline = verdict === "danger" ? HEAD.danger : v.headline;
      reasons = v.reasons.map((r) => r.text);
      if (v.raised) reasons.unshift("Raised from " + v.raised.from + " to " + verdict + " because of hard evidence (" + v.raised.because.join(", ") + ").");
      summary = { summary: v.summary, method: "ai", note: ai.provider.kind === "demo" ? "Summary by the DEMO judge (not an AI)" : "Summary by the AI judge" };
      judge = { mode: "ai", provider: ai.provider.name, model: ai.provider.model, kind: ai.provider.kind, confidence: v.confidence, ms: ai.ms, raised: v.raised,
        cites: v.reasons.map((r) => r.evidence), label: (ai.provider.kind === "demo" ? "AI judge — DEMO model (" + ai.provider.model + ")" : "AI judge (" + ai.provider.model + ")") };
    } else {
      if (prov) this.stats.aiFailures++;
      verdict = rules.level; headline = HEAD[verdict]; reasons = rules.reasons;
      const s = page ? await summarizeUrl(url.href, {}, new Map([["page:" + url.href, { value: { page, finalUrl } }], ])) : null;
      summary = s?.summary ? { summary: s.summary, method: "extractive", note: "Quick summary from the page's own text" } : { summary: null, method: "none", note: pr.httpStatus >= 400 ? httpPlain(pr.httpStatus) : "Summary unavailable right now." };
      judge = { mode: "rules", label: ai.reason === "no-key" ? "Rules only — no AI key set" : "Rules only — AI judge unavailable (" + ai.reason + ")" };
    }
    const result = {
      ...base, domainAge: ageText(dom.age, df.ageDomain), popularity: popularityText(dom.rank, { status: "no-key" }),
      checkedAt: new Date().toISOString(), status: "final", tier: "deep", verdict, headline, reasons: reasons.slice(0, 6), summary, judge,
      https: pr.status === "ok" ? finalUrl.startsWith("https:") : null, finalUrl: pr.finalUrl || null, redirects: (pr.hops || []).map((h) => h.to), title: page?.title || null,
      signals: { code, brand, passwordBox: !!page?.passwordField },
      sources: [src(sb), src(vt), src(us), src(dom.age), src(dom.rank), src(pr), { name: "AI judge", kind: judge.mode === "ai" ? judge.kind : "skipped", status: judge.mode === "ai" ? "ok" : (ai.reason || "no-key") }],
      deepMs: Date.now() - t0,
    };
    if (sb?.status === "ok" && sb.matches?.length) result.safeBrowsing = { listed: true, threats: sb.matches, kind: sb.kind };
    result.lists = listsInfo(sb, vt);
    result.page = { read: !!(page || pr.html), visited: pr.status, passwordBox: !!page?.passwordField, cardFields: !!page?.cardField };
    await this.cache.set("res3:" + url.href, result, popUnknown(result) ? 60 : TTL[verdict]);
    this.remember(result);
    return result;
  }

  async result(input) {
    const n = normaliseUrl(input);
    if (n.error) return { ok: false, reason: n.error };
    const r = withSbFlag(await this.cache.get("res3:" + n.url.href)) || { ok: false, status: "none", reason: "Not checked yet." };
    // Older cached danger results may carry the old certain headline.
    return r.verdict === "danger" && r.status === "final" ? { ...r, headline: HEAD.danger } : r;
  }

  /** For callers that want one final answer (MCP, agents): fast tier, then wait for the deep scan. */
  async checkAndWait(input, { timeoutMs = 20000, ctx = {} } = {}) {
    const first = await this.fast(input, { mode: "hover", ctx });
    if (!first.ok || first.status === "final") return first;
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      await sleep(700);
      const r = await this.result(input);
      if (r.status === "final") return r;
    }
    return { ...first, note: "Deep scan still running; ask again shortly." };
  }
}
