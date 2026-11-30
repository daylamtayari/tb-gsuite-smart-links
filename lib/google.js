/*
 * Google OAuth (authorization code + PKCE + client secret, via identity.launchWebAuthFlow) and
 * Drive API client. Classic script; exposes globalThis.GSLGoogle. Requires GSLUrls.
 *
 * Storage:
 *   storage.local   refreshTokens: { email: refreshToken }   (needed to renew without a window)
 *   storage.session accessTokens:  { email: { accessToken, expiresAt } }   (memory only)
 * The only scope requested is drive.metadata.readonly: file names and types, never content.
 * Google requires the client secret for Web application clients even with PKCE. It belongs to the
 * user's own OAuth client and is entered in settings; none ships with the add-on.
 */
(function (root) {
  "use strict";

  const Urls = root.GSLUrls || (typeof require === "function" ? require("./urls.js") : null);

  const SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";
  const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
  const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
  const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
  const API = "https://www.googleapis.com/drive/v3";
  const ORIGINS = ["https://www.googleapis.com/*", "https://oauth2.googleapis.com/*"];
  const CACHE_TTL_MS = 10 * 60 * 1000;
  const TIMEOUT_MS = 15000;
  const EXPIRY_MARGIN_MS = 60 * 1000;

  const cache = new Map(); // url -> { expires, promise }
  const pendingRefresh = new Map(); // email -> Promise<accessToken>
  const memory = { local: {}, session: {} }; // fallback when a storage area is unavailable

  class GoogleError extends Error {
    constructor(code, message, extra) {
      super(message);
      this.code = code; // config | permission | auth | forbidden | notfound | network | http
      Object.assign(this, extra || {});
    }
  }

  function ext() {
    return root.browser || root.messenger;
  }

  // ---------------------------------------------------------------------------
  // Token storage
  // ---------------------------------------------------------------------------

  async function readMap(area, key) {
    const store = ext() && ext().storage && ext().storage[area];
    if (!store) return Object.assign({}, memory[area][key]);
    const got = await store.get(key);
    return got[key] || {};
  }

  async function writeMap(area, key, value) {
    const store = ext() && ext().storage && ext().storage[area];
    if (!store) {
      memory[area][key] = Object.assign({}, value);
      return;
    }
    await store.set({ [key]: value });
  }

  async function updateMap(area, key, email, value) {
    const map = await readMap(area, key);
    if (value === undefined) delete map[email];
    else map[email] = value;
    await writeMap(area, key, map);
  }

  const getRefreshToken = async (email) => (await readMap("local", "refreshTokens"))[email];
  const setRefreshToken = (email, token) => updateMap("local", "refreshTokens", email, token);
  const getAccessToken = async (email) => (await readMap("session", "accessTokens"))[email];
  const setAccessToken = (email, accessToken, expiresInSec) =>
    updateMap("session", "accessTokens", email, { accessToken, expiresAt: Date.now() + expiresInSec * 1000 });

  /** Forget an account's tokens locally (does not contact Google). */
  async function forgetAccount(email) {
    email = email.toLowerCase();
    await updateMap("local", "refreshTokens", email, undefined);
    await updateMap("session", "accessTokens", email, undefined);
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  async function ensurePermission() {
    const e = ext();
    if (e && e.permissions) {
      const ok = await e.permissions.contains({ origins: ORIGINS });
      if (!ok) throw new GoogleError("permission", "Thunderbird has not been granted access to Google's APIs");
    }
  }

  async function request(url, options) {
    if (!/^https:\/\/(www|oauth2)\.googleapis\.com\//.test(url)) throw new GoogleError("config", "Invalid API URL");
    await ensurePermission();
    try {
      return await fetch(url, Object.assign({
        credentials: "omit",
        cache: "no-store",
        // Never follow redirects while carrying credentials.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }, options));
    } catch (e) {
      throw new GoogleError("network", `Could not reach Google: ${e.message}`);
    }
  }

  async function apiGet(path, accessToken) {
    const res = await request(API + path, {
      headers: { Accept: "application/json", Authorization: "Bearer " + accessToken },
    });
    if (res.ok) return res.json();
    if (res.status === 401) throw new GoogleError("auth", "Google session expired", { status: 401 });
    if (res.status === 403) throw new GoogleError("forbidden", "No access to this file (403)", { status: 403 });
    if (res.status === 404) throw new GoogleError("notfound", "File not found, or you don't have access", { status: 404 });
    throw new GoogleError("http", `Google returned HTTP ${res.status}`, { status: res.status });
  }

  /** POST to the token or revoke endpoint. Returns the parsed JSON body; throws with oauthError. */
  async function oauthPost(url, fields) {
    const res = await request(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new GoogleError("auth", `Google sign-in failed: ${body.error || res.status}`);
      err.oauthError = body.error;
      throw err;
    }
    return body;
  }

  // ---------------------------------------------------------------------------
  // OAuth
  // ---------------------------------------------------------------------------

  function base64url(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function pkcePair() {
    const verifier = base64url(root.crypto.getRandomValues(new Uint8Array(32)));
    const digest = await root.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(digest)) };
  }

  function redirectUrl() {
    return ext().identity.getRedirectURL();
  }

  function buildAuthUrl(clientId, { loginHint, state, challenge, redirectUri }) {
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline", // ask for a refresh token
      prompt: loginHint ? "consent" : "select_account consent", // consent => a refresh token every time
      include_granted_scopes: "false",
    });
    if (loginHint) params.set("login_hint", loginHint);
    return `${AUTH_ENDPOINT}?${params}`;
  }

  /** Validate the redirect returned by launchWebAuthFlow and extract the code. Exported for tests. */
  function parseAuthResponse(responseUrl, expectedState, redirectUri) {
    let u;
    try {
      u = new URL(responseUrl);
    } catch (e) {
      throw new GoogleError("auth", "Invalid sign-in response");
    }
    const expected = new URL(redirectUri);
    if (u.origin !== expected.origin || u.pathname !== expected.pathname) {
      throw new GoogleError("auth", "Sign-in returned to an unexpected address");
    }
    const params = u.searchParams;
    if (params.get("state") !== expectedState) throw new GoogleError("auth", "Sign-in state mismatch; please try again");
    if (params.get("error")) throw new GoogleError("auth", `Google sign-in failed: ${params.get("error")}`);
    const code = params.get("code");
    if (!code) throw new GoogleError("auth", "Google did not return an authorization code");
    return { code };
  }

  function requireCredentials(creds) {
    if (!creds || !creds.clientId || !creds.clientSecret) {
      throw new GoogleError("config", "Enter your Google OAuth Client ID and secret in Settings");
    }
  }

  async function revokeToken(token) {
    try {
      await oauthPost(REVOKE_ENDPOINT, { token });
    } catch (e) {
      // Best effort: the token may already be invalid.
    }
  }

  /**
   * Interactive sign-in. creds: { clientId, clientSecret }. loginHint: re-authorise a known account.
   * Returns { email, displayName }.
   */
  async function signIn(creds, { loginHint } = {}) {
    requireCredentials(creds);
    const redirectUri = redirectUrl();
    const state = base64url(root.crypto.getRandomValues(new Uint8Array(16)));
    const { verifier, challenge } = await pkcePair();
    const url = buildAuthUrl(creds.clientId, { loginHint, state, challenge, redirectUri });

    let responseUrl;
    try {
      responseUrl = await ext().identity.launchWebAuthFlow({ url, interactive: true });
    } catch (e) {
      throw new GoogleError("auth", `Sign-in was cancelled or failed: ${e.message}`);
    }
    const { code } = parseAuthResponse(responseUrl, state, redirectUri);

    const tokens = await oauthPost(TOKEN_ENDPOINT, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: redirectUri,
    });
    const granted = String(tokens.scope || "").split(/\s+/);
    if (!tokens.access_token || !granted.includes(SCOPE)) {
      if (tokens.refresh_token) await revokeToken(tokens.refresh_token);
      throw new GoogleError("auth", "Drive metadata access was not granted");
    }
    if (!tokens.refresh_token) throw new GoogleError("auth", "Google did not return a refresh token; please try again");

    const about = await apiGet("/about?fields=user(emailAddress,displayName)", tokens.access_token);
    const email = String((about.user && about.user.emailAddress) || "").toLowerCase();
    if (!email || (loginHint && email !== loginHint.toLowerCase())) {
      await revokeToken(tokens.refresh_token);
      throw new GoogleError("auth", email ? `Signed in as ${email}, expected ${loginHint}` : "Could not determine the Google account");
    }

    await setRefreshToken(email, tokens.refresh_token);
    await setAccessToken(email, tokens.access_token, Number(tokens.expires_in) || 3600);
    return { email, displayName: (about.user && about.user.displayName) || email };
  }

  /** Revoke an account's grant with Google and forget its tokens. */
  async function signOut(email) {
    email = email.toLowerCase();
    const refreshToken = await getRefreshToken(email);
    if (refreshToken) await revokeToken(refreshToken);
    await forgetAccount(email);
  }

  async function refresh(creds, email) {
    const refreshToken = await getRefreshToken(email);
    if (!refreshToken) throw new GoogleError("auth", `Sign in to Google again (${email})`, { email });
    let tokens;
    try {
      tokens = await oauthPost(TOKEN_ENDPOINT, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      });
    } catch (e) {
      if (e.oauthError === "invalid_grant") {
        // Revoked, expired (7 days for apps in Testing) or the client changed.
        await forgetAccount(email);
        throw new GoogleError("auth", `Sign in to Google again (${email})`, { email });
      }
      throw e;
    }
    await setAccessToken(email, tokens.access_token, Number(tokens.expires_in) || 3600);
    return tokens.access_token;
  }

  async function getToken(creds, email) {
    email = email.toLowerCase();
    const t = await getAccessToken(email);
    if (t && t.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return t.accessToken;
    if (!pendingRefresh.has(email)) {
      pendingRefresh.set(email, refresh(creds, email).finally(() => pendingRefresh.delete(email)));
    }
    return pendingRefresh.get(email);
  }

  // ---------------------------------------------------------------------------
  // Lookups
  // ---------------------------------------------------------------------------

  async function fetchFile(creds, email, id) {
    const path = `/files/${encodeURIComponent(id)}?fields=id,name,mimeType&supportsAllDrives=true`;
    try {
      return await apiGet(path, await getToken(creds, email));
    } catch (e) {
      if (e.code !== "auth" || e.email) throw e;
      // Access token rejected early: drop it and refresh once.
      await updateMap("session", "accessTokens", email.toLowerCase(), undefined);
      return apiGet(path, await getToken(creds, email));
    }
  }

  /** Try each connected account in order until one can see the file. */
  async function resolveUncached(ref, settings) {
    const accounts = (settings.accounts || []).filter((a) => a.enabled !== false && a.email);
    if (!settings.clientId || !settings.clientSecret || accounts.length === 0) {
      throw new GoogleError("config", "Connect a Google account in Settings");
    }
    let authError = null;
    let lastError = null;
    for (const account of accounts) {
      try {
        const file = await fetchFile(settings, account.email, ref.id);
        return { title: file.name || "", type: Urls.typeForMime(file.mimeType, ref.type), id: file.id };
      } catch (e) {
        if (e.code === "auth") authError = authError || Object.assign(e, { email: e.email || account.email });
        else if (e.code === "notfound" || e.code === "forbidden") lastError = e;
        else throw e;
      }
    }
    // Prefer "sign in again": the file may belong to the account that needs re-authorising.
    throw authError || lastError;
  }

  /** Resolve a parsed reference. Results (and in-flight requests) are cached per URL. */
  function resolve(ref, settings) {
    const now = Date.now();
    const hit = cache.get(ref.url);
    if (hit && hit.expires > now) return hit.promise;
    const promise = resolveUncached(ref, settings).catch((e) => {
      cache.delete(ref.url); // don't cache failures
      throw e;
    });
    cache.set(ref.url, { expires: now + CACHE_TTL_MS, promise });
    return promise;
  }

  function clearCache() {
    cache.clear();
  }

  /** Build the link text for a resolved file using the user's template. */
  function linkText(info, settings) {
    const text = Urls.formatTemplate(settings.format || "{title}", { title: info.title, type: info.type });
    return text || info.title;
  }

  const api = {
    SCOPE,
    ORIGINS,
    signIn,
    signOut,
    forgetAccount,
    resolve,
    linkText,
    clearCache,
    redirectUrl,
    buildAuthUrl,
    parseAuthResponse,
    GoogleError,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.GSLGoogle = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
