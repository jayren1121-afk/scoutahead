// End-to-end run: the site and the unpacked extension in Chromium, with screenshots.
// Needs: relay on :8787, site on 127.0.0.1:8090, test page on 127.0.0.1:8095.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const SCREENS = path.join(ROOT, "screens");
const EXT = path.join(ROOT, "extension");
const URLS = ["https://www.google.com", "https://www.cwa.gov.tw", "https://testsafebrowsing.appspot.com/s/phishing.html", "https://paypa1-login.com/refund"];
const SLUG = ["google", "cwa", "phishing-test", "paypa1"];
fs.mkdirSync(SCREENS, { recursive: true });
const profile = path.join(ROOT, ".chrome-profile");
fs.rmSync(profile, { recursive: true, force: true });

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless: true, viewport: { width: 1280, height: 860 },
  args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT],
});
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
console.log("extension worker:", worker.url());
const results = { site: {}, extension: {} };

// ---- 1. The site ----
const site = await ctx.newPage();
site.on("pageerror", (e) => console.log("site pageerror:", e.message));
await site.goto("http://127.0.0.1:8090/", { waitUntil: "networkidle" });
await site.waitForTimeout(1500);
await site.screenshot({ path: path.join(SCREENS, "01-site-home.png") });
for (let i = 0; i < URLS.length; i++) {
  await site.fill("#url-input", URLS[i]);
  const t0 = Date.now();
  await site.click(".check-form button");
  await site.waitForSelector("#report.safe, #report.caution, #report.danger, #report.error", { timeout: 40000 });
  const fast = Date.now() - t0;
  await site.waitForFunction(() => !document.querySelector("#report .summary.reading"), null, { timeout: 45000 }).catch(() => {});
  const full = Date.now() - t0;
  const state = await site.evaluate(async () => (await import("/app.js")).App.page.getState().current);
  results.site[URLS[i]] = { fastMs: fast, fullMs: full, state };
  const box = await site.locator("#report").boundingBox();
  await site.screenshot({ path: path.join(SCREENS, "0" + (2 + i) + "-site-report-" + SLUG[i] + ".png"), clip: { x: 0, y: Math.max(0, box.y - 260), width: 1280, height: Math.min(860, box.height + 300) } });
}
await site.locator("#assistant").scrollIntoViewIfNeeded();
await site.waitForTimeout(800);
await site.locator("#assistant").screenshot({ path: path.join(SCREENS, "06-site-assistant.png") });

// ---- 2. The extension on an ordinary page ----
const page = await ctx.newPage();
await page.goto("http://127.0.0.1:8095/", { waitUntil: "load" });
await page.waitForTimeout(800);
const hostShown = () => page.evaluate(() => { const h = document.querySelector("linkscout-card"); return !!h && h.style.display === "block"; });

// Passing over a link (moving, never resting) must not open a card.
const g = await page.locator("#l-google").boundingBox();
for (let x = g.x - 40; x < g.x + g.width + 60; x += 6) { await page.mouse.move(x, g.y + g.height / 2); await page.waitForTimeout(40); }
await page.mouse.move(5, 5);
await page.waitForTimeout(1200);
results.extension.passOverShowsCard = await hostShown();

const ids = ["#l-google", "#l-cwa", "#l-phish", "#l-paypa1"];
for (let i = 0; i < ids.length; i++) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  const b = await page.locator(ids[i]).boundingBox();
  const t0 = Date.now();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
  await page.waitForTimeout(700);
  const at700 = await hostShown();
  await page.waitForFunction(() => { const h = document.querySelector("linkscout-card"); return h && h.style.display === "block"; }, null, { timeout: 5000 });
  const shownMs = Date.now() - t0;
  // Ask the worker cache what the card shows (the card's shadow root is closed).
  await page.waitForTimeout(400);
  let report = null, summary = null;
  for (let k = 0; k < 60 && !report; k++) { report = await worker.evaluate((u) => chrome.storage.session.get("check:" + u).then((r) => r["check:" + u]?.value || null), new URL(URLS[i]).href); if (!report) await page.waitForTimeout(500); }
  const reportMs = Date.now() - t0;
  if (report?.verdict !== "danger") for (let k = 0; k < 40 && !summary; k++) { summary = await worker.evaluate((u) => chrome.storage.session.get("sum:" + u).then((r) => r["sum:" + u]?.value || null), new URL(URLS[i]).href); if (!summary) await page.waitForTimeout(500); }
  await page.waitForTimeout(600);
  const shot = path.join(SCREENS, "1" + i + "-hover-" + SLUG[i] + ".png");
  await page.screenshot({ path: shot, clip: { x: 0, y: Math.max(0, b.y - 140), width: 900, height: 520 } });
  results.extension[URLS[i]] = { cardBefore1s: at700, cardShownMs: shownMs, reportMs, verdict: report?.verdict, headline: report?.headline, summaryMethod: summary?.method || null, summary: summary?.summary || summary?.note || null, screenshot: shot };
}
// Cached: hover google again
await page.mouse.move(5, 5); await page.waitForTimeout(500);
const b0 = await page.locator("#l-google").boundingBox();
await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2, { steps: 3 });
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(SCREENS, "14-hover-google-cached.png"), clip: { x: 0, y: Math.max(0, b0.y - 140), width: 900, height: 520 } });
fs.writeFileSync(path.join(SCREENS, "trial-run.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.extension, null, 1));
await ctx.close();
