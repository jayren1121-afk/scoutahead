import test from "node:test";
import assert from "node:assert/strict";
import { handleLlm, sameOrigin, underLimit } from "../relay/src/llm-proxy.mjs";

const URL_ = "https://scoutahead.example.dev/llm/v1/chat/completions";
const mkReq = (over = {}, body = { messages: [{ role: "user", content: "hi" }], max_tokens: 999999, model: "evil/model" }) =>
  new Request(over.url || URL_, { method: over.method || "POST", headers: { "Content-Type": "application/json", ...(over.headers || {}) }, body: over.method === "GET" ? undefined : JSON.stringify(body) });
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, m }; };

test("llm proxy: same-origin only", async () => {
  assert.equal(sameOrigin(mkReq({ headers: { Origin: "https://scoutahead.example.dev" } })), true);
  assert.equal(sameOrigin(mkReq({ headers: { Origin: "https://evil.example" } })), false);
  assert.equal(sameOrigin(mkReq()), false);
  const res = await handleLlm(mkReq({ headers: { Origin: "https://evil.example" } }), { GEMINI_API_KEY: "k" });
  assert.equal(res.status, 403);
  assert.equal((await handleLlm(mkReq({ method: "GET" }), { GEMINI_API_KEY: "k" })).status, 405);
});

test("llm proxy: forwards to Gemini with the site's key, caps max_tokens, picks the model itself", async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init }); return new Response("data: {}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }); };
  try {
    const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev", "CF-Connecting-IP": "1.2.3.4" } }), { GEMINI_API_KEY: "SECRET-KEY", CHAT_MODELS: "gemini-x", LINKSCOUT_KV: kv() });
    assert.equal(res.status, 200);
    assert.match(seen[0].url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
    assert.equal(seen[0].init.headers.Authorization, "Bearer SECRET-KEY");
    const sent = JSON.parse(seen[0].init.body);
    assert.equal(sent.model, "gemini-x");
    assert.equal(sent.max_tokens, 1500);
    assert.equal(sent.messages.length, 1);
    const echoed = JSON.stringify([...res.headers.entries()]) + (await res.text());
    assert.ok(!echoed.includes("SECRET-KEY"), "the key never reaches the browser");
  } finally { globalThis.fetch = realFetch; }
});

test("llm proxy: per-IP hourly limit gives a friendly text refusal that points to the fallback", async () => {
  const store = kv();
  const t0 = Date.UTC(2026, 11, 15, 8, 0, 0);
  for (let i = 0; i < 5; i++) assert.equal(await underLimit(store, "9.9.9.9", t0, 5), true);
  assert.equal(await underLimit(store, "9.9.9.9", t0, 5), false);
  assert.equal(await underLimit(store, "8.8.8.8", t0, 5), true, "another visitor is not affected");
  assert.equal(await underLimit(store, "9.9.9.9", t0 + 3600000, 5), true, "a new hour starts again");
  const env = { GEMINI_API_KEY: "k", LINKSCOUT_KV: { get: async () => "9999", put: async () => {} } };
  const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev", "CF-Connecting-IP": "5.5.5.5" } }), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^application\/json/);
  const j = await res.json();
  assert.equal(j.object, "chat.completion");
  assert.match(j.choices[0].message.content, /allowance is temporarily used up.*AI model settings/);
});

test("llm proxy: upstream quota error becomes a friendly message", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"error":{"message":"quota exceeded for key AIza-whatever"}}', { status: 429 });
  try {
    const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev" } }), { GEMINI_API_KEY: "k" });
    assert.equal(res.status, 200);
    const j = await res.json();
    const msg = j.choices[0].message.content;
    assert.match(msg, /AI model settings/);
    assert.ok(!/AIza|quota exceeded/.test(msg));
  } finally { globalThis.fetch = realFetch; }
});

test("llm proxy: tries the next model when one model's daily quota is used up", async () => {
  const realFetch = globalThis.fetch;
  const tried = [];
  globalThis.fetch = async (url, init) => {
    const model = JSON.parse(init.body).model; tried.push(model);
    return model === "m1" ? new Response("{}", { status: 429 }) : new Response("data: {}\\n\\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  try {
    const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev" } }), { GEMINI_API_KEY: "k", CHAT_MODELS: "m1,m2" });
    assert.equal(res.status, 200);
    assert.deepEqual(tried, ["m1", "m2"]);
  } finally { globalThis.fetch = realFetch; }
});


test("llm proxy: used-up allowance answers HTTP 200 as an SSE stream when stream is true", async () => {
  const env = { GEMINI_API_KEY: "k", LINKSCOUT_KV: { get: async () => "9999", put: async () => {} } };
  const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev" } }, { messages: [{ role: "user", content: "hi" }], stream: true }), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^text\/event-stream/);
  const body = await res.text();
  const lines = body.split("\n").filter((l) => l.startsWith("data:"));
  assert.equal(lines.at(-1).trim(), "data: [DONE]");
  const first = JSON.parse(lines[0].slice(5));
  assert.equal(first.object, "chat.completion.chunk");
  assert.match(first.choices[0].delta.content, /AI model settings/);
  assert.equal(JSON.parse(lines[1].slice(5)).choices[0].finish_reason, "stop");
});

test("llm proxy: upstream quota used up answers HTTP 200 with a chat completion (stream and plain)", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 429 });
  try {
    for (const stream of [true, false]) {
      const res = await handleLlm(mkReq({ headers: { Origin: "https://scoutahead.example.dev" } }, { messages: [{ role: "user", content: "hi" }], stream }), { GEMINI_API_KEY: "k" });
      assert.equal(res.status, 200);
      const t = await res.text();
      assert.match(t, /allowance is temporarily used up/);
      assert.equal(t.includes("[DONE]"), stream);
    }
  } finally { globalThis.fetch = realFetch; }
});
