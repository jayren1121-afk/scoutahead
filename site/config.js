// Where the ScoutAhead relay runs. On the hosted site the relay is the same Worker (same origin);
// when served locally (localhost / 127.0.0.1) it uses the local relay on port 8787.
const local = typeof location !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export const RELAY_URL = local ? "http://localhost:8787" : (typeof location !== "undefined" ? location.origin : "http://localhost:8787");
