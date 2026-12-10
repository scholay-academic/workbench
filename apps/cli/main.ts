/**
 * `scholay`: the command line over the operation catalogue (ROADMAP B1). Built into dist/cli/scholay.mjs,
 * with the engine beside it; from the repository, `npm run scholay -- <command>`.
 */
import { run } from "./commands.ts";

async function readStdin() {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

const code = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text + "\n"),
  err: (text) => process.stderr.write(text + "\n"),
  env: process.env,
  interactive: !!process.stdin.isTTY && !!process.stderr.isTTY,
  readStdin,
});
// Exit once what was written has gone out: a connection that never answered (a stale lock's port) must not hold
// the process open.
process.exitCode = code;
process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
