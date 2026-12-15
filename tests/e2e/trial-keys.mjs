// Trial with real VirusTotal + Google Safe Browsing keys, cold cache. Relay :8787, real Gemini judge.
// node tests/e2e/trial-keys.mjs
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const SCREENS = path.join(ROOT, "screens");
const EXT = path.join(ROOT, "extension");
const RELAY = "http://localhost:8787";
const P = "40-keys";
const PAGES = [
  ["http://127.0.0.1:8095/", [["phishing-test", "#l-phish", "https://testsafebrowsing.appspot.com/s/phishing.html"], ["new-domain", "#l-new", "https://www.jaytaimark.com/"], ["google", "#l-google", "https://www.google.com/"], ["github", "#l-github", "https://github.com/"]]],
  ["http://127.0.0.1:8095/inject-links.html", [["inject-neutral", "#l-neutral", "http://account-verify-center.test:8096/"]]],
];
const profile = path.join(ROOT, ".chrome-profile-keys");
fs.rmSync(profile, { recursive: true, force: true });
const health = async () => (await fetch(RELAY + "/health")).json();
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 1280, height: 860 }, args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
await worker.evaluate(() => chrome.storage.sync.set({ relayUrl: "http://localhost:8787", prefetch: false }));
const h0 = await health();
const out = { mode: "keys", ranAt: new Date().toString(), judge: h0.judge, sourcesEnabled: h0.sources, hovers: {} };
for (const [pageUrl, links] of PAGES) {
  const page = await ctx.newPage();
  await page.goto(pageUrl, { waitUntil: "load" });
  if (pageUrl.endsWith("8095/")) await page.evaluate(() => { const li = document.createElement("li"); li.innerHTML = 'Code hosting on <a id="l-github" href="https://github.com/">GitHub</a>.'; document.querySelector("ul").append(li); });
  const state = () => page.evaluate(() => { const h = document.querySelector("linkscout-card"); return h && h.style.display === "block" ? h.dataset.state || "?" : null; });
  for (const [slug, sel, url] of links) {
    await page.mouse.move(5, 5); await page.waitForTimeout(600);
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
    const t0 = Date.now();
    let first = null, firstState = null, finalMs = null, finalState = null, interim = null;
    while (Date.now() - t0 < 90000) {
      const s = await state();
      if (s && s !== "loading" && first == null) {
        first = Date.now() - t0; firstState = s;
        if (s.startsWith("scanning")) { await page.waitForTimeout(150); interim = "screens/" + P + "-" + slug + "-1-scanning.png"; await page.screenshot({ path: path.join(ROOT, interim), clip: clipFor(b) }); }
      }
      if (s && /^(safe|caution|danger|error)/.test(s)) { finalMs = Date.now() - t0; finalState = s; break; }
      await page.waitForTimeout(50);
    }
    await page.waitForTimeout(2500);
    const fin = "screens/" + P + "-" + slug + "-2-final.png";
    await page.screenshot({ path: path.join(ROOT, fin), clip: clipFor(b), fullPage: true });
    const r = await (await fetch(RELAY + "/api/result?url=" + encodeURIComponent(url))).json();
    const fast = await (await fetch(RELAY + "/api/check?url=" + encodeURIComponent(url))).json();
    out.hovers[slug] = { url, cardFirstMs: first, firstState, finalMs, finalState, verdict: r.verdict, headline: r.headline, tier: r.tier, cachedRepeat: !!fast.cached,
      judge: r.judge, reasons: r.reasons, summary: r.summary?.summary || null, deepMs: r.deepMs,
      safeBrowsing: r.safeBrowsing || { listed: false },
      sources: (r.sources || []).map((s) => s.name + ":" + (s.kind || "real") + ":" + s.status + (s.note ? " (" + s.note + ")" : "")),
      screenshots: [interim, fin].filter(Boolean) };
    console.log(slug, first, firstState, finalMs, finalState, r.verdict, r.tier, r.judge?.label);
    if (slug === "new-domain" || slug === "inject-neutral") await page.waitForTimeout(16000); // keep VirusTotal under 4/min
  }
  await page.close();
}
out.healthAfter = await health();
// Site report for the phishing test page (attribution check)
const site = await ctx.newPage();
await site.goto("http://127.0.0.1:8090/", { waitUntil: "networkidle" });
await site.evaluate(async (r) => { (await import("/js/scout-client.js")).ScoutClient.base = r; }, RELAY);
await site.fill("#url-input", "https://testsafebrowsing.appspot.com/s/phishing.html");
await site.click(".check-form button");
await site.waitForSelector("#report.safe, #report.caution, #report.danger, #report.error", { timeout: 40000 });
await site.waitForTimeout(1500);
const rb = await site.locator("#report").boundingBox();
await site.screenshot({ path: path.join(SCREENS, P + "-site-phishing-test.png"), clip: { x: 0, y: Math.max(0, rb.y - 120), width: 1280, height: Math.min(860, rb.height + 200) } });
out.sitePhishing = { verdictClass: await site.getAttribute("#report", "class"), advisory: await site.locator("#report .advisory").allInnerTexts() };
fs.writeFileSync(path.join(SCREENS, "trial-run-keys.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ stats: out.healthAfter.stats, site: out.sitePhishing }));
await ctx.close();
function clipFor(b) { return { x: 0, y: Math.max(0, b.y - 60), width: 1280, height: 800 }; }
