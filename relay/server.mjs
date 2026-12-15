// Local relay: node relay/server.mjs [--port 8787] [--mock] [--fresh]
// Keys: environment variables or relay/config.local.json (never commit it). See config.example.json.
// The shared cache is kept in memory and persisted to relay/data/cache-<port>.json.
import http from "node:http";
import fs from "node:fs";
import { handle } from "./src/handler.mjs";
import { SharedCache } from "./src/cache.mjs";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]) || Number(process.env.PORT) || 8787;
const KEYS = ["GOOGLE_SAFE_BROWSING_KEY", "VIRUSTOTAL_KEY", "URLSCAN_KEY", "CLOUDFLARE_RADAR_TOKEN", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "LLM_PROVIDER", "LLM_API_KEY", "LLM_BASE_URL", "LLM_MODEL", "LLM_TIMEOUT_MS"];
let file = {};
const cfgPath = new URL("./config.local.json", import.meta.url);
if (fs.existsSync(cfgPath)) file = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const cfg = { ...file, mock: args.includes("--mock") || process.env.MOCK === "1" || file.mock === true };
for (const k of KEYS) if (process.env[k]) cfg[k] = process.env[k];
if (args.includes("--demo-judge")) { cfg.LLM_PROVIDER = "mock"; cfg.LLM_BASE_URL = cfg.LLM_BASE_URL || "http://localhost:8799/v1"; }

const dataDir = new URL("./data/", import.meta.url);
fs.mkdirSync(dataDir, { recursive: true });
const cacheFile = new URL("./cache-" + port + ".json", dataDir);
if (args.includes("--fresh")) fs.rmSync(cacheFile, { force: true });
const cache = new SharedCache({
  load: () => (fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {}),
  save: (obj) => fs.writeFileSync(cacheFile, JSON.stringify(obj)),
});
const ctx = { cache, waitUntil: (p) => p.catch(() => {}) };

http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request("http://" + (req.headers.host || "127.0.0.1") + req.url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
    const response = await handle(request, cfg, ctx);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ ok: false, reason: String(e.message || e) }));
  }
}).listen(port, "127.0.0.1", () => {
  const on = ["GOOGLE_SAFE_BROWSING_KEY", "VIRUSTOTAL_KEY", "URLSCAN_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"].filter((k) => cfg[k]);
  console.log("ScoutAhead relay v0.2 on http://127.0.0.1:" + port + (cfg.mock ? " | DEMO fixtures for keyed sources" : "") + (cfg.LLM_PROVIDER === "mock" ? " | DEMO AI judge at " + cfg.LLM_BASE_URL : "") + " | keys: " + (on.join(", ") || "none"));
});
