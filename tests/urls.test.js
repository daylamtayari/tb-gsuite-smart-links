"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/urls.js");

const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy";

test("Docs editors", () => {
  const cases = {
    document: "Doc",
    spreadsheets: "Sheet",
    presentation: "Slides",
    forms: "Form",
    drawings: "Drawing",
  };
  for (const [seg, type] of Object.entries(cases)) {
    const r = U.parseGoogleUrl(`https://docs.google.com/${seg}/d/${ID}/edit`);
    assert.equal(r.id, ID, seg);
    assert.equal(r.type, type, seg);
  }
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/d/${ID}`).id, ID);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`).id, ID);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/u/1/d/${ID}/edit?usp=sharing`).id, ID);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/a/example.com/document/d/${ID}/edit`).id, ID);
});

test("Drive files and folders", () => {
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/file/d/${ID}/view?usp=sharing`).type, "File");
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/drive/folders/${ID}`).type, "Folder");
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/drive/u/0/folders/${ID}`).id, ID);
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/open?id=${ID}`).id, ID);
});

test("published, unrelated and loose paths are ignored", () => {
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/forms/d/e/${ID}/viewform`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/d/e/${ID}/pub`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/anything/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/x/file/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/drive/my-drive`), null);
  assert.equal(U.parseGoogleUrl(`https://drive.google.com/open?id=short`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/d/short/edit`), null);
  assert.equal(U.parseGoogleUrl(`https://www.google.com/document/d/${ID}`), null);
});

test("only exact Google hosts over HTTPS", () => {
  assert.equal(U.parseGoogleUrl(`http://docs.google.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com.evil.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://evil.docs.google.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com:443/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com:8443/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl("javascript:alert(1)"), null);
  assert.equal(U.parseGoogleUrl("not a url"), null);
});

test("parser-differential URLs are rejected", () => {
  assert.equal(U.parseGoogleUrl(`https://docs.google.com\\@evil.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://evil.com@docs.google.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com%2F@evil.com/document/d/${ID}`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/d/${ID}\tx`), null);
  assert.equal(U.parseGoogleUrl(`https://docs.google.com/document/d/${ID}\n`).id, ID); // surrounding whitespace trimmed
  assert.equal(
    U.parseGoogleUrl(`HTTPS://DOCS.google.com/document/d/${ID}/edit`).url,
    `https://docs.google.com/document/d/${ID}/edit`
  );
});

test("typeForMime and formatTemplate", () => {
  assert.equal(U.typeForMime("application/vnd.google-apps.spreadsheet"), "Sheet");
  assert.equal(U.typeForMime("application/pdf"), "PDF");
  assert.equal(U.typeForMime("image/png"), "Image");
  assert.equal(U.typeForMime("application/zip", "File"), "File");
  assert.equal(U.formatTemplate("{title}", { title: "Notes" }), "Notes");
  assert.equal(U.formatTemplate("{type}: {title}", { title: "Notes", type: "Doc" }), "Doc: Notes");
  assert.equal(U.formatTemplate("{title} {nope}", { title: "Notes" }), "Notes {nope}");
});
