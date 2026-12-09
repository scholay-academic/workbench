import { Notice, setIcon } from "obsidian";
import { inlineDiff } from "../../../packages/core/diff.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";

type Hunk = { index: number; start: number; removed: string[]; added: string[]; before: string[]; after: string[] };
type ReviewFile = { path: string; version: string; create: boolean; hunks: Hunk[]; removed: number; added: number; changedSince: boolean; outdated: "exists" | "gone" | "moved" | null };
type Review = { id: string; status: string; turn: string | null; running: boolean; createdAt: number; error?: string; files: ReviewFile[] };
type Choice = { path: string; hunks?: number[] }[];

export type ReviewOptions = {
  link: EngineLink;
  projectId: string;
  changeId: string;
  /** Opens a project file in the editor. */
  openFile: (rel: string) => void;
  /** Said when something was accepted or rejected, so the page around it can follow. */
  onChange?: () => void;
};

const outdatedText = (f: ReviewFile) =>
  f.outdated === "exists" ? t("A file now stands at this path") : f.outdated === "gone" ? t("The file is gone") : f.outdated === "moved" ? t("Changed since where these changes are") : "";

function counts(parent: HTMLElement, added: number, removed: number) {
  const el = parent.createSpan({ cls: "scholay-review-count" });
  if (added) el.createSpan({ cls: "is-added", text: `+${added}` });
  if (removed) el.createSpan({ cls: "is-removed", text: `−${removed}` });
  return el;
}

function iconButton(parent: HTMLElement, icon: string, label: string, act: () => void) {
  const b = parent.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
  setIcon(b, icon);
  b.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    act();
  };
  return b;
}

/** A button with an icon and a label; where the card is narrow only the icon shows, and the label stays as its name and tooltip. */
function labeledButton(parent: HTMLElement, icon: string, label: string, cta = false) {
  const b = parent.createEl("button", { cls: "scholay-review-button" + (cta ? " mod-cta" : ""), attr: { "aria-label": label } });
  setIcon(b.createSpan({ cls: "scholay-review-button-icon" }), icon);
  b.createSpan({ cls: "scholay-review-button-label", text: label });
  return b;
}

/** A hunk's lines: removed and added, a changed line as one line with its difference inside it, and a line of the text around it. */
function renderHunk(parent: HTMLElement, h: Hunk) {
  const lines = parent.createDiv({ cls: "scholay-review-lines" });
  const context = (text: string | undefined) => {
    if (text !== undefined && text.trim()) lines.createDiv({ cls: "scholay-review-line is-context", text });
  };
  context(h.before.at(-1));
  if (h.removed.length && h.removed.length === h.added.length && h.removed.length <= 8)
    h.removed.forEach((was, i) => {
      const line = lines.createDiv({ cls: "scholay-review-line is-changed scholay-diff-inline" });
      for (const part of inlineDiff(was, h.added[i])) line.createSpan({ cls: `is-${part.kind}`, text: part.text });
    });
  else {
    for (const l of h.removed) lines.createDiv({ cls: "scholay-review-line is-removed", text: l || " " });
    for (const l of h.added) lines.createDiv({ cls: "scholay-review-line is-added", text: l || " " });
  }
  context(h.after[0]);
}

/**
 * A hunk's added lines in a text box, to be rewritten before deciding: the
 * removed lines stay shown above it. Saving hands the text to the engine,
 * which rebuilds the file's text in the set; Escape or Cancel puts the hunk back.
 */
