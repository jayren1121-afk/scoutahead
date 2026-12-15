// ScoutAhead content script v2.
// - Prefetch: after the page settles, send the visible links (viewport first) to the worker.
// - Hover: the check starts the moment the pointer comes to rest on a link; the card appears
//   after resting 1 s, already showing the answer when it is ready.
// - Unfamiliar sites show "Unfamiliar site — don't click yet, scanning…" and the card updates
//   when the deep scan + AI verdict lands (polled every 1.2 s).
(() => {
  if (window.__linkscout) return;
  window.__linkscout = true;
// Shared view model for the hover card and the site report (plain English, no jargon).
function agoText(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!t) return "Checked just now";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "Checked just now";
  const m = Math.round(s / 60);
  if (m < 60) return "Checked " + m + " min ago";
  const h = Math.round(m / 60);
  if (h < 48) return "Checked " + h + " hour" + (h === 1 ? "" : "s") + " ago";
  return "Checked " + Math.round(h / 24) + " days ago";
}

function splitDomain(host, domain) {
  host = String(host || "");
  domain = String(domain || host);
  const i = host.length - domain.length;
  if (i > 0 && host.toLowerCase().endsWith(domain.toLowerCase())) return { sub: host.slice(0, i), main: host.slice(i) };
  return { sub: "", main: host };
}

function srcOf(r, prefix) { return (r.sources || []).find((s) => String(s.name || "").startsWith(prefix)); }

function banner(r) {
  if (!r) return { tone: "loading", icon: "", text: "Scouting the link…" };
  if (r.ok === false) return { tone: "error", icon: "⚠️", text: "ScoutAhead could not check this link" };
  if (r.status !== "final") return { tone: "scanning", icon: "⏳", text: r.status === "unscanned" ? "Not checked yet — rest on the link to scan" : "Checking this site… don't click yet" };
  if (r.verdict === "safe") return { tone: "safe", icon: "✅", text: "Looks safe" };
  if (r.verdict === "danger") return { tone: "danger", icon: "⛔", text: "Likely dangerous — don't open" };
  return { tone: "caution", icon: "⚠️", text: "Be careful" };
}

function whatItIs(r, summary) {
  if (!r || r.ok === false) return null;
  const sum = summary?.summary || r.summary?.summary;
  if (r.status !== "final") return { text: "Checking the page…", pending: true };
  if (sum && /answered (our visit )?with error|provider answered|\b429\b|Too Many Requests/i.test(sum)) sum = null;
  if (sum) {
    const first = (sum.match(/^.*?[.!?](\s|$)/) || [sum])[0].trim();
    return { text: first, full: sum, pending: false };
  }
  if (r.verdict === "danger") return { text: "Summary skipped: we don't open pages that look dangerous.", pending: false, muted: true };
  if (summary) { const n = summary.note || ""; return { text: /answered (our visit )?with error|provider answered|\b429\b/.test(n) ? "Summary unavailable right now." : (n || "Summary unavailable right now."), pending: false, muted: true }; }
  return { text: "Reading the page…", pending: true };
}

function listsRow(r) {
  const pending = r.status !== "final";
  const L = r.lists;
  const sbSrc = srcOf(r, "Google Safe Browsing");
  const vtSrc = srcOf(r, "VirusTotal");
  let sb = L?.safeBrowsing;
  if (!sb && sbSrc) sb = sbSrc.status === "ok" ? (r.safeBrowsing?.listed || (r.reasons || []).some((x) => /^Google Safe Browsing lists/.test(x)) ? "flagged" : "clean") : sbSrc.status;
  let vt = L?.virusTotal;
  if (!vt && vtSrc) vt = { status: vtSrc.status, malicious: null, engines: null };
  const parts = [];
  let level = "ok";
  if (sb === "flagged") { parts.push("Google: flagged as dangerous"); level = "bad"; }
  else if (sb === "clean") parts.push("Google: not on its danger list");
  else parts.push("Google: could not check");
  if (vt && vt.status === "ok") {
    const n = (vt.malicious || 0) + (vt.suspicious || 0);
    if (n > 0) { parts.push("VirusTotal: " + vt.malicious + " of " + vt.engines + " security scanners flagged it"); level = "bad"; }
    else parts.push("VirusTotal: 0 of " + vt.engines + " scanners flagged it");
  } else if (vt && vt.status === "not-seen") parts.push("VirusTotal: no report yet");
  else if (vt && vt.status === "rate-limited") parts.push("VirusTotal: busy, try again soon");
  else if (vt && ["skipped", "no-key"].includes(vt.status)) { /* no key: say nothing */ }
  else if (!vt && r.tier === "fast") parts.push("VirusTotal: not needed for this check");
  if (level !== "bad" && (sb !== "clean")) level = "unknown";
  return { icon: level === "bad" ? "⛔" : level === "ok" ? "✅" : "❔", level, label: "Malware & scam lists", text: parts.join(" · ") };
}

function pageRow(r) {
  const label = "Page inside";
  if (r.status !== "final") return { icon: "⏳", level: "pending", label, text: "Reading the page and its code…" };
  const deep = r.tier === "deep" || r.signals;
  if (!deep) {
    if (r.verdict === "danger") return { icon: "➖", level: "unknown", label, text: "Not opened — already flagged by the lists or the address" };
    if (r.tier === "fast") return { icon: "➖", level: "unknown", label, text: "Not opened — well-known site, quick check only" };
    return { icon: "➖", level: "unknown", label, text: "Not opened yet" };
  }
  const code = r.signals?.code || {}, brand = r.signals?.brand, page = r.page || {};
  const bad = [], warn = [];
  if (brand) bad.push("pretends to be " + cap(brand.brand) + " (real site: " + brand.real + ")");
  if (code.miner) bad.push("hidden cryptocurrency miner");
  if (code.passwordPostsElsewhere) bad.push("password form sends data to another site");
  if (code.autoDownload) bad.push("tries to download a file automatically");
  if (code.obfuscated) warn.push("hidden (disguised) scripts");
  if (code.jsRedirectTo) warn.push("sends visitors on to another site");
  if (r.signals?.passwordBox || page.passwordBox) (brand ? bad : warn).push("login form asks for a password");
  if (page.cardFields) warn.push("asks for card details");
  if (r.https === false) warn.push("connection not encrypted");
  if (r.page && r.page.read === false) return { icon: "❔", level: "unknown", label, text: "Could not open the page to read it" };
  if (bad.length) return { icon: "⛔", level: "bad", label, text: cap(bad.concat(warn).join("; ")) };
  if (warn.length) return { icon: "⚠️", level: "warn", label, text: cap(warn.join("; ")) };
  return { icon: "✅", level: "ok", label, text: "AI read the page: nothing suspicious found" };
}

function popularityRow(r) {
  const label = "Popularity";
  const pop = r.popularity || {}, age = r.domainAge || {};
  let p, level = "ok";
  const m = /top ([\d,]+)/.exec(pop.label || "");
  if (m && !/small/i.test(pop.label || "")) p = "Top " + m[1] + " site worldwide";
  else if (/small|unranked/i.test((pop.label || "") + (pop.detail || "")) || /Not in the top/.test(pop.detail || "")) { p = "Not in top 1 million"; level = "warn"; }
  else if (pop.label && /Checking|pending/i.test(pop.label)) p = "Checking popularity…";
  else { p = "Popularity unknown"; level = "unknown"; }
  let a;
  if (typeof age.days === "number") {
    if (age.days < 30) { a = "only " + age.days + " days old"; level = "bad"; }
    else if (age.days < 180) { a = "only " + age.days + " days old"; if (level === "ok") level = "warn"; }
    else if (age.days < 365) a = "registered " + age.days + " days ago";
    else { const y = Math.floor(age.days / 365); a = "registered " + y + " year" + (y === 1 ? "" : "s") + " ago"; }
  } else if (/No registry record/.test(age.text || "")) { a = "no registration record"; if (level !== "bad") level = "warn"; }
  else if (/IP address/.test(age.text || "")) a = "numeric address, no registration date";
  else if (/Checking/.test(age.text || "")) a = "checking age…";
  else a = "age unknown";
  const icon = level === "bad" ? "⛔" : level === "warn" ? "⚠️" : level === "ok" ? "✅" : "❔";
  return { icon, level, label, text: p + " · " + cap(a).replace(/^Only/, "Only") };
}

function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

function rows(r) {
  if (!r || r.ok === false) return [];
  return [listsRow(r), pageRow(r), popularityRow(r)];
}

const ROW_TOPICS = [
  /registered|days old|years? old|year\(s\)|registry|existed for/i,          // age -> popularity row
  /rank|popular|top-site|top 1 million|traffic/i,                              // popularity -> popularity row
  /Safe Browsing|virus scanners|VirusTotal|Google.s list|security scanners/i,                                  // lists -> lists row
];

function topReasons(r, max = 3) {
  if (!r || r.ok === false || r.status !== "final") return [];
  const topics = ROW_TOPICS.concat([
    /password|log ?in|card details/i,                                   // page row
    /not encrypted|no HTTPS|HTTPS/i,
    /impersonat|pretend|poses as|fake/i,
    /disguised|hidden script|download/i,
  ]);
  const rs = (r.reasons || []).filter((x) => !/^Raised from /.test(x));
  const out = rs.filter((x) => !topics.some((re) => re.test(x)));
  if (r.lookalike && !out.some((x) => /look|copy|similar/i.test(x))) out.unshift("The address looks like a copy of " + r.lookalike.real + ".");
  return [...new Set(out)].slice(0, max);
}

function footerText(r) {
  if (!r || !r.checkedAt) return "ScoutAhead";
  return agoText(r.checkedAt) + (r.cached ? " (shared result)" : "");
}
  const MOVE_TOLERANCE = 4, REST_MS = 120, POLL_MS = 1200, POLL_MAX_MS = 60000;
  let delayMs = 1000, siteUrl = "https://scoutahead.jayren1121.workers.dev/", enabled = true;
  const ready = new Promise((ok) => {
    try {
      chrome.runtime.sendMessage({ type: "linkscout:settings" }, (s) => {
        if (!chrome.runtime.lastError && s) { delayMs = s.delayMs; siteUrl = s.siteUrl; enabled = s.enabled; }
        ok();
      });
    } catch { ok(); }
  });

  // No element is remembered between events: whenever the pointer comes to rest (or a scroll ends under it),
  // we ask the page which link is under the pointer RIGHT NOW. That cannot go stale when a card is hidden,
  // the page re-renders, big card-style links hold nested elements, or the pointer enters/leaves the card.
  let restTimer = 0, showTimer = 0, hideTimer = 0, shownFor = null, px = -1, py = -1, restX = -1, restY = -1, onCard = false;
  const pending = new Map(); // url -> promise of the first answer
  const host = document.createElement("linkscout-card");
  host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; display: none;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = "<style>" +
    ".card{font:12.5px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;color:#10202b;background:#fff;width:320px;box-sizing:border-box;border-radius:12px;box-shadow:0 10px 32px rgba(0,0,0,.22);border-top:5px solid #b8c4c8;padding:10px 12px 9px}" +
    ".card.safe{border-top-color:#16794a}.card.caution,.card.scanning{border-top-color:#c27c00}.card.danger,.card.error{border-top-color:#b3261e}" +
    ".banner{display:flex;gap:7px;align-items:center;font-weight:700;font-size:14px;white-space:nowrap;line-height:1.3}.safe .banner{color:#16794a}.caution .banner,.scanning .banner{color:#9a6300}.danger .banner,.error .banner{color:#b3261e}" +
    ".domain{font-size:14px;margin:3px 0 7px;word-break:break-all;color:#7a868d}.domain .main{font-weight:700;color:#10202b;background:#eef3f3;border-radius:4px;padding:0 3px}.danger .domain .main{background:#fbe9e7}.caution .domain .main{background:#fff4df}.lookalike{margin-left:6px;font-size:11px;color:#b3261e;font-weight:600}" +
    ".what{margin:0 0 7px}.lbl{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:#8a979e;font-weight:600}.wtext{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.what.pending .wtext,.what.muted .wtext{color:#5a6b75;font-style:italic}" +
    ".checks{border-top:1px solid #e3eaea;padding-top:6px;display:flex;flex-direction:column;gap:3px}.check{display:flex;gap:6px;align-items:flex-start}.cicon{flex:0 0 16px;text-align:center;font-size:12px}.clabel{font-weight:600}.ctext{color:#33444d}" +
    "ul.reasons{margin:6px 0 0;padding:6px 0 0 17px;border-top:1px solid #e3eaea}ul.reasons li{margin:1px 0}" +
    ".advisory{font-size:11px;color:#5a6b75;margin-top:5px}.advisory a{color:#0f5f5c}" +
    ".foot{display:flex;justify-content:space-between;color:#8a979e;font-size:11px;margin-top:7px}.foot a{color:#0f5f5c}" +
    ".spin{display:inline-block;width:10px;height:10px;border:2px solid #b8c4c8;border-top-color:#0f5f5c;border-radius:50%;animation:s 0.8s linear infinite;vertical-align:-1px}@keyframes s{to{transform:rotate(360deg)}}" +
    "</style><div class='card' part='card'></div>";
  const card = root.querySelector(".card");
  const ICON = { safe: "✅", caution: "⚠️", danger: "⛔" };

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function scoutable(a) {
    if (!a || !a.href) return null;
    let u; try { u = new URL(a.href, location.href); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    if (u.origin === location.origin && u.pathname === location.pathname && u.hash) return null;
    u.hash = "";
    return u.href;
  }

  function place(a) {
    let r = a.getBoundingClientRect();
    // A big card-style link: put the card next to the pointer, not at the far edge of the tile.
    if (px >= 0 && (r.height > 90 || r.width > 600)) r = { left: px - 16, top: py - 8, bottom: py + 16 };
    host.style.display = "block";
    const w = 340 + 8, h = card.offsetHeight || 160;
    host.style.left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - w - 8)) + "px";
    let top = r.bottom + 8;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 8);
    host.style.top = top + "px";
  }

  function send(type, url) {
    return new Promise((ok) => {
      try { chrome.runtime.sendMessage({ type, url }, (r) => ok(chrome.runtime.lastError ? { ok: false, reason: "Extension reloaded — refresh the page." } : r)); }
      catch { ok({ ok: false, reason: "Extension reloaded — refresh the page." }); }
    });
  }

  function domainLine(report, url) {
    let host = report?.host || "";
    if (!host) { try { host = new URL(url).host; } catch { host = url; } }
    const d = splitDomain(host, report?.domain || host);
    const line = el("div", "domain");
    if (d.sub) line.append(el("span", "sub", d.sub));
    line.append(el("span", "main", d.main));
    if (report?.lookalike) line.append(el("span", "lookalike", "look-alike of " + report.lookalike.real));
    return line;
  }

  function render(url, report, summary) {
    const final = report && report.ok !== false && report.status === "final";
    const state = !report ? "loading" : report.ok === false ? "error" : final ? report.verdict : "scanning";
    host.dataset.state = state + (report?.judge?.mode ? ":" + report.judge.mode : "");
    const b = banner(report);
    card.className = "card " + b.tone;
    card.replaceChildren();
    const head = el("div", "banner");
    if (!report) head.append(el("span", "spin"), el("span", "btext", b.text));
    else head.append(el("span", "bicon", b.icon), el("span", "btext", b.text));
    card.append(head);
    if (report && report.ok === false) { card.append(el("div", "domain", report.reason || "")); }
    else card.append(domainLine(report, url));
    if (report && report.ok !== false) {
      const w = whatItIs(report, summary);
      if (w) {
        const box = el("div", "what" + (w.pending ? " pending" : "") + (w.muted ? " muted" : ""));
        box.append(el("div", "lbl", "What this site is"));
        const t = el("div", "wtext");
        if (w.pending) t.append(el("span", "spin"), document.createTextNode(" " + w.text)); else t.textContent = w.text;
        box.append(t);
        card.append(box);
      }
      const list = el("div", "checks");
      for (const row of rows(report)) {
        const rr = el("div", "check " + row.level);
        rr.append(el("span", "cicon", row.icon));
        const body = el("span", "cbody");
        body.append(el("span", "clabel", row.label + ": "), el("span", "ctext", row.text));
        rr.append(body);
        list.append(rr);
      }
      card.append(list);
      if (final) {
        const reasons = topReasons(report, 3);
        if (reasons.length) {
          const ul = el("ul", "reasons");
          for (const x of reasons) ul.append(el("li", "", x));
          card.append(ul);
        }
      }
      if (report.safeBrowsing?.listed) {
        const threats = report.safeBrowsing.threats || [];
        const social = threats.includes("SOCIAL_ENGINEERING");
        const adv = el("div", "advisory");
        adv.append(document.createTextNode("Google lists this link as " + (social ? "a suspected phishing or deceptive site" : "potentially unsafe") + ". Learn more at "));
        const lm = el("a", "", social ? "antiphishing.org" : "Google Search Central"); lm.href = social ? "https://www.antiphishing.org/" : "https://developers.google.com/search/docs/monitor-debug/security/malware"; lm.target = "_blank"; lm.rel = "noopener";
        adv.append(lm, document.createTextNode(". "));
        const g = el("a", "", "Advisory provided by Google"); g.href = "https://developers.google.com/safe-browsing/v4/advisory"; g.target = "_blank"; g.rel = "noopener";
        adv.append(g, document.createTextNode(report.safeBrowsing.kind === "demo" ? " (demo data)" : ""));
        card.append(adv);
      }
    }
    const foot = el("div", "foot");
    foot.append(el("span", "", report && report.ok !== false ? footerText(report) : "ScoutAhead"));
    const links = el("span", "footlinks");
    const get = el("a", "", "Get the hover card"); get.href = siteUrl.replace(/\/?$/, "/") + "#install"; get.target = "_blank"; get.rel = "noopener";
    const more = el("a", "", "Full report ↗"); more.href = siteUrl + "?url=" + encodeURIComponent(url); more.target = "_blank"; more.rel = "noopener";
    links.append(get, document.createTextNode(" · "), more);
    foot.append(links);
    card.append(foot);
  }

  /** Start (or reuse) the check for a link; does not show anything. */
  function begin(url) {
    if (!pending.has(url)) {
      const p = send("linkscout:check", url);
      pending.set(url, p);
      // keep only answers that are still current: an unfinished one must be asked again next time
      p.then((r) => { if (!r || r.status !== "final") pending.delete(url); else setTimeout(() => pending.get(url) === p && pending.delete(url), 30000); });
    }
    return pending.get(url);
  }

  /** The element under a point, looking inside open shadow roots too. */
  function deepAt(x, y) {
    let e = document.elementFromPoint(x, y);
    for (let i = 0; e && e.shadowRoot && i < 5; i++) { const inner = e.shadowRoot.elementFromPoint(x, y); if (!inner || inner === e) break; e = inner; }
    return e;
  }
  /** The link under the pointer right now, or null. */
  function linkUnder() {
    if (px < 0) return null;
    let n = deepAt(px, py);
    if (!n || n === host) return null;
    for (let i = 0; n && i < 60; i++) {
      if (n.nodeType === 1 && n.matches && n.matches("a[href]") && scoutable(n)) return n;
      n = n.parentNode || n.host || null;
    }
    return null;
  }

  async function show(a) {
    const url = scoutable(a);
    if (!url) return;
    shownFor = url;
    let first = null;
    const p = begin(url).then((r) => (first = r));
    render(url, null, null); place(a);
    await p;
    if (shownFor !== url) return;
    let report = first;
    if (!report) { pending.delete(url); report = await begin(url); if (shownFor !== url) return; }
    if (!report) report = { ok: false, reason: "No answer from ScoutAhead. Move off the link and back to try again." };
    render(url, report, null); place(a);
    const t0 = Date.now();
    while (report && report.ok !== false && report.status !== "final" && Date.now() - t0 < POLL_MAX_MS) {
      await new Promise((ok) => setTimeout(ok, POLL_MS));
      if (shownFor !== url) return;
      const next = await send("linkscout:result", url);
      if (next && next.status === "final") { report = next; render(url, report, null); place(a); }
    }
    if (!report || report.ok === false || report.status !== "final" || report.verdict === "danger" || report.summary?.summary) return;
    const summary = await send("linkscout:summary", url);
    if (shownFor !== url) return;
    render(url, report, summary); place(a);
  }

  function hide() { host.style.display = "none"; delete host.dataset.state; shownFor = null; onCard = false; }
  function cancel() { clearTimeout(restTimer); clearTimeout(showTimer); restTimer = showTimer = 0; }

  // Pointer at rest (or scroll ended): start the check early, then show the card after the rest delay.
  function schedule() {
    cancel(); restX = px; restY = py;
    restTimer = setTimeout(() => { const a = linkUnder(); const u = a && scoutable(a); if (u) begin(u); }, REST_MS);
    showTimer = setTimeout(settle, delayMs);
  }
  function settle() {
    showTimer = 0;
    if (!enabled || onCard) return;
    const a = linkUnder(), u = a && scoutable(a);
    if (!u) { if (shownFor) hideSoon(); return; }
    if (shownFor === u && host.style.display === "block") return; // already showing this link
    show(a);
  }
  // Hide only if, when the timer fires, the pointer is neither on a link we show nor on the card.
  function hideSoon(ms = 350) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (onCard || host.matches(":hover")) return;
      const a = linkUnder(), u = a && scoutable(a);
      if (u && u === shownFor) return;
      hide();
    }, ms);
  }

  function track(e) {
    if (!enabled || e.pointerType === "touch") return false;
    if (e.composedPath().includes(host)) { onCard = true; clearTimeout(hideTimer); return false; }
    onCard = false;
    px = e.clientX; py = e.clientY;
    return true;
  }
  document.addEventListener("pointerover", (e) => {
    if (!track(e)) return;
    schedule();
  }, true);
  document.addEventListener("pointermove", (e) => {
    if (!track(e)) return;
    if (Math.abs(px - restX) > MOVE_TOLERANCE || Math.abs(py - restY) > MOVE_TOLERANCE) { schedule(); if (shownFor) hideSoon(); }
  }, true);
  document.addEventListener("pointerout", (e) => {
    if (!enabled || e.composedPath().includes(host)) return;
    if (!e.relatedTarget) { cancel(); px = py = -1; hideSoon(250); return; } // pointer left the window
    hideSoon();
  }, true);
  host.addEventListener("pointerenter", () => { onCard = true; clearTimeout(hideTimer); });
  host.addEventListener("pointerleave", () => { onCard = false; hideSoon(250); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); }, true);
  // Scrolling moves links under a resting pointer: hide the (now misplaced) card, then look again once scrolling stops.
  addEventListener("scroll", () => { if (!host.matches(":hover")) { hide(); if (px >= 0) schedule(); } }, { passive: true, capture: true });
  (document.body || document.documentElement).append(host);

  // ---- prefetch visible links, viewport first ----
  function prefetch() {
    if (!enabled) return;
    const seen = new Set(), inView = [], below = [];
    for (const a of document.querySelectorAll("a[href]")) {
      const u = scoutable(a);
      if (!u || seen.has(u) || new URL(u).origin === location.origin) continue;
      seen.add(u);
      const r = a.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      (r.bottom > 0 && r.top < innerHeight ? inView : below).push({ u, d: Math.abs(r.top) });
    }
    below.sort((x, y) => x.d - y.d);
    const urls = [...inView, ...below].map((x) => x.u);
    if (urls.length) try { chrome.runtime.sendMessage({ type: "linkscout:prefetch", urls }); } catch {}
  }
  ready.then(() => {
    const go = () => setTimeout(prefetch, 800);
    if (document.readyState === "complete") go(); else addEventListener("load", go, { once: true });
  });
})();
