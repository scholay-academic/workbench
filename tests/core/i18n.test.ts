import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  resolveLocale,
  translate,
  translateCount,
} from "../../packages/core/i18n.ts";

test("the system language picks the first supported one", () => {
  assert.equal(resolveLocale("system", ["zh-Hans-CN", "en-US"]), "zh");
  assert.equal(resolveLocale("system", ["fr-FR", "ja-JP"]), "ja");
  assert.equal(resolveLocale("system", ["fr-FR"]), "en");
  assert.equal(resolveLocale("en", ["ja-JP"]), "en");
});

test("messages translate, fill placeholders and fall back to English", () => {
  assert.equal(translate("en", "{count} file", { count: 3 }), "3 file");
  assert.equal(translate("zh", "{count} files", { count: 3 }), "3 个文件");
  assert.equal(translate("ja", "Library"), "ライブラリ");
  assert.equal(
    translate("zh", "A message no catalog holds"),
    "A message no catalog holds",
  );
  assert.equal(
    translateCount("en", 1, "{count} work", "{count} works"),
    "1 work",
  );
  assert.equal(
    translateCount("en", 1200, "{count} work", "{count} works"),
    "1,200 works",
  );
  assert.equal(
    translateCount("zh", 2, "{count} work", "{count} works"),
    "2 篇文献",
  );
});

test("every interface message is translated in each catalog", () => {
  execFileSync("node", ["scripts/i18n-check.mjs"], {
    stdio: "pipe",
  });
});
