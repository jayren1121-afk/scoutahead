// OpenAI-compatible /llm/v1/chat/completions for the site's own assistant (publisher-funded: the
// visitor needs no key). Forwards to Gemini's OpenAI-compatible endpoint using the Worker secret
// GEMINI_API_KEY; the key never reaches the browser. Abuse guards: same-origin only, capped output,
// capped request size, and a per-IP hourly limit counted in KV.
const UPSTREAM = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const MAX_TOKENS_CAP = 1500;
const MAX_BODY_BYTES = 400000;
export const LLM_HOURLY_LIMIT = 40; // model calls per IP per hour (one chat question can use a few)

const FALLBACK_HINT = " Meanwhile you can still check any link with the quick-check box above, or install the hover-card extension from the Install section.";
// Free Gemini keys have a daily quota per model, so the chat tries these in order.
const DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.7-flash", "gemini-3.8-flash"];
const ALLOWED = ["messages", "tools", "tool_choice", "stream", "temperature", "top_p", "parallel_tool_calls"];

const text = (msg, status, extra = {}) => new Response(msg, {
  status,
  headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...extra },
});

export function sameOrigin(request) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin) {
    if (origin === url.origin) return true;
    try { const o = new URL(origin); return ["localhost", "127.0.0.1"].includes(o.hostname) && ["localhost", "127.0.0.1"].includes(url.hostname); } catch { return false; }
  }
  return false;
}

/** Count one call for this IP in the current hour. Returns false when over the limit. */
export async function underLimit(kv, ip, now = Date.now(), limit = LLM_HOURLY_LIMIT) {
  if (!kv) return true;
  const key = "llmrl:" + ip + ":" + Math.floor(now / 3600000);
  try {
    const n = parseInt((await kv.get(key)) || "0", 10) || 0;
    if (n >= limit) return false;
    await kv.put(key, String(n + 1), { expirationTtl: 3700 });
  } catch { /* counting is best effort; never block the chat because KV hiccuped */ }
  return true;
}

export async function handleLlm(request, env) {
  const url = new URL(request.url);
  if (url.pathname.replace(/\/$/, "") !== "/llm/v1/chat/completions") return text("Not found.", 404);
  if (request.method !== "POST") return text("Use POST.", 405, { Allow: "POST" });
  if (!sameOrigin(request)) return text("This assistant only answers requests from the ScoutAhead website itself.", 403);
  if (!env.GEMINI_API_KEY) return text("The assistant is not available right now." + FALLBACK_HINT, 503);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await underLimit(env.LINKSCOUT_KV, ip))) return allowanceReply(request);

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return text("That message is too long for the free assistant.", 413);
  let body;
  try { body = JSON.parse(raw); } catch { return text("That request could not be read.", 400); }
  if (!Array.isArray(body.messages) || !body.messages.length) return text("That request could not be read.", 400);

  const out = {};
  for (const k of ALLOWED) if (body[k] !== undefined) out[k] = body[k];
  const asked = Number(body.max_tokens ?? body.max_completion_tokens) || 1024;
  out.max_tokens = Math.max(64, Math.min(asked, MAX_TOKENS_CAP));
  const models = String(env.CHAT_MODELS || "").split(",").map((m) => m.trim()).filter(Boolean);
  const chain = models.length ? models : DEFAULT_MODELS; // the site picks the model, not the visitor

  let up = null;
  let lastStatus = 0;
  for (const model of chain) {
    try {
      up = await fetch(UPSTREAM, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.GEMINI_API_KEY },
        body: JSON.stringify({ ...out, model }),
      });
    } catch { lastStatus = 502; up = null; continue; }
    if (up.ok) break;
    lastStatus = up.status;
    const retry = up.status === 429 || up.status === 404 || up.status >= 500;
    try { await up.body?.cancel(); } catch {}
    up = null;
    if (!retry) break;
  }
  if (!up) {
    if (lastStatus === 429) return allowanceReply(request, body);
    if (lastStatus >= 500 || lastStatus === 404) return text("The AI model is having a problem. Please try again in a moment." + FALLBACK_HINT, 502);
    return text("The assistant could not answer that request. Try rephrasing it, or use the quick-check box above.", 502);
  }
  const headers = new Headers({
    "Content-Type": up.headers.get("Content-Type") || "text/event-stream",
    "Cache-Control": "no-store",
    "X-Nsdeploy-LLM-Route": "scoutahead-gemini",
  });
  return new Response(up.body, { status: 200, headers });
}

// When the free allowance is used up, answer HTTP 200 with an ordinary assistant reply, so the chat shows a
// polite message instead of an error. Streaming requests get the same message as an SSE stream.
export const ALLOWANCE_MESSAGE = "Sorry, the free chat allowance is temporarily used up. Please try again later. If you have your own API key (for example from Otari, OpenAI or Anthropic), open AI model settings below the chat, enter it and select Save and start to keep chatting. You can still check any link with the quick-check box.";

async function allowanceReply(request, parsed) {
  let body = parsed;
  if (!body) { try { body = JSON.parse(await request.text()); } catch { body = {}; } }
  const model = "scoutahead-free-assistant";
  const id = "chatcmpl-allowance-" + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const common = { "Cache-Control": "no-store", "X-Nsdeploy-LLM-Route": "scoutahead-allowance" };
  if (body && body.stream === true) {
    const chunk = (delta, finish) => "data: " + JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n";
    const sse = chunk({ role: "assistant", content: ALLOWANCE_MESSAGE }, null) + chunk({}, "stop") + "data: [DONE]\n\n";
    return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", ...common } });
  }
  return new Response(JSON.stringify({
    id, object: "chat.completion", created, model,
    choices: [{ index: 0, message: { role: "assistant", content: ALLOWANCE_MESSAGE }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...common } });
}
