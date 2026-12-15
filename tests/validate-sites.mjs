// Runs a broad list of normal sites and known-bad test URLs against a ScoutAhead relay and prints verdicts.
// Usage: node tests/validate-sites.mjs <base-url> <out.json>
const base = (process.argv[2] || "https://scoutahead.jayren1121.workers.dev").replace(/\/$/, "");
const out = process.argv[3] || "/tmp/validate.json";
export const NORMAL = [
  "google.com","www.youtube.com","github.com","news.google.com","wikipedia.org","amazon.com","facebook.com","x.com","reddit.com","linkedin.com",
  "apple.com","microsoft.com","netflix.com","cloudflare.com","openai.com","stackoverflow.com","www.npmjs.com","devpost.com","pypi.org","developer.mozilla.org",
  "medium.com","nytimes.com","bbc.com","paypal.com","dropbox.com","store.steampowered.com","line.me","instagram.com","whatsapp.com","gitlab.com",
  "huggingface.co","kaggle.com","www.atlassian.com","flutter.dev","firebase.google.com","shopee.tw","www.momoshop.com.tw","www.pchome.com.tw","tw.yahoo.com","www.ptt.cc",
  "udn.com","www.ettoday.net","www.104.com.tw","www.cwa.gov.tw","www.post.gov.tw","www.gov.tw","www.mohw.gov.tw","www.nhi.gov.tw","www.ntu.edu.tw","news.ltn.com.tw",
  "www.books.com.tw","www.cathaybk.com.tw","www.jaytaimark.com","jaytaimark.com","aws.amazon.com",
];
export const BAD = [
  "https://testsafebrowsing.appspot.com/s/phishing.html","https://testsafebrowsing.appspot.com/s/malware.html","http://paypa1-login.com","http://g00gle.com",
  "http://post-tw-login.com","http://paypalsecure.com","http://apple-support-id.com","http://secure-paypal.verify.xyz","http://cathaybk-tw.com",
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function j(u) { try { const r = await fetch(u, { signal: AbortSignal.timeout(60000) }); return await r.json(); } catch (e) { return { error: String(e.message || e) }; } }
async function check(u) {
  const url = /^https?:/.test(u) ? u : "https://" + u;
  let d = await j(base + "/api/check?mode=hover&url=" + encodeURIComponent(url));
  for (let i = 0; i < 14 && d && d.status && d.status !== "final" && d.status !== "unscanned"; i++) { await sleep(4000); d = await j(base + "/api/result?url=" + encodeURIComponent(url)); }
  return { url: u, verdict: d.verdict || d.error || "?", status: d.status, judge: d.judge?.mode, reason: (d.reasons || [])[0]?.slice(0, 110) };
}
const all = [...NORMAL.map((u) => ({ u, kind: "normal" })), ...BAD.map((u) => ({ u, kind: "bad" }))];
const res = []; let i = 0;
await Promise.all(Array.from({ length: 4 }, async () => { while (i < all.length) { const k = all[i++]; const r = await check(k.u); res.push({ ...r, kind: k.kind }); } }));
res.sort((a, b) => all.findIndex((x) => x.u === a.url) - all.findIndex((x) => x.u === b.url));
await (await import("node:fs")).promises.writeFile(out, JSON.stringify(res, null, 1));
const c = {}; for (const r of res) { const k = r.kind + ":" + r.verdict; c[k] = (c[k] || 0) + 1; }
console.log(JSON.stringify(c));
