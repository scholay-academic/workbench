// Brought from tests/desktop/library-text.test.ts (scholay-desktop at pre-rewrite): the search-key test.
import test from "node:test";
import assert from "node:assert/strict";
import { searchKey, snippet } from "../../packages/core/search-key.ts";

test("search keys ignore spacing, case, width and line-end hyphenation", () => {
  assert.equal(searchKey("单 位 代 码").key, searchKey("单位代码").key);
  assert.equal(
    searchKey("Humid Environ-\n ment").key,
    searchKey("humid environment").key,
  );
  assert.equal(searchKey("ＡＢＣ　Stilt").key, "abcstilt");
  // A hyphen that is not at a line end is kept.
  assert.equal(searchKey("semi-infinite").key, "semi-infinite");
  const text =
    "Before.\nThe traditional stilt residential buildings in Dong villages.";
  assert.equal(
    snippet(text, "STILT residential", 10),
    "…aditional stilt residential buildings…",
  );
});

