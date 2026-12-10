/**
 * The host functions the command answers for the engine (plan, 4.3). A confirmation is asked on a terminal, or
 * given in advance with --yes; with neither, the command does not offer it, and the engine refuses what needs it
 * in its own words. A folder or file to show is printed. File pickers are not offered: the engine says so.
 */
import readline from "node:readline/promises";
import type { HostHandlers } from "../../packages/protocol/client.ts";
import { t } from "./i18n.ts";

export type HostOptions = {
  yes: boolean;
  /** Whether a person can answer: stdin and stderr are terminals. */
  interactive: boolean;
  /** Where messages for the person go; stdout stays for results when --json is asked. */
  say: (line: string) => void;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** Told of each answer to a confirmation, so that a no is not reported as success. */
  answered?: (yes: boolean) => void;
};

type ConfirmParams = { message: string; detail?: string; vars?: Record<string, string>; action?: string };

export function hostFunctions(options: HostOptions): HostHandlers {
  const host: HostHandlers = {
    reveal(p: { path: string }) {
      options.say(t("Shown: {path}", { path: p.path }));
      return true;
    },
  };
  if (options.yes)
    host.confirm = (p: ConfirmParams) => {
      options.say(t("Confirmed with --yes: {message}", { message: t(p.message, p.vars) }));
      return true;
    };
  else if (options.interactive)
    host.confirm = async (p: ConfirmParams) => {
      const rl = readline.createInterface({ input: options.input ?? process.stdin, output: options.output ?? process.stderr });
      try {
        const lines = [t(p.message, p.vars), ...(p.detail ? [t(p.detail, p.vars)] : [])];
        const answer = await rl.question(`${lines.join("\n")}\n${t("{action}? [y/N]", { action: t(p.action ?? "OK") })} `);
        const yes = /^(y|yes)$/i.test(answer.trim());
        options.answered?.(yes);
        return yes;
      } finally {
        rl.close();
      }
    };
  return host;
}
