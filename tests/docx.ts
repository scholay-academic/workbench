/**
 * A minimal Word file for tests: paragraphs (some with a footnote), a section with its page size, margins and
 * page-number format, a footer, styles and settings. Enough for Word's parts to be read, and for LibreOffice to
 * open and lay out. Every text is invented by the test.
 */
import { writeZip } from "../packages/engine/kernel/zip.ts";

export type DocxSpec = {
  paragraphs: { text: string; style?: string; note?: string; spacing?: number; font?: string }[];
  footer?: string;
  numbering?: { fmt: string; start?: number };
  updateFields?: boolean;
  /** A contents field marked dirty, as an exporter leaves one for Word to update. */
  dirtyContents?: boolean;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export function makeDocx(spec: DocxSpec): Buffer {
  let noteId = 0;
  const notes: string[] = [];
  const body = spec.paragraphs
    .map((p) => {
      const ppr = `<w:pPr>${p.style ? `<w:pStyle w:val="${p.style}"/>` : ""}${p.spacing ? `<w:spacing w:line="${p.spacing}" w:lineRule="auto"/>` : ""}</w:pPr>`;
      const rpr = p.font ? `<w:rPr><w:rFonts w:ascii="${p.font}" w:eastAsia="${p.font}"/><w:sz w:val="24"/></w:rPr>` : "";
      let runs = `<w:r>${rpr}<w:t xml:space="preserve">${esc(p.text)}</w:t></w:r>`;
      if (p.note) {
        const id = ++noteId;
        runs += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
        notes.push(`<w:footnote w:id="${id}"><w:p><w:r><w:t xml:space="preserve">${esc(p.note)}</w:t></w:r></w:p></w:footnote>`);
      }
      return `<w:p>${ppr}${runs}</w:p>`;
    })
    .join("");
  const contents = spec.dirtyContents
    ? `<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Contents</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
    : "";
  const sect = `<w:sectPr>${spec.footer ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>${spec.numbering ? `<w:pgNumType w:fmt="${spec.numbering.fmt}"${spec.numbering.start ? ` w:start="${spec.numbering.start}"` : ""}/>` : ""}</w:sectPr>`;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${contents}${body}${sect}</w:body></w:document>`;
  const footnotes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${notes.join("")}</w:footnotes>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="SimSun"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style></w:styles>`;
  const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}>${spec.updateFields ? '<w:updateFields w:val="true"/>' : ""}<w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr></w:settings>`;
  const footer = spec.footer ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}><w:p><w:r><w:t>${esc(spec.footer)}</w:t></w:r></w:p></w:ftr>` : null;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/><Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>${footer ? '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ""}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}</Types>`;
  const root = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const entries = [
    { name: "[Content_Types].xml", bytes: Buffer.from(types) },
    { name: "_rels/.rels", bytes: Buffer.from(root) },
    { name: "word/document.xml", bytes: Buffer.from(document) },
    { name: "word/_rels/document.xml.rels", bytes: Buffer.from(rels) },
    { name: "word/styles.xml", bytes: Buffer.from(styles) },
    { name: "word/settings.xml", bytes: Buffer.from(settings) },
    { name: "word/footnotes.xml", bytes: Buffer.from(footnotes) },
    ...(footer ? [{ name: "word/footer1.xml", bytes: Buffer.from(footer) }] : []),
  ];
  return writeZip(entries, new Date(2026, 0, 1));
}
