// Cloudflare Workers entry. Serves the ScoutAhead site (static assets) and the relay API/MCP from
// one workers.dev URL. Keys come from Worker secrets (wrangler secret put NAME); the shared cache is
// the KV namespace bound as LINKSCOUT_KV; deep scans continue after the response with ctx.waitUntil.
import { handle } from "./src/handler.mjs";
import { handleLlm } from "./src/llm-proxy.mjs";
import { DEMO_LINKS } from "./src/demo-links.mjs";

const RELAY_PATHS = [/^\/api\//, /^\/mcp(\/|$)/, /^\/health$/];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/llm/")) return handleLlm(request, env);
    if (RELAY_PATHS.some((re) => re.test(url.pathname))) {
      const cfg = { ...env, mock: env.MOCK === "1" };
      return handle(request, cfg, { waitUntil: (p) => ctx.waitUntil(p) });
    }
    if (env.ASSETS) {
      const res = await env.ASSETS.fetch(request);
      // Public agent-network files must be readable by other agentic sites (CORS *).
      if (/\.json$/.test(url.pathname) || url.pathname.startsWith("/.well-known/")) {
        const h = new Headers(res.headers);
        h.set("Access-Control-Allow-Origin", "*");
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
      }
      return res;
    }
    const cfg = { ...env, mock: env.MOCK === "1" };
    return handle(request, cfg, { waitUntil: (p) => ctx.waitUntil(p) });
  },
  // Cron: keep the public test page (/demo/) warm, so its links answer at once and the summaries are ready.
  // Cache hits cost nothing. Dangerous links are never opened for a summary.
  async scheduled(_event, env, ctx) {
    const cfg = { ...env, mock: env.MOCK === "1" };
    const call = (path, link) => handle(new Request("https://warm.invalid" + path + "?url=" + encodeURIComponent(link)), cfg, { waitUntil: (p) => ctx.waitUntil(p) });
    ctx.waitUntil((async () => {
      for (const link of DEMO_LINKS) {
        try {
          const res = await (await call("/api/check-final", link)).json();
          if (res.verdict !== "danger") await call("/api/summary", link);
        } catch {}
      }
    })());
  },
};
