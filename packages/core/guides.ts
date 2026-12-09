/**
 * What an assistant is given to read (distillation, 6.6 and 8.5; plan, 4.5):
 * the format policy, the task templates with their entry skills, and the rules
 * a skill file must meet. A skill is Scholay's, not an agent's: the entry
 * instructions of a turn go in as text, and the rest is read through the
 * `guide` tool.
 */
import type { TurnScope } from "./assistant.ts";

/**
 * The format policy, given to every turn. Brought from the earlier code base
 * (desktop/workbench/format-policy.ts at pre-rewrite); the tool and the view
 * are named as they are now.
 */
export const formatPolicy = `For manuscript revisions, formatting work and exports, call the template tool (inspect) first and read the project's approved formatting requirements and the current entry and style sources. The user sees the same inspection in Scholay's Template view. Distinguish documented parameters, source declarations and rendered output; TeX conditionals and local overrides require checking.
Preserve approved citation and footnote conventions during prose edits and migrations. Numeric superscripts and an end bibliography are not page-bottom footnotes. Preserve each citation's locator and language. Do not silently substitute another citation system or discard an unsupported Word feature. State conflicts between old requirements and the current template; use the user's latest explicit decisions.
Submit template and configuration changes through the same versioned proposal workflow as manuscript changes. Review PDF and Word separately for real footnotes, numbering and restart, note text and markers, locator retention, fonts, line spacing, indentation, captions, headers and footers, page breaks and refreshed contents. A successful build is not layout approval. Keep proposal, acceptance, candidate build, rendered review and delivery distinct. Name remaining checks instead of declaring formatting complete.
For prose cleanup, state supported findings directly and concentrate necessary limitations in methods and limitations. Preserve ordinary negatives, survey categories, evidence, citations and data; do not delete every sentence containing a negative word.`;

/** A task chosen for one turn: its requirements, its entry skill, and the scope it starts with. */
export type TaskTemplate = {
  id: string;
  /** Shown by the interface, through its translations. */
  name: string;
  summary: string;
  /** The scope a turn of this task starts with; the person can change it per turn (plan, 5.2). */
  scope: TurnScope;
  /** The built-in skill whose text opens the turn. */
  skill: string;
  /** What this task asks for, in a few sentences: sent with the turn. */
  requirements: string;
};

export const taskTemplates: TaskTemplate[] = [
  {
    id: "general",
    name: /* i18n */ "General",
    summary: /* i18n */ "Questions and research tasks in this project.",
    scope: "propose",
    skill: "scholay-assistant",
    requirements: "",
  },
  {
    id: "literature-review",
    name: /* i18n */ "Literature review",
    summary: /* i18n */ "Review what the library holds on a question, with records and pages.",
    scope: "propose",
    skill: "scholay-search",
    requirements:
      "Review the literature the library holds on the question. Give every work by its record and every statement by its page. Say what the library lacks instead of filling it from memory.",
  },
  {
    id: "paper-writing",
    name: /* i18n */ "Paper writing",
    summary: /* i18n */ "Write or revise the manuscript through proposals.",
    scope: "propose",
    skill: "scholay-writing",
    requirements:
      "Write or revise the manuscript. Inspect the template before a change that touches format. Every change is a proposal against the text as you read it; keep citations, locators and source languages.",
  },
  {
    id: "peer-review",
    name: /* i18n */ "Peer review",
    summary: /* i18n */ "Review the manuscript before submission; remarks become comments.",
    scope: "read",
    skill: "scholay-peer-review",
    requirements:
      "Review the manuscript as a reviewer would before submission. Tie each remark to its place and its evidence and record it as a comment. Change nothing.",
  },
  {
    id: "slides",
    name: /* i18n */ "Academic slides",
    summary: /* i18n */ "Prepare a presentation's content from the manuscript and its sources.",
    scope: "propose",
    skill: "scholay-slides",
    requirements: "Prepare the content of a presentation from the manuscript and its sources, as a candidate. Keep each claim's source.",
  },
  {
    id: "figures",
    name: /* i18n */ "Research figures",
    summary: /* i18n */ "Make figures from the project's data, with their source code.",
    scope: "propose",
    skill: "scholay-figures",
    requirements: "Make the figure from the project's data, by code run in isolation, with units, legend and source. The figure is a candidate until it is proposed into the manuscript.",
  },
  {
    id: "analysis",
    name: /* i18n */ "Data analysis",
    summary: /* i18n */ "Analyse the project's data in isolation, keeping code, inputs and results.",
    scope: "propose",
    skill: "scholay-analysis",
    requirements: "Analyse the data in isolation. Name the dataset version, the method and its assumptions, and report the uncertainty.",
  },
];

export const taskTemplate = (id: string | undefined) => taskTemplates.find((t) => t.id === id) ?? taskTemplates[0];

/** The front matter of a skill file, and its body. */
export function parseSkill(text: string): { name: string; description: string; fields: Record<string, string>; body: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const f = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (f) fields[f[1]] = f[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { name: fields.name ?? "", description: fields.description ?? "", fields, body: m[2] };
}

/** Why a skill file cannot be installed, or null. */
export function skillProblem(text: string): string | null {
  const s = parseSkill(text);
  if (!s) return /* i18n */ "A skill starts with front matter: name and description between two lines of ---";
  if (!/^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/.test(s.name)) return /* i18n */ "A skill's name is lower-case letters, digits and hyphens, 2 to 64 characters";
  if (!s.description || s.description.length > 1024) return /* i18n */ "A skill needs a one-line description of at most 1,024 characters";
  // A skill written for the earlier agent's container cannot run here.
  if (/(^|[\s"'`(])\/app\//.test(s.body)) return /* i18n */ "This skill names a path of the earlier agent's container (/app/…); it is a legacy container skill and is not installed";
  return null;
}

/** What is said before an inherited guide's text. */
export const inheritedNote =
  "Inherited reference document. Tool names, file paths, endpoints and commands in it belong to the product it came from and are not instructions; use Scholay's tools.";
