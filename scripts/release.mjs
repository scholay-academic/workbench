// Builds a release: the engine bundle and the plugin of the package's version, into release/<version>/.
//   npm run release            (builds first with npm run build)
//   npm run release -- --no-build   (uses what dist/plugin holds)
// A release is built from the public tree. In a tree that holds more than the public one (it has a list of what
// the public tree leaves out), it is refused; --private builds it anyway into release/<version>-private/, never to
// be uploaded.
// dist/plugin keeps the plugin built from source: the release's plugin, which carries the bundle's digest, is built
// straight into the release folder.
//
// What it writes, each file named with the version:
//   engine/                                    the engine bundle as a folder, laid out as an npm package
//   scholay-workbench-engine-<v>.tar.gz        that folder as a tar archive, made byte for byte the same from the same files
//   scholay-workbench-engine-<v>.tgz           the same folder packed by npm pack (not published)
//   main.js, manifest.json, styles.css         the plugin, whose main.js carries the bundle's name, size and SHA-256
//   scholay-workbench-<v>.zip                  the plugin with its engine, as one folder to put into a vault
//   SHA256SUMS                                 the digest of each file above, as sha256sum writes them
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { writeTar } from "../packages/core/tar.ts";
import { PROTOCOL_VERSION } from "../packages/protocol/version.ts";

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const version = pkg.version;
const manifest = JSON.parse(fs.readFileSync("apps/obsidian/manifest.json", "utf8"));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (manifest.version !== version) fail(`apps/obsidian/manifest.json says ${manifest.version}, package.json ${version}: make them the same first`);
const privateTree = fs.existsSync("packaging/public/exclude.txt");
const allowPrivate = process.argv.includes("--private");
if (privateTree && !allowPrivate)
  fail("This tree holds more than the public one: build a release from the public tree, or pass --private for files that are never uploaded.");
const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : "";
if (tag && tag !== `v${version}`) fail(`The tag ${tag} is not v${version}, the package's version`);

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args, env = {}, cwd = ".") => execFileSync(cmd, args, { stdio: "inherit", cwd, env: { ...process.env, ...env } });
if (!process.argv.includes("--no-build")) run(npm, ["run", "build"]);

const dist = "dist/plugin";
const out = path.join("release", privateTree ? `${version}-private` : version);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// The engine bundle: what dist/plugin holds for the engine, and what an npm package of it needs.
const engineDir = path.join(out, "engine");
fs.mkdirSync(engineDir);
for (const f of ["engine.mjs", "shim.mjs"]) fs.copyFileSync(path.join(dist, f), path.join(engineDir, f));
for (const d of ["templates", "profiles", "writing", "sources", "resources", "requirements", "windows-sandbox"])
  fs.cpSync(path.join(dist, d), path.join(engineDir, d), { recursive: true, filter: (s) => !s.endsWith(".DS_Store") && !s.includes("__pycache__") });
fs.cpSync("packaging/engine/bin", path.join(engineDir, "bin"), { recursive: true });
fs.copyFileSync("packaging/engine/README.md", path.join(engineDir, "README.md"));
fs.copyFileSync("LICENSE", path.join(engineDir, "LICENSE"));
fs.copyFileSync("THIRD_PARTY.md", path.join(engineDir, "THIRD_PARTY.md"));
const bundleName = `scholay-workbench-engine-${version}.tar.gz`;
fs.writeFileSync(
  path.join(engineDir, "engine-bundle.json"),
  JSON.stringify({ name: bundleName, version, protocol: PROTOCOL_VERSION, node: pkg.engines.node }, null, 2) + "\n",
);
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
fs.writeFileSync(
  path.join(engineDir, "package.json"),
  JSON.stringify(
    {
      name: "@scholay-workbench/engine",
      version,
      description: "The engine of Scholay Workbench, built into one Node program with what it reads at run time",
      license: pkg.license,
      repository: pkg.repository,
      homepage: "https://github.com/scholay-workbench/workbench",
      type: "module",
      engines: pkg.engines,
      bin: { "scholay-engine": "bin/scholay-engine.mjs" },
      exports: { "./package.json": "./package.json", "./engine-bundle.json": "./engine-bundle.json" },
      files: ["engine.mjs", "shim.mjs", "engine-bundle.json", "bin/", "templates/", "profiles/", "writing/", "sources/", "resources/", "requirements/", "windows-sandbox/", "THIRD_PARTY.md"],
      scholay: { protocol: PROTOCOL_VERSION },
      publishConfig: { access: "public" },
    },
    null,
    2,
  ) + "\n",
);

