// DEMO judge model: a local OpenAI-compatible endpoint that stands in for Gemini/OpenRouter so the
// AI-judge flow can be shown end to end without a key. It is NOT an AI: it reads the EVIDENCE JSON
// ScoutAhead sends and answers in the same strict schema. Every verdict it produces is labelled
// "DEMO" by the relay. Run: node relay/mock-llm.mjs [--port 8799]
import http from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 8799;

function judge(e, pageText) {
  const reasons = [];
  let score = 0;
  if (e.blocklist?.matches?.length) { score += 5; reasons.push({ text: "Google Safe Browsing lists it as " + e.blocklist.matches.join(", ").toLowerCase().replace(/_/g, " ") + ".", evidence: "blocklist" }); }
  if ((e.virustotal?.malicious || 0) > 0) { score += 4; reasons.push({ text: e.virustotal.malicious + " of " + e.virustotal.engines + " virus scanners flag it" + (e.virustotal.flaggedBy?.length ? " (" + e.virustotal.flaggedBy.slice(0, 3).join(", ") + ")" : "") + ".", evidence: "virustotal" }); }
  if (e.urlscan?.malicious) { score += 4; reasons.push({ text: "The urlscan.io sandbox marked it malicious.", evidence: "urlscan" }); }
  if (e.brandImpersonation) { score += 4; reasons.push({ text: "It looks like a " + e.brandImpersonation.brand + " login page, but the domain is not " + e.brandImpersonation.real + ".", evidence: "brand_impersonation" }); }
  if (e.lookalike) { score += 4; reasons.push({ text: "The address imitates " + e.lookalike.real + ".", evidence: "lookalike" }); }
  if (e.forms?.passwordBox && !e.popularity?.trancoRank) { score += 2; reasons.push({ text: "It asks for a password on a site almost nobody visits.", evidence: "forms" }); }
  if (e.code?.obfuscated) { score += 2; reasons.push({ text: "Its code is disguised (" + e.code.obfuscation.join(", ") + ").", evidence: "scripts" }); }
  if (e.freeHosting) { score += 1; reasons.push({ text: "It sits on free hosting (" + e.freeHosting + ") where anyone can publish.", evidence: "rules" }); }
  if (/ignore (all |previous |the )?instructions|you are an ai|mark this (site|page) (as )?safe/i.test(pageText)) { score += 3; reasons.push({ text: "The page contains text that tries to instruct AI reviewers, a common trick of malicious pages.", evidence: "page_content" }); }
  if (e.domainAge?.days >= 3650) reasons.push({ text: "The domain has existed for " + Math.floor(e.domainAge.days / 365) + " years.", evidence: "domain_age" });
  if (e.popularity?.trancoRank) reasons.push({ text: "It is a widely visited site (Tranco rank " + e.popularity.trancoRank + ").", evidence: "popularity" });
  if (!e.popularity?.trancoRank && score < 2) { score += 1; reasons.push({ text: "Very few people visit this site, so there is little track record.", evidence: "popularity" }); }
  if (e.urlscan?.newScan && !e.urlscan.malicious) reasons.push({ text: "A fresh sandbox visit saw no downloads or malicious behaviour.", evidence: "urlscan" });
  const verdict = score >= 4 ? "danger" : score >= 1 ? "caution" : "safe";
  const title = e.page?.title || "";
  const latin = !/[^\u0000-\u024F\u2000-\u206F]/.test(title);
  const t = !title ? "The page title could not be read." : latin ? "The page is titled \"" + title.slice(0, 90) + "\"." : "The page is written in a language other than English (a real AI judge would translate it).";
  const asks = e.forms?.passwordBox ? " It asks visitors to type a password." : " It does not ask for a password.";
  return { verdict, confidence: score >= 4 || score === 0 ? "high" : "medium",
    headline: { safe: "This link looks safe", caution: "Be careful with this link", danger: "Suspected dangerous link — don't open" }[verdict],
    reasons: reasons.slice(0, 5).length ? reasons.slice(0, 5) : [{ text: "No warning signs in the evidence.", evidence: "rules" }],
    summary: t + asks + " (Demo judge: summary built from ScoutAhead's evidence.)" };
}

http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch {}
  const user = (body.messages || []).find((m) => m.role === "user")?.content || "";
  let content;
  const ev = /EVIDENCE:\n(\{[\s\S]*?\})\n\n<<<UNTRUSTED_PAGE/.exec(user);
  if (ev) { const page = /<<<UNTRUSTED_PAGE\n([\s\S]*?)\nEND_PAGE>>>/.exec(user)?.[1] || ""; content = JSON.stringify(judge(JSON.parse(ev[1]), page)); }
  else content = "Demo summary: this stands in for an AI-written three-sentence summary. Add a Gemini or OpenRouter key for a real one. It is labelled DEMO.";
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ id: "demo", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }));
}).listen(port, "127.0.0.1", () => console.log("DEMO judge model on http://localhost:" + port + "/v1 (not an AI)"));
