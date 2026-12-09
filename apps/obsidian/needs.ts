/**
 * What this plugin needs of the engine it connects to, stated once. The
 * plugin's version is the package's; it works with an engine of the same
 * minor version (for 0.x) and with door 1's protocol of the same major.
 */
import { packageVersion } from "../../packages/protocol/package-version.ts";
import { PROTOCOL_VERSION, type Needs } from "../../packages/protocol/version.ts";

export const pluginVersion: string = packageVersion;

const [major, minor] = pluginVersion.split(".");
const [protocolMajor] = PROTOCOL_VERSION.split(".");

export const pluginNeeds: Needs = {
  engine: `^${major}.${minor}.0`,
  protocol: `^${protocolMajor}.0.0`,
};

/** Where this plugin's releases are, each with the engine bundle of its version. */
export const releasesPage = "https://github.com/scholay-workbench/workbench-obsidian/releases";
