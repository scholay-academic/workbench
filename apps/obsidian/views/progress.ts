import { ItemView, Menu, Modal, Notice, Setting, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { pageHead } from "./page-head.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";

type Occasion = {
  id: string;
  kind: string;
  title: string;
  date: string;
  counterpart?: string;
  deadline?: string;
  note?: string;
  todos: { id: string; text: string; done: boolean }[];
  deliveries: { id: string; title: string; createdAt: number; recipients: string[] }[];
  comments: number;
};
type Delivery = {
  id: string;
  createdAt: number;
  title: string;
  occasion?: string;
  recipients: string[];
  purposes: { name: string; buildId: string; formats: string[] }[];
  files: { path: string; size: number; role: string }[];
  from?: { release: string; packaged?: { file: string; size: number } };
  publishedAt?: number;
  published?: { itemId: string };
};
export type Deliverable = { id: string; label: string };

const when = (at: number) => (at ? new Date(at).toLocaleString() : "");
const size = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** Today as YYYY-MM-DD, in local time. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The names of occasion kinds, as the genres declare them; translated where the catalogues have them. */
export const kindLabel = (k: string) =>
  ((
    {
      proposal: t("Proposal"),
      "group-meeting": t("Group meeting"),
      "mid-term": t("Mid-term check"),
      "supervisor-reading": t("Supervisor's reading"),
      "plagiarism-check": t("Plagiarism check"),
      "blind-review": t("Blind review"),
      defence: t("Defence"),
      submission: t("Submission"),
      review: t("Review"),
      revision: t("Revision"),
      acceptance: t("Acceptance"),
      presentation: t("Presentation"),
      filing: t("Filing"),
      notice: t("Office notice"),
      correction: t("Correction"),
      reply: t("Reply"),
      fee: t("Fee"),
      publication: t("Publication by the office"),
      grant: t("Grant"),
      delivery: t("Delivery"),
      other: t("Other"),
    }) as Record<string, string>
  )[k] ?? k;

async function run<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    new Notice(tError(e), 8000);
    return undefined;
  }
}

