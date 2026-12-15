# ScoutAhead — before you click, AI scouts the link

Rest your mouse on any link for one second and ScoutAhead shows a card: **safe / caution / danger**, the reasons in plain words, and a short summary of the page — before you open it. It is also an agentic website (Open Agentic Web spec) whose assistant and website actions other sites' agents can call, plus an MCP tool server.

Parts: `site/` agentic website · `relay/` MCP tool server + check API (Cloudflare Workers or Node) · `extension/` Chrome MV3 hover card.

## How a check works (v2)

1. **Fast tier (under 1 s).** Shared cache → Safe Browsing → domain rank (Tranco) and age (RDAP) → look-alike and rule signals. Well-known sites (top 10k, or top 100k and 2+ years old, not on free hosting) are answered **safe** at once with no deep scan. Hard evidence (blocklist match, look-alike brand domain) is answered **danger** at once.
2. **Unfamiliar sites** get an interim card within 1 s: **"⚠️ Unfamiliar site — don't click yet, scanning…"**. The card updates itself when the deep scan lands (the extension and site poll `/api/result`).
3. **Deep tier.** Existing urlscan.io and VirusTotal reports are looked up first; a new urlscan sandbox scan (unlisted) is started only when none exists. ScoutAhead also visits the page (no scripts run) and collects page text and forms, scripts and code signals (obfuscation, auto-downloads, script redirects, crypto-miners, passwords posted to another domain) and brand-impersonation cues.
4. **AI judge.** An LLM reads the evidence bundle and returns safe / caution / danger with up to five plain-English reasons, each citing a piece of evidence. Blocklists are supporting evidence; the AI makes the call.
   - Providers: **Gemini via Google AI Studio** (default, `GEMINI_API_KEY`), **OpenRouter** (`OPENROUTER_API_KEY`), or any OpenAI-compatible endpoint.
   - Model: **gemini-3.5-flash** by default (fast, a few seconds). Set `LLM_MODEL=gemini-3.8-flash` to use 3.8 instead (slower, about 20–35 s per verdict). The AI judge gives up after 15 s (`LLM_TIMEOUT_MS`), and a check waiting for the final verdict gives up after 20 s and returns the rules result.
   - Prompt-injection guard: the page is fenced as untrusted data, control/bidi characters and fence markers are stripped, the answer must match a strict JSON schema (anything else is rejected), links in reasons are removed, and an **evidence floor** stops the AI from lowering hard evidence (e.g. a blocklist hit stays danger).
   - No key: the rules decide and the card says **"Rules only — no AI key set"**.
5. **Cache.** Workers KV (`LINKSCOUT_KV`) or memory + file locally. TTLs: safe 12 h, caution 2 h, danger 7 days, scanning 2 min, domain facts 24 h.
6. **Prefetch.** The extension pre-checks visible links (viewport first, 2 at a time, max 30 per page) using the fast tier and existing-report lookups only. Prefetch never starts a sandbox scan or an AI call, and keeps 2 VirusTotal requests per minute free for hovers (VT public limits: 4/min, 500/day).
7. The hover check starts the moment the pointer comes to rest (about 120 ms), so the answer is usually ready when the card appears at 1 s.

## Run it locally

```
npm install                      # Playwright for the end-to-end trial
npm run relay                    # relay on http://localhost:8787 (no keys: real no-key sources, rules only)
npm run site                     # agentic website on http://127.0.0.1:8090
# Chrome → Extensions → Developer mode → Load unpacked → extension/
```

Demo of the AI-judge flow without any key (clearly labelled DEMO, not an AI):

```
node relay/mock-llm.mjs                                   # demo judge model on :8799
node relay/server.mjs --port 8788 --mock --demo-judge     # demo fixtures for Safe Browsing / VirusTotal / urlscan
```

Tests: `npm run check` (spec conformance), `npm test` (unit + linking tests), `node tests/e2e/trial-v2.mjs real|demo` (timed hover trial with screenshots in `screens/20-*` and `screens/21-*`, results in `screens/trial-run.json`).

## Keys (all optional, pluggable)

