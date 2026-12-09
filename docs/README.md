# Design documents

`design/` holds the design this code was built from, written while it was built. Start with `rewrite-architecture-plan.md` (the architecture) and `workspace-design.md` (the guarantees and the object model; it wins where the plan differs).

They are working documents of one person's project and are published as they were written, with the names of private projects taken out. Numbers in them ("the thesis", "the papers") were measured on the author's own work.

Some of them point to documents that are not published: the milestone records (`docs/milestones/…`), the study of the earlier application's rules (`business-logic-distillation.md`), the measurements taken before the rewrite (`rewrite-r0-findings.md`) and the study of the earlier data (`obsidian-migration-research.md`). Those record the author's own data and the earlier, unpublished code base.

They were written before the source was laid out in `packages/` and `apps/`: where they say `core/`, `engine/` or `doors/`, read `packages/core/`, `packages/engine/` and `packages/engine/doors/` (the client is in `packages/protocol/`); `obsidian/` is `apps/obsidian/`.
