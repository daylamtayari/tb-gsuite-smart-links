"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const U = require("../lib/urls.js");
const G = require("../lib/google.js");

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy";
const CREDS = { clientId: "1234567890-abc123.apps.googleusercontent.com", clientSecret: "test-secret" };
const REDIRECT = "https://abc123.extensions.allizom.org/";
const settings = (accounts) => Object.assign({ format: "{title}", accounts }, CREDS);
const docRef = () => U.parseGoogleUrl(`https://docs.google.com/document/d/${ID}/edit`);

function fakeArea() {
  const data = {};
  return {
    data,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(obj) {
      Object.assign(data, structuredClone(obj));
    },
  };
}

/**
 * Fake Thunderbird + Google. `accountFor(hint)` decides which account signs in.
 * Records the auth URL and every HTTP request.
 */
function install({ accountFor = (hint) => hint || "alice@example.com", grantScope = true, files = {}, cancel = false } = {}) {
  const state = { flows: [], requests: [], codes: new Map(), refresh: new Map(), revoked: [] };
  const local = fakeArea();
  const session = fakeArea();
  globalThis.browser = {
    storage: { local, session },
    identity: {
      getRedirectURL: () => REDIRECT,
      launchWebAuthFlow: async ({ url, interactive }) => {
        const u = new URL(url);
        state.flows.push({ url: u, interactive });
        if (cancel) throw new Error("User cancelled");
        const email = accountFor(u.searchParams.get("login_hint"));
        const code = `code-${state.flows.length}`;
        state.codes.set(code, { email, challenge: u.searchParams.get("code_challenge") });
        return `${REDIRECT}?state=${u.searchParams.get("state")}&code=${code}&scope=${encodeURIComponent(G.SCOPE)}`;
      },
    },
  };
  globalThis.fetch = async (url, opts) => {
    state.requests.push({ url, opts });
    const reply = (status, body) => ({ ok: status === 200, status, json: async () => body });
    if (url === "https://oauth2.googleapis.com/token") {
      const f = new URLSearchParams(opts.body);
      if (f.get("client_id") !== CREDS.clientId || f.get("client_secret") !== CREDS.clientSecret) {
        return reply(401, { error: "invalid_client" });
      }
      if (f.get("grant_type") === "authorization_code") {
        const c = state.codes.get(f.get("code"));
        const expected = crypto.createHash("sha256").update(f.get("code_verifier")).digest("base64url");
        if (!c || c.challenge !== expected || f.get("redirect_uri") !== REDIRECT) return reply(400, { error: "invalid_grant" });
        const rt = `rt-${c.email}-${state.flows.length}`;
        state.refresh.set(rt, c.email);
        return reply(200, {
          access_token: `at-${c.email}`,
          expires_in: 3599,
          refresh_token: rt,
          scope: grantScope ? G.SCOPE : "openid",
        });
      }
      if (f.get("grant_type") === "refresh_token") {
        const email = state.refresh.get(f.get("refresh_token"));
        if (!email) return reply(400, { error: "invalid_grant" });
        return reply(200, { access_token: `at2-${email}`, expires_in: 3599, scope: G.SCOPE });
      }
    }
    if (url === "https://oauth2.googleapis.com/revoke") {
      const token = new URLSearchParams(opts.body).get("token");
      state.revoked.push(token);
      state.refresh.delete(token);
      return reply(200, {});
    }
    const email = String(opts.headers && opts.headers.Authorization).replace(/^Bearer at2?-/, "");
    if (url.includes("/about")) return reply(200, { user: { emailAddress: email, displayName: email } });
    if (url.includes("/files/")) {
      const f = files[email];
      return f ? reply(200, f) : reply(404, {});
    }
    return reply(500, {});
  };
  return { state, local, session };
}

test.beforeEach(() => G.clearCache());

test("auth URL: code flow, PKCE S256, offline access, single read-only scope", () => {
  const u = new URL(G.buildAuthUrl(CREDS.clientId, { state: "s", challenge: "c", redirectUri: REDIRECT }));
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("code_challenge"), "c");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.metadata.readonly");
  assert.equal(u.searchParams.get("client_secret"), null);
});

