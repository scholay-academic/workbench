// The tar archive an engine bundle is carried in.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readTar, safeEntryPath, writeTar } from "../../packages/core/tar.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

test("an archive reads back as it was written, long names included, and the same files make the same bytes", () => {
  const long = `resources/${"a".repeat(80)}/${"b".repeat(90)}.md`;
  const entries = [
    { path: "bin", type: "dir" as const, mode: 0o755 },
    { path: "bin/run.mjs", type: "file" as const, mode: 0o755, data: bytes("#!/usr/bin/env node\n") },
    { path: "empty.txt", type: "file" as const, mode: 0o644, data: new Uint8Array() },
    { path: long, type: "file" as const, mode: 0o644, data: bytes("x".repeat(1500)) },
  ];
  const tar = writeTar(entries);
  assert.equal(tar.length % 512, 0);
  assert.deepEqual(writeTar(entries), tar);
  const back = readTar(tar);
  assert.deepEqual(back.map((e) => [e.path, e.type, e.mode, e.data?.length]), [
    ["bin", "dir", 0o755, undefined],
    ["bin/run.mjs", "file", 0o755, 20],
    ["empty.txt", "file", 0o644, 0],
    [long, "file", 0o644, 1500],
  ]);
});

test("the system's tar reads what is written", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-tar-"));
  try {
    const file = path.join(dir, "a.tar");
    fs.writeFileSync(file, writeTar([{ path: "x/y.txt", type: "file", mode: 0o644, data: bytes("hello") }]));
    assert.match(execFileSync("tar", ["-tf", file], { encoding: "utf8" }), /x\/y\.txt/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("names that would leave the folder are refused, written or read", () => {
  for (const bad of ["../x", "/etc/passwd", "a/../../b", "a/./b", "C:/x", "a\\b", ""]) assert.equal(safeEntryPath(bad), false, bad);
  assert.ok(safeEntryPath("a/b.txt") && safeEntryPath("templates/"));
  assert.throws(() => writeTar([{ path: "../x", type: "file", mode: 0o644, data: bytes("") }]));
  // An archive whose name was made to leave, with a right checksum, is still refused.
  const tar = writeTar([{ path: "xx/evil", type: "file", mode: 0o644, data: bytes("x") }]);
  tar.set(new TextEncoder().encode("../evil"), 0);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : tar[i];
  tar.set(new TextEncoder().encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);
  assert.throws(() => readTar(tar), /leaves the folder/);
});

test("a header whose checksum is wrong, or a link, is refused", () => {
  const tar = writeTar([{ path: "a.txt", type: "file", mode: 0o644, data: bytes("a") }]);
  const broken = tar.slice();
  broken[0] = "b".charCodeAt(0);
  assert.throws(() => readTar(broken), /checksum/);
  const link = tar.slice();
  link[156] = "2".charCodeAt(0);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : link[i];
  link.set(new TextEncoder().encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);
  assert.throws(() => readTar(link), /not a file or a folder/);
});
