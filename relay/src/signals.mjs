// Code and brand signals read from a page's HTML and scripts, without running them.
import { BRANDS, registrableDomain } from "./scout.mjs";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36 ScoutAhead/0.2";

/** Inline scripts plus up to max external scripts (size-capped), fetched by the relay. */
export async function collectScripts(html, baseUrl, { max = 4, maxBytes = 60000, timeoutMs = 4000 } = {}) {
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((s) => s.trim()).map((s) => s.slice(0, maxBytes));
  const srcs = [...html.matchAll(/<script[^>]+\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => { try { return new URL(m[1], baseUrl).href; } catch { return null; } }).filter((u) => u && /^https?:/.test(u));
  const external = [];
  await Promise.all(srcs.slice(0, max).map(async (src) => {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(src, { signal: ctl.signal, headers: { "User-Agent": UA } });
      if (r.ok) external.push({ src, code: (await r.text()).slice(0, maxBytes) });
    } catch {} finally { clearTimeout(t); }
  }));
  return { inline, external, srcHosts: [...new Set(srcs.map((u) => new URL(u).hostname))].slice(0, 12), totalExternal: srcs.length };
}

/** Patterns that point to disguised code, miners, forced downloads and redirects. */
export function codeSignals(html, scripts, pageUrl) {
  const all = [...scripts.inline, ...scripts.external.map((e) => e.code)].join("\n;\n");
  const host = new URL(pageUrl).hostname;
  const obfuscation = [];
  if (/eval\s*\(\s*(atob|unescape|decodeURIComponent|function\s*\(p,a,c,k,e)/i.test(all)) obfuscation.push("eval of decoded text");
  if (/function\s*\(p,a,c,k,e,[rd]\)/.test(all)) obfuscation.push("packed code (p,a,c,k,e,d)");
  if ((all.match(/\\x[0-9a-f]{2}/gi) || []).length > 400) obfuscation.push("many hex-escaped characters");
  if (/String\.fromCharCode\((\s*\d+\s*,){40,}/.test(all)) obfuscation.push("long fromCharCode chains");
  if (/["'][A-Za-z0-9+/=]{1500,}["']/.test(all) && /atob\s*\(/.test(all)) obfuscation.push("large base64 blob decoded at runtime");
  if ((all.match(/_0x[0-9a-f]{4,}/g) || []).length > 50) obfuscation.push("obfuscator-style _0x names");
  const miner = /coinhive|cryptonight|coinimp|cryptoloot|webminepool|minero\.cc|stratum\+tcp|CoinHive\.Anonymous|deepminer|monerominer/i.test(all + html);
  const autoDownload = /(\.click\(\)|location(\.href)?\s*=|window\.open\()[^;]{0,120}\.(exe|apk|msi|scr|dmg|bat|ps1|vbs|jar)\b/i.test(all);
  let jsRedirectTo = null;
  const m = /(?:window\.|document\.|top\.)?location(?:\.href)?\s*=\s*["'](https?:\/\/[^"']+)["']|location\.replace\(\s*["'](https?:\/\/[^"']+)["']/i.exec(all);
  if (m) { try { const to = new URL(m[1] || m[2]).hostname; if (registrableDomain(to) !== registrableDomain(host)) jsRedirectTo = to; } catch {} }
  let passwordPostsElsewhere = null;
  for (const f of html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (!/type\s*=\s*["']?password/i.test(f[2])) continue;
    const action = /action\s*=\s*["']([^"']+)["']/i.exec(f[1])?.[1];
    if (!action) continue;
    try { const to = new URL(action, pageUrl).hostname; if (registrableDomain(to) !== registrableDomain(host)) passwordPostsElsewhere = to; } catch {}
  }
  if (!passwordPostsElsewhere) {
    const ajax = /(fetch|\.open)\(\s*["'\x60](https?:\/\/[^"'\x60]+)["'\x60][^)]*\)[\s\S]{0,300}(password|passwd|pwd)/i.exec(all);
    if (ajax) { try { const to = new URL(ajax[2]).hostname; if (registrableDomain(to) !== registrableDomain(host)) passwordPostsElsewhere = to; } catch {} }
  }
  return {
    inlineScripts: scripts.inline.length, externalScripts: scripts.totalExternal, scriptHosts: scripts.srcHosts,
    obfuscated: obfuscation.length > 0, obfuscation, miner, autoDownload, jsRedirectTo, passwordPostsElsewhere,
  };
}

/** The page presents itself as a known brand's login, on a domain the brand does not own. */
export function brandCues(page, html, host) {
  const domain = registrableDomain(host);
  const owned = Object.values(BRANDS).flat();
  if (owned.includes(domain)) return null;
  const hay = [page.title, page.description, page.text.slice(0, 3000),
    ...[...html.matchAll(/<img[^>]+(?:alt|src)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 30)].join(" \n ").toLowerCase();
  const login = page.passwordField || /\b(sign ?in|log ?in|verify your (account|identity)|account (locked|suspended))\b|登入|驗證/i.test(hay);
  if (!login) return null;
  for (const [brand, domains] of Object.entries(BRANDS)) {
    if (brand.length < 4) continue;
    const re = new RegExp("\\b" + brand + "\\b", "i");
    if (re.test(page.title) || (re.test(hay) && page.passwordField)) {
      return { brand, real: domains[0], cues: [re.test(page.title) ? "brand in page title" : "brand in page text/logo", page.passwordField ? "password box" : "login wording"] };
    }
  }
  return null;
}
