# Development

GLink Smart Links is a Thunderbird MailExtension (manifest v3). The code is
plain JavaScript with no bundler. npm is only used for the pinned `web-ext`
(lint and packaging) and for running the unit tests.

## Running from source

1. Thunderbird ▸ Tools ▸ Developer Tools ▸ **Debug Add-ons**.
2. **Load Temporary Add-on…** and select `manifest.json`.
3. Click **Reload** on the same page after code changes. A temporary add-on is
   removed when Thunderbird restarts.

The OAuth redirect URI is derived from the add-on ID, which is fixed, so a
temporary add-on uses the same redirect URI as an installed one and the same
OAuth client works for both.

## Commands

```sh
npm ci          # install the pinned web-ext (needed for lint/build only)
npm test        # unit tests (Node 20+)
npm run lint    # web-ext lint
npm run build   # package dist/tb-gsuite-smart-links-<version>.xpi
```

- **Lint warnings:** expect 3, all from Firefox-only checks: Firefox doesn't
  know Thunderbird's `compose` permission, and two warnings that
  `data_collection_permissions` is newer than `strict_min_version` in Firefox
  terms. Lint only fails on errors.
- **Pinned build tool:** `web-ext` is pinned to an exact version in
  `package-lock.json`, so a build never fetches a newer release. Dependabot
  proposes updates, including for web-ext's own dependencies.
- **Packaged files:** `web-ext build` includes everything except dotfiles and
  the `--ignore-files` list in `package.json` (tests, npm files, `DEV.md`,
  `dist/`, `node_modules/`). Add new dev-only files there.
- **Version:** `version` lives in `manifest.json` (what Thunderbird uses) and
  in `package.json` / `package-lock.json`. Keep them in sync.

## Layout

```
manifest.json         MV3 manifest
background.js         compose-script registration, messaging, toolbar button, sign-in requests
lib/urls.js           Google URL recognition, type names, link text templates
lib/google.js         OAuth (code + PKCE), token storage and renewal, Drive API client
lib/settings.js       settings defaults and storage
compose/compose.js    paste handling, inline chip, toolbar conversion (runs in the compose editor)
options/              settings page
icons/icon.svg        original artwork (no Google product logos)
tests/                unit tests (node:test)
```

The `lib/` files are classic scripts with a `module.exports` guard, shared by
the background page, compose script, options page and Node tests.

## How it works

### Authentication (`lib/google.js`)

Google has no personal token that can read private file names, and API keys
only reach public files, so OAuth 2.0 is required. Each user creates their own
OAuth client (type *Web application*); no client or secret ships with the
add-on.

- **Sign-in:** `identity.launchWebAuthFlow` with `response_type=code`, S256
  PKCE, `access_type=offline`, `prompt=consent` (so a refresh token is always
  returned) and a random `state`. The code is exchanged at
  `oauth2.googleapis.com/token` with the verifier and the client secret, which
  Google requires for Web-application clients even with PKCE.
- **Checks on return:** the redirect origin and path, `state`, the granted
  scope, and on re-authorisation that the returned account matches. If any
  check fails, the new refresh token is revoked.
- **Account identity:** the email comes from
  `drive/v3/about?fields=user(emailAddress,displayName)`, so no extra scope is
  needed.
- **Renewal:** `grant_type=refresh_token`, single-flight per account. An
  `invalid_grant` response forgets the token and the chip shows **Sign in** for
  that account.
- **Storage:** refresh tokens in `storage.local` (per account, separate from
  settings), access tokens in `storage.session` (memory only), and the Client
  ID, secret and account emails in settings.
- **Revocation:** removing an account revokes its grant at
  `oauth2.googleapis.com/revoke`. Changing the Client ID revokes every
  account's tokens, since they are bound to the old client; the accounts stay
  listed and show **Sign in** on next use.
- **Scope:** only `drive.metadata.readonly`.

**Why bring-your-own client:** a shared, published client would need Google
app verification. `drive.metadata.readonly` is a *restricted* scope, which
means a third-party security assessment, and the `extensions.allizom.org`
redirect domain can't be verified. An *Internal* consent screen in a Workspace
organisation needs no verification and has no 7-day refresh-token expiry;
External apps in *Testing* show an "unverified app" screen and expire refresh
tokens after 7 days.

### Link recognition (`lib/urls.js`)

Exact hosts, anchored paths, with optional `/u/N` and legacy `/a/<domain>`
prefixes:

