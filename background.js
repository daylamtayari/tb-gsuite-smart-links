/* global GSLUrls, GSLSettings, GSLGoogle */
"use strict";

const COMPOSE_SCRIPT = {
  id: "gsl-compose",
  js: ["lib/urls.js", "compose/compose.js"],
  runAt: "document_idle",
};

// ---------------------------------------------------------------------------
// Compose script registration (idempotent; runs every time the event page wakes)
// ---------------------------------------------------------------------------

async function ensureComposeScript() {
  const existing = await messenger.scripting.compose.getRegisteredScripts({ ids: [COMPOSE_SCRIPT.id] });
  if (existing.length === 0) {
    await messenger.scripting.compose.registerScripts([COMPOSE_SCRIPT]);
  }
}

async function injectIntoOpenComposers() {
  const tabs = await messenger.tabs.query({ type: "messageCompose" });
  for (const tab of tabs) {
    try {
      await messenger.scripting.executeScript({ target: { tabId: tab.id }, files: COMPOSE_SCRIPT.js });
    } catch (e) {
      console.warn("GLink Smart Links: could not inject into compose tab", tab.id, e);
    }
  }
}

const ready = ensureComposeScript().catch((e) => console.error("GLink Smart Links: register failed", e));

messenger.runtime.onInstalled.addListener(async ({ reason }) => {
  await ready;
  await injectIntoOpenComposers();
  if (reason === "install" || reason === "update") {
    const settings = await GSLSettings.load();
    if (!settings.clientId || !settings.clientSecret || settings.accounts.length === 0) {
      messenger.runtime.openOptionsPage();
    }
  }
});

// ---------------------------------------------------------------------------
// Messaging with compose scripts
// ---------------------------------------------------------------------------

// tabId -> isPlainText. Thunderbird has no format-only API, so getComposeDetails() (which returns
// the whole draft) is called at most once per compose window; only the boolean is kept. The format
// of an existing compose window can't change, so the cached value stays valid.
const plainTextByTab = new Map();

async function isPlainTextCompose(tabId) {
  if (plainTextByTab.has(tabId)) return plainTextByTab.get(tabId);
  let isPlainText;
  try {
    isPlainText = (await messenger.compose.getComposeDetails(tabId)).isPlainText === true;
  } catch (e) {
    return true; // unknown format: stay disabled rather than guess (not cached, so it's retried)
  }
  plainTextByTab.set(tabId, isPlainText);
  return isPlainText;
}

messenger.tabs.onRemoved.addListener((tabId) => plainTextByTab.delete(tabId));

/** What compose scripts get to know. Never includes the OAuth client, accounts or tokens. */
async function composeContext(tabId) {
  const settings = await GSLSettings.load();
  const isPlainText = await isPlainTextCompose(tabId);
  return { type: "context", isPlainText, mode: settings.mode };
}

async function resolveUrl(url) {
  const settings = await GSLSettings.load();
  const ref = GSLUrls.parseGoogleUrl(url);
  if (!ref) return { ok: false, code: "unsupported", message: "Not a recognised Google Docs or Drive link" };
  try {
    const info = await GSLGoogle.resolve(ref, settings);
    return { ok: true, url: ref.url, text: GSLGoogle.linkText(info, settings) };
  } catch (e) {
    return { ok: false, code: e.code || "error", message: e.message || String(e), email: e.email };
  }
}

/** "Sign in" button on the chip: re-authorise one connected account interactively. */
async function signInAgain(email) {
  const settings = await GSLSettings.load();
  const known = settings.accounts.find((a) => a.email === email);
  if (!known) {
    await messenger.runtime.openOptionsPage();
    return { ok: false };
  }
  try {
    await GSLGoogle.signIn(settings, { loginHint: email });
    GSLGoogle.clearCache();
    return { ok: true };
  } catch (e) {
    return { ok: false, code: e.code || "error", message: e.message || String(e) };
  }
}

messenger.runtime.onMessage.addListener((msg, sender) => {
  switch (msg && msg.type) {
    case "getContext":
      return composeContext(sender.tab && sender.tab.id);
    case "resolve":
      return resolveUrl(msg.url);
    case "signIn":
      return signInAgain(msg.email);
    case "openOptions":
      return messenger.runtime.openOptionsPage();
    default:
      return undefined;
  }
});

// Push fresh settings to open compose windows when they change.
messenger.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local" || !changes.settings) return;
  GSLGoogle.clearCache();
  const tabs = await messenger.tabs.query({ type: "messageCompose" });
  for (const tab of tabs) {
    messenger.tabs.sendMessage(tab.id, await composeContext(tab.id)).catch(() => {});
  }
});

// Make sure no chip host element can end up in a sent message.
messenger.compose.onBeforeSend.addListener(async (tab) => {
  try {
    await messenger.tabs.sendMessage(tab.id, { type: "cleanup" });
  } catch (e) {
    // Compose script not present; nothing to clean.
  }
  return {};
});

// Toolbar button: convert the user's own visible Google links. The compose script skips
// quoted/forwarded mail and hidden content, caps the count and asks before converting many.
messenger.composeAction.onClicked.addListener(async (tab) => {
  if (await isPlainTextCompose(tab.id)) return;
  try {
    await messenger.tabs.sendMessage(tab.id, { type: "convertAll" });
  } catch (e) {
    // Compose window opened before the add-on was installed: inject, then retry.
    await messenger.scripting.executeScript({ target: { tabId: tab.id }, files: COMPOSE_SCRIPT.js });
    await messenger.tabs.sendMessage(tab.id, { type: "convertAll" });
  }
});
