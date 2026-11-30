/* global GSLSettings, GSLGoogle */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const accountsEl = $("#accounts");
const template = $("#accountTemplate");

let current = null; // loaded settings

function setStatus(el, text, cls = "") {
  el.textContent = text;
  el.className = cls;
}

// ---------------------------------------------------------------------------
// Account cards
// ---------------------------------------------------------------------------

function addAccountCard(account) {
  const card = template.content.firstElementChild.cloneNode(true);
  card.dataset.email = account.email;
  $(".email", card).textContent = account.email;
  $(".enabled", card).checked = account.enabled !== false;
  $(".remove", card).addEventListener("click", async () => {
    card.remove();
    await GSLGoogle.signOut(account.email).catch(() => {});
    await persist(Object.assign(readForm(), { clientId: current.clientId, clientSecret: current.clientSecret }));
    setStatus($("#status"), `Removed ${account.email} and revoked its access`, "ok");
  });
  accountsEl.appendChild(card);
}

function readAccounts() {
  return [...accountsEl.querySelectorAll(".account")].map((card) => ({
    email: card.dataset.email,
    enabled: $(".enabled", card).checked,
  }));
}

function readForm() {
  return {
    mode: (document.querySelector('input[name="mode"]:checked') || {}).value || "ask",
    format: $("#format").value.trim() || GSLSettings.DEFAULTS.format,
    clientId: $("#clientId").value.trim(),
    clientSecret: $("#clientSecret").value.trim(),
    accounts: readAccounts(),
  };
}

// ---------------------------------------------------------------------------
// Connect — the permission request must happen synchronously inside the click handler.
// ---------------------------------------------------------------------------

function connect() {
  const out = $("#connectStatus");
  const creds = { clientId: $("#clientId").value.trim(), clientSecret: $("#clientSecret").value.trim() };
  if (!GSLSettings.isValidClientId(creds.clientId) || !creds.clientSecret) {
    setStatus(out, "Enter a valid Client ID (…apps.googleusercontent.com) and Client secret first", "err");
    return;
  }
  setStatus(out, "Waiting for Google sign-in…");
  browser.permissions
    .request({ origins: GSLGoogle.ORIGINS })
    .then(async (granted) => {
      if (!granted) throw new Error("Permission to access Google's APIs was declined");
      // Accounts connected under a different client can't be refreshed; save the new client first.
      await persist(readForm());
      return GSLGoogle.signIn(creds);
    })
    .then(async ({ email }) => {
      if (!readAccounts().some((a) => a.email === email)) addAccountCard({ email, enabled: true });
      await persist(readForm());
      setStatus(out, `✓ Connected ${email}`, "ok");
    })
    .catch((e) => setStatus(out, `✗ ${e.message}`, "err"));
}

async function persist(settings) {
  if (current && current.clientId && settings.clientId !== current.clientId) {
    // Refresh tokens are bound to the old client: revoke them. Accounts stay listed and show
    // "Sign in" on next use.
    for (const a of current.accounts) await GSLGoogle.signOut(a.email);
  }
  await GSLSettings.save(settings);
  current = settings;
}

function save() {
  const settings = readForm();
  const status = $("#status");
  if (settings.clientId && !GSLSettings.isValidClientId(settings.clientId)) {
    setStatus(status, "The Client ID should look like 1234567890-abc123.apps.googleusercontent.com", "err");
    return;
  }
  persist(settings)
    .then(() => setStatus(status, "Saved", "ok"))
    .catch((e) => setStatus(status, `Could not save: ${e.message}`, "err"));
}

// ---------------------------------------------------------------------------

async function init() {
  current = await GSLSettings.load();
  const mode = document.querySelector(`input[name="mode"][value="${current.mode}"]`);
  if (mode) mode.checked = true;
  $("#format").value = current.format;
  $("#clientId").value = current.clientId;
  $("#clientSecret").value = current.clientSecret;
  $("#redirectUri").value = GSLGoogle.redirectUrl();
  for (const account of current.accounts) addAccountCard(account);

  $("#copyRedirect").addEventListener("click", () => {
    navigator.clipboard.writeText($("#redirectUri").value).then(
      () => ($("#copyRedirect").textContent = "Copied"),
      () => $("#redirectUri").select()
    );
  });
  $("#revealSecret").addEventListener("click", (e) => {
    const input = $("#clientSecret");
    input.type = input.type === "password" ? "text" : "password";
    e.target.textContent = input.type === "password" ? "Show" : "Hide";
  });
  $("#connect").addEventListener("click", connect);
  $("#save").addEventListener("click", save);
  document.querySelector(".sample").addEventListener("click", (e) => e.preventDefault());
}

init();
