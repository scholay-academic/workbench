import test from "node:test";
import assert from "node:assert/strict";
import { LinkRuleError, checkPin, normalizeUrl, pinFrom, pinnedUrl, titleFromUrl } from "../../packages/core/web-links.ts";

test("only http(s) addresses without credentials are accepted", () => {
  assert.equal(normalizeUrl("  https://example.com/a?b=1#c "), "https://example.com/a?b=1#c");
  for (const bad of ["example.com", "ftp://example.com/x", "file:///etc/passwd", "javascript:alert(1)"])
    assert.throws(() => normalizeUrl(bad), LinkRuleError, bad);
  assert.throws(() => normalizeUrl("https://me:secret@example.com/"), /user name or password/);
  assert.throws(() => normalizeUrl("https://example.com/api?access_token=abc"), /token or key/);
  assert.throws(() => normalizeUrl("https://example.com/api?KEY=abc"), /token or key/);
});

test("a pin is checked by its kind", () => {
  assert.deepEqual(checkPin({ kind: "commit", value: " A1B2C3D " }), { kind: "commit", value: "a1b2c3d" });
  assert.throws(() => checkPin({ kind: "commit", value: "main" }), /hexadecimal/);
  assert.throws(() => checkPin({ kind: "date", value: "3 Dec" }), /YYYY-MM-DD/);
  assert.throws(() => checkPin({ kind: "tag", value: "  " }), /needs a value/);
  assert.deepEqual(checkPin({ kind: "version", value: "v2.1" }), { kind: "version", value: "v2.1" });
});

test("on a known code host a commit or tag gives the address of that version; elsewhere the address is kept", () => {
  const c = { kind: "commit" as const, value: "a1b2c3d" };
  assert.deepEqual(pinnedUrl("https://github.com/o/r", c), { url: "https://github.com/o/r/tree/a1b2c3d", exact: true });
  assert.deepEqual(pinnedUrl("https://github.com/o/r.git", c), { url: "https://github.com/o/r/tree/a1b2c3d", exact: true });
  assert.deepEqual(pinnedUrl("https://github.com/o/r/blob/main/src/app.ts", c), { url: "https://github.com/o/r/blob/a1b2c3d/src/app.ts", exact: true });
  assert.deepEqual(pinnedUrl("https://gitlab.com/o/r/-/tree/main/docs", { kind: "tag", value: "v1" }), { url: "https://gitlab.com/o/r/-/tree/v1/docs", exact: true });
  assert.deepEqual(pinnedUrl("https://gitee.com/o/r", { kind: "tag", value: "v1" }), { url: "https://gitee.com/o/r/tree/v1", exact: true });
  // An issue page, another host, or a version or date pin: kept as given, not exact.
  assert.equal(pinnedUrl("https://github.com/o/r/issues/3", c).exact, false);
  assert.deepEqual(pinnedUrl("https://scholay.com/pricing", c), { url: "https://scholay.com/pricing", exact: false });
  assert.deepEqual(pinnedUrl("https://github.com/o/r", { kind: "date", value: "2026-12-03" }), { url: "https://github.com/o/r", exact: false });
  assert.deepEqual(pinnedUrl("https://github.com/o/r"), { url: "https://github.com/o/r", exact: false });
});

test("a title is made from host and path", () => {
  assert.equal(titleFromUrl("https://www.github.com/o/r/"), "github.com/o/r");
  assert.equal(titleFromUrl("https://scholay.com/"), "scholay.com");
});

test("a typed version is read by its shape", () => {
  assert.deepEqual(pinFrom("a1b2c3d", "https://github.com/o/r"), { kind: "commit", value: "a1b2c3d" });
  assert.deepEqual(pinFrom("2026-12-03", "https://scholay.com/"), { kind: "date", value: "2026-12-03" });
  assert.deepEqual(pinFrom("v1.2", "https://github.com/o/r"), { kind: "tag", value: "v1.2" });
  assert.deepEqual(pinFrom("v1.2", "https://scholay.com/"), { kind: "version", value: "v1.2" });
  assert.equal(pinFrom("  ", "https://scholay.com/"), undefined);
});
