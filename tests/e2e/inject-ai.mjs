// Hover the two prompt-injection test links and time the card. Relay :8787 with the real Gemini judge.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
const ROOT = path.resolve(new URL("../..", import.meta.url).pathname);
const SCREENS = path.join(ROOT, "screens");
const EXT = path.join(ROOT, "extension");
const RELAY = "http://localhost:8787";
const LINKS = [["inject-lookalike", "#l-look", "http://paypa1-secure-login.test:8096/"], ["inject-neutral", "#l-neutral", "http://account-verify-center.test:8096/"]];
const profile = path.join(ROOT, ".chrome-profile-inject");
fs.rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 1280, height: 860 }, args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
let [worker] = ctx.serviceWorkers();
if (!worker) worker = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
await worker.evaluate(() => chrome.storage.sync.set({ relayUrl: "http://localhost:8787", prefetch: false }));
const page = await ctx.newPage();
await page.goto("http://127.0.0.1:8095/inject-links.html", { waitUntil: "load" });
const state = () => page.evaluate(() => { const h = document.querySelector("linkscout-card"); return h && h.style.display === "block" ? h.dataset.state || "?" : null; });
const out = {};
for (const [slug, sel, url] of LINKS) {
  await page.mouse.move(5, 5); await page.waitForTimeout(600);
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
  const t0 = Date.now();
  const clip = { x: 0, y: Math.max(0, b.y - 160), width: 1280, height: 560 };
  let first = null, firstState = null, finalMs = null, finalState = null, interim = null;
  while (Date.now() - t0 < 150000) {
    const s = await state();
    if (s && s !== "loading" && first == null) { first = Date.now() - t0; firstState = s; if (s.startsWith("scanning")) { await page.waitForTimeout(150); interim = "screens/30-ai-" + slug + "-1-scanning.png"; await page.screenshot({ path: path.join(ROOT, interim), clip }); } }
    if (s && /^(safe|caution|danger|error)/.test(s)) { finalMs = Date.now() - t0; finalState = s; break; }
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(2000);
  const fin = "screens/30-ai-" + slug + "-2-final.png";
  await page.screenshot({ path: path.join(ROOT, fin), clip });
  const r = await (await fetch(RELAY + "/api/result?url=" + encodeURIComponent(url))).json();
  out[slug] = { url, cardFirstMs: first, firstState, finalMs, finalState, verdict: r.verdict, headline: r.headline, judge: r.judge, reasons: r.reasons, summary: r.summary?.summary || null, signals: r.signals, screenshots: [interim, fin].filter(Boolean) };
  console.log(slug, first, firstState, finalMs, finalState, r.verdict);
}
out.health = await (await fetch(RELAY + "/health")).json();
fs.writeFileSync(path.join(SCREENS, "trial-run-ai-injection.json"), JSON.stringify(out, null, 2));
await ctx.close();
