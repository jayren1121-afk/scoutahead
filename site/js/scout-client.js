// Talks to the ScoutAhead relay (relay/), which does the network work the browser cannot:
// reading other sites, registry and blocklist look-ups. Used by the page and the bridge.
import { RELAY_URL } from "../config.js";

export class ScoutClient {
  static base = RELAY_URL;

  /** GET one relay endpoint for a URL; returns the JSON or {ok:false, reason}. */
  static async call(path, url, timeoutMs = 25000, mode = null) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const target = ScoutClient.base + path + (url === undefined ? "" : "?url=" + encodeURIComponent(url)) + (mode ? "&mode=" + mode : "");
      const r = await fetch(target, { signal: ctl.signal });
      if (!r.ok) return { ok: false, reason: "The ScoutAhead relay answered " + r.status + "." };
      return await r.json();
    } catch (e) {
      return { ok: false, reason: "The ScoutAhead relay could not be reached (" + (e.name === "AbortError" ? "timed out" : e.message) + ")." };
    } finally { clearTimeout(timer); }
  }

  static check(url, mode = "hover") { return ScoutClient.call("/api/check", url, 25000, mode); }
  static result(url) { return ScoutClient.call("/api/result", url); }

  /**
   * Fast answer first, then wait for the deep scan + AI verdict. onUpdate gets each new state.
   * Resolves with the final report, or the latest interim one after timeoutMs.
   */
  static async checkFinal(url, onUpdate = () => {}, timeoutMs = 60000) {
    let r = await ScoutClient.check(url);
    onUpdate(r);
    const until = Date.now() + timeoutMs;
    while (r.ok !== false && r.status !== "final" && Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, 1200));
      const next = await ScoutClient.result(url);
      if (next.ok === false && next.status !== "none") return next;
      if (next.status && next.status !== r.status) { r = next; onUpdate(r); }
    }
    return r;
  }
  static summary(url) { return ScoutClient.call("/api/summary", url, 40000); }

  /** Basic input check before anything is sent. */
  static validate(url) {
    const text = String(url || "").trim();
    if (!text) return { ok: false, reason: "Please give a link to check.", field: "url" };
    if (text.length > 2000) return { ok: false, reason: "That link is too long to check.", field: "url" };
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : "https://" + text;
    try {
      const u = new URL(withScheme);
      if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: "Only http and https links can be checked.", field: "url" };
      if (!u.hostname.includes(".") && u.hostname !== "localhost") return { ok: false, reason: "That does not look like a web address.", field: "url" };
      return { ok: true, url: u.href };
    } catch { return { ok: false, reason: "That does not look like a web address.", field: "url" }; }
  }
}
