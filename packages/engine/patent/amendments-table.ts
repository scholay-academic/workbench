/**
 * The table of amendments of replacement pages (writing model, 5.4): one
 * page a person reads before the replacement pages go out, with each change
 * since filing, the picture as filed beside the picture now, and what needs
 * their judgement. Written by the engine; its text is English, as a build's
 * checks are, and quotes the application in its own language.
 */
import type { compareWithFiled } from "../../core/amendments.ts";

type Amendments = ReturnType<typeof compareWithFiled> & { delivery: { title: string; createdAt: number } };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fill = (m: string, v?: Record<string, string | number>) => m.replace(/\{(\w+)\}/g, (w, k: string) => (v && k in v ? String(v[k]) : w));
const mime = (p: string) => (/\.png$/i.test(p) ? "image/png" : "image/jpeg");

/** The page, given how to read a file of the version now (by path) and a file as filed (by digest). */
export function amendmentsTable(title: string, a: Amendments, inputs: Record<string, string>) {
  return async (readNow: (rel: string) => Promise<Buffer>, readFiled: (digest: string) => Promise<Buffer>) => {
    const img = (bytes: Buffer | null, p: string) => (bytes ? `<img src="data:${mime(p)};base64,${bytes.toString("base64")}" alt="">` : "<em>not kept</em>");
    const rows: string[] = [];
    for (const v of a.views.filter((x) => x.status !== "same")) {
      const before = v.beforeDigest ? await readFiled(v.beforeDigest).catch(() => null) : null;
      const now = inputs[v.file] ? await readNow(v.file).catch(() => null) : null;
      rows.push(`<tr><td>Pictures</td><td>${esc(v.name)} (view ${v.index}${v.filedName ? `, filed as ${esc(v.filedName)}` : ""}): ${v.status}</td><td>${v.status === "added" ? "—" : img(before, v.before ?? v.file)}</td><td>${v.status === "removed" ? "—" : img(now, v.file)}</td></tr>`);
    }
    for (const p of a.parts.filter((x) => x.status !== "same" && x.role !== "views")) {
      const before = p.removed.map((s) => `<p>${esc(s)}</p>`).join("") || "—";
      const after = p.added.map((s) => `<p>${esc(s.text)}</p>`).join("") || "—";
      rows.push(`<tr><td>${esc(p.role)}</td><td>${esc(p.path)}: ${p.status}</td><td>${before}</td><td>${after}</td></tr>`);
    }
    const flags = a.flags.map((f) => `<li class="${f.certain ? "certain" : "judge"}">${esc(f.path)}:${f.line} ${esc(fill(f.message, f.values))}</li>`).join("");
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(title)}: amendments</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:2em;max-width:1100px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:.5em;vertical-align:top}img{max-width:100%;max-height:420px}.certain{color:#b00}.judge{color:#850}</style></head>
<body><h1>${esc(title)}</h1>
<p>Amendments since <b>${esc(a.delivery.title)}</b> (${new Date(a.delivery.createdAt).toISOString().slice(0, 10)}). An amendment may not go beyond what the application disclosed when it was filed; this table shows what changed, and a person judges it.</p>
<table><thead><tr><th>Document</th><th>Where</th><th>As filed</th><th>Now</th></tr></thead><tbody>${rows.join("") || '<tr><td colspan="4">Nothing changed.</td></tr>'}</tbody></table>
<h2>For a person's judgement</h2>${flags ? `<ul>${flags}</ul>` : "<p>Nothing was marked.</p>"}
</body></html>
`;
  };
}