/** When something is due, as days from today. */
export function dueText(date: string, now = today()) {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${now}T00:00:00Z`)) / 86_400_000);
  return days === 0 ? t("due today ({date})", { date }) : days > 0 ? tc(days, "due in {count} day ({date})", "due in {count} days ({date})", { date }) : t("was due {date}", { date });
}

/** Add an occasion, of a kind the project's genre has. */
export async function addOccasion(app: App, link: EngineLink, projectId: string) {
  const occ = await link.call<{ kinds: string[] }>("occasions.list", { projectId }).catch(() => ({ kinds: ["other"] }));
  new OccasionModal(app, link, projectId, occ.kinds).open();
}

/**
 * The project's timeline (writing model, 6.2): its occasions in date order, the next thing due first, each with
 * what went out and what came back and its things to do. The Progress page of the main view.
 */
export async function renderOccasions(app: App, link: EngineLink, root: HTMLElement, projectId: string, actions?: HTMLElement) {
  const occ = await link.call<{ kinds: string[]; occasions: Occasion[] }>("occasions.list", { projectId }).catch(() => ({ kinds: ["other"], occasions: [] as Occasion[] }));
  occ.occasions.sort((a, b) => a.date.localeCompare(b.date));
  const now = today();
  const due = (o: Occasion) => o.deadline ?? o.date;
  const next = occ.occasions.filter((o) => due(o) >= now).sort((a, b) => due(a).localeCompare(due(b)))[0];
  if (next) {
    const box = root.createDiv({ cls: "scholay-next-due" });
    box.createDiv({ cls: "scholay-meta", text: t("Next due") });
    box.createDiv({ cls: "scholay-title", text: `${next.title}` });
    box.createDiv({ cls: "scholay-meta", text: [kindLabel(next.kind), dueText(due(next), now), next.counterpart ?? ""].filter(Boolean).join(" · ") });
  }

  // Occasions: dated events with a counterpart, as a timeline of cards; adding one is the page's own action.
  const head = root.createDiv({ cls: "scholay-toolbar" });
  head.createDiv({ cls: "scholay-section-head", text: t("Occasions") });
  head.createDiv({ cls: "scholay-spacer" });
  const add = (actions ?? head).createEl("button", { text: t("Add an occasion…") });
  add.onclick = () => new OccasionModal(app, link, projectId, occ.kinds).open();
  const line = root.createDiv({ cls: "scholay-occasions" });
  for (const o of occ.occasions) {
    const row = line.createDiv({ cls: "scholay-occasion" + (due(o) < now ? " is-past" : "") + (o === next ? " is-next" : "") });
    row.dataset.occasion = o.id;
    // The date on the left, its day and month large, as a timeline reads.
    const date = row.createDiv({ cls: "scholay-occasion-date" });
    date.createDiv({ cls: "scholay-occasion-day", text: o.date.slice(5) });
    date.createDiv({ cls: "scholay-occasion-year", text: o.date.slice(0, 4) });
    const body = row.createDiv({ cls: "scholay-occasion-body" });
    body.createDiv({ cls: "scholay-title", text: o.title });
    const done = o.todos.filter((x) => x.done).length;
    body.createDiv({
      cls: "scholay-meta",
      text: [
        kindLabel(o.kind),
        o.counterpart ?? "",
        o.deadline ? t("due {date}", { date: o.deadline }) : "",
        o.todos.length ? t("{done} of {count} things done", { done, count: o.todos.length }) : "",
        o.deliveries.length ? tc(o.deliveries.length, "{count} delivery", "{count} deliveries") : "",
        o.comments ? tc(o.comments, "{count} comment came back", "{count} comments came back") : "",
      ]
        .filter(Boolean)
        .join(" · "),
    });
    if (o.note) body.createDiv({ cls: "scholay-note", text: o.note });
    const todos = body.createDiv({ cls: "scholay-occasion-todos" });
    for (const todo of o.todos) {
      const label = todos.createEl("label", { cls: "scholay-check" });
      const box = label.createEl("input", { type: "checkbox" });
      box.checked = todo.done;
      box.onchange = () => void run(() => link.call("occasions.update", { projectId, id: o.id, todo: { id: todo.id, done: box.checked } }));
      label.appendText(todo.text);
    }
    // Adding a thing to do belongs to this occasion: at the foot of its card, as a quiet link.
    const more = body.createEl("a", { cls: "scholay-occasion-add", text: t("Add a thing to do…"), href: "#" });
    more.onclick = async (ev) => {
      ev.preventDefault();
      const text = await ask(app, t("What is there to do?"));
      if (text) await run(() => link.call("occasions.update", { projectId, id: o.id, addTodo: text }));
    };
  }
  if (!occ.occasions.length) line.createDiv({ cls: "scholay-meta", text: t("No occasion is recorded.") });
}

/** The deliveries: what was handed over, fixed, with making one from reviewed candidates and marking one published. */
export async function renderDeliveries(app: App, link: EngineLink, root: HTMLElement, projectId: string, deliverable: Deliverable[]) {
  const [occ, del] = await Promise.all([
    link.call<{ kinds: string[]; occasions: Occasion[] }>("occasions.list", { projectId }).catch(() => ({ kinds: ["other"], occasions: [] as Occasion[] })),
    link.call<{ deliveries: Delivery[]; storage: Record<string, number>; pendingReleases: string[] }>("deliveries.list", { projectId }).catch(() => ({ deliveries: [] as Delivery[], storage: {} as Record<string, number>, pendingReleases: [] as string[] })),
  ]);
  // Deliveries: what was handed over, fixed.
  const dhead = root.createDiv({ cls: "scholay-toolbar" });
  dhead.createDiv({ cls: "scholay-section-head", text: t("Deliveries") });
  dhead.createDiv({ cls: "scholay-spacer" });
  if (deliverable.length) {
    const make = dhead.createEl("button", { text: t("Make a delivery…") });
    make.onclick = () => new DeliveryModal(app, link, projectId, deliverable, occ.occasions, []).open();
  }
  if (del.pendingReleases.length) {
    const take = dhead.createEl("button", { text: t("Take in the releases folder") });
    take.onclick = async () => {
      take.disabled = true;
      const r = await run(() => link.call<{ entries: { entry: string; kept: boolean }[]; storage: Record<string, number> }>("deliveries.importReleases", { projectId }));
      take.disabled = false;
      if (r) new Notice(t("{count} entries taken in; every file is kept. You may move releases/ to the Trash yourself.", { count: r.entries.length }), 10000);
    };
    root.createDiv({ cls: "scholay-meta scholay-note", text: tc(del.pendingReleases.length, "{count} entry of the releases folder is not yet a delivery", "{count} entries of the releases folder are not yet deliveries") });
  }
  const occName = new Map(occ.occasions.map((o) => [o.id, o.title]));
  // One line a delivery: what, when and how much first, where it came from under it; what can be done with it behind "…".
  const list = del.deliveries.length ? root.createDiv({ cls: "scholay-delivery-list" }) : null;
  for (const d of del.deliveries) {
    const row = list!.createDiv({ cls: "scholay-delivery" + (d.published ? " is-published" : "") });
    setIcon(row.createSpan({ cls: "scholay-delivery-icon" }), d.published ? "book-check" : "package");
    const body = row.createDiv({ cls: "scholay-row-body" });
    body.createDiv({ cls: "scholay-title", text: d.title });
    const bytes = d.files.reduce((s, f) => s + f.size, 0);
    body.createDiv({
      cls: "scholay-meta",
      text: [
        when(d.createdAt),
        `${tc(d.files.length, "{count} file", "{count} files")}, ${size(bytes)}`,
        d.occasion ? (occName.get(d.occasion) ?? "") : "",
        d.recipients.length ? t("to {names}", { names: d.recipients.join(", ") }) : "",
        d.purposes.map((p) => t(p.name)).join(", "),
      ]
        .filter(Boolean)
        .join(" · "),
    });
    const origin = [
      d.from ? t("from releases/{name}", { name: d.from.release }) : "",
      d.from?.packaged ? t("handed over as {zip}", { zip: d.from.packaged.file }) : "",
      d.publishedAt ? t("published {date}, in the library", { date: new Date(d.publishedAt).toLocaleDateString() }) : "",
    ].filter(Boolean);
    if (origin.length) body.createDiv({ cls: "scholay-meta scholay-delivery-origin", text: origin.join(" · ") });
    const more = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("More") } });
    setIcon(more, "more-horizontal");
    more.onclick = (ev) => {
      const menu = new Menu();
      menu.addItem((i) => i.setTitle(t("Export")).setIcon("download").onClick(() => void run(() => link.call("deliveries.export", { projectId, deliveryId: d.id }))));
      if (!d.published) menu.addItem((i) => i.setTitle(t("Mark published…")).setIcon("book-check").onClick(() => new PublishModal(app, link, projectId, d).open()));
      menu.showAtMouseEvent(ev);
    };
    if (!d.published) more.setAttr("title", t("When the work has appeared: it is added to the library as your own, and other projects can cite it"));
  }
  if (!del.deliveries.length) root.createDiv({ cls: "scholay-meta", text: t("Nothing has been delivered yet.") });
  else if (del.storage.bytesNamed)
    root.createDiv({ cls: "scholay-meta scholay-note", text: t("The deliveries name {named} in files; kept by content, they take {kept}.", { named: size(del.storage.bytesNamed), kept: size(del.storage.bytesKept ?? 0) }) });
}


function ask(app: App, title: string): Promise<string | null> {
  return new Promise((resolve) => {
    let value = "";
    let done = false;
    const m = new (class extends Modal {
      override onOpen() {
        this.setTitle(title);
        new Setting(this.contentEl).addText((x) => x.onChange((v) => (value = v)));
        new Setting(this.contentEl).addButton((b) =>
          b
            .setButtonText(t("OK"))
            .setCta()
            .onClick(() => {
              done = true;
              resolve(value.trim() || null);
              this.close();
            }),
        );
      }
      override onClose() {
        if (!done) resolve(null);
      }
    })(app);
    m.open();
  });
}

class OccasionModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly kinds: string[],
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(t("Add an occasion"));
    const v = { kind: this.kinds[0] ?? "other", title: "", date: today(), counterpart: "", deadline: "", note: "" };
    new Setting(this.contentEl).setName(t("Kind")).addDropdown((d) => {
      for (const k of this.kinds) d.addOption(k, kindLabel(k));
      d.setValue(v.kind).onChange((x) => (v.kind = x));
    });
    new Setting(this.contentEl).setName(t("Title")).addText((x) => x.onChange((s) => (v.title = s)));
    new Setting(this.contentEl).setName(t("Date")).addText((x) => {
      x.inputEl.type = "date";
      x.setValue(v.date).onChange((s) => (v.date = s));
    });
    new Setting(this.contentEl).setName(t("Counterpart")).setDesc(t("Who it is with: a supervisor, a panel, a journal, an office")).addText((x) => x.onChange((s) => (v.counterpart = s)));
    new Setting(this.contentEl).setName(t("Deadline")).addText((x) => {
      x.inputEl.type = "date";
      x.onChange((s) => (v.deadline = s));
    });
    new Setting(this.contentEl).setName(t("Note")).addTextArea((x) => x.onChange((s) => (v.note = s)));
    new Setting(this.contentEl).addButton((b) =>
      b
        .setButtonText(t("Add"))
        .setCta()
        .onClick(async () => {
          const r = await run(() =>
            this.link.call("occasions.add", {
              projectId: this.projectId,
              kind: v.kind,
              title: v.title,
              date: v.date,
              ...(v.counterpart.trim() ? { counterpart: v.counterpart } : {}),
              ...(v.deadline ? { deadline: v.deadline } : {}),
              ...(v.note.trim() ? { note: v.note } : {}),
            }),
          );
          if (r) this.close();
        }),
    );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Make a delivery: the reviewed candidates to hand over, the occasion, the recipients. */
export class DeliveryModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly deliverable: Deliverable[],
    private readonly occasions: { id: string; title: string; date: string }[],
    private readonly chosen: string[],
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(t("Make a delivery"));
    const picked = new Set(this.chosen.length ? this.chosen : this.deliverable.slice(0, 1).map((d) => d.id));
    const v = { title: "", occasion: "", recipients: "", note: "" };
    this.contentEl.createDiv({ cls: "scholay-meta", text: t("A delivery is fixed when it is made: its files are kept as they are, with the text they were built from.") });
    // The builds to deliver, one a line.
    const builds = this.contentEl.createDiv({ cls: "scholay-deliver-builds" });
    for (const d of this.deliverable) {
      const label = builds.createEl("label", { cls: "scholay-check" });
      const box = label.createEl("input", { type: "checkbox" });
      box.checked = picked.has(d.id);
      box.onchange = () => (box.checked ? picked.add(d.id) : picked.delete(d.id));
      label.appendText(d.label);
    }
    new Setting(this.contentEl).setName(t("Title")).addText((x) => x.setPlaceholder(t("Review copy for the supervisor")).onChange((s) => (v.title = s)));
    new Setting(this.contentEl).setName(t("Occasion")).addDropdown((d) => {
      d.addOption("", t("None"));
      for (const o of this.occasions) d.addOption(o.id, `${o.date} · ${o.title}`);
      d.onChange((x) => (v.occasion = x));
    });
    new Setting(this.contentEl).setName(t("Recipients")).setDesc(t("Separated by commas; one copy to three reviewers is one delivery")).addText((x) => x.onChange((s) => (v.recipients = s)));
    new Setting(this.contentEl).setName(t("Note")).addTextArea((x) => x.onChange((s) => (v.note = s)));
    new Setting(this.contentEl).addButton((b) =>
      b
        .setButtonText(t("Deliver"))
        .setCta()
        .onClick(async () => {
          const r = await run(() =>
            this.link.call<{ id: string; files: unknown[] }>("deliveries.make", {
              projectId: this.projectId,
              buildIds: [...picked],
              title: v.title,
              ...(v.occasion ? { occasion: v.occasion } : {}),
              recipients: v.recipients.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
              ...(v.note.trim() ? { note: v.note } : {}),
            }),
          );
          if (r) {
            new Notice(tc(r.files.length, "Delivered: {count} file kept", "Delivered: {count} files kept"));
            this.close();
          }
        }),
    );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Mark a delivery published (writing model, 3.2): the published work becomes a library record, the person's own. */
class PublishModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly delivery: Delivery,
  ) {
    super(app);
  }
  override onOpen() {
    const el = this.contentEl;
    this.setTitle(t("Mark published"));
    el.createDiv({ cls: "scholay-meta", text: t("The published work is added to the library as your own, linked to this delivery; its file is copied there. The delivery does not change.") });
    // A delivery taken in from releases/ records its files without roles: its PDFs are offered then.
    const made = this.delivery.files.filter((f) => f.role === "output");
    const outputs = made.length ? made : this.delivery.files.filter((f) => /\.pdf$/i.test(f.path));
    const v: Record<string, string> = { kind: "paper", title: this.delivery.title, authors: "", date: today(), venue: "", doi: "", citekey: "", file: (outputs.find((f) => /\.pdf$/i.test(f.path)) ?? outputs[0])?.path ?? "" };
    const patent: Record<string, string> = { applicationNumber: "", publicationNumber: "", classification: "", publicationDate: "", office: "" };
    const text = (name: string, key: string, desc = "", into: Record<string, string> = v, parent: HTMLElement = el) =>
      new Setting(parent).setName(name).setDesc(desc).addText((x) => x.setValue(into[key]).onChange((s) => (into[key] = s)));
    new Setting(el).setName(t("What was published")).addDropdown((d) =>
      d
        .addOption("paper", t("A paper or another publication"))
        .addOption("patent", t("A patent application or patent"))
        .setValue(v.kind)
        .onChange((x) => {
          v.kind = x;
          patentBox.toggle(x === "patent");
        }),
    );
    text(t("Title"), "title", t("As it was published"));
    text(t("Authors"), "authors", t("Separated by a semicolon"));
    text(t("Date"), "date", "YYYY-MM-DD");
    text(t("Published in"), "venue", t("The journal, the proceedings, or for a patent the office"));
    text(t("DOI"), "doi");
    text(t("Citation key"), "citekey", t("Leave empty to have one made"));
    const patentBox = el.createDiv();
    text(t("Application number"), "applicationNumber", "", patent, patentBox);
    text(t("Publication number"), "publicationNumber", "", patent, patentBox);
    text(t("Classification"), "classification", t("IPC or CPC symbols, separated by a semicolon"), patent, patentBox);
    patentBox.toggle(false);
    if (outputs.length > 1)
      new Setting(el).setName(t("File for the library")).addDropdown((d) => {
        for (const f of outputs) d.addOption(f.path, f.path);
        d.setValue(v.file).onChange((x) => (v.file = x));
      });
    new Setting(el).addButton((b) =>
      b
        .setButtonText(t("Mark published"))
        .setCta()
        .onClick(async () => {
          const filled = Object.fromEntries(Object.entries(patent).filter(([, x]) => x.trim()).map(([k, x]) => [k, x.trim()]));
          const r = await run(() =>
            this.link.call<{ itemId: string }>("deliveries.publish", {
              projectId: this.projectId,
              deliveryId: this.delivery.id,
              title: v.title,
              authors: v.authors,
              date: v.date,
              ...(v.venue.trim() ? { venue: v.venue } : {}),
              ...(v.doi.trim() ? { doi: v.doi.trim() } : {}),
              ...(v.citekey.trim() ? { citekey: v.citekey.trim() } : {}),
              ...(v.file ? { file: v.file } : {}),
              ...(v.kind === "patent" ? { patent: { ...filled, publicationDate: v.date } } : {}),
            }),
          );
          if (r) {
            new Notice(t("Published: the work is in the library"));
            this.close();
          }
        }),
    );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

export const PROGRESS_VIEW = "scholay-progress";

/**
 * Progress (writing model, 8): the project's timeline as a page of the main area, opened from the Project page's
 * Progress part. The deliveries stay with the outputs they were made from, on the Output page.
 */
export class ProgressView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private turn = 0;
  /** The occasion to bring into view once drawn, as the Project page asked. */
  private focus: string | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return PROGRESS_VIEW;
  }
  getDisplayText() {
    return t("Progress");
  }
  override getIcon() {
    return "calendar-clock";
  }
  override async setState(state: { occasion?: string } | undefined, result: any) {
    this.focus = state?.occasion ?? null;
    await super.setState(state, result);
    await this.refresh();
  }
  override getState() {
    return {};
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-progress");
    this.off = this.link.onEvent((e) => {
      if (e?.type === "project/changed" || e?.type === "outputs/changed") {
        if (this.timer) window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.refresh(), 200);
      }
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
    if (this.timer) window.clearTimeout(this.timer);
  }

  async refresh() {
    const turn = ++this.turn;
    const projectId = await this.project();
    if (turn !== this.turn) return;
    const next = createDiv();
    const actions = pageHead(next, "calendar-clock", t("Progress"));
    const body = next.createDiv({ cls: "scholay-page-body" });
    if (!projectId) body.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
    else await renderOccasions(this.app, this.link, body, projectId, actions);
    if (turn !== this.turn) return;
    const scroll = this.contentEl.querySelector(".scholay-page-body")?.scrollTop ?? 0;
    this.contentEl.replaceChildren(...Array.from(next.childNodes));
    const target = this.focus ? this.contentEl.querySelector<HTMLElement>(`[data-occasion="${CSS.escape(this.focus)}"]`) : null;
    if (target) {
      target.scrollIntoView({ block: "center" });
      target.addClass("is-focused");
      this.focus = null;
    } else body.scrollTop = scroll;
  }
}