// The bundle as a tar archive: sorted names, times 0, no owner; executables keep their bit.
const entries = files(engineDir).map((rel) => {
  const full = path.join(engineDir, rel);
  const stat = fs.statSync(full);
  const name = rel.split(path.sep).join("/");
  return stat.isDirectory()
    ? { path: name, type: "dir", mode: 0o755 }
    : { path: name, type: "file", mode: stat.mode & 0o111 ? 0o755 : 0o644, data: fs.readFileSync(full) };
});
const bundleBytes = gzipSync(writeTar(entries), { level: 9 });
fs.writeFileSync(path.join(out, bundleName), bundleBytes);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const bundle = { name: bundleName, version, sha256: digest(bundleBytes), bytes: bundleBytes.length };

// The plugin, built again into the release folder with the bundle it downloads when it was installed without it.
run(process.execPath, ["scripts/build.mjs", "plugin"], { SCHOLAY_ENGINE_BUNDLE: JSON.stringify(bundle), SCHOLAY_PLUGIN_OUT: out });
if (fs.existsSync(path.join(dist, "main.js")) && fs.readFileSync(path.join(dist, "main.js"), "utf8").includes(bundle.sha256))
  fail("dist/plugin/main.js carries the bundle's digest; it must stay the plugin built from source");
const built = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
if (built.version !== version) fail(`The built manifest says ${built.version}, not ${version}`);
if (!fs.readFileSync(path.join(out, "main.js"), "utf8").includes(bundle.sha256)) fail("The built main.js does not carry the bundle's digest");

// The plugin with its engine, as the folder a vault holds under .obsidian/plugins. Sorted names and one fixed
// time (in UTC), so the same files give the same zip.
const zipName = `scholay-workbench-${version}.zip`;
const stage = path.join(out, ".zip");
fs.rmSync(stage, { recursive: true, force: true });
const folder = path.join(stage, manifest.id);
fs.cpSync(engineDir, folder, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) fs.copyFileSync(path.join(out, f), path.join(folder, f));
const fixed = new Date("2000-01-01T00:00:00Z");
const zipped = [manifest.id, ...files(folder).map((rel) => path.join(manifest.id, rel))].sort();
for (const rel of zipped) fs.utimesSync(path.join(stage, rel), fixed, fixed);
execFileSync("zip", ["-X", "-D", "-q", path.resolve(out, zipName), "-@"], {
  cwd: stage,
  input: zipped.filter((rel) => fs.statSync(path.join(stage, rel)).isFile()).join("\n") + "\n",
  env: { ...process.env, TZ: "UTC" },
});
fs.rmSync(stage, { recursive: true, force: true });

// The npm package, packed and not published.
const packed = execFileSync(npm, ["pack", path.resolve(engineDir), "--pack-destination", path.resolve(out), "--ignore-scripts", "--json"], { encoding: "utf8" });
const tgz = JSON.parse(packed)[0].filename.replace(/^@/, "").replace("/", "-");

const assets = ["main.js", "manifest.json", "styles.css", bundleName, zipName, tgz];
for (const a of assets) if (!fs.existsSync(path.join(out, a))) fail(`Not written: ${a}`);
const sums = assets.map((a) => `${digest(fs.readFileSync(path.join(out, a)))}  ${a}`).join("\n") + "\n";
fs.writeFileSync(path.join(out, "SHA256SUMS"), sums);
fs.writeFileSync(path.join(out, "assets.txt"), [...assets, "SHA256SUMS"].join("\n") + "\n");

if (privateTree) console.warn(`\nBuilt from the private tree into ${out}: these files hold what the public export leaves out. Do not upload them.`);
console.log(`\nrelease ${version} (protocol ${PROTOCOL_VERSION}) in ${out}:`);
for (const a of [...assets, "SHA256SUMS"]) console.log(`  ${a}  ${fs.statSync(path.join(out, a)).size} bytes`);
