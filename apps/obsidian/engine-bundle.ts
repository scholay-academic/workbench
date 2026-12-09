/**
 * The engine bundle beside the plugin. A plugin installed from a release's
 * main.js, manifest.json and styles.css alone (by hand, or by BRAT) has no
 * engine. A release build writes into main.js the name, size and SHA-256 of
 * the engine bundle of its own version; the plugin downloads that bundle from
 * its release only when the person agrees, checks its digest before anything
 * is written, and unpacks it into its own folder. A plugin built from source
 * carries no digest: its engine is put beside it by the install script.
 *
 * This is the one thing the plugin does without the engine, since there is no
 * engine yet to ask. It writes only inside the plugin's own folder and only
 * the bundle's own names.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { readTar } from "../../packages/core/tar.ts";

/** What a release build states of its engine bundle (scripts/release.mjs). */
export type BundleInfo = { name: string; version: string; sha256: string; bytes: number };

declare const __SCHOLAY_ENGINE_BUNDLE__: BundleInfo | undefined;

/** The bundle this build of the plugin expects, or null for a build from source. */
export function expectedBundle(): BundleInfo | null {
  return typeof __SCHOLAY_ENGINE_BUNDLE__ === "undefined" ? null : __SCHOLAY_ENGINE_BUNDLE__;
}

/** The names a bundle may put into the plugin's folder; nothing else is written, so main.js, the manifest and the settings are never touched. */
export const bundleNames = ["engine.mjs", "shim.mjs", "engine-bundle.json", "package.json", "README.md", "LICENSE", "THIRD_PARTY.md", "bin", "templates", "profiles", "writing", "sources", "resources", "requirements"] as const;

/** Written beside the engine once a downloaded bundle is in place: a record of the download, not what decides the state. */
const installedMark = "engine-installed.json";
const previous = ".engine-previous";

export function bundleUrl(releases: string, info: BundleInfo) {
  return `${releases}/download/${info.version}/${info.name}`;
}

export type BundleState = "present" | "missing" | "other";

/**
 * Whether the engine beside the plugin is the one this build expects: present;
 * missing (no engine file); or other (an engine of another version, left by an
 * update that replaced main.js only). The bundle names its version in
 * engine-bundle.json, whether it was downloaded or unpacked from the release's
 * zip; a downloaded bundle's digest was checked before it was written, so the
 * version is what is compared. A mark left by an earlier download does not
 * decide it: the zip of a later release unpacked over the folder leaves the
 * mark of the earlier one behind.
 */
export function bundleState(pluginDir: string, expected: BundleInfo | null): BundleState {
  if (!fs.existsSync(path.join(pluginDir, "engine.mjs"))) return "missing";
  if (!expected) return "present";
  try {
    const stated = JSON.parse(fs.readFileSync(path.join(pluginDir, "engine-bundle.json"), "utf8"));
    return stated?.version === expected.version ? "present" : "other";
  } catch {
    return "other";
  }
}

/** Checks the downloaded bytes against the digest the plugin carries, then unpacks them into the plugin's folder. */
export function installBundle(pluginDir: string, expected: BundleInfo, bytes: Uint8Array, rename: (from: string, to: string) => void = fs.renameSync) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== expected.sha256)
    throw new BundleError(/* i18n */ "The downloaded engine's SHA-256 is not the one this plugin expects; nothing was written.", { expected: expected.sha256, found: sha256 });
  const entries = readTar(gunzipSync(bytes));
  for (const e of entries) {
    const top = e.path.split("/")[0];
    if (!(bundleNames as readonly string[]).includes(top))
      throw new BundleError(/* i18n */ "The engine bundle holds a name the plugin does not put beside itself; nothing was written.", { name: e.path });
  }
  // Unpacked first into a folder of its own; a failure there leaves the plugin's folder as it was.
  const staging = path.join(pluginDir, `.engine-${expected.version}.partial`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  for (const e of entries) {
    const to = path.join(staging, ...e.path.split("/"));
    if (e.type === "dir") fs.mkdirSync(to, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, e.data ?? new Uint8Array(), { mode: e.mode & 0o755 });
    }
  }
  // Then each name is moved into place, the earlier engine's name aside first. If a move fails (a file in use, a
  // permission), what was moved is moved back, so the folder holds the earlier engine whole, not a mix of two.
  // The earlier engine is kept in .engine-previous until the next download, which replaces it only once it is whole.
  const aside = path.join(pluginDir, `${previous}.partial`);
  fs.rmSync(aside, { recursive: true, force: true });
  fs.mkdirSync(aside, { recursive: true });
  const movedAside: string[] = [];
  const placed: string[] = [];
  try {
    for (const name of fs.readdirSync(staging)) {
      const at = path.join(pluginDir, name);
      if (fs.existsSync(at)) {
        rename(at, path.join(aside, name));
        movedAside.push(name);
      }
      rename(path.join(staging, name), at);
      placed.push(name);
    }
  } catch (e) {
    const left: string[] = [];
    for (const name of placed.reverse())
      try {
        rename(path.join(pluginDir, name), path.join(staging, name));
      } catch {
        left.push(name);
      }
    for (const name of movedAside.reverse())
      try {
        rename(path.join(aside, name), path.join(pluginDir, name));
      } catch {
        left.push(name);
      }
    const reason = e instanceof Error ? e.message : String(e);
    if (left.length)
      throw new BundleError(/* i18n */ "The engine could not be put in place, and the earlier engine could not be put back whole: {names}. Its files are in .engine-previous.partial in the plugin's folder.", { names: left.join(", "), reason });
    fs.rmSync(aside, { recursive: true, force: true });
    throw new BundleError(/* i18n */ "The engine could not be put in place ({reason}); the earlier engine was put back. Close every other vault that uses Scholay and try again.", { reason });
  }
  fs.rmSync(staging, { recursive: true, force: true });
  const kept = path.join(pluginDir, previous);
  fs.rmSync(kept, { recursive: true, force: true });
  if (movedAside.length) fs.renameSync(aside, kept);
  else fs.rmSync(aside, { recursive: true, force: true });
  fs.writeFileSync(path.join(pluginDir, installedMark), JSON.stringify({ version: expected.version, sha256, name: expected.name, installedAt: Date.now() }, null, 2));
  return { files: entries.filter((e) => e.type === "file").length };
}

/** A refusal said in English, translated by the plugin; detail names what was found. */
export class BundleError extends Error {
  constructor(message: string, readonly detail: Record<string, string>) {
    super(message);
  }
}
