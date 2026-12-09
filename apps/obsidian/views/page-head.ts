import { setIcon, type ItemView } from "obsidian";

/**
 * The header every page of the main area shares (design, 4): its icon, its
 * title, and on the right what belongs to this page only. No project tag:
 * every tab is of the current project. Returns the element the page's own
 * controls go in.
 */
export function pageHead(root: HTMLElement, icon: string, title: string) {
  const head = root.createDiv({ cls: "scholay-page-head" });
  setIcon(head.createSpan({ cls: "scholay-page-head-icon" }), icon);
  head.createSpan({ cls: "scholay-page-head-title", text: title });
  head.createDiv({ cls: "scholay-page-head-gap" });
  return head.createDiv({ cls: "scholay-page-head-actions" });
}

/** A two- or three-way switch for a page's header: the chosen one marked, each a real button. */
export function segmented<T extends string>(root: HTMLElement, label: string, options: { value: T; text: string }[], chosen: T, pick: (value: T) => void) {
  const group = root.createDiv({ cls: "scholay-segmented", attr: { role: "group", "aria-label": label } });
  for (const o of options) {
    const b = group.createEl("button", { text: o.text, cls: o.value === chosen ? "is-on" : "" });
    b.setAttr("aria-pressed", String(o.value === chosen));
    b.onclick = () => pick(o.value);
  }
  return group;
}

/** A view whose title is known only once it has loaded says so: the tab is renamed, and the assistant's "looking at" follows. */
export function announceTitle(view: ItemView) {
  (view.leaf as any).updateHeader?.();
  (view as any).titleEl?.setText?.(view.getDisplayText());
  view.app.workspace.trigger("scholay:looking-changed");
}
