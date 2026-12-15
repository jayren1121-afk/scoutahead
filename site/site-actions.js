// Registers ScoutAhead's operations with the agent runtime (agent-manifest.json "actions").
// Each wraps a method the page's own form uses, so the assistant and the page share rules.
import { App } from "./app.js";
import { ScoutClient } from "./js/scout-client.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.checkLinkAction());
    actions.register(SiteActions.summaryAction());
    actions.register(SiteActions.recentAction());
  }

  static urlSchema() {
    return { type: "object", additionalProperties: false, required: ["url"],
      properties: { url: { type: "string", minLength: 3, maxLength: 2000, description: "The full link the visitor gave, such as https://example.com/page." } } };
  }

  static checkLinkAction() {
    return {
      name: "check_link",
      description: "Check any web link before visiting it, and show the report card on this page. Well-known sites answer at once; unfamiliar ones get a deep scan judged by an AI model with rule-based guard rails, so this can take up to a minute. Returns the verdict (safe, caution or danger), plain reasons, judgedBy (AI judge, demo model, rules only or fast check), domain age, popularity, a summary and which sources answered or were skipped. Call it whenever the visitor gives or asks about a link. Report only what it returns, and say who judged it.",
      effect: "read",
      inputSchema: SiteActions.urlSchema(),
      execute: (args) => App.page.checkLink(args.url),
    };
  }

  static summaryAction() {
    return {
      name: "get_link_summary",
      description: "Read the page behind a link (on the ScoutAhead relay, no scripts run) and return a three-sentence summary with its title and how it was made. Call it after website_check_link when the visitor wants to know what the page is about. Do not call it for a link whose verdict is danger unless the visitor insists.",
      effect: "read",
      inputSchema: SiteActions.urlSchema(),
      execute: (args) => App.page.getSummary(args.url),
    };
  }

  static recentAction() {
    return {
      name: "list_recent_checks",
      description: "List the links checked on this page in this visit, newest first, with verdicts, and the report currently shown. Call it when the visitor refers to an earlier check.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }
}

export const registerActions = SiteActions.registerActions;
export { ScoutClient };
