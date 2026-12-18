
// BYOK settings and direct-to-provider routing (FAQ rule: a visitor's key never goes to our server).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { selectTopRouter } from "../site/runtime/engine.js";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

test("settings: the AI model settings slot is shown and collapsed by default", () => {
  const css = read("site/styles.css");
  assert.ok(!/#agent-app \[data-ns-slot="settings"\] \{ display:none/.test(css), "settings must not be hidden");
  const html = read("site/index.html");
  assert.match(html, /<div data-ns-slot="settings"><\/div>/);
  const ui = read("site/runtime/ui.js");
  assert.match(ui, /<details class="ns-settings"\$\{needsByok \? " open" : ""\}>/, "runtime renders a collapsed disclosure");
});

test("BYOK: a visitor's own key is routed to the BYOK provider, never to our /llm proxy", () => {
  const manifest = JSON.parse(read("site/agent-manifest.json"));
  assert.equal(manifest.llm_router.publisher_funded, true);
  assert.ok(manifest.llm_router.byok_router && !/workers\.dev|scoutahead/.test(manifest.llm_router.byok_router));
  const own = manifest.llm_router.base_url;
  let r = selectTopRouter(manifest, "", "visitor-key");
  assert.equal(r.baseUrl, manifest.llm_router.byok_router);
  assert.equal(r.publisherFunded, false);
  r = selectTopRouter(manifest, own, "visitor-key");
  assert.equal(r.baseUrl, manifest.llm_router.byok_router);
  for (const url of ["https://api.openai.com/v1", "https://api.anthropic.com/v1"]) assert.equal(selectTopRouter(manifest, url, "visitor-key").baseUrl, url);
  r = selectTopRouter(manifest, "", "");
  assert.equal(r.baseUrl, own);
});
