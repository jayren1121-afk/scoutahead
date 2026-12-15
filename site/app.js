// ScoutAhead page: check any link before visiting it. The assistant and the page's own form
// call the same methods on App.page (see site-actions.js).
import { ScoutClient } from "./js/scout-client.js";
import * as View from "./js/view.js";

const VERDICT_ICON = { safe: "✅", caution: "⚠️", danger: "⛔" };

class ScoutAheadPage {
  constructor() {
    this.checks = []; // newest first: {url, report, summary}
    this.current = null;
    this.view = View;
  }

  /** Plain copy of what the page shows. */
  getState() {
    return {
      relay: ScoutClient.base,
      current: this.current ? this.publicCheck(this.current) : null,
      recentChecks: this.checks.slice(0, 10).map((c) => ({ url: c.report.url, verdict: c.report.verdict, headline: c.report.headline, checkedAt: c.report.checkedAt })),
    };
  }

  publicCheck(c) {
    const { ok, url, status, verdict, headline, reasons, domainAge, popularity, https, redirects, finalUrl, lookalike, sources, title, judge, signals, note } = c.report;
    return { ok, url, status, verdict, headline, reasons, domainAge, popularity, https, redirects, finalUrl, lookalike, title, note,
      judgedBy: judge ? judge.label : null, aiConfidence: judge?.confidence || null, signals: signals || null,
      sources: (sources || []).map((s) => ({ name: s.name, kind: s.kind, status: s.status })), summary: c.summary?.summary || c.report.summary?.summary || null };
  }

  /** Check a link: safety and popularity first. Returns the report or {ok:false, reason}. */
  async checkLink(url, opts = {}) {
    const v = ScoutClient.validate(url);
    if (!v.ok) { this.showError(v.reason); return v; }
    this.showLoading(v.url);
    let entry = null;
    const report = await ScoutClient.checkFinal(v.url, (r) => {
      if (!r.ok) return;
      if (!entry) {
        entry = { url: r.url, report: r, summary: null };
        this.checks = [entry, ...this.checks.filter((c) => c.url !== r.url)].slice(0, 20);
        this.current = entry;
      } else entry.report = r;
      if (r.summary) entry.summary = r.summary;
      this.render();
    });
    if (!report.ok) { this.showError(report.reason); return { ok: false, reason: report.reason }; }
    if (!entry.summary && report.status === "final") { // fast-tier results have no summary yet
      const loading = this.loadSummary(entry);
      if (opts.announce) await Promise.race([loading, new Promise((done) => setTimeout(done, 8000))]);
    }
    if (opts.announce && report.status === "final") this.announce(entry);
    return this.publicCheck(entry);
  }

  /** Tell the page's chat about a finished check (see site.js). The text is built here; no AI call. */
  announce(entry) {
    try {
      const text = this.view.chatMessage(entry.report, entry.summary);
      if (text && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("scoutahead:checked", { detail: { url: entry.url, text } }));
    } catch { /* the chat note is optional */ }
  }

  /** Three-sentence summary of a page. */
  async getSummary(url) {
    const v = ScoutClient.validate(url);
    if (!v.ok) return v;
    const known = this.checks.find((c) => c.url === v.url && c.summary);
    if (known) return known.summary;
    const s = await ScoutClient.summary(v.url);
    const entry = this.checks.find((c) => c.url === (s.url || v.url));
    if (entry && s.ok) { entry.summary = s; this.render(); }
    return s.ok ? s : { ok: false, reason: s.reason };
  }

  async loadSummary(entry) {
    const s = await ScoutClient.summary(entry.url);
    entry.summary = s.ok ? s : { ok: false, summary: null, note: s.reason };
    if (this.current === entry) this.render();
  }

  clearHistory() { this.checks = []; this.current = null; this.render(); return { ok: true }; }

  // ---------- rendering ----------
  el(id) { return typeof document !== "undefined" && document ? document.getElementById(id) : null; }

  showLoading(url) {
    const box = this.el("report");
    if (!box) return;
    box.hidden = false;
    box.className = "report loading";
    box.innerHTML = "";
    box.append(this.h("p", "report-loading", "Scouting " + url + " …"));
  }

