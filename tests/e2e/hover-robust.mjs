// Hover regression test: loads the extension in a real (headed) Chromium and checks that every link shows a card.
// Usage: DISPLAY=:2 node tests/e2e/hover-robust.mjs [extensionDir]
import { chromium } from "../../node_modules/playwright/index.mjs";
import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const EXT = process.argv[2] || here + "../../extension";
const srv = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(fs.readFileSync(here + "hover-test.html")); });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
const URL_ = "http://127.0.0.1:" + srv.address().port + "/";
const ctx = await chromium.launchPersistentContext("/tmp/hover-profile-" + Date.now(), { channel: "chromium", headless: false, viewport: { width: 1100, height: 800 }, args: ["--disable-extensions-except=" + EXT, "--load-extension=" + EXT] });
if (!ctx.serviceWorkers().length) await ctx.waitForEvent("serviceworker", { timeout: 15000 });
const page = await ctx.newPage();
await page.goto(URL_); await page.waitForTimeout(2500);
const card = () => page.evaluate(() => { const c = document.querySelector("linkscout-card"); return c && c.style.display === "block" ? (c.dataset.state || "?") : null; });
const center = (id) => page.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { x: r.x + 200, y: r.y + 30 }; }, id);
const results = [];
async function expectCard(name, ms = 3500) {
  const t0 = Date.now(); let s = null;
  while (Date.now() - t0 < ms) { s = await card(); if (s && s !== "loading") break; await page.waitForTimeout(80); }
  results.push({ name, ok: !!s, after: s ? Date.now() - t0 : null }); console.log((s ? "PASS " : "FAIL ") + name + (s ? " (" + (Date.now() - t0) + " ms, " + s + ")" : ""));
}
async function away() { await page.mouse.move(1050, 780, { steps: 3 }); await page.waitForTimeout(900); }
async function gotoTile(id) { await page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: "center" }), id); await page.waitForTimeout(300); const c = await center(id); await page.mouse.move(c.x - 30, c.y - 20); await page.mouse.move(c.x, c.y, { steps: 5 }); return c; }

await gotoTile("t0"); await expectCard("first tile shows a card");
await away();
await gotoTile("t1"); await expectCard("second tile after moving away + scrolling");
await away(); await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
await gotoTile("t2"); await expectCard("third tile after more scrolling");

// leave the link onto the card, then back onto the same link
await away(); await gotoTile("t3"); await expectCard("tile 3 shows a card");
const pos = await page.evaluate(() => { const c = document.querySelector("linkscout-card"); return { l: parseInt(c.style.left), t: parseInt(c.style.top) }; });
await page.mouse.move(pos.l + 120, pos.t + 70, { steps: 4 }); await page.waitForTimeout(600);
const back = await page.evaluate(() => { const r = document.getElementById("t3").getBoundingClientRect(); return { x: r.left + 40, y: r.top + 150 }; });
await page.mouse.move(back.x, back.y, { steps: 5 }); // off the card, back onto the same tile
await page.waitForTimeout(900);
await expectCard("same tile again after visiting the card", 3500);

// the page scrolls a little while the pointer rests on a link (lazy loading, smooth scroll tail)
await away(); await gotoTile("t1");
await expectCard("card shown before a small scroll");
await page.evaluate(() => window.scrollBy(0, 1)); await page.waitForTimeout(250);
await expectCard("card comes back after a small scroll while resting", 3500);

// the pointer stays put and the page scrolls a new link under it
await away(); await page.mouse.move(400, 400); await page.waitForTimeout(200);
await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(1500); await card();
await page.evaluate(() => { const r = document.getElementById("t2").getBoundingClientRect(); scrollBy(0, r.top - 380); });
await expectCard("link scrolled under a resting pointer");

// a link added by the page after load
await away(); await page.evaluate(() => document.getElementById("t4").scrollIntoView({ block: "center" })); await page.waitForTimeout(300);
const c4 = await center("t4"); await page.mouse.move(c4.x - 30, c4.y); await page.mouse.move(c4.x, c4.y, { steps: 4 });
await expectCard("link added after page load");

// two quick moves between tiles
await away(); await gotoTile("t2"); await page.waitForTimeout(300); const c2 = await center("t3"); await page.mouse.move(c2.x, c2.y, { steps: 6 });
await expectCard("move straight from one tile to the next");
await ctx.close(); srv.close();
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? bad + " FAILED" : "ALL PASSED");
process.exit(bad ? 1 : 0);
