/*
 * Google Docs/Drive URL recognition. Classic script (no ES modules) so it can be loaded by
 * the background page, the compose script, the options page and Node tests.
 */
(function (root) {
  "use strict";

  const ID = "[A-Za-z0-9_-]{10,100}";
  const ID_RE = new RegExp(`^${ID}$`);

  // Optional account/domain prefixes Drive adds: /u/1, /a/example.com, /a/example.com/u/0
  const PREFIX = "(?:/a/[a-z0-9.-]+)?(?:/u/\\d+)?";

  // docs.google.com editors: /document/d/{id}[/...]. "/d/e/..." are published IDs and never match
  // because "e" is shorter than a file ID.
  const DOCS_TYPES = {
    document: "Doc",
    spreadsheets: "Sheet",
    presentation: "Slides",
    forms: "Form",
    drawings: "Drawing",
  };
  // Docs puts the account index after the type: /document/u/1/d/{id}; legacy domain prefix first.
  const DOCS_RE = new RegExp(
    `^(?:/a/[a-z0-9.-]+)?/(document|spreadsheets|presentation|forms|drawings)(?:/u/\\d+)?/d/(${ID})(?:/.*)?$`
  );
  const DRIVE_FILE_RE = new RegExp(`^${PREFIX}/file/d/(${ID})(?:/.*)?$`);
  const DRIVE_FOLDER_RE = new RegExp(`^${PREFIX}/drive(?:/u/\\d+)?/folders/(${ID})/?$`);
  const DRIVE_OPEN_RE = new RegExp(`^${PREFIX}/open$`);

  const HOSTS = ["docs.google.com", "drive.google.com"];

  /**
   * Parse a URL into a Google file reference, or null if it isn't one we can resolve.
   * Result: { url, id, type }
   *   url  – the normalised href; this is what gets looked up and inserted into the message
   *   type – "Doc" | "Sheet" | "Slides" | "Form" | "Drawing" | "File" | "Folder" (refined by the API)
   */
  function parseGoogleUrl(urlString) {
    const raw = String(urlString).trim();
    // Reject characters that different URL parsers treat differently (backslashes, whitespace,
    // control characters). Userinfo ("user@host") is rejected after parsing.
    if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
    let url;
    try {
      url = new URL(raw);
    } catch (e) {
      return null;
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port !== "") return null;
    // The authority as literally written must be exactly the host we check (no percent-encoding,
    // IDN tricks or explicit ports), followed by the path/query/fragment or the end.
    const authority = raw.slice("https://".length).split(/[/?#]/, 1)[0];
    if (raw.slice(0, 8).toLowerCase() !== "https://" || authority.toLowerCase() !== url.host) return null;
    if (!HOSTS.includes(url.hostname)) return null;

    const path = url.pathname;
    let m;
    if (url.hostname === "docs.google.com") {
      if ((m = path.match(DOCS_RE))) return { url: url.href, id: m[2], type: DOCS_TYPES[m[1]] };
      return null;
    }
    if ((m = path.match(DRIVE_FILE_RE))) return { url: url.href, id: m[1], type: "File" };
    if ((m = path.match(DRIVE_FOLDER_RE))) return { url: url.href, id: m[1], type: "Folder" };
    if (DRIVE_OPEN_RE.test(path)) {
      const id = url.searchParams.get("id");
      if (id && ID_RE.test(id)) return { url: url.href, id, type: "File" };
    }
    return null;
  }

  /** Friendly type name for a Drive MIME type. */
  function typeForMime(mimeType, fallback) {
    const map = {
      "application/vnd.google-apps.document": "Doc",
      "application/vnd.google-apps.spreadsheet": "Sheet",
      "application/vnd.google-apps.presentation": "Slides",
      "application/vnd.google-apps.form": "Form",
      "application/vnd.google-apps.drawing": "Drawing",
      "application/vnd.google-apps.folder": "Folder",
      "application/vnd.google-apps.shortcut": "Shortcut",
      "application/pdf": "PDF",
    };
    if (map[mimeType]) return map[mimeType];
    if (/^image\//.test(mimeType || "")) return "Image";
    if (/^video\//.test(mimeType || "")) return "Video";
    return fallback || "File";
  }

  /** Fill a "{title}" style template. Unknown placeholders are left as-is. */
  function formatTemplate(template, values) {
    return String(template)
      .replace(/\{(\w+)\}/g, (whole, name) =>
        Object.prototype.hasOwnProperty.call(values, name) && values[name] != null ? String(values[name]) : whole
      )
      .trim();
  }

  const api = { parseGoogleUrl, typeForMime, formatTemplate, HOSTS };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.GSLUrls = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