  showError(reason) {
    const box = this.el("report");
    if (!box) return;
    box.hidden = false;
    box.className = "report error";
    box.innerHTML = "";
    box.append(this.h("p", "", reason));
  }

  h(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }

  render() {
    const box = this.el("report");
    if (box && this.current) {
      const r = this.current.report;
      const V = this.view;
      box.hidden = false;
      box.innerHTML = "";
      if (!V) { box.className = "report loading"; box.append(this.h("p", "report-loading", "Loading…")); }
      else {
        const scanning = r.status !== "final";
        const b = V.banner(r);
        box.className = "report " + b.tone + (scanning ? " scanning" : "");
        const head = this.h("div", "report-head");
        head.append(this.h("span", "report-icon", b.icon), this.h("h3", "", b.text));
        box.append(head);
        const d = V.splitDomain(r.host || "", r.domain || r.host || "");
        const dom = this.h("p", "report-domain");
        if (d.sub) dom.append(this.h("span", "sub", d.sub));
        dom.append(this.h("span", "main", d.main));
        if (r.lookalike) dom.append(this.h("span", "lookalike", "look-alike of " + r.lookalike.real));
        box.append(dom, this.h("p", "report-url", r.url));

        const w = V.whatItIs(r, this.current.summary);
        if (w) {
          const what = this.h("div", "what" + (w.pending ? " pending" : ""));
          what.append(this.h("h4", "", "What this site is"));
          what.append(this.h("p", "summary" + (w.pending ? " reading" : ""), scanning ? w.text : (w.full || w.text)));
          if (!scanning && this.current.summary?.note && w.full) what.append(this.h("p", "summary-note", this.current.summary.note));
          box.append(what);
        }

        const list = this.h("div", "checks");
        for (const row of V.rows(r)) {
          const rr = this.h("div", "check " + row.level);
          rr.append(this.h("span", "cicon", row.icon));
          const body = this.h("div", "cbody");
          body.append(this.h("span", "clabel", row.label), this.h("span", "ctext", row.text));
          rr.append(body);
          list.append(rr);
        }
        box.append(list);

        if (!scanning) {
          const reasons = V.topReasons(r, 4);
          if (reasons.length) {
            box.append(this.h("h4", "", "Why"));
            const ul = this.h("ul", "reasons");
            for (const x of reasons) ul.append(this.h("li", "", x));
            box.append(ul);
          }
          const facts = this.h("dl", "facts");
          const add = (k, v) => { facts.append(this.h("dt", "", k), this.h("dd", "", v)); };
          add("Connection", r.https === true ? "Encrypted (HTTPS)" : r.https === false ? "Not encrypted" : r.tier === "fast" ? "Not opened (quick check)" : "Could not connect");
          if (r.redirects?.length) add("Redirects to", r.redirects[r.redirects.length - 1]);
          if (r.title) add("Page title", r.title);
          if (r.judge?.label) add("Decided by", r.judge.mode === "ai" ? (r.judge.kind === "demo" ? "Demo judge (not an AI)" : "AI judge") + (r.judge.confidence ? " · " + r.judge.confidence + " confidence" : "") : r.judge.label.replace(/Fast check: known-bad signal.*/, "Quick check: already on a danger list or a look-alike address").replace(/Fast check: /, "Quick check: "));
          box.append(this.h("h4", "", "Details"), facts);
        }

        if (r.safeBrowsing?.listed) {
          const threats = r.safeBrowsing.threats || [];
          const social = threats.includes("SOCIAL_ENGINEERING");
          const adv = this.h("p", "advisory");
          adv.append(document.createTextNode("Google Safe Browsing lists this link as " + (social ? "a suspected phishing or deceptive site" : "potentially unsafe") + ". Learn more at "));
          const lm = this.h("a", "", social ? "antiphishing.org" : "Google Search Central"); lm.href = social ? "https://www.antiphishing.org/" : "https://developers.google.com/search/docs/monitor-debug/security/malware"; lm.target = "_blank"; lm.rel = "noopener";
          adv.append(lm, document.createTextNode(". "));
          const g = this.h("a", "", "Advisory provided by Google"); g.href = "https://developers.google.com/safe-browsing/v4/advisory"; g.target = "_blank"; g.rel = "noopener";
          adv.append(g, document.createTextNode(r.safeBrowsing.kind === "demo" ? " (demo data)" : ""));
          box.append(adv);
        }

        const how = this.h("div", "how-checked");
        how.append(this.h("h4", "", "How we checked"));
        const hl = this.h("ul");
        for (const s of this.howChecked(r)) hl.append(this.h("li", "", s));
        how.append(hl);
        how.append(this.h("p", "checked-when", V.footerText(r)));
        how.append(this.h("p", "notice", "ScoutAhead can't catch every threat, and it can sometimes flag a safe site by mistake. Stay careful."));
        box.append(how);
      }
    }
    const list = this.el("recent-list");
    if (list) {
      list.innerHTML = "";
      if (!this.checks.length) list.append(this.h("li", "muted", "No links checked yet."));
      for (const c of this.checks) {
        const li = this.h("li", "recent " + c.report.verdict);
        const b = this.h("button", "linklike", (VERDICT_ICON[c.report.verdict] || "") + " " + c.report.url);
        b.type = "button";
        b.addEventListener("click", () => { this.current = c; this.render(); });
        li.append(b);
        list.append(li);
      }
    }
  }