test("auth response validation", () => {
  assert.deepEqual(G.parseAuthResponse(`${REDIRECT}?state=s&code=abc`, "s", REDIRECT), { code: "abc" });
  assert.throws(() => G.parseAuthResponse(`${REDIRECT}?state=x&code=abc`, "s", REDIRECT), { code: "auth" });
  assert.throws(() => G.parseAuthResponse("https://evil.example/?state=s&code=abc", "s", REDIRECT), { code: "auth" });
  assert.throws(() => G.parseAuthResponse(`${REDIRECT}other?state=s&code=abc`, "s", REDIRECT), { code: "auth" });
  assert.throws(() => G.parseAuthResponse(`${REDIRECT}?state=s&error=access_denied`, "s", REDIRECT), { code: "auth" });
  assert.throws(() => G.parseAuthResponse(`${REDIRECT}?state=s`, "s", REDIRECT), { code: "auth" });
});

test("sign-in exchanges the code with verifier + secret; refresh token on disk, access token in session", async () => {
  const { state, local, session } = install();
  const who = await G.signIn(CREDS);
  assert.equal(who.email, "alice@example.com");
  assert.deepEqual(Object.keys(local.data.refreshTokens), ["alice@example.com"]);
  assert.equal(local.data.accessTokens, undefined);
  assert.equal(session.data.accessTokens["alice@example.com"].accessToken, "at-alice@example.com");
  assert.equal(session.data.refreshTokens, undefined);
  for (const r of state.requests) {
    assert.equal(r.opts.redirect, "error", r.url);
    assert.equal(r.opts.credentials, "omit", r.url);
    assert.ok(/^https:\/\/(www|oauth2)\.googleapis\.com\//.test(r.url), r.url);
  }
});

test("missing scope revokes the new grant and fails", async () => {
  const { state } = install({ grantScope: false });
  await assert.rejects(G.signIn(CREDS), { code: "auth" });
  assert.equal(state.revoked.length, 1);
});

test("re-authorising returns a different account: revoked and rejected", async () => {
  const { state } = install({ accountFor: () => "mallory@example.com" });
  await assert.rejects(G.signIn(CREDS, { loginHint: "alice@example.com" }), { code: "auth" });
  assert.equal(state.revoked.length, 1);
});

test("missing client secret is a config error before any window opens", async () => {
  const { state } = install();
  await assert.rejects(G.signIn({ clientId: CREDS.clientId }), { code: "config" });
  assert.equal(state.flows.length, 0);
});

test("resolves via refresh token when the access token is gone", async () => {
  const { state, session } = install({ files: { "alice@example.com": { id: ID, name: "Q3 planning notes", mimeType: "application/vnd.google-apps.document" } } });
  await G.signIn(CREDS);
  session.data.accessTokens = {}; // e.g. Thunderbird restarted
  const info = await G.resolve(docRef(), settings([{ email: "alice@example.com" }]));
  assert.equal(G.linkText(info, { format: "{type}: {title}" }), "Doc: Q3 planning notes");
  const refreshCall = state.requests.find((r) => r.url.endsWith("/token") && r.opts.body.includes("grant_type=refresh_token"));
  assert.ok(refreshCall);
  assert.equal(state.flows.length, 1); // no extra sign-in window
});

test("tries accounts in order until one has access", async () => {
  install({ files: { "bob@example.com": { id: ID, name: "Shared", mimeType: "application/pdf" } } });
  await G.signIn(CREDS, { loginHint: "alice@example.com" });
  await G.signIn(CREDS, { loginHint: "bob@example.com" });
  const info = await G.resolve(docRef(), settings([{ email: "alice@example.com" }, { email: "bob@example.com" }]));
  assert.equal(info.title, "Shared");
  assert.equal(info.type, "PDF");
});

test("revoked refresh token: forgotten locally and surfaced as sign-in for that account", async () => {
  const { state, local, session } = install();
  await G.signIn(CREDS);
  state.refresh.clear(); // revoked at Google
  session.data.accessTokens = {};
  await assert.rejects(G.resolve(docRef(), settings([{ email: "alice@example.com" }])), { code: "auth", email: "alice@example.com" });
  assert.deepEqual(local.data.refreshTokens, {});
});

test("signOut revokes with Google and forgets tokens", async () => {
  const { state, local, session } = install();
  await G.signIn(CREDS);
  const rt = local.data.refreshTokens["alice@example.com"];
  await G.signOut("alice@example.com");
  assert.deepEqual(state.revoked, [rt]);
  assert.deepEqual(local.data.refreshTokens, {});
  assert.deepEqual(session.data.accessTokens, {});
});

test("missing setup is a config error", async () => {
  install();
  await assert.rejects(G.resolve(docRef(), settings([])), { code: "config" });
  await assert.rejects(G.resolve(docRef(), { clientId: CREDS.clientId, accounts: [{ email: "a@example.com" }] }), { code: "config" });
});
