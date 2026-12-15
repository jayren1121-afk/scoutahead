// The reads ScoutAhead shares with other agent sites, through its action bridge.
// The bridge runs this in a hidden frame on this site's origin, with no page.
import { ScoutClient } from "../js/scout-client.js";

/**
 * Any agent site may ask ScoutAhead to check a link before its visitor (or its agent) opens
 * it. The answer holds only what the public relay returns for that URL, the same as the
 * public page shows, so every site may call it ("*").
 */
class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    actions.register(BridgeActions.checkLinkAction());
    actions.register(BridgeActions.summaryAction());
  }

  static urlSchema() {
    return { type: "object", additionalProperties: false, required: ["url"],
      properties: { url: { type: "string", minLength: 3, maxLength: 2000, description: "The full link the visitor gave, such as https://example.com/page." } } };
  }

  static checkLinkAction() {
    return {
      name: "check_link",
      description: "Check any web link before visiting it. Well-known sites answer at once; unfamiliar ones get a deep scan judged by an AI model with rule-based guard rails (waits up to a minute). Returns the verdict (safe, caution or danger), plain reasons, who judged it, domain age, popularity and which sources answered or were skipped. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: BridgeActions.urlSchema(),
      execute: BridgeActions.check,
    };
  }

  static summaryAction() {
    return {
      name: "get_link_summary",
      description: "Read the page behind a link (on the ScoutAhead relay, no scripts run) and return a three-sentence summary with its title. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: BridgeActions.urlSchema(),
      execute: BridgeActions.summary,
    };
  }

  static async check(args) {
    const v = ScoutClient.validate(args.url);
    if (!v.ok) return v;
    return ScoutClient.checkFinal(v.url);
  }

  static async summary(args) {
    const v = ScoutClient.validate(args.url);
    if (!v.ok) return v;
    return ScoutClient.summary(v.url);
  }
}

export const registerActions = BridgeActions.registerActions;
