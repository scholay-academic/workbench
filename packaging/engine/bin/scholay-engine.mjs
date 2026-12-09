#!/usr/bin/env node
// Starts Scholay's engine on a data folder, with the flag the Node it needs still asks for:
//   scholay-engine <data folder>
// Without a folder the engine opens the system's default data folder for Scholay Workbench.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const engine = fileURLToPath(new URL("../engine.mjs", import.meta.url));
const child = spawn(process.execPath, ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", engine, ...process.argv.slice(2)], { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