Copy `relay/config.example.json` to `relay/config.local.json` (git-ignored) or set environment variables: `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, `SAFE_BROWSING_KEY`, `VT_KEY`, `URLSCAN_KEY`, `CF_RADAR_TOKEN`.

## API

- `GET /api/check?url=&mode=hover|prefetch` — fast answer (final or interim)
- `GET /api/result?url=` — latest answer (poll until `status: "final"`)
- `GET /api/check-final?url=` — waits for the final verdict
- `GET /api/summary`, `/api/read`, `/api/recent`, `/health`
- `POST /mcp` — MCP tools `check_url`, `summarize_url`, `read_page`, `recent_checks`

## Data sources

No key: RDAP (domain age), Tranco (popularity), ScoutAhead's own visit. With keys: Google Safe Browsing v4, VirusTotal public API, urlscan.io, Cloudflare Radar, Gemini / OpenRouter. Check each provider's terms (several free tiers are non-commercial).

## Limits

- ScoutAhead can't catch every threat, and it can sometimes flag a safe site by mistake. Stay careful. Google works to provide the most accurate and up-to-date information about unsafe web resources, but Google cannot guarantee that its information is comprehensive and error-free: some risky sites may not be identified, and some safe sites may be identified in error.

- Workers free plan: 10 ms CPU per request, 50 subrequests, 6 simultaneous connections; KV is eventually consistent (a new verdict may take up to a minute to reach other regions).
- Without keys the deep tier relies on rules; blocklist, VirusTotal and sandbox evidence need keys.
- The demo judge (`relay/mock-llm.mjs`) is a deterministic stand-in for testing the AI path; it is not an AI.

## Live deployment (Cloudflare Workers, free plan)

One Worker, "scoutahead", serves both the website and the relay on the account's workers.dev address:

- Site (check form, assistant chat, AI model settings): https://scoutahead.jayren1121.workers.dev/
- Relay API: https://scoutahead.jayren1121.workers.dev/api/check?url=… (also /api/result, /api/summary, /health)
- Relay MCP endpoint: https://scoutahead.jayren1121.workers.dev/mcp
- Agent network file (contest requirement): https://scoutahead.jayren1121.workers.dev/link_scout.network.json
- Agent manifest: https://scoutahead.jayren1121.workers.dev/agent-manifest.json (plus /.well-known/nsdeploy.json, /links.json)

The public .json files are sent with "Access-Control-Allow-Origin: *" (via site/_headers). The shared cache is the KV namespace LINKSCOUT_KV. Secrets set on the Worker: GEMINI_API_KEY, VIRUSTOTAL_KEY, GOOGLE_SAFE_BROWSING_KEY (urlscan.io not set; it is skipped). Model: gemini-3.5-flash.

site/config.js uses the same origin as the relay when the site is hosted, and http://localhost:8787 when served locally. site/link_scout.hocon and allowed_peers in site/agent-manifest.json point at the live Worker.

Redeploy after changes: "cd relay && npx wrangler deploy" (run "npm run build" first if the network files changed).

### Keyless assistant chat

The site's chat needs no visitor key. The manifest declares a publisher-funded router (llm_router.publisher_funded) at /llm/v1, and the Worker answers POST /llm/v1/chat/completions by forwarding to Gemini's OpenAI-compatible endpoint with the Worker secret GEMINI_API_KEY (never sent to the browser). Guards: same-origin only, max_tokens capped at 1500, a request size cap, and about 40 model calls per IP per hour counted in KV. Free Gemini keys have a small daily quota per model, so the proxy tries gemini-3.5-flash-lite, gemini-3.1-flash-lite, gemini-3.7-flash and gemini-3.8-flash in order (override with the CHAT_MODELS variable). When everything is used up the chat shows a plain message that points to the quick-check box and the extension.

A finished quick check is also posted into the chat as a plain-words assistant message built on the page (no AI call), with an unread badge on the nav entry until the chat is in view.

### Pointing the extension at the relay

The extension's default relay and site URLs are the live Worker above, so a fresh install works without setup. To use a local relay instead, open the extension's settings (click the ScoutAhead icon), set **Relay URL** to http://localhost:8787 and **ScoutAhead site** to http://127.0.0.1:8090/, then save and reload open tabs.

## License

All rights reserved.