| Host | Path | Type |
|---|---|---|
| docs.google.com | `/document/d/{id}` | Doc |
| docs.google.com | `/spreadsheets/d/{id}` | Sheet |
| docs.google.com | `/presentation/d/{id}` | Slides |
| docs.google.com | `/forms/d/{id}` (not `/forms/d/e/…`, which are published-form IDs) | Form |
| docs.google.com | `/drawings/d/{id}` | Drawing |
| drive.google.com | `/file/d/{id}` | File |
| drive.google.com | `/drive/folders/{id}` | Folder |
| drive.google.com | `/open?id={id}` | File |

File IDs match `[A-Za-z0-9_-]{10,100}`. Published and embedded URLs (`/d/e/…`,
`/pub`) are skipped because their IDs aren't Drive file IDs. URLs that parsers
could read differently are rejected: backslashes, whitespace or control
characters, userinfo, a written authority that differs from the parsed host,
and non-HTTPS.

### Drive API

```
GET https://www.googleapis.com/drive/v3/files/{id}?fields=id,name,mimeType&supportsAllDrives=true
Authorization: Bearer <access token>
```

- Accounts are tried in order. A 403 or 404 moves on to the next account; if
  any account needs re-authorising, that error wins, since the file may belong
  to it.
- Requests use `credentials: "omit"`, `redirect: "error"` and a 15-second
  timeout. Tokens only go to `www.googleapis.com` and `oauth2.googleapis.com`,
  never to the pasted host.
- Results (and in-flight requests) are cached per URL for 10 minutes; failures
  are not cached.
- The `{type}` placeholder comes from the file's MIME type, falling back to the
  URL type.

### Compose script (`compose/compose.js`)

- **Paste:** only a single pasted URL with a collapsed selection outside an
  existing link is intercepted, and inserted via `execCommand("insertHTML")`
  so <kbd>Ctrl</kbd>+<kbd>Z</kbd> works. The parsed, normalised URL is
  inserted, never the raw clipboard text, and only the URL the background
  verified is written into the message.
- **Chip:** drawn inside a closed shadow root attached to an empty
  `<gsl-chip>` element outside `<body>`, so its contents are never saved with
  the message. The empty element is removed before sending
  (`compose.onBeforeSend`) and whenever a saved draft is reopened. Error states
  map to chip buttons: `auth` → **Sign in** for that account, `config` and
  `permission` → **Settings**.
- **Toolbar button (convert all):** only the user's own visible text. Skips
  `blockquote[type=cite]`, `.moz-cite-prefix`, `.moz-forward-container` and
  hidden content. At most 20 links per click, 4 lookups at a time, with a
  confirmation above 3.
- **Isolation:** the compose script never receives tokens, accounts or the
  OAuth client. Only the background script talks to Google.
- **Format check:** `getComposeDetails` is read once per compose tab and only
  `isPlainText` is kept; if it can't be determined the add-on stays off.
- **No icon in the email:** the inserted link is text only. A remote image
  would be a third-party fetch, like a tracking pixel, and an embedded image
  shows up as an attachment for some recipients.

### Data disclosure

Because credentials leave the add-on, the manifest declares
`data_collection_permissions: { required: ["authenticationInfo"] }`. The README's
Privacy & security section opens with the matching data-disclosure table; keep
the two in sync when anything new is sent. An open question if the add-on is
ever submitted to addons.thunderbird.net: whether the file IDs taken from links
also need a category (`personalCommunications` or `websiteContent`).

## CI and releases

- `.github/workflows/build.yml` runs on every push to `main` and every pull
  request: `npm ci`, a check that `manifest.json` and `package.json` versions
  match, `npm test`, `npm run lint`, `npm run build`, and uploads the `.xpi` as
  a workflow artifact.
- `.github/workflows/autorelease.yml` runs when a `vX.Y` or `vX.Y.Z` tag is
  pushed. It checks that the tag matches the `manifest.json` version, runs the
  tests, builds the `.xpi`, and publishes a GitHub release with the `.xpi` plus
  `SHA256SUMS` and `MD5SUMS`.
- Dependabot keeps the GitHub Actions and npm versions up to date.

To cut a release:

```sh
# bump "version" in manifest.json, then sync package.json and the lockfile:
npm version --no-git-tag-version 1.0.1
git commit -am "Release 1.0.1"
git tag v1.0.1
git push origin main v1.0.1
```
