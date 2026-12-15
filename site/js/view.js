// Shared view model for the hover card and the site report (plain English, no jargon).
export function agoText(iso, now = Date.now()) {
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

export function splitDomain(host, domain) {
  host = String(host || "");
  domain = String(domain || host);
  const i = host.length - domain.length;
  if (i > 0 && host.toLowerCase().endsWith(domain.toLowerCase())) return { sub: host.slice(0, i), main: host.slice(i) };
  return { sub: "", main: host };
}

function srcOf(r, prefix) { return (r.sources || []).find((s) => String(s.name || "").startsWith(prefix)); }

export function banner(r) {
  if (!r) return { tone: "loading", icon: "", text: "Scouting the link…" };
  if (r.ok === false) return { tone: "error", icon: "⚠️", text: "ScoutAhead could not check this link" };
  if (r.status !== "final") return { tone: "scanning", icon: "⏳", text: r.status === "unscanned" ? "Not checked yet — rest on the link to scan" : "Checking this site… don't click yet" };
  if (r.verdict === "safe") return { tone: "safe", icon: "✅", text: "Looks safe" };
  if (r.verdict === "danger") return { tone: "danger", icon: "⛔", text: "Likely dangerous — don't open" };
  return { tone: "caution", icon: "⚠️", text: "Be careful" };
}

export function whatItIs(r, summary) {
  if (!r || r.ok === false) return null;
  let sum = summary?.summary || r.summary?.summary;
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

export function rows(r) {
  if (!r || r.ok === false) return [];
  return [listsRow(r), pageRow(r), popularityRow(r)];
}

const ROW_TOPICS = [
  /registered|days old|years? old|year\(s\)|registry|existed for/i,          // age -> popularity row
  /rank|popular|top-site|top 1 million|traffic/i,                              // popularity -> popularity row
  /Safe Browsing|virus scanners|VirusTotal|Google.s list|security scanners/i,                                  // lists -> lists row
];

export function topReasons(r, max = 3) {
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

export function footerText(r) {
  if (!r || !r.checkedAt) return "ScoutAhead";
  return agoText(r.checkedAt) + (r.cached ? " (shared result)" : "");
}

/** Plain-words chat message for a finished check. Built locally from the check data; no AI call. */
export function chatMessage(r, summary) {
  if (!r || r.ok === false || r.status !== "final") return "";
  const b = banner(r);
  const [lists, , pop] = rows(r);
  const who = r.host || r.url || "this link";
  const out = [b.icon + " " + who + ": " + b.text + "."];
  const reasons = (r.verdict === "safe") ? [] : topReasons(r, 2);
  if (reasons.length) out.push(reasons.join(" "));
  if (pop) out.push("Age and popularity: " + pop.text + ".");
  if (lists) out.push("Safety lists: " + String(lists.text || "").replace(/\.$/, "") + ".");
  const w = whatItIs(r, summary);
  if (w && !w.pending && !w.muted && (w.full || w.text)) out.push("What it is: " + (w.full || w.text));
  out.push("Ask me anything about this link.");
  return out.join("\n\n");
}
