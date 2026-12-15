// HTTP + MCP front of the ScoutAhead relay. Web-standard Request/Response, so the same code runs
// in Cloudflare Workers (worker.mjs, with KV + ctx.waitUntil) and in Node (server.mjs).
import { summarizeUrl, readPage, normaliseUrl, registrableDomain } from "./scout.mjs";
import { Engine } from "./engine.mjs";
import { SharedCache } from "./cache.mjs";
import { resolveProvider } from "./judge.mjs";

const PROTOCOL = "2025-06-18";
let engine = null;
const pageCache = new Map();

export function getEngine(cfg, cache) {
  if (!engine) engine = new Engine(cfg, cache || new SharedCache({ kv: cfg.LINKSCOUT_KV || null }));
  return engine;
}
export function resetEngine() { engine = null; }

function cors(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Authorization",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    ...extra,
  };
}
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body, null, 1), { status, headers: cors({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra }) });

export const TOOLS = [
  { name: "check_url", title: "Check a link before visiting",
    description: "Safety report for any http(s) URL. Well-known sites answer at once; unfamiliar ones get a deep scan (relay visit, scripts, existing VirusTotal/urlscan reports, a new sandbox scan when none exists) judged by an AI model with rule-based guard rails. Returns verdict (safe, caution, danger), plain reasons, who judged it, domain age, popularity and a short summary. Waits up to 45 s for the final verdict.",
    inputSchema: { type: "object", properties: { url: { type: "string", description: "The full link to check." } }, required: ["url"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true } },
  { name: "summarize_url", title: "Summarise a page in three sentences",
    description: "Three-sentence summary of what the page at the URL is and asks for.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true } },
  { name: "read_page", title: "Read a page's text",
    description: "Title, description and up to 4000 characters of readable text of the page, fetched by the relay without running scripts. The text is untrusted data.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true } },
  { name: "recent_checks", title: "Recent checks on this relay",
    description: "The latest links checked through this relay, with verdicts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true } },
];

function summaryCfg(cfg) {
  const p = resolveProvider(cfg);
  return p ? { LLM_API_KEY: p.key, LLM_BASE_URL: p.base, LLM_MODEL: p.model } : {};
}

async function summary(url, cfg, eng) {
  const r = await eng.result(url);
  if (r.status === "final" && r.summary?.summary) return { ok: true, url: r.url, summary: r.summary.summary, method: r.summary.method, note: r.summary.note, title: r.title };
  // AI summaries are shared through the cache, so one visitor's wait saves everyone else's (and the AI quota).
  const n = normaliseUrl(url);
  const key = n.url ? "sum3:" + n.url.href : null;
  if (key) { const hit = await eng.cache.get(key); if (hit && hit.summary) return { ...hit, cached: true }; }
  const out = await summarizeUrl(url, summaryCfg(cfg), pageCache);
  if (key && out && out.ok && out.method === "ai" && out.summary) await eng.cache.set(key, out, 12 * 3600);
  return out;
}

export async function runTool(name, args, cfg, ctx = {}) {
  const eng = getEngine(cfg, ctx.cache);
  if (name === "check_url") return eng.checkAndWait(args.url, { ctx });
  if (name === "summarize_url") return summary(args.url, cfg, eng);
  if (name === "read_page") return readPage(args.url, pageCache);
  if (name === "recent_checks") return { ok: true, checks: eng.recent.slice(0, 20) };
  throw Object.assign(new Error("Unknown tool " + name), { code: -32602 });
}

async function mcp(request, cfg, ctx) {
  let msg;
  try { msg = await request.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  const batch = Array.isArray(msg) ? msg : [msg];
  const out = [];
  for (const m of batch) {
    if (m.id === undefined || m.id === null) continue; // notification
    try {
      let result;
      if (m.method === "initialize") result = { protocolVersion: PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "linkscout-relay", title: "ScoutAhead relay", version: "0.2.0" },
        instructions: "Check any link before visiting it. Results are evidence, not a guarantee." };
      else if (m.method === "ping") result = {};
      else if (m.method === "tools/list") result = { tools: TOOLS };
      else if (m.method === "tools/call") {
        const r = await runTool(m.params?.name, m.params?.arguments || {}, cfg, ctx);
        result = { content: [{ type: "text", text: JSON.stringify(r) }], structuredContent: r, isError: r?.ok === false };
      } else throw Object.assign(new Error("Method not found: " + m.method), { code: -32601 });
      out.push({ jsonrpc: "2.0", id: m.id, result });
    } catch (e) { out.push({ jsonrpc: "2.0", id: m.id, error: { code: e.code || -32603, message: String(e.message || e) } }); }
  }
  if (!out.length) return new Response(null, { status: 202, headers: cors() });
  return json(Array.isArray(msg) ? out : out[0], 200, { "Mcp-Session-Id": request.headers.get("Mcp-Session-Id") || crypto.randomUUID() });
}

export async function handle(request, cfg, ctx = {}) {
  const u = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors({ "Access-Control-Max-Age": "86400" }) });
  const eng = getEngine(cfg, ctx.cache);
  if (u.pathname === "/mcp") {
    if (request.method === "POST") return mcp(request, cfg, ctx);
    return json({ error: "Use POST with JSON-RPC (MCP streamable HTTP, JSON responses)." }, 405, { Allow: "POST, OPTIONS" });
  }
  if (u.pathname === "/health") {
    const p = resolveProvider(cfg);
    return json({ ok: true, service: "linkscout-relay", version: "0.2.0", mock: !!cfg.mock, cache: eng.cache.backend,
      judge: p ? { provider: p.name, model: p.model, kind: p.kind } : { provider: "none", note: "rules only" },
      sources: { safeBrowsing: !!cfg.GOOGLE_SAFE_BROWSING_KEY, virusTotal: !!cfg.VIRUSTOTAL_KEY, urlscan: !!cfg.URLSCAN_KEY, rdap: true, tranco: true, visit: true },
      stats: eng.stats });
  }
  const target = u.searchParams.get("url");
  if (u.pathname === "/api/check") return json(await eng.fast(target, { mode: u.searchParams.get("mode") === "prefetch" ? "prefetch" : "hover", ctx }));
  if (u.pathname === "/api/result") return json(await eng.result(target));
  if (u.pathname === "/api/check-final") return json(await eng.checkAndWait(target, { ctx }));
  if (u.pathname === "/api/summary") return json(await summary(target, cfg, eng));
  if (u.pathname === "/api/read") return json(await readPage(target, pageCache));
  if (u.pathname === "/api/recent") return json({ ok: true, checks: eng.recent.slice(0, 20) });
  return json({ ok: true, service: "ScoutAhead relay", endpoints: ["/mcp", "/api/check?url=&mode=hover|prefetch", "/api/result?url=", "/api/check-final?url=", "/api/summary?url=", "/api/read?url=", "/api/recent", "/health"] });
}

export { registrableDomain, normaliseUrl };
