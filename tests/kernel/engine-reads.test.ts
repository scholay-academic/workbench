import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/*
 * On Windows a read of a file the engine is replacing can fail as if the file were absent, and a read holding the
 * file open refuses the replace (docs/design/replacing-files.md). The engine coordinates the two in
 * packages/engine/kernel/files.ts, so every read, open and rename of a file elsewhere in the engine goes through it:
 * statReplaced, lstatReplaced, existsReplaced, readReplaced, readJson, withOpenReplaced, fileDigest, renameOver. A
 * line that has a reason to use fs directly (a file only written exclusively, a staging folder, a file another
 * process wrote) says so with "fs-direct:" on it or on the line above.
 */
const root = fileURLToPath(new URL("../../packages/engine/", import.meta.url));
// Files whose own work is fs: the coordination itself, the sandbox's staged copies, the served door's static
// interface files, and the MCP shim, which runs in another process and retries on its own.
const exempt = new Set(["kernel/files.ts", "outputs/sandbox.ts", "doors/served/server.ts", "doors/mcp/shim.mjs"]);
const direct = [
  /\b(?:fs|fsp)\.(?:stat|lstat|readFile|rename|open|createReadStream)\(/,
  /(?<![.\w])createReadStream\(/,
  /\b(?:fs\.)?(?:readFileSync|renameSync|statSync|lstatSync|openSync)\(/,
];
const writeOnly = /\.(?:open|openSync)\([^)]*"(?:wx|w|a)"/;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : files(path.join(dir, e.name))) : /\.(ts|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : [],
  );
}

test("the engine reads, opens and renames files only through kernel/files.ts", () => {
  const found: string[] = [];
  for (const file of files(root)) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (exempt.has(rel)) continue;
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (line.trim().startsWith("*") || line.trim().startsWith("//")) return;
      if (!direct.some((p) => p.test(line)) || writeOnly.test(line)) return;
      if (line.includes("fs-direct:") || lines[i - 1]?.includes("fs-direct:")) return;
      found.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, [], "use the coordinated reads of kernel/files.ts, or say why not with fs-direct:");
});
