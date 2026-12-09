/**
 * The package's version, which is the engine's and the plugin's. Read here
 * from package.json when run from source; a build (scripts/build.mjs) puts
 * the version alone in place of this module, so a bundle holds nothing else
 * of package.json.
 */
import pkg from "../../package.json" with { type: "json" };

export const packageVersion: string = pkg.version;
