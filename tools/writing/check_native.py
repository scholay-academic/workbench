#!/usr/bin/env python3
"""Regression checks for the Word-native thesis draft DOCX."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from zipfile import ZipFile
from lxml import etree

from docx import Document
from docx.oxml.ns import qn


BLACK = "000000"
PAGEREF = re.compile(r"\bPAGEREF\s+(\S+)", re.I)
PAGE_NUMBER = re.compile(r"[0-9]+|[IVXLCDM]+")
STYLE_NAMES = ("Normal", "Heading 1", "Heading 2", "Heading 3", "Heading 4", "No Spacing")


def fail(message: str) -> None:
    print(f"format check failed: {message}", file=sys.stderr)
    raise SystemExit(1)


def style_color(style) -> str | None:
    color = style.font.color.rgb
    return str(color) if color is not None else None


def check_style_colors(doc: Document) -> None:
    for name in STYLE_NAMES:
        if name not in doc.styles:
            continue
        color = style_color(doc.styles[name])
        if color is not None and color != BLACK:
            fail(f"{name} style color is {color}, expected black")


# TeX's vertical-space commands set the PDF's spacing; the exporter drops them,
# and one left in Word's text is printed as it stands.
TEX_VERTICAL_SPACE = ("\\vspace", "\\addvspace", "\\vskip", "\\bigskip", "\\medskip", "\\smallskip", "\\vfil",
                      "\\addlinespace", "\\vglue", "\\bigbreak", "\\medbreak", "\\smallbreak")


def check_no_tex_spacing(path: Path) -> None:
    with ZipFile(path) as archive:
        for name in archive.namelist():
            if not (name.startswith("word/") and name.endswith(".xml")):
                continue
            for paragraph in etree.fromstring(archive.read(name)).iter(qn("w:p")):
                text = "".join(node.text or "" for node in paragraph.iter(qn("w:t")))
                for command in TEX_VERTICAL_SPACE:
                    if command in text:
                        fail(f"{name} prints the TeX command {command} as text: {text[:80]!r}")


def check_body_citations_superscript(doc: Document) -> None:
    ref_start = None
    for idx, paragraph in enumerate(doc.paragraphs):
        # PAGEREF fields are not included in paragraph.text, so a TOC entry
        # can have the same text as the actual reference heading.
        if paragraph.style.name == "Heading 1" and paragraph.text.strip() == "参考文献":
            ref_start = idx
            break
    if ref_start is None:
        fail("missing reference section")

    checked = 0
    for paragraph in doc.paragraphs[:ref_start]:
        for run in paragraph.runs:
            text = run.text
            if run._r.find(qn("w:footnoteReference")) is not None:
                checked += 1
                if run.font.superscript is not True:
                    fail("footnote reference is not superscript")
                continue
            if "[" in text and "]" in text and any(ch.isdigit() for ch in text):
                checked += 1
                if run.font.superscript is not True:
                    fail(f"body citation is not superscript: {text!r}")

    if checked == 0:
        fail("no body citation runs found")


def check_docx_xml(path: Path) -> None:
    with ZipFile(path) as archive:
        document_xml = archive.read("word/document.xml").decode("utf-8")
        settings_xml = archive.read("word/settings.xml").decode("utf-8")
        root = etree.fromstring(document_xml.encode())
        refs = root.findall(".//" + qn("w:footnoteReference"))
        if refs:
            if "word/footnotes.xml" not in archive.namelist():
                fail("footnote references have no footnote part")
            notes = etree.fromstring(archive.read("word/footnotes.xml"))
            ids = {n.get(qn("w:id")) for n in notes.findall(qn("w:footnote"))}
            for ref in refs:
                if ref.get(qn("w:id")) not in ids:
                    fail("footnote reference has no matching note")
            if 'w:val="eachPage"' not in settings_xml or 'w:val="pageBottom"' not in settings_xml:
                fail("footnote restart/placement settings are missing")

    if 'w:vertAlign w:val="superscript"' not in document_xml:
        fail("document.xml has no superscript citation runs")
    if 'w:name="compatibilityMode"' in settings_xml and 'w:val="15"' not in settings_xml:
        fail("Word compatibility mode is not set to modern .docx mode")


def check_page_references(path: Path) -> int:
    """The contents and the list of figures hold stored page numbers that Word leaves as they are.

    Word, updating fields while it opens a file, puts 1 in every page reference.
    It updates every field, without asking, when any one field in any part is
    marked dirty, and when the settings ask for an update and the reader
    answers Yes. Neither may be in the file. Returns the number of page
    references.
    """
    with ZipFile(path) as archive:
        parts = {name: etree.fromstring(archive.read(name)) for name in archive.namelist()
                 if name.startswith("word/") and name.endswith(".xml")}
    if parts["word/settings.xml"].find(qn("w:updateFields")) is not None:
        fail("the settings ask Word to update fields on opening; Word would put 1 in every contents page number")
    for name, part in parts.items():
        for field in list(part.iter(qn("w:fldSimple"))) + list(part.iter(qn("w:fldChar"))):
            if field.get(qn("w:dirty"), "false") not in ("false", "0", "off"):
                fail(f"a field in {name} is marked dirty; Word would recalculate it on opening and put 1 in a page reference")
    root = parts["word/document.xml"]
    bookmarks = {start.get(qn("w:name")) for start in root.iter(qn("w:bookmarkStart"))}
    values = []
    for field in root.iter(qn("w:fldSimple")):
        match = PAGEREF.search(field.get(qn("w:instr"), ""))
        if not match:
            continue
        if match.group(1) not in bookmarks:
            fail(f"page reference to a missing bookmark: {match.group(1)}")
        value = "".join(node.text or "" for node in field.iter(qn("w:t")))
        if not PAGE_NUMBER.fullmatch(value):
            fail(f"page reference {match.group(1)} holds no page number: {value!r}")
        values.append(value)
    if len(values) >= 10 and len(set(values)) == 1:
        fail(f"all {len(values)} page references hold {values[0]}; the page numbers were not stored")
    return len(values)


def check_cover_images(doc: Document) -> None:
    inline_shapes = len(doc.inline_shapes)
    if inline_shapes < 2:
        fail(f"expected at least two cover images, found {inline_shapes}")


OFF = ("0", "false", "off")


def check_chinese_line_breaking(path: Path) -> None:
    """The thesis's East Asian text is marked Chinese in every part, and w:kinsoku is not set off: Word
    keeps "，。、" from the start of a line (避头尾) by Chinese rules when the text is marked Chinese,
    and marked en-US, as python-docx's template marks it, lines start with a comma or a full stop."""
    with ZipFile(path) as archive:
        styles = etree.fromstring(archive.read("word/styles.xml"))
        lang = styles.find(f"{qn('w:docDefaults')}/{qn('w:rPrDefault')}/{qn('w:rPr')}/{qn('w:lang')}")
        language = lang.get(qn("w:eastAsia")) if lang is not None else None
        if not (language or "").startswith("zh"):
            fail(f"the text's East Asian language is {language or 'not set'}, not Chinese: Word does not break "
                 "its lines by Chinese rules (marked en-US, lines start with a comma or a full stop)")
        for name in archive.namelist():
            if not (name.startswith("word/") and name.endswith(".xml")):
                continue
            root = styles if name == "word/styles.xml" else etree.fromstring(archive.read(name))
            for element in root.iter(qn("w:lang")):
                language = element.get(qn("w:eastAsia"))
                if language is not None and not language.startswith("zh"):
                    fail(f"{name} marks East Asian text {language}, not Chinese")
            for element in root.iter(qn("w:kinsoku")):
                if element.get(qn("w:val")) in OFF:
                    fail(f"{name} turns Chinese line breaking (w:kinsoku) off")


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: check_thesis_docx_format.py <docx-path>", file=sys.stderr)
        return 2

    path = Path(sys.argv[1])
    if not path.exists():
        fail(f"missing DOCX: {path}")

    doc = Document(path)
    check_no_tex_spacing(path)
    check_style_colors(doc)
    check_body_citations_superscript(doc)
    check_cover_images(doc)
    check_chinese_line_breaking(path)
    check_docx_xml(path)
    references = check_page_references(path)
    if references:
        # Said with every build: the numbers are right for LibreOffice's pages, not checked against Word's.
        print(f"{references} contents and list-of-figures page numbers are stored as LibreOffice paginates the file; "
              "Word shows them as stored and breaks pages differently, so a number can be some pages off there.")
    print(f"format check passed: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
