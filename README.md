# GLink Smart Links for Thunderbird

Paste a Google Docs, Sheets, Slides, Forms, Drawings or Drive link while writing an email and
Thunderbird offers to turn it into a link showing the file name, like Google Docs smart chips:

```
https://docs.google.com/document/d/1AbC…/edit   →   Q3 planning notes
                                                    (linked to the doc)
```

Works with Thunderbird 128+ on Windows, macOS and Linux.

## Features

- **File names for pasted links.** Docs, Sheets, Slides, Forms, Drawings, Drive files and folders
  become links showing the file's name.
- **Multiple Google accounts**, such as work and personal, tried in order.
- **Convert existing links** in your own text with one click, skipping quoted mail and hidden content.
- **Read-only, metadata-only access.** The add-on can see file names and types, never file contents.
- **Your own OAuth client.** No credentials ship with the add-on, there is no server and no telemetry.

## Usage

- **Paste a link.** A chip appears under it showing the file name.
  - Press <kbd>Tab</kbd> or click **Convert** to replace the URL.
  - Press <kbd>Esc</kbd> or keep typing to leave it as is.
  - Press <kbd>Ctrl</kbd>+<kbd>Z</kbd> to undo a conversion.
- **Convert links already in your message.** Use this for links typed earlier or where you dismissed
  the chip: click **Smart links** in the compose toolbar.
  - It converts bare URLs and links whose text is the URL itself. Links with custom text are left alone.
  - Quoted replies, forwarded messages and hidden content are skipped (see [Security](#privacy--security)).
  - It handles up to 20 links per click and asks first when there are more than 3.

The inserted link is text only: no icon is added. An icon would mean either a remote image the
recipient's mail client fetches, or an attached image.

**Plain-text messages are ignored.** Plain text can't contain hyperlinks, so the add-on does
nothing in plain-text compose windows.

## Supported links

| Type | URL forms |
|---|---|
| Docs, Sheets, Slides, Forms, Drawings | `https://docs.google.com/{document,spreadsheets,presentation,forms,drawings}/d/<id>/…`, including `/u/<n>/` and legacy `/a/<domain>/` |
| Drive files | `https://drive.google.com/file/d/<id>/…`, `https://drive.google.com/open?id=<id>` |
| Drive folders | `https://drive.google.com/drive/folders/<id>`, `https://drive.google.com/drive/u/<n>/folders/<id>` |

Published and embedded links (`/d/e/…`, `/pub`) aren't converted, because they don't contain a
Drive file ID.

## Installation

1. Download the latest `tb-gsuite-smart-links-<version>.xpi` from the
   [Releases page](https://github.com/daylamtayari/tb-gsuite-smart-links/releases/latest).
2. In Thunderbird open ☰ ▸ **Add-ons and Themes**.
3. Click the gear icon ▸ **Install Add-on From File…** and pick the downloaded `.xpi`.
4. The settings page opens. Follow [Setup](#setup) below.

The `.xpi` is not signed by Mozilla. If Thunderbird refuses to install it, check
`xpinstall.signatures.required` in Settings ▸ General ▸ **Config Editor…**.

To update, install the newer `.xpi` the same way. Your settings and connected accounts are kept.

## Setup

Google has no personal API token that can read private file names, so the add-on signs in with
OAuth: the authorization-code flow with PKCE. You create your own OAuth client, so no credentials
ship with the add-on and nobody else's Google project is involved.

The settings page opens after installation. You can also reach it from
**Tools → Add-ons and Themes → GLink Smart Links → Options**.

1. **Create the OAuth client** in the [Google Cloud Console](https://console.cloud.google.com/):
   1. Create a project, or pick one. For a Google Workspace account, create it inside your
      organisation.
   2. **APIs & Services → Library:** enable the **Google Drive API**.
   3. **OAuth consent screen:**
      - Workspace account: choose **Internal**. No Google verification is needed.
      - Personal account: choose **External**, leave it in **Testing**, and add yourself as a test
        user. Google shows an "unverified app" warning at sign-in; that's expected for your own client.
        Google also expires sign-ins for apps in Testing after 7 days, so you'll click **Sign in**
        about once a week.
      - Add the scope `https://www.googleapis.com/auth/drive.metadata.readonly`.
   4. **Credentials → Create credentials → OAuth client ID**, type **Web application**. Under
      **Authorized redirect URIs**, add the URI shown on the settings page. It looks like
      `https://<id>.extensions.allizom.org/`.
2. **Paste the Client ID and Client secret** into settings. Google requires the secret for Web
   application clients even with PKCE. It's your own client's secret and stays in your
   Thunderbird profile.
3. **Click + Connect Google account** and sign in. Repeat for each account whose files you link
   to, e.g. work and personal. Accounts are tried in order.
4. Click **Save**.

Other settings:

| Setting | Options |
|---|---|
| Behaviour | Offer with a chip (default), convert automatically, or off |
| Link text | Default `{title}`. Also available: `{type}` (Doc, Sheet, Slides, Form, Folder, PDF, …) |

**Staying signed in.** Sign-in gives the add-on a refresh token for each account, so it can renew
the hour-long access tokens by itself, with no windows. If a refresh token stops working, the chip
shows a **Sign in** button. That happens if it's revoked, after 7 days for apps in Testing, or if
the OAuth client changes.

**Workspace admins** can block third-party OAuth apps. A client you create as **Internal** in
your organisation's own Cloud project avoids that.

## Privacy & security

**Data disclosure**

This add-on has no server, and the developer receives no data. To work, it sends the following
over HTTPS, and only to Google, under the OAuth client and accounts you set up:

| Data | Sent to | Why |
|---|---|---|
| Your sign-in, in Thunderbird's sign-in window | `accounts.google.com` | To connect an account |
| Your OAuth Client ID and secret, authorization codes, and refresh/access tokens | `oauth2.googleapis.com` | To get, renew and revoke access |
| Access tokens, and the file ID from each link you convert | `www.googleapis.com` (Drive API) | To look up the file name and confirm which account you connected |

Links are found by reading the message you're writing locally, in Thunderbird. Nothing else from
your messages, contacts or accounts is read or sent, and there is no telemetry. Because credentials
leave the add-on, the manifest declares the `authenticationInfo` data category. Thunderbird
versions with the built-in data-consent prompt show it when you install.

**Credentials**
- Only one scope is requested: `drive.metadata.readonly`. It allows reading file names and types,
  never file contents, and nothing can be changed.
- **Stored on disk, unencrypted in your Thunderbird profile like other add-on settings:**
  - your OAuth Client ID and secret
  - your account email addresses
  - one refresh token per account

  Anyone with a copy of your profile could use a refresh token to read your Drive file names until
  you revoke it.
- **Access tokens** are kept in session storage, which is memory only and never written to disk.
- **Where tokens go:** only to `https://www.googleapis.com` (Drive API) and
  `https://oauth2.googleapis.com` (token renewal and revocation), never to the pasted link's host.
- **Sign-in checks:** sign-in uses Thunderbird's built-in OAuth window with PKCE. The add-on also
  checks:
  - the redirect address and a random `state` value on return
  - that the granted scope is correct
  - that the account matches the one being re-authorised

  If any check fails, the new grant is revoked immediately.
- **Requests** omit cookies and never follow redirects.
- **The compose window** never sees tokens, accounts or the OAuth client. Only the add-on's
  background script talks to Google.
- **Revoking:** **Remove** next to an account revokes its access with Google. You can also remove
  the app at <https://myaccount.google.com/permissions>.

**What gets looked up**
- Only a URL you paste, or your own links when you click **Smart links**.
- Only exact `docs.google.com` and `drive.google.com` links over HTTPS are recognised.
- The toolbar button skips:
  - quoted replies, the "On … wrote:" line and inline-forwarded messages
  - hidden content: `display:none`, `visibility:hidden`, transparent, clipped, zero-size or tiny text

  So a received email with hidden links can't make the add-on look up file names and quote them
  back in your reply.
- Limitation: text coloured to match its background, e.g. white on white, isn't detected. Because
  quoted mail is skipped, such text can only come from something you wrote or pasted yourself.

**What gets inserted**
- File names are inserted as text, never as HTML.
- The link written into your email is the cleaned-up URL that was checked, not the raw pasted text.
- URLs that different parsers might read differently, e.g. containing `\`, `@`, encoded hosts or
  explicit ports, are ignored.

## Development

See [DEV.md](DEV.md) for running from source, tests, linting, building and project layout.

## License

Released into the public domain under [The Unlicense](LICENSE).

## AI Disclosure

This project was designed and tested by humans but all code was generated by Claude Fable 5.1 and Opus 5.5.
