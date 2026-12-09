/**
 * A minimal PDF writer for tests: each page is a list of lines of ASCII text
 * in Helvetica at given positions, so text layers, indents, gaps and headings
 * are exactly what a test says. Pages listed as null have no text layer.
 */
export type PdfLine = { x?: number; y: number; text: string; size?: number };

export function makePdf(pages: (PdfLine[] | null)[], outline?: { title: string; page: number }[]) {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesId = 1 + pages.length * 2 + (outline?.length ? outline.length + 1 : 0) + 1;
  const pageIds: number[] = [];
  for (const lines of pages) {
    const stream = (lines ?? [])
      .map((l) => `BT /F1 ${l.size ?? 11} Tf ${l.x ?? 72} ${792 - l.y} Td (${l.text.replace(/([()\\])/g, "\\$1")}) Tj ET`)
      .join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(
      add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`),
    );
  }
  let outlinesId: number | null = null;
  if (outline?.length) {
    outlinesId = objects.length + 1;
    const first = outlinesId + 1;
    add(`<< /Type /Outlines /First ${first} 0 R /Last ${first + outline.length - 1} 0 R /Count ${outline.length} >>`);
    outline.forEach((o, i) => {
      const id = first + i;
      add(
        `<< /Title (${o.title}) /Parent ${outlinesId} 0 R /Dest [${pageIds[o.page - 1]} 0 R /XYZ 0 792 0]` +
          (i > 0 ? ` /Prev ${id - 1} 0 R` : "") +
          (i < outline.length - 1 ? ` /Next ${id + 1} 0 R` : "") +
          " >>",
      );
    });
  }
  const realPages = add(`<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  if (realPages !== pagesId) throw new Error(`page tree id ${realPages} != ${pagesId}`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesId ? ` /Outlines ${outlinesId} 0 R` : ""} >>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Lines of a body paragraph: the first indented, the rest at the margin. */
export function paragraph(y: number, lines: string[], indent = true): PdfLine[] {
  return lines.map((text, i) => ({ x: i === 0 && indent ? 90 : 72, y: y + i * 14, text }));
}
