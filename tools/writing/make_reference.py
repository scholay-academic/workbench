"""Make the Word reference document of Scholay's paper template.

Pandoc's own default reference document, with the template's fonts, sizes and
spacing set on its styles. Pandoc copies the styles of this file into every
Word file it writes. Run once per template version; the result is kept with
the template:

    pandoc -o default.docx --print-default-data-file reference.docx
    python make_reference.py default.docx reference.docx
"""
import sys
from docx import Document
from docx.enum.text import WD_LINE_SPACING
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

LATIN = "Times New Roman"
SONG = "宋体"
HEI = "黑体"


def set_fonts(style, east_asia, size, bold=None):
    font = style.font
    font.name = LATIN
    font.size = Pt(size)
    font.color.rgb = RGBColor(0, 0, 0)
    if bold is not None:
        font.bold = bold
    font.italic = False
    rpr = style.element.get_or_add_rPr()
    fonts = rpr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = rpr.makeelement(qn("w:rFonts"), {})
        rpr.append(fonts)
    for attr in ("w:ascii", "w:hAnsi", "w:cs"):
        fonts.set(qn(attr), LATIN)
    fonts.set(qn("w:eastAsia"), east_asia)
    for theme in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        if fonts.get(qn(theme)) is not None:
            del fonts.attrib[qn(theme)]


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: make_reference.py <pandoc-default.docx> <out.docx>", file=sys.stderr)
        return 2
    doc = Document(sys.argv[1])
    styles = doc.styles
    names = {s.name for s in styles}

    def body(name, first_line=True):
        if name not in names:
            return
        s = styles[name]
        set_fonts(s, SONG, 12)
        pf = s.paragraph_format
        pf.line_spacing_rule = WD_LINE_SPACING.ONE_POINT_FIVE
        pf.space_before = Pt(0)
        pf.space_after = Pt(0)
        pf.first_line_indent = Pt(24) if first_line else Pt(0)

    body("Normal", first_line=False)
    body("Body Text")
    body("First Paragraph")
    body("Compact", first_line=False)
    for name, size in (("Title", 18), ("Heading 1", 16), ("Heading 2", 14), ("Heading 3", 12), ("Heading 4", 12)):
        if name in names:
            s = styles[name]
            set_fonts(s, HEI, size, bold=False)
            s.paragraph_format.space_before = Pt(12)
            s.paragraph_format.space_after = Pt(6)
            s.paragraph_format.first_line_indent = Pt(0)
    for name in ("Author", "Date", "Abstract", "Bibliography", "Block Text", "Table Caption", "Image Caption", "Caption"):
        if name in names:
            set_fonts(styles[name], SONG, 10.5 if "Caption" in name else 12)
    if "Bibliography" in names:
        pf = styles["Bibliography"].paragraph_format
        pf.first_line_indent = Cm(-0.74)
        pf.left_indent = Cm(0.74)
    if "Footnote Text" in names:
        s = styles["Footnote Text"]
        set_fonts(s, SONG, 9)
        s.paragraph_format.line_spacing_rule = WD_LINE_SPACING.SINGLE
        s.paragraph_format.first_line_indent = Pt(0)
    for section in doc.sections:
        # Pandoc's default restarts footnote numbers "each section", which LibreOffice reads as each chapter.
        # A paper's notes are numbered through.
        for pr in section._sectPr.findall(qn("w:footnotePr")):
            for restart in pr.findall(qn("w:numRestart")):
                restart.set(qn("w:val"), "continuous")
        section.page_width, section.page_height = Cm(21), Cm(29.7)
        section.top_margin = section.bottom_margin = Cm(2.5)
        section.left_margin = section.right_margin = Cm(2.5)
    doc.save(sys.argv[2])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
