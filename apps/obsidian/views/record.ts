import { Modal, Notice, Setting, SuggestModal, type App } from "obsidian";
import { literatureRoles, type Item, type Snapshot } from "../../../packages/core/records.ts";
import { patentFields } from "../../../packages/core/patents.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";

/** The literature roles (writing model, 3.1), as the interface names them. */
export const roleLabel: Record<string, string> = {
  cited: /*i18n*/ "cited",
  "to-cite": /*i18n*/ "to cite",
  consulted: /*i18n*/ "consulted",
  "prior-art": /*i18n*/ "prior art",
  own: /*i18n*/ "own",
  output: /*i18n*/ "output",
  input: /*i18n*/ "input",
};

/**
 * One record: what it says of the work, its citation key, each file's page
 * offset, and whether this project draws on it. Each change is one catalogue
 * operation; a field the person changes is marked as theirs.
 */
export class RecordModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly item: Item,
    private readonly snapshot: Snapshot,
    private readonly projectId: string | null,
    private readonly done: () => void,
  ) {
    super(app);
  }
  override onOpen() {
    const { contentEl: el, item } = this;
    this.titleEl.setText(item.title || t("Untitled"));
    // Text fields with their label above them, at the dialog's full width: a title or a list of authors is read whole.
    this.modalEl.addClass("scholay-record-modal");
    const draft = { title: item.title, authors: item.authors, doi: item.doi, citekey: item.citekey ?? "", year: String(item.metadata.year ?? ""), venue: String(item.metadata.venue ?? item.metadata.journal ?? "") };
    const field = (name: string, key: keyof typeof draft, desc = "") =>
      new Setting(el)
        .setName(name)
        .setDesc(desc)
        .addText((x) => x.setValue(draft[key]).onChange((v) => (draft[key] = v)))
        .settingEl.addClass("scholay-field");
    field(t("Title"), "title");
    field(t("Authors"), "authors", t("Separated by a semicolon"));
    field(t("Year"), "year");
    field(t("Published in"), "venue");
    field(t("DOI"), "doi");
    field(t("Citation key"), "citekey", t("What a manuscript cites it by: [@key, p. 22]"));
    // A patent document is a form of its own, with its numbers (R11). A record moved to another collection keeps its form.
    let form = item.form === "patent" ? "patent" : "publication";
    const patent: Record<string, string> = Object.fromEntries(patentFields.map((f) => [f, String(item.metadata[f] ?? "")]));
    const patentBox = createDiv();
    const renderPatent = () => {
      patentBox.empty();
      if (form !== "patent") return;
      const labels: Record<string, string> = {
        applicationNumber: t("Application number"),
        publicationNumber: t("Publication number"),
        classification: t("Classification"),
        publicationDate: t("Publication date"),
        office: t("Office"),
      };
      for (const f of patentFields)
        new Setting(patentBox)
          .setName(labels[f])
          .setDesc(f === "publicationDate" ? "YYYY-MM-DD" : f === "classification" ? t("IPC or CPC symbols, separated by a semicolon") : "")
          .addText((x) => x.setValue(patent[f]).onChange((v) => (patent[f] = v)))
          .settingEl.addClass("scholay-field");
    };
    if (!item.moved && (item.form === undefined || item.form === "publication" || item.form === "patent"))
      new Setting(el).setName(t("Kind of work")).addDropdown((d) =>
        d
          .addOption("publication", t("Publication"))
          .addOption("patent", t("Patent document"))
          .setValue(form)
          .onChange((v) => {
            form = v;
            renderPatent();
          }),
      );
    el.appendChild(patentBox);
    renderPatent();
    const where = Object.entries(item.provenance ?? {}).filter(([, v]) => v !== "user");
    if (where.length) el.createDiv({ cls: "scholay-meta scholay-record-where", text: t("Where its fields came from: {list}", { list: where.map(([k, v]) => `${k.replace(/^metadata\./, "")} (${v})`).join(", ") }) });

    const files = this.snapshot.assets.filter((a) => a.itemId === item.id && !a.deleted);
    new Setting(el).setName(tc(files.length, "{count} file", "{count} files")).setHeading();
    if (!files.length) el.createDiv({ cls: "scholay-meta", text: t("No file: this record is a reference only.") });
    for (const a of files) {
      const row = new Setting(el).setName(a.name).setDesc(t("Page offset: the PDF's page is the printed page plus this number."));
      if (/\.pdf$/i.test(a.name))
        row.addText((x) =>
          x
            .setPlaceholder("0")
            .setValue(a.pageOffset ? String(a.pageOffset) : "")
            .onChange(async (v) => {
              const n = Number(v.trim() || 0);
              if (!Number.isInteger(n)) return;
              await this.link.call("sources.setPageOffset", { assetId: a.id, offset: n }).catch((e) => new Notice(tError(e)));
            }),
        );
    }

    if (this.projectId && !item.moved) {
      const link = this.snapshot.links.find((l) => l.projectId === this.projectId && l.itemId === item.id);
      const inScope = !!link;
      if (link)
        new Setting(el)
          .setName(t("Its role in this project"))
          .setDesc(t("Cited is set by the citation check; the others are yours to choose."))
          .addDropdown((d) => {
            for (const r of literatureRoles) d.addOption(r, t(roleLabel[r]));
            d.setValue(link.role && (literatureRoles as readonly string[]).includes(link.role) ? link.role : "consulted").onChange(async (role) => {
              await this.link.call("scope.setRole", { projectId: this.projectId, ids: [item.id], role }).catch((e) => new Notice(tError(e)));
              this.done();
            });
          });
      new Setting(el)
        .setName(inScope ? t("This project draws on it") : t("This project does not draw on it"))
        .setDesc(t("Drawing on a record copies nothing; releasing it deletes nothing."))
        .addButton((b) =>
          b.setButtonText(inScope ? t("Release from this project") : t("Add to this project")).onClick(async () => {
            try {
              if (inScope) await this.link.call("scope.remove", { projectId: this.projectId, ids: [item.id] });
              else await this.link.call("scope.add", { projectId: this.projectId, ids: [item.id] });
              this.done();
              this.close();
            } catch (e) {
              new Notice(tError(e));
            }
          }),
        );
    }

    new Setting(el).addButton((b) =>
      b
        .setButtonText(t("Save"))
        .setCta()
        .onClick(async () => {
          try {
            const metadata = { ...item.metadata };
            if (draft.year.trim()) metadata.year = draft.year.trim();
            else delete metadata.year;
            if (draft.venue.trim()) metadata.venue = draft.venue.trim();
            for (const f of patentFields) {
              if (form === "patent" && patent[f].trim()) metadata[f] = patent[f].trim();
              else if (form === "patent") delete metadata[f];
            }
            const r = await this.link.call<{ duplicate: boolean }>("library.save", {
              item: { id: item.id, title: draft.title.trim(), authors: draft.authors.trim(), doi: draft.doi.trim(), keywords: item.keywords, annotation: item.annotation, metadata, citekey: draft.citekey.trim() || undefined, tagIds: item.tagIds, form: item.moved || (item.form && item.form !== "publication" && item.form !== "patent") ? item.form : form, origin: item.origin, visibility: item.visibility },
            });
            if (r.duplicate) return void new Notice(t("Another record already has that DOI; nothing was changed"));
            this.done();
            this.close();
          } catch (e) {
            new Notice(tError(e));
          }
        }),
    );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

type Hit = { assetId: string; itemId: string; page: number; pages: number; snippet: string };

/** Search the text of every source: one hit a file, opening on the first page that holds the words. */
export class SourceSearch extends SuggestModal<Hit> {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly titles: Map<string, string>,
    private readonly openAt: (assetId: string, page: number) => void,
  ) {
    super(app);
    this.setPlaceholder(t("Words to find in the text of the sources"));
    this.emptyStateText = t("No page holds those words.");
  }
  async getSuggestions(query: string) {
    if (query.trim().length < 2) return [];
    return this.link.call<Hit[]>("sources.search", { query, limit: 40 }).catch(() => []);
  }
  renderSuggestion(h: Hit, el: HTMLElement) {
    el.createDiv({ cls: "scholay-title", text: this.titles.get(h.itemId) ?? h.assetId });
    el.createDiv({ cls: "scholay-meta", text: [t("page {n}", { n: h.page }), tc(h.pages, "{count} page with these words", "{count} pages with these words")].join(" · ") });
    el.createDiv({ cls: "scholay-meta", text: h.snippet.slice(0, 220) });
  }
  onChooseSuggestion(h: Hit) {
    this.openAt(h.assetId, h.page);
  }
}
