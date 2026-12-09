/**
 * BibTeX export of library records (distillation, 4.8): `@misc` for a dataset,
 * `@article` otherwise; the key is `scholay<id>`.
 */
import { displayResourceForm } from "./resource-classify.ts";
import type { Item } from "./records.ts";
import { officeOf, patentOf } from "./patents.ts";

const escape = (value: string) =>
  value
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([{}])/g, "\\$1")
    .replace(/\s+/g, " ")
    .trim();

/** "Smith, John; Doe, Jane" or "Smith, John and Doe, Jane" → BibTeX's "and" list. */
export const bibtexAuthors = (authors: string) =>
  authors
    .split(/\s*;\s*|\s+and\s+/)
    .map((a) => a.trim())
    .filter(Boolean)
    .join(" and ");

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : "";

/** A record that never had a form falls back to the keyword the earlier app used. */
export function isDatasetEntry(item: Pick<Item, "form" | "keywords">) {
  if (item.form) return displayResourceForm(item.form) === "dataset";
  return /(^|[,;\s])datasets?($|[,;\s])/i.test(item.keywords);
}

export function bibtexEntry(item: Item) {
  const m = item.metadata;
  if (item.form === "patent") {
    // biblatex's @patent: the number is the publication number, else the application number.
    const { patent } = patentOf(m);
    const fields: [string, string][] = [
      ["title", item.title],
      ["author", bibtexAuthors(item.authors)],
      ["number", patent.publicationNumber ?? patent.applicationNumber ?? ""],
      ["location", officeOf(patent) ?? ""],
      ["date", patent.publicationDate ?? text(m.year)],
      ["note", patent.classification ?? ""],
      ["url", text(m.url)],
    ];
    const body = fields.filter(([, v]) => v).map(([k, v]) => `  ${k}={${escape(v)}}`).join(",\n");
    return `@patent{scholay${item.id},\n${body}\n}`;
  }
  const fields: [string, string][] = [
    ["title", item.title],
    ["author", bibtexAuthors(item.authors)],
    ["doi", item.doi],
    ["year", text(m.year)],
    ["journal", text(m.journal) || text(m.venue)],
    ["volume", text(m.volume)],
    ["number", text(m.issue) || text(m.number)],
    // BibTeX writes a page range with two hyphens.
    ["pages", text(m.pages).replace(/\s*[–—]\s*/g, "--")],
    ["publisher", text(m.publisher)],
    ["url", text(m.url) || text(m.sourceUrl)],
  ];
  const body = fields
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k}={${escape(v)}}`)
    .join(",\n");
  return `@${isDatasetEntry(item) ? "misc" : "article"}{scholay${item.id},\n${body}\n}`;
}

export const bibliography = (items: Item[]) =>
  items.map(bibtexEntry).join("\n\n") + (items.length ? "\n" : "");