function editHunk(box: HTMLElement, h: Hunk, save: (text: string) => Promise<boolean>, cancel: () => void) {
  box.querySelector(".scholay-review-lines")?.remove();
  const form = box.createDiv({ cls: "scholay-review-edit" });
  const lines = form.createDiv({ cls: "scholay-review-lines" });
  if (h.before.at(-1)?.trim()) lines.createDiv({ cls: "scholay-review-line is-context", text: h.before.at(-1) });
  for (const l of h.removed) lines.createDiv({ cls: "scholay-review-line is-removed", text: l || " " });
  const area = form.createEl("textarea", { cls: "scholay-review-textarea", attr: { "aria-label": t("The new text of this change"), spellcheck: "false" } });
  area.value = h.added.join("\n");
  const fit = () => {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + 2}px`;
  };
  area.addEventListener("input", fit);
  const bar = form.createDiv({ cls: "scholay-review-edit-bar" });
  bar.createSpan({ cls: "scholay-meta", text: t("Saved in these changes, not in the file") });
  const cancelButton = labeledButton(bar, "x", t("Cancel"));
  const saveButton = labeledButton(bar, "check", t("Save"), true);
  let saving = false;
  const submit = async () => {
    if (saving) return;
    if (area.value === h.added.join("\n")) return cancel();
    saving = true;
    saveButton.disabled = cancelButton.disabled = true;
    if (!(await save(area.value))) {
      saving = false;
      saveButton.disabled = cancelButton.disabled = false;
    }
  };
  saveButton.onclick = () => void submit();
  cancelButton.onclick = () => cancel();
  area.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      cancel();
    } else if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      void submit();
    }
  });
  requestAnimationFrame(() => {
    fit();
    area.focus();
  });
}

/**
 * A change set to review (design, 4): each file with its hunks, lines
 * removed and added, and Accept or Reject for all of it, a file, or a hunk.
 * The engine writes what is accepted and drops what is rejected; the rest
 * stays open and is shown again.
 */
export async function renderChangeReview(el: HTMLElement, o: ReviewOptions): Promise<void> {
  const r = await o.link.call<Review>("changes.review", { projectId: o.projectId, changeId: o.changeId }).catch(() => null);
  el.empty();
  el.addClass("scholay-review");
  const head = el.createDiv({ cls: "scholay-chat-card-head" });
  const open = !!r && (r.status === "proposed" || r.status === "conflict") && r.files.length > 0;
  setIcon(head.createSpan(), open ? "git-pull-request" : "check-circle-2");
  if (!r || !r.files.length) {
    head.createSpan({ cls: "scholay-title", text: t("These changes are settled") });
    return;
  }
  // The title, the number of files and the counts give way (cut short, then hidden) before the buttons do.
  const summary = head.createDiv({ cls: "scholay-review-summary" });
  summary.createSpan({ cls: "scholay-title", text: open ? t("Changes to review") : t("Applied") });
  summary.createSpan({ cls: "scholay-meta", text: tc(r.files.length, "{count} file", "{count} files") });
  counts(summary, r.files.reduce((n, f) => n + f.added, 0), r.files.reduce((n, f) => n + f.removed, 0));

  let busy = false;
  const act = async (operation: "changes.accept" | "changes.reject", files?: Choice) => {
    if (busy) return;
    busy = true;
    el.addClass("is-busy");
    try {
      await o.link.call(operation, { projectId: o.projectId, changeId: o.changeId, ...(files ? { files } : {}) });
    } catch (e) {
      new Notice(tError(e), 8000);
    }
    busy = false;
    await renderChangeReview(el, o);
    o.onChange?.();
  };

  if (open) {
    const bar = head.createDiv({ cls: "scholay-review-head-actions" });
    labeledButton(bar, "check-check", t("Accept all"), true).onclick = () => void act("changes.accept");
    labeledButton(bar, "x", t("Reject all")).onclick = () => void act("changes.reject");
  }
  if (r.error) el.createDiv({ cls: "scholay-chat-note is-warning", text: r.error });

  for (const f of r.files) {
    const d = el.createEl("details", { cls: "scholay-review-file" + (f.outdated ? " is-outdated" : "") });
    if (r.files.length <= 3) d.setAttr("open", "");
    const summary = d.createEl("summary");
    setIcon(summary.createSpan({ cls: "scholay-review-chevron" }), "chevron-right");
    const name = summary.createEl("a", { cls: "scholay-review-path", text: f.path, href: "#", attr: { "aria-label": t("Open the file") } });
    name.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!f.create || !open) o.openFile(f.path);
    };
    if (f.create) summary.createSpan({ cls: "scholay-review-badge", text: t("new file") });
    counts(summary, f.added, f.removed);
    if (open) {
      const actions = summary.createSpan({ cls: "scholay-review-actions" });
      iconButton(actions, "check", t("Accept this file"), () => void act("changes.accept", [{ path: f.path }]));
      iconButton(actions, "x", t("Reject this file"), () => void act("changes.reject", [{ path: f.path }]));
    }
    if (f.outdated) d.createDiv({ cls: "scholay-chat-note is-warning", text: outdatedText(f) });
    else if (f.changedSince && open) d.createDiv({ cls: "scholay-meta", text: t("Changed since it was written here: what is accepted is placed in the file as it stands") });
    for (const h of f.hunks) {
      const box = d.createDiv({ cls: "scholay-review-hunk" });
      const hh = box.createDiv({ cls: "scholay-review-hunk-head" });
      hh.createSpan({ text: f.create ? t("New file") : t("Line {line}", { line: h.start + 1 }) });
      if (open && !f.outdated) {
        const edit = iconButton(hh, "pencil", r.running ? t("The assistant's turn is still running") : t("Edit this change"), () => {
          if (box.hasClass("is-editing")) return;
          box.addClass("is-editing");
          editHunk(
            box,
            h,
            async (text) => {
              try {
                await o.link.call("changes.revise", { projectId: o.projectId, changeId: o.changeId, path: f.path, version: f.version, hunk: h.index, text });
              } catch (e) {
                new Notice(tError(e), 8000);
                return false;
              }
              await renderChangeReview(el, o);
              o.onChange?.();
              return true;
            },
            () => {
              box.removeClass("is-editing");
              box.querySelector(".scholay-review-edit")?.remove();
              renderHunk(box, h);
            },
          );
        });
        edit.disabled = r.running;
      }
      if (open && f.hunks.length > 1) {
        iconButton(hh, "check", t("Accept this change"), () => void act("changes.accept", [{ path: f.path, hunks: [h.index] }]));
        iconButton(hh, "x", t("Reject this change"), () => void act("changes.reject", [{ path: f.path, hunks: [h.index] }]));
      }
      renderHunk(box, h);
    }
  }
}
