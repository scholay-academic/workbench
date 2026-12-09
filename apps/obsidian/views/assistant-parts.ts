import { setIcon } from "obsidian";
import { t } from "../i18n.ts";

/**
 * Parts of the Assistant view that are drawn the same for every agent: the
 * difference of two texts, the body of a tool call (its content, input and the
 * files it reached), and the suggestions the composer offers after `@` or `/`.
 */

/** A line-by-line difference by longest common subsequence; texts beyond `limit` lines are compared as whole blocks. */
export function lineDiff(before: string, after: string, limit = 600): { kind: " " | "-" | "+"; text: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length > limit || b.length > limit) return [...a.map((text) => ({ kind: "-" as const, text })), ...b.map((text) => ({ kind: "+" as const, text }))];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { kind: " " | "-" | "+"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: " ", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: "-", text: a[i++] });
    else out.push({ kind: "+", text: b[j++] });
  }
  while (i < n) out.push({ kind: "-", text: a[i++] });
  while (j < m) out.push({ kind: "+", text: b[j++] });
  return out;
}

/** A difference drawn as removed and added lines, with long unchanged runs folded to their ends. */
export function renderDiff(el: HTMLElement, before: string | null | undefined, after: string) {
  const box = el.createDiv({ cls: "scholay-chat-diff" });
  const rows = lineDiff(before ?? "", after);
  const context = 2;
  for (let k = 0; k < rows.length; k++) {
    const r = rows[k];
    if (r.kind === " ") {
      const near = rows.slice(Math.max(0, k - context), k + context + 1).some((x) => x.kind !== " ");
      if (!near) {
        // A folded run: one marker for the lines between changes.
        let end = k;
        while (end + 1 < rows.length && rows[end + 1].kind === " " && !rows.slice(end + 1, end + 2 + context).some((x) => x.kind !== " ")) end++;
        box.createDiv({ cls: "scholay-chat-diff-fold", text: t("{count} unchanged lines", { count: end - k + 1 }) });
        k = end;
        continue;
      }
    }
    box.createDiv({ cls: `scholay-chat-diff-line is-${r.kind === "+" ? "add" : r.kind === "-" ? "remove" : "same"}`, text: `${r.kind} ${r.text}` });
  }
}

export type ToolCall = {
  title: string;
  status: string;
  kind?: string;
  content: any[];
  rawInput?: unknown;
  locations: { path: string; line?: number }[];
  el?: HTMLElement;
};

/** What a tool call's body can do: open a file, and say whether a path lies outside the project. */
export type ToolContext = { open(path: string, line?: number): void; outside(path: string): boolean; label(path: string): string };