  howChecked(r) {
    const src = (prefix) => (r.sources || []).find((s) => String(s.name || "").startsWith(prefix));
    const state = (s, okText) => !s ? "not used" : s.kind === "demo" ? "demo data" : s.kind === "skipped" || s.status === "no-key" ? "not set up" : s.status === "ok" ? okText : s.status === "not-seen" ? "no report for this link yet" : s.status === "unranked" ? "not in the top 1 million" : s.status === "not-found" ? "no registration record" : s.status === "rate-limited" ? "busy, tried later" : "did not answer";
    const out = [];
    out.push("Google Safe Browsing — Google's list of dangerous sites (" + state(src("Google Safe Browsing"), r.safeBrowsing?.listed ? "flagged this link" : "checked") + ")");
    const vt = src("VirusTotal");
    if (!vt && r.tier === "fast") out.push("VirusTotal — reports from 70+ security scanners (not needed for this quick check)");
    else if (vt && vt.kind !== "skipped" && vt.status !== "no-key") out.push("VirusTotal — reports from 70+ security scanners (" + state(vt, "checked") + ")");
    else out.push("VirusTotal — reports from 70+ security scanners (not set up)");
    const ai = src("AI judge");
    const deep = r.tier === "deep" || !!r.signals;
    out.push("AI page reading via Gemini — reads the page text, forms and scripts" + (!deep ? " (not needed for this quick check)" : ai?.status === "ok" ? (ai.kind === "demo" ? " (demo)" : " (done)") : " (not available, rules used)"));
    out.push("Domain age — the domain's public registration record (" + state(src("RDAP"), "checked") + ")");
    out.push("Popularity ranking — how much a site is visited worldwide (" + state(src("Tranco"), "checked") + ")");
    return out;
  }

  wire() {
    const form = this.el("check-form");
    form?.addEventListener("submit", (e) => { e.preventDefault(); this.checkLink(this.el("url-input").value, { announce: true }); });
    for (const b of document.querySelectorAll("[data-example]")) b.addEventListener("click", () => { this.el("url-input").value = b.dataset.example; this.checkLink(b.dataset.example, { announce: true }); });
    this.el("clear-history")?.addEventListener("click", () => this.clearHistory());
    this.render();
    // Full report links from the extension: ?url=<link>
    const asked = new URLSearchParams(location.search).get("url");
    if (asked) { this.el("url-input").value = asked; this.checkLink(asked, { announce: true }); }
  }
}

export class App {
  static page = new ScoutAheadPage();
}

if (typeof document !== "undefined" && document.getElementById?.("check-form")) {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => App.page.wire());
  else App.page.wire();
}
