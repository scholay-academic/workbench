# One citation rule, and asks a person can read

Status: **built, 2026-12-03,** on the user's go-ahead in chat. It follows decision 9 of `workspace-design.md`: what a person is asked is decided by the engine and the catalogue, and the Obsidian plugin only draws it.

## 1. A cited work is a record of the library

**What was wrong.** A thesis cited two works the library did not hold, and nothing stopped it:

- the build of a manuscript set in its own LaTeX checked each key against the hand-kept `references.bib` only (the Markdown build already asked the library);
- neither a proposal nor its acceptance looked at citations, so changes carrying the keys were accepted on 2026-12-02 and 2026-12-03 without a word;
- the keys came in with the history imported from the earlier app.

**The rule.** One rule says which record a key stands for (`packages/engine/manuscript/citations.ts`). It is now met in three places:

| Where | What happens |
| --- | --- |
| An assistant's write, edit or proposal during a turn (`TurnChanges.write`) | A citation it adds that stands for no record is refused, with the keys and how to add the works first. |
| A proposal made outside a turn, and the acceptance of any proposal or change set (`Manuscripts.propose`, `Manuscripts.decide`) | The same, against the files as they stand. A proposal recorded before the rule is refused at acceptance. |
| Every build, LaTeX and Markdown (`Outputs`) | A cited key without a record refuses the build; the LaTeX build still also needs the key in its bibliography, which typesets it. |

A work goes into the library before it is cited: `citations.addRecords` (an agent's `citations`, `add_records`) takes keys that nothing cites yet and makes each record from its bibliography entry, so the refusal's advice can be followed. A real Claude Code run on the trial copy on 2026-12-03 was refused, made the record, and then cited the work. Before this, the agent was stuck: it could not cite without a record, and add_records made records only for keys already cited.

"Adds" means: not cited anywhere in the manuscript before the change. A citation moved between chapters, or converted from LaTeX to Markdown, is not added. A person's own writing, taken in at a fixed point, is not refused (typing cannot be); the citation check lists the work as missing and the build refuses it.

**Not yet.** `references.bib` is still kept by hand beside the library; generating it from the records is a later step, to be tried on a copy, since the thesis's entries carry template markup (`\bttjapanesetext`).

## 2. Asks

**What was wrong** (met on 2026-12-03): an ask showed the operation's name and its input as JSON; after 50 seconds without an answer it counted as a no, silently, so an agent's work failed while the person was away; and every call of the same kind was asked again.

**Now:**

- Every operation of policy `confirm` declares `ask` in the catalogue: one English sentence, translated by the interface, and the things it names (paths, titles, keys, a DOI). A test holds every such operation an agent can reach to it. The plugin shows the sentence, the list, and the call itself folded under Details.
- After `SCHOLAY_ASK_MS` (50 s, since an agent's tool call may be cut off after about a minute) the agent is told that the person has not answered and nothing was done, and that the same call waits again. Nothing is taken as a no. The ask stays in the panel; an answer given later is kept, and the agent's next call of the same operation with the same fields takes it. The ledger records `waiting`.
- Allow for this conversation: a yes that covers the same operation for the rest of the turn or session. An acceptance (`manuscript.accept`, `changes.accept`) is asked each time.
- An ask that arrives while the panel is not in front of the person shows a notice.
- `sources.setPageOffset` is offered to an agent (`sources_prepare`, `page_offset`): reversible, free, recorded in the ledger.

Source: `tests/manuscript/citation-rule.test.ts`, `tests/assistant/outside.test.ts` (the last two tests), and the build tests in `tests/outputs/outputs.test.ts` and `tests/manuscript/convert.test.ts`.
