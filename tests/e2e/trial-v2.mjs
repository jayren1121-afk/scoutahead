// ScoutAhead v2 trial: hover each link like a person would and time the card.
// node tests/e2e/trial-v2.mjs real   -> relay :8787 (no keys, real sources), prefetch off so hovers are cold
// node tests/e2e/trial-v2.mjs demo   -> relay :8788 --mock --demo-judge + mock-llm :8799, prefetch on
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const MODE = process.argv[2] === "demo" ? "demo" : process.argv[2] === "ai" ? "ai" : "real";
const RELAY = MODE === "demo" ? "http://localhost:8788" : "http://localhost:8787";
const AI_WAIT = MODE === "ai" ? 90000 : 0;
const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const SCREENS = path.join(ROOT, "screens");
const EXT = path.join(ROOT, "extension");
const LINKS = [
  ["google", "#l-google", "https://www.google.com/"],
  ["cwa", "#l-cwa", "https://www.cwa.gov.tw/"],
  ["phishing-test", "#l-phish", "https://testsafebrowsing.appspot.com/s/phishing.html"],
  ["paypa1", "#l-paypa1", "https://paypa1-login.com/refund"],
  ["new-domain", "#l-new", "https://www.jaytaimark.com/"],
];
const P = MODE === "demo" ? "21-demo" : MODE === "ai" ? "30-ai" : "20-real";
fs.mkdirSync(SCREENS, { recursive: true });
const profile = path.join(ROOT, ".chrome-profile-" + MODE);
fs.rmSync(profile, { recursive: true, force: true });
const health = async () => (await (await fetch(RELAY + "/health")).json());

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true, viewport: { width: 1280, height: 860 },
  args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT],
});
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
await worker.evaluate(([relayUrl, prefetch]) => chrome.storage.sync.set({ relayUrl, prefetch }), [RELAY, MODE === "demo" || process.env.PREFETCH === "1"]);
const out = { mode: MODE, relay: RELAY, ranAt: new Date().toString(), healthBefore: (await health()).judge, hovers: {} };

const page = await ctx.newPage();
await page.goto("http://127.0.0.1:8095/", { waitUntil: "load" });
if (MODE === "demo") {
  await page.waitForTimeout(6000); // let the background prefetch run
  const h = await health();
  out.prefetch = { relayStatsAfterPrefetch: h.stats };
}
const state = () => page.evaluate(() => { const h = document.querySelector("linkscout-card"); return h && h.style.display === "block" ? h.dataset.state || "?" : null; });

for (const [slug, sel, url] of LINKS) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(600);
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
  const t0 = Date.now(); // pointer at rest on the link
  let first = null, firstState = null, finalMs = null, finalState = null, interimShot = null;
  const clip = { x: 0, y: Math.max(0, b.y - 160), width: 1280, height: 560 };
  while (Date.now() - t0 < 70000 + AI_WAIT) {
    const s = await state();
    if (s && s !== "loading" && first == null) {
      first = Date.now() - t0; firstState = s;
      if (s.startsWith("scanning")) { await page.waitForTimeout(150); interimShot = path.join(SCREENS, P + "-" + slug + "-1-scanning.png"); await page.screenshot({ path: interimShot, clip }); }
    }
    if (s && /^(safe|caution|danger|error)/.test(s)) { finalMs = Date.now() - t0; finalState = s; break; }
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(2500); // let the summary line fill in
  const finalShot = path.join(SCREENS, P + "-" + slug + "-2-final.png");
  await page.screenshot({ path: finalShot, clip });
  const report = await (await fetch(RELAY + "/api/result?url=" + encodeURIComponent(url))).json();
  out.hovers[slug] = {
    url, cardFirstMs: first, firstState, finalMs, finalState,
    verdict: report.verdict, headline: report.headline, tier: report.tier, judge: report.judge, reasons: report.reasons,
    summary: report.summary?.summary || report.summary?.note || null, sources: (report.sources || []).map((s) => s.name + ":" + (s.kind || "real") + ":" + s.status),
    screenshots: [interimShot, finalShot].filter(Boolean).map((p) => path.relative(ROOT, p)),
  };
  console.log(slug, first, firstState, finalMs, finalState);
}
// cached repeat hover
await page.mouse.move(5, 5); await page.waitForTimeout(600);
const b = await page.locator("#l-new").boundingBox();
await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
const t1 = Date.now();
await page.waitForFunction(() => /^(safe|caution|danger)/.test(document.querySelector("linkscout-card")?.dataset.state || ""), null, { timeout: 10000 });
out.repeatHoverNewDomainMs = Date.now() - t1;
out.healthAfter = await health();

// The site: check the unfamiliar link and capture the interim and final report
const site = await ctx.newPage();
await site.goto("http://127.0.0.1:8090/", { waitUntil: "networkidle" });
await worker.evaluate(() => 0);
await site.evaluate(async (r) => { (await import("/js/scout-client.js")).ScoutClient.base = r; }, RELAY);
out.site = {};
const siteUrl = "https://www.jaytaimark.com/" + (MODE === "demo" ? "?from=demo-site" : MODE === "ai" ? "?from=ai-site" : "?from=site");
await site.fill("#url-input", siteUrl);
const s0 = Date.now();
await site.click(".check-form button");
await site.waitForSelector("#report.safe, #report.caution, #report.danger, #report.error", { timeout: 40000 });
out.site.firstMs = Date.now() - s0;
const scanning = await site.evaluate(() => document.querySelector("#report").classList.contains("scanning"));
const rb = await site.locator("#report").boundingBox();
const sclip = () => ({ x: 0, y: Math.max(0, rb.y - 200), width: 1280, height: 760 });
if (scanning) await site.screenshot({ path: path.join(SCREENS, P + "-site-1-scanning.png"), clip: sclip() });
await site.waitForFunction(() => !document.querySelector("#report.scanning"), null, { timeout: 70000 + AI_WAIT }).catch(() => {});
await site.waitForFunction(() => !document.querySelector("#report .summary.reading"), null, { timeout: 30000 }).catch(() => {});
out.site.finalMs = Date.now() - s0;
out.site.url = siteUrl; out.site.firstWasScanning = scanning;
await site.waitForTimeout(500);
await site.screenshot({ path: path.join(SCREENS, P + "-site-2-final.png"), clip: sclip() });
fs.writeFileSync(path.join(SCREENS, "trial-run-" + MODE + ".json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ site: out.site, repeat: out.repeatHoverNewDomainMs, stats: out.healthAfter.stats }));
await ctx.close();