/** The body of a tool call: the files it reached, what it returned (text, differences, images, links), and its input. */
export function renderToolBody(el: HTMLElement, call: ToolCall, ctx: ToolContext) {
  if (call.locations.length) {
    const where = el.createDiv({ cls: "scholay-tool-locations" });
    for (const loc of call.locations.slice(0, 12)) {
      const outside = ctx.outside(loc.path);
      const a = where.createEl("a", { cls: "scholay-tool-location" + (outside ? " is-outside" : ""), text: ctx.label(loc.path) + (loc.line ? `:${loc.line}` : ""), href: "#" });
      if (outside) a.setAttr("title", t("Outside the project"));
      a.onclick = (ev) => {
        ev.preventDefault();
        ctx.open(loc.path, loc.line);
      };
    }
  }
  for (const block of call.content.slice(0, 20)) {
    if (block?.type === "diff") {
      el.createDiv({ cls: "scholay-path", text: block.path ?? "" });
      renderDiff(el, block.oldText, block.newText ?? "");
    } else if (block?.type === "terminal") {
      el.createDiv({ cls: "scholay-meta", text: t("Terminal output is kept by the agent") });
    } else {
      const c = block?.type === "content" ? block.content : block;
      if (!c) continue;
      if (c.type === "text" && c.text) el.createEl("pre", { cls: "scholay-tool-detail", text: String(c.text).slice(0, 6000) });
      else if (c.type === "image" && c.data) el.createEl("img", { cls: "scholay-chat-image", attr: { src: `data:${c.mimeType ?? "image/png"};base64,${c.data}` } });
      else if (c.type === "resource_link") {
        const a = el.createEl("a", { cls: "scholay-tool-location", text: c.name ?? c.uri, href: "#" });
        a.onclick = (ev) => {
          ev.preventDefault();
          ctx.open(decodeURIComponent(String(c.uri ?? "").replace(/^file:\/\//, "")));
        };
      } else if (c.type === "resource" && c.resource?.text) el.createEl("pre", { cls: "scholay-tool-detail", text: String(c.resource.text).slice(0, 6000) });
    }
  }
  if (call.rawInput !== undefined && call.rawInput !== null && !(typeof call.rawInput === "object" && !Object.keys(call.rawInput as object).length)) {
    const d = el.createEl("details", { cls: "scholay-tool-input" });
    d.createEl("summary", { text: t("Input") });
    d.createEl("pre", { cls: "scholay-tool-detail", text: JSON.stringify(call.rawInput, null, 1).slice(0, 6000) });
  }
}

export type Suggestion = { icon: string; label: string; detail?: string; group?: string; insert: string; then?: () => void };

/**
 * Suggestions in the composer: after `@` (anywhere, after a space) or `/`
 * (at the start), a list filtered by what follows, chosen with the arrows and
 * Enter or Tab, or a click; Escape closes it.
 */
export class ComposerSuggest {
  private box: HTMLElement;
  private items: Suggestion[] = [];
  private active = 0;
  private token: { trigger: "@" | "/"; start: number; query: string } | null = null;
  private asked = 0;

  constructor(
    private readonly input: HTMLTextAreaElement,
    host: HTMLElement,
    private readonly source: (trigger: "@" | "/", query: string) => Promise<Suggestion[]> | Suggestion[],
    private readonly changed: () => void,
  ) {
    this.box = host.createDiv({ cls: "scholay-chat-suggest" });
    this.box.hide();
    input.addEventListener("input", () => void this.update());
    input.addEventListener("click", () => void this.update());
    input.addEventListener("blur", () => window.setTimeout(() => this.close(), 150));
  }

  get open() {
    return this.box.isShown() && this.items.length > 0;
  }

  /** Keys while the list is open; true when the key was used here. */
  key(ev: KeyboardEvent) {
    if (!this.open) return false;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      this.active = (this.active + (ev.key === "ArrowDown" ? 1 : this.items.length - 1)) % this.items.length;
      this.draw();
    } else if ((ev.key === "Enter" && !ev.metaKey && !ev.ctrlKey) || ev.key === "Tab") this.choose(this.items[this.active]);
    else if (ev.key === "Escape") this.close();
    else return false;
    ev.preventDefault();
    return true;
  }

  private find() {
    const caret = this.input.selectionStart ?? this.input.value.length;
    const before = this.input.value.slice(0, caret);
    const m = /(^|\s)([@/])([^\s@]*)$/.exec(before);
    if (!m) return null;
    const trigger = m[2] as "@" | "/";
    const start = before.length - m[3].length - 1;
    if (trigger === "/" && before.slice(0, start).trim()) return null;
    return { trigger, start, query: m[3] };
  }

  private async update() {
    this.token = this.find();
    if (!this.token) return this.close();
    const asked = ++this.asked;
    const items = await this.source(this.token.trigger, this.token.query);
    if (asked !== this.asked) return;
    this.items = items.slice(0, 30);
    this.active = 0;
    if (!this.items.length) return this.close();
    this.draw();
    this.box.show();
  }

  private draw() {
    this.box.empty();
    let group = "";
    this.items.forEach((s, k) => {
      if (s.group && s.group !== group) {
        group = s.group;
        this.box.createDiv({ cls: "scholay-chat-suggest-group", text: group });
      }
      const row = this.box.createDiv({ cls: "scholay-chat-suggest-item" + (k === this.active ? " is-active" : "") });
      setIcon(row.createSpan({ cls: "scholay-chat-suggest-icon" }), s.icon);
      const text = row.createDiv({ cls: "scholay-chat-suggest-text" });
      text.createDiv({ cls: "scholay-chat-suggest-label", text: s.label });
      if (s.detail) text.createDiv({ cls: "scholay-chat-suggest-detail", text: s.detail });
      row.onmousedown = (ev) => {
        ev.preventDefault();
        this.choose(s);
      };
      if (k === this.active) row.scrollIntoView({ block: "nearest" });
    });
  }

  private choose(s: Suggestion | undefined) {
    if (!s || !this.token) return;
    const caret = this.input.selectionStart ?? this.input.value.length;
    const value = this.input.value;
    this.input.value = value.slice(0, this.token.start) + s.insert + value.slice(caret);
    const at = this.token.start + s.insert.length;
    this.input.setSelectionRange(at, at);
    this.close();
    this.changed();
    s.then?.();
    this.input.focus();
  }

  close() {
    this.items = [];
    this.box.hide();
  }
}
