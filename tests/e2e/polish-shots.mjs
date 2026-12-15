
// Screenshots of hover cards and site reports. node tests/e2e/polish-shots.mjs <prefix> [relay]
import { chromium } from "playwright";
import path from "node:path";
const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const EXT = path.join(ROOT, "extension");
const PREFIX = process.argv[2] || "60-card-before";
const RELAY = process.argv[3] || "http://localhost:8787";
const SITE = process.argv[4] || "http://127.0.0.1:8090";
const PAGES = [
  ["http://127.0.0.1:8095/", [["phishing-test", "#l-phish"], ["jaytaimark", "#l-new"], ["google", "#l-google"]]],
  ["http://127.0.0.1:8095/inject-links.html", [["fake-paypal", "#l-neutral"]]],
];
const REPORTS = [["phishing-test", "https://testsafebrowsing.appspot.com/s/phishing.html"], ["fake-paypal", "http://account-verify-center.test:8096/"], ["jaytaimark", "https://www.jaytaimark.com/"], ["google", "https://www.google.com/"]];
const profile = path.join(ROOT, ".chrome-profile-polish");
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 1280, height: 860 }, args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
await worker.evaluate(([relay]) => chrome.storage.sync.set({ relayUrl: relay, siteUrl: relay.includes("localhost") ? "http://127.0.0.1:8090/" : relay + "/", prefetch: false }), [RELAY]);
for (const [pageUrl, links] of PAGES) {
  const page = await ctx.newPage();
  await page.goto(pageUrl, { waitUntil: "load" });
  for (const [slug, sel] of links) {
    await page.mouse.move(5, 5); await page.waitForTimeout(600);
    const b = await page.locator(sel).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
    await page.waitForFunction(() => /^(safe|caution|danger|error)/.test(document.querySelector("linkscout-card")?.dataset.state || ""), null, { timeout: 90000 }).catch(() => console.log("timeout", slug));
    await page.waitForTimeout(6000);
    await page.screenshot({ path: path.join(ROOT, "screens", PREFIX + "-" + slug + ".png"), clip: { x: 0, y: Math.max(0, b.y - 80), width: 1280, height: 760 } });
    console.log("card", slug);
  }
  await page.close();
}
const site = await ctx.newPage();
for (const [slug, url] of REPORTS) {
  await site.goto(SITE + "/?url=" + encodeURIComponent(url), { waitUntil: "networkidle" });
  if (!SITE.includes("127.0.0.1")) { /* live site uses its own relay */ }
  else await site.evaluate(async (r) => { (await import("/js/scout-client.js")).ScoutClient.base = r; }, RELAY).catch(() => {});
  await site.waitForSelector("#report.safe, #report.caution, #report.danger, #report.error", { timeout: 40000 }).catch(() => {});
  await site.waitForFunction(() => !document.querySelector("#report.scanning"), null, { timeout: 70000 }).catch(() => {});
  await site.waitForFunction(() => !document.querySelector("#report .summary.reading"), null, { timeout: 30000 }).catch(() => {});
  await site.waitForTimeout(1000);
  const rb = await site.locator("#report").boundingBox();
  await site.screenshot({ path: path.join(ROOT, "screens", PREFIX.replace("card", "report") + "-" + slug + ".png"), fullPage: true, clip: { x: 0, y: Math.max(0, rb.y - 200), width: 1280, height: rb.height + 240 } });
  console.log("report", slug, await site.getAttribute("#report", "class"));
}
await ctx.close();
