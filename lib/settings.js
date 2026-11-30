/* Settings defaults and storage helpers. Classic script; exposes globalThis.GSLSettings. */
(function (root) {
  "use strict";

  const DEFAULTS = {
    mode: "ask", // "ask" (inline chip) | "auto" | "off"
    format: "{title}",
    clientId: "", // the user's own Google OAuth client (Web application type)
    clientSecret: "", // required by Google for Web application clients, even with PKCE
    accounts: [], // [{ email, enabled }]; tokens are stored separately, never in settings
  };

  function withDefaults(stored) {
    const s = Object.assign({}, DEFAULTS, stored || {});
    if (!Array.isArray(s.accounts)) s.accounts = [];
    return s;
  }

  async function load() {
    const { settings } = await browser.storage.local.get("settings");
    return withDefaults(settings);
  }

  async function save(settings) {
    await browser.storage.local.set({ settings: withDefaults(settings) });
  }

  /** Client IDs look like "1234567890-abc123.apps.googleusercontent.com". */
  function isValidClientId(id) {
    return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(String(id || "").trim());
  }

  const api = { DEFAULTS, withDefaults, load, save, isValidClientId };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.GSLSettings = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
