#!/usr/bin/env python3
"""Build a Word-native thesis draft DOCX from the dated LaTeX source."""

from __future__ import annotations

import math
import re
import hashlib
import subprocess
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import RGBColor
from docx.shared import Cm, Pt
from PIL import Image
from repair_bibliography import repair_reference_fields
from repair_bibliography import printed_reference_keys
from repair_bibliography import repair_page_break_hyphenation
from docx.opc.part import Part
from docx.opc.packuri import PackURI
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from lxml import etree
from refresh_word_fields import refresh_toc_cache


# The App supplies a frozen manuscript input directory; never infer a user project.
ROOT = Path(sys.argv[1]).resolve().parent

META_COMMANDS = {
    "BTTThesisTitle": "title",
    "BTTThesisTitleCover": "title_cover",
    "BTTThesisTitleEN": "title_en",
    "BTTDegreeType": "degree_type",
    "BTTDocumentType": "document_type",
    "BTTAuthor": "author",
    "BTTStudentID": "student_id",
    "BTTCollege": "college",
    "BTTMajor": "major",
    "BTTDirection": "direction",
    "BTTSupervisor": "supervisor",
    "BTTDateCN": "date_cn",
    "BTTHeaderEven": "header_even",
    "BTTLogoPath": "logo_path",
    "BTTSchoolNameImagePath": "wordmark_path",
}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


class School:
    """What the school words itself, read from the project's own LaTeX: nothing of it is written here."""

    # The style files the entry inputs (`styles/...`, without `.tex`), in order.
    style_inputs: list[str] = []
    # The even pages' running header, as the entry or its style declares it.
    header_even = ""

    @classmethod
    def load(cls, main_tex: str, meta: dict[str, str]) -> str:
        """Reads the entry's style files; returns their source."""
        cls.style_inputs = [rel for rel in re.findall(r"\\input\{(styles/[^}]+)\}", main_tex) if (ROOT / f"{rel}.tex").exists()]
        style = "\n".join(read(ROOT / f"{rel}.tex") for rel in cls.style_inputs)
        declared = re.search(r"\\newcommand\{\\BTTHeaderEvenValue\}\{([^{}]*)\}", style)
        cls.header_even = meta.get("header_even") or (declared.group(1).strip() if declared else "")
        return style


def declaration_statements(style: str) -> list[str]:
    """The statements of the declaration page, as the project's style words them in `\\BTTCopyrightPage`."""
    start = style.find(r"\newcommand{\BTTCopyrightPage}")
    if start < 0:
        return []
    body = style[start:]
    end = body.find("\n}\n")
    if end >= 0:
        body = body[:end]
    # A statement is a paragraph of plain text in its own group; the signature lines carry \hspace.
    return [text.strip() for text in re.findall(r"\{\\songti\\zihao\{-4\}\s*\n\s*([^\\{}]+?)\s*\\par\}", body)]


def preamble_declares(main: str, command: str) -> bool:
    """True when the entry's preamble declares a bare template switch such as \\BTTArabicChapterNumbers."""
    preamble = re.sub(r"(?<!\\)%[^\n]*", "", main.partition(r"\begin{document}")[0])
    return bool(re.search(r"(?m)^[ \t]*\\" + command + r"(?:\{\})?[ \t]*$", preamble))


CHINESE_NUMERALS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def chinese_numeral_value(text: str) -> int | None:
    """一 to 九十九, as chapter numbers are written; None for anything else."""
    if not text or any(char not in CHINESE_NUMERALS for char in text):
        return None
    if "十" not in text:
        return CHINESE_NUMERALS[text] if len(text) == 1 else None
    tens, _, units = text.partition("十")
    if "十" in units or len(tens) > 1 or len(units) > 1:
        return None
    return (CHINESE_NUMERALS[tens] if tens else 1) * 10 + (CHINESE_NUMERALS[units] if units else 0)


def arabic_chapter_number(title: str) -> str:
    """第一章 at the start of a chapter heading becomes 第1章, as the LaTeX template's \\BTTArabicChapterNumbers does."""
    match = re.match(r"第([一二三四五六七八九十]+)章", title)
    value = chinese_numeral_value(match.group(1)) if match else None
    return title if value is None else f"第{value}章" + title[match.end():]


FLOAT_NUMBER = re.compile(r"^([图表]附?)(\d+)[.\-－](\d+)")


def dashed_float_number(caption: str) -> str:
    """图3.2 or 表附3-1 at the start of a caption becomes 图3－2, 表附3－1, as \\BTTFloatNumberDash does in LaTeX.

    Only a caption's own label is rewritten. A figure number in running text may
    be another work's (a cited figure), so running text is left as written.
    """
    return FLOAT_NUMBER.sub(lambda m: f"{m.group(1)}{m.group(2)}－{m.group(3)}", caption, count=1)


class Numbering:
    """The entry's numbering switches; both off reproduce the manuscript's own numbers."""

    arabic_chapters = False
    float_dash = False

    @classmethod
    def heading(cls, title: str) -> str:
        return arabic_chapter_number(title) if cls.arabic_chapters else title

    @classmethod
    def caption(cls, caption: str) -> str:
        return dashed_float_number(caption) if cls.float_dash else caption


# Lao, Thai and circled numbers each take their own font (set_run_font), so text
# that mixes them with other scripts is set run by run: Latin text stays in
# Times New Roman and CJK in 宋体 beside them.
SCRIPT_RUNS = re.compile(r"([\u0e80-\u0eff]+|[\u0e00-\u0e7f]+|[\u2460-\u2473]+)")


def script_segments(text: str) -> list[str]:
    """The text cut where Lao, Thai or circled-number runs begin and end."""
    return [segment for segment in SCRIPT_RUNS.split(text) if segment]


def set_run_font(run, *, east_asia: str = "宋体", ascii_font: str = "Times New Roman", size: float | None = None, bold: bool | None = None) -> None:
    if re.search(r"[\u0e80-\u0eff]", run.text):
        ascii_font = "Lao MN"
    elif re.search(r"[\u0e00-\u0e7f]", run.text):
        ascii_font = "Thonburi"
    elif re.search(r"[\u2460-\u2473]", run.text):
        ascii_font = "Arial Unicode MS"
    run.font.name = ascii_font
    run.font.color.rgb = RGBColor(0, 0, 0)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), east_asia)
    rfonts.set(qn("w:ascii"), ascii_font)
    rfonts.set(qn("w:hAnsi"), ascii_font)
    rfonts.set(qn("w:cs"), ascii_font)
    if size is not None:
        size_cs = rpr.find(qn("w:szCs"))
        if size_cs is None:
            size_cs = OxmlElement("w:szCs")
            rpr.append(size_cs)
        size_cs.set(qn("w:val"), str(round(size * 2)))
    for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        rfonts.attrib.pop(qn("w:" + attribute), None)


def set_style_font(style, *, east_asia: str, ascii_font: str = "Times New Roman", size: float, bold: bool | None = None) -> None:
    style.font.name = ascii_font
    style.font.size = Pt(size)
    style.font.color.rgb = RGBColor(0, 0, 0)
    if bold is not None:
        style.font.bold = bold
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.rFonts
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), east_asia)
    rfonts.set(qn("w:ascii"), ascii_font)
    rfonts.set(qn("w:hAnsi"), ascii_font)
    for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        rfonts.attrib.pop(qn("w:" + attribute), None)


def clear_paragraph(paragraph) -> None:
    p = paragraph._p
    for child in list(p):
        p.remove(child)


def add_field(paragraph, instruction: str) -> None:
    run = paragraph.add_run()
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = instruction
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.extend([begin, instr, separate, end])


def ensure_doc_setting(doc: Document, tag: str) -> None:
    settings = doc.settings.element
    if settings.find(qn(tag)) is None:
        settings.append(OxmlElement(tag))


def set_word_compatibility_mode(doc: Document, value: str = "15") -> None:
    settings = doc.settings.element
    for item in settings.findall(qn("w:compat") + "/" + qn("w:compatSetting")):
        if item.get(qn("w:name")) == "compatibilityMode":
            item.set(qn("w:val"), value)
            return
    compat = settings.find(qn("w:compat"))
    if compat is None:
        compat = OxmlElement("w:compat")
        settings.append(compat)
    item = OxmlElement("w:compatSetting")
    item.set(qn("w:name"), "compatibilityMode")
    item.set(qn("w:uri"), "http://schemas.microsoft.com/office/word")
    item.set(qn("w:val"), value)
    compat.append(item)


def restart_page_number(section, start: int | None = 1, fmt: str = "decimal") -> None:
    """Set a section's page numbers: restart at start (None continues) in the given format."""
    sect_pr = section._sectPr
    pg_num = sect_pr.find(qn("w:pgNumType"))
    if pg_num is None:
        pg_num = OxmlElement("w:pgNumType")
        sect_pr.append(pg_num)
    pg_num.set(qn("w:fmt"), fmt)
    if start is None:
        pg_num.attrib.pop(qn("w:start"), None)
    else:
        pg_num.set(qn("w:start"), str(start))


def setup_section(section, *, header_even: str, body: bool, page_number: bool = True, chapter_header: bool = False) -> None:
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.5)
    section.bottom_margin = Cm(2.5)
    section.left_margin = Cm(3.0)
    section.right_margin = Cm(2.5)
    section.header_distance = Cm(1.5)
    section.footer_distance = Cm(1.75)
    section.different_first_page_header_footer = False

    section.header.is_linked_to_previous = False
    section.even_page_header.is_linked_to_previous = False
    section.footer.is_linked_to_previous = False
    section.even_page_footer.is_linked_to_previous = False

    for header in (section.header, section.even_page_header):
        clear_paragraph(header.paragraphs[0])
    for footer in (section.footer, section.even_page_footer):
        clear_paragraph(footer.paragraphs[0])

    if not body:
        return

    for odd, header in ((True, section.header), (False, section.even_page_header)):
        paragraph = header.paragraphs[0]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        paragraph.paragraph_format.first_line_indent = Pt(0)
        paragraph.paragraph_format.line_spacing = Pt(16)
        if chapter_header and odd:
            add_field(paragraph, 'STYLEREF "Heading 1"')
        else:
            paragraph.add_run(header_even)
        for run in paragraph.runs:
            set_run_font(run, east_asia="黑体", size=10.5)
        p_pr = paragraph._p.get_or_add_pPr()
        borders = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        bottom.set(qn("w:val"), "single")
        bottom.set(qn("w:sz"), "4")
        borders.append(bottom)
        p_pr.append(borders)

    if page_number:
        for footer in (section.footer, section.even_page_footer):
            paragraph = footer.paragraphs[0]
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            paragraph.paragraph_format.first_line_indent = Pt(0)
            paragraph.paragraph_format.line_spacing = Pt(16)
            add_field(paragraph, "PAGE")
            for run in paragraph.runs:
                set_run_font(run, east_asia="宋体", size=10.5)


# The thesis's East Asian text is Chinese, and Word breaks its lines by Chinese rules (避头尾: no
# "，。、；：）》" at the start of a line, no "（“《" at its end) when it is marked Chinese.
# python-docx's template marks it en-US, and there Word starts lines with a comma or a full stop.
EAST_ASIAN_LANGUAGE = "zh-CN"


def mark_east_asian_language(styles, language: str) -> None:
    """Set the East Asian language in the run defaults (w:docDefaults) of a w:styles element."""
    def first_child(parent, tag: str):
        found = parent.find(qn(tag))
        if found is None:
            found = etree.Element(qn(tag))
            parent.insert(0, found)
        return found

    rpr = first_child(first_child(first_child(styles, "w:docDefaults"), "w:rPrDefault"), "w:rPr")
    lang = rpr.find(qn("w:lang"))
    if lang is None:
        lang = etree.Element(qn("w:lang"))
        # In schema order (CT_RPr): w:lang comes after every other run property but these.
        later = (qn("w:eastAsianLayout"), qn("w:specVanish"), qn("w:oMath"), qn("w:rPrChange"))
        after = [child for child in rpr if child.tag in later]
        if after:
            after[0].addprevious(lang)
        else:
            rpr.append(lang)
    lang.set(qn("w:eastAsia"), language)


def set_east_asian_language(doc: Document, language: str) -> None:
    """The language of the document's East Asian text: in styles.xml, and in the copy of the
    styles that Word 2010 reads (stylesWithEffects.xml), which python-docx's template carries."""
    mark_east_asian_language(doc.styles.element, language)
    for part in doc.part.package.iter_parts():
        if part.partname == "/word/stylesWithEffects.xml":
            root = etree.fromstring(part.blob)
            mark_east_asian_language(root, language)
            part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def configure_styles(doc: Document) -> None:
    styles = doc.styles
    set_east_asian_language(doc, EAST_ASIAN_LANGUAGE)
    set_style_font(styles["Normal"], east_asia="宋体", size=12)
    normal = styles["Normal"].paragraph_format
    normal.first_line_indent = Pt(24)
    normal.line_spacing = Pt(22)
    normal.space_before = Pt(0)
    normal.space_after = Pt(0)
    normal.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    normal.widow_control = True

    # The school's headings are 黑体, which is not set in bold.
    set_style_font(styles["Heading 1"], east_asia="黑体", size=16, bold=False)
    h1 = styles["Heading 1"].paragraph_format
    h1.alignment = WD_ALIGN_PARAGRAPH.CENTER
    h1.first_line_indent = Cm(0)
    h1.space_before = Pt(22)
    h1.space_after = Pt(22)

    set_style_font(styles["Heading 2"], east_asia="黑体", size=15, bold=False)
    h2 = styles["Heading 2"].paragraph_format
    h2.alignment = WD_ALIGN_PARAGRAPH.LEFT
    h2.first_line_indent = Cm(0)
    h2.left_indent = Pt(0)
    h2.space_before = Pt(11)
    h2.space_after = Pt(11)

    set_style_font(styles["Heading 3"], east_asia="黑体", size=14, bold=False)
    h3 = styles["Heading 3"].paragraph_format
    h3.alignment = WD_ALIGN_PARAGRAPH.LEFT
    h3.first_line_indent = Cm(0)
    h3.left_indent = Pt(0)
    h3.space_before = Pt(11)
    h3.space_after = Pt(11)

    # The fourth level (the template's \paragraph): 小四号黑体, upright, on the
    # margin, kept with the text it heads. It has no line in the contents.
    set_style_font(styles["Heading 4"], east_asia="黑体", size=12, bold=False)
    styles["Heading 4"].font.italic = False
    h4 = styles["Heading 4"].paragraph_format
    h4.alignment = WD_ALIGN_PARAGRAPH.LEFT
    h4.first_line_indent = Cm(0)
    h4.left_indent = Pt(0)
    h4.space_before = Pt(11)
    h4.space_after = Pt(6)
    h4.keep_with_next = True

    if "No Spacing" in styles:
        set_style_font(styles["No Spacing"], east_asia="宋体", size=12)


def extract_metadata(tex: str) -> dict[str, str]:
    meta: dict[str, str] = {}
    for command, key in META_COMMANDS.items():
        match = re.search(rf"\\{command}\{{([^{{}}]*)\}}", tex)
        if match:
            meta[key] = match.group(1).strip()
    return meta


def input_paths(main_tex: str) -> list[Path]:
    paths = []
    for rel in re.findall(r"\\input\{([^}]+)\}", main_tex):
        if rel.startswith("styles/"):
            continue
        path = ROOT / f"{rel}.tex"
        if path.exists():
            source = read(path)
            if "BTTChineseAbstract" in source or "BTTEnglishAbstract" in source:
                continue
            paths.append(path)
    return paths


# TeX's vertical space (\vspace, \vskip, \bigskip and their relatives) lays out
# the PDF. In Word it is never text, and its amount is not carried over either:
# the exporter sets Word's gaps itself, one 22 pt line above and below a figure
# or a table (FLOAT_GAP), so a \vspace that makes that gap in the PDF must not
# add to it here. A length is read as TeX reads it: its unit and the keywords
# true, plus and minus in either case of ASCII letters (ı and ſ are no i or s to
# TeX), and a decimal comma.
_NUMBER = r"(?:\d+(?:[.,]\d*)?|[.,]\d+)"
_DIMEN = (r"[-+]?\s*(?:" + _NUMBER + r"\s*(?:(?ai:true)\s*)?(?ai:pt|bp|mm|cm|in|pc|dd|cc|sp|em|ex|fil{1,3})(?![A-Za-z])"
          r"|(?:" + _NUMBER + r"\s*)?\\[A-Za-z@]+)")
_GLUE = _DIMEN + r"(?:\s*(?ai:plus)\s*" + _DIMEN + r")?(?:\s*(?ai:minus)\s*" + _DIMEN + r")?"
VERTICAL_SPACE = re.compile(
    # \vspace and \addvspace take a braced argument or a single length (\vspace\baselineskip).
    r"([ \t]*)(?:\\(?:vspace\s*\*?|addvspace)\s*(?:\{(?:[^{}]|\{[^{}]*\})*\}|\\[A-Za-z@]+)"
    r"|\\v(?:skip|glue)(?![A-Za-z@])\s*(?:" + _GLUE + r")?(?:\s*\\relax(?![A-Za-z@]))?"
    r"|\\(?:big|med|small)(?:skip|break)(?![A-Za-z@])"
    r"|\\vfill?(?![A-Za-z@])"
    # booktabs' space between the rows of a table.
    r"|\\addlinespace(?![A-Za-z@])(?:\s*\[[^\]]*\])?)([ \t]*)"
)
# In TeX, \vskip, \vglue, \vfil, \vfill, \addvspace, \par and \bigbreak, \medbreak,
# \smallbreak end the paragraph they stand in; \vspace, \bigskip, \medskip and
# \smallskip leave it whole.
ENDS_PARAGRAPH = re.compile(r"\\(?:vskip|vglue|vfill?|addvspace|par|(?:big|med|small)break)(?![A-Za-z@])")
PAR = re.compile(r"\\par(?![A-Za-z@])")
# A line of TeX up to its comment, the first % that no backslash escapes.
TEX_CODE = re.compile(r"(?:[^\\%]|\\.)*")


def without_vertical_space(text: str) -> str:
    """The text without TeX's vertical-space commands, spaced as TeX spaces it.

    Spaces on both sides of one stay one space (LaTeX's \\@bsphack and \\@esphack);
    a space after one that ends in a name or a unit (\\smallskip, \\vskip 6pt) is
    no space, for TeX reads it as part of the command.
    """
    if "\\" not in text:
        return text

    def space(match) -> str:
        before, after = match.group(1), match.group(2)
        if re.search(r"[A-Za-z@]$", match.string[match.end(1):match.start(2)]):
            after = ""
        return " " if before and after else before or after

    return VERTICAL_SPACE.sub(space, text)


def tex_left(line: str) -> str:
    """What is left of a line's TeX without its comment, its vertical space and \\par."""
    return PAR.sub("", without_vertical_space(TEX_CODE.match(line).group())).strip()


def chapter_line(raw: str) -> str | None:
    """A line of a chapter as the readers take it (iter_blocks, figure_captions): without vertical space.

    A line whose TeX holds nothing but vertical space and \\par is no line at all
    (None) where TeX leaves the paragraph whole, as for 图1.4's \\vspace{12bp}, and
    an empty line, which ends the paragraph, where TeX ends it; inside a note that
    spans lines, iter_blocks reads on (see there). Beside other text the space is
    dropped, in the line's comment too, and the line read on: the readers take a
    line whole, so a \\vskip or \\vfill there does not split the paragraph as it
    would in TeX.
    """
    if "\\" not in raw:
        return raw
    code = TEX_CODE.match(raw).group()
    if (VERTICAL_SPACE.search(code) or PAR.search(code)) and not tex_left(code):
        return "" if ENDS_PARAGRAPH.search(code) else None
    return without_vertical_space(raw)


# What TeX reads verbatim in running text, where % and braces are characters: the
# target of \url and \href (a link written in Markdown keeps its %E8…) and
# \verb|…|, also with a space before its delimiter. In a note's text TeX has read
# such a % as a comment already, and refuses \verb, so that LaTeX fails; the note
# is read here as written, as Word's note formatter reads it.
VERBATIM = re.compile(r"\\(?:url|href)\s*\{[^{}]*\}|\\verb\*?[ \t]*([^A-Za-z\s*]).*?\1")


def in_note(lines: list[str]) -> bool:
    """Whether the TeX of these lines leaves a \\footnote{ open, at any depth of braces:
    comments, escaped braces (\\{) and what TeX reads verbatim in running text
    (\\url{…}, \\verb|…|) aside."""
    notes: list[bool] = []  # one per brace left open: whether it opens a note
    for line in lines:
        code = TEX_CODE.match(VERBATIM.sub("", line)).group()
        for token in re.finditer(r"\\footnote\s*\{|\\.|[{}]", code):
            if token.group() == "}":
                if notes:
                    notes.pop()
            elif token.group() == "{" or token.group().startswith("\\footnote"):
                notes.append(token.group() != "{")
    return any(notes)


def clean_latex_text(text: str, *, strip: bool = True) -> str:
    text = without_vertical_space(text)
    # Plain sample-count expressions do not need TeX math delimiters in Word.
    text = re.sub(r"(?<!\\)\$([A-Za-z]\s*=\s*\d+(?:\.\d+)?)\$", r"\1", text)
    # The .toc generated by ctex expands \quad in chapter titles this way.
    text = re.sub(r"\\hskip\s*[-+]?(?:\d+(?:\.\d+)?)(?:em|ex|pt|bp|cm|mm)\s*\\relax\s*", " ", text)
    replacements = {
        r"\%": "%",
        r"\&": "&",
        r"\_": "_",
        r"\#": "#",
        r"\$": "$",
        r"\quad": " ",
        r"\rightarrow": "->",
        r"\Rightarrow": "=>",
        r"``": "“",
        r"''": "”",
        "~": " ",
    }
    for old, new in replacements.items():
        text = text.replace(old, new)
    # Preserve URLs verbatim while rendering TeX's conventional dash syntax.
    text = re.sub(r"(?:https?://|www\.)[^\s{}]+|---|--",
                  lambda m: m.group() if m.group().startswith(("http://", "https://", "www."))
                  else ("—" if m.group() == "---" else "–"), text)
    for _ in range(4):
        # A TeX mbox is unbreakable. Preserve visible spacing with nonbreaking
        # spaces and use WORD JOINER to prevent breaks between other characters.
        updated = re.sub(r"\\mbox\{([^{}]*)\}",
                         lambda m: "\u2060".join(m.group(1).replace(" ", "\u00a0")), text)
        updated = re.sub(r"\\(?:emph|texttt|bttlaotext|bttthaitext|bttsymbol)\{([^{}]*)\}", r"\1", updated)
        if updated == text:
            break
        text = updated
    text = re.sub(r"\\small\s+", "", text)
    return text.strip() if strip else text


def add_centered_paragraph(doc: Document, text: str, *, size: float, east_asia: str = "宋体", ascii_font: str = "Times New Roman", bold: bool = False, before: float = 0, after: float = 0) -> None:
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.first_line_indent = Cm(0)
    paragraph.paragraph_format.line_spacing = 1
    paragraph.paragraph_format.space_before = Pt(before)
    paragraph.paragraph_format.space_after = Pt(after)
    run = paragraph.add_run(text)
    set_run_font(run, east_asia=east_asia, ascii_font=ascii_font, size=size, bold=bold)


def add_plain_paragraph(doc: Document, text: str, *, size: float = 12, east_asia: str = "宋体", ascii_font: str = "Times New Roman", indent: float | None = None, line_spacing: float = 22, after: float = 0) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.first_line_indent = Pt(2 * size) if indent is None else Cm(indent)
    paragraph.paragraph_format.line_spacing = Pt(line_spacing)
    paragraph.paragraph_format.space_after = Pt(after)
    run = paragraph.add_run(text)
    set_run_font(run, east_asia=east_asia, ascii_font=ascii_font, size=size)


def add_label_value_paragraph(doc: Document, label: str, value: str, *, label_font: str = "黑体", value_font: str = "宋体", size: float = 14) -> None:
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.first_line_indent = Cm(0)
    paragraph.paragraph_format.line_spacing = Pt(22)
    label_run = paragraph.add_run(label)
    set_run_font(label_run, east_asia=label_font, size=size, bold=True)
    value_run = paragraph.add_run(value)
    set_run_font(value_run, east_asia=value_font, size=size)


def add_copyright_page(doc: Document, statements: list[str]) -> None:
    """The declaration page: the originality statement and the statement on the use of the work, in the school's words."""
    originality, use = statements
    add_centered_paragraph(doc, "学位论文原创性声明", size=16, east_asia="黑体", bold=True, after=18)
    add_plain_paragraph(
        doc,
        originality,
        size=12,
    )
    for _ in range(2):
        doc.add_paragraph("")
    add_plain_paragraph(doc, "本人签名：                    日期：      年    月    日", size=12, indent=0)
    for _ in range(4):
        doc.add_paragraph("")
    add_centered_paragraph(doc, "在学期间研究成果使用说明书", size=16, east_asia="黑体", bold=True, after=18)
    add_plain_paragraph(
        doc,
        use,
        size=12,
    )
    for _ in range(2):
        doc.add_paragraph("")
    add_plain_paragraph(doc, "本人签名：                 导师签名：", size=12, indent=0)
    add_plain_paragraph(doc, "日期：      年    月    日", size=12, indent=0)


def extract_abstracts(main_tex: str) -> dict[str, tuple[str, str]]:
    sources = [main_tex]
    for rel in re.findall(r"\\input\{([^}]+)\}", main_tex):
        path = ROOT / f"{rel}.tex"
        if path.exists():
            sources.append(read(path))

    result: dict[str, tuple[str, str]] = {}
    for source in sources:
        for macro, key in (("BTTChineseAbstract", "cn"), ("BTTEnglishAbstract", "en")):
            if key in result:
                continue
            match = re.search(rf"\\{macro}\{{(.*?)\}}\{{(.*?)\}}", source, re.S)
            if not match:
                continue
            body = match.group(1).replace("%", "")
            keywords = clean_latex_text(match.group(2).replace("%", ""), strip=True)
            paragraphs = [
                re.sub(r"\s+", " ", clean_latex_text(item, strip=True)).strip()
                for item in re.split(r"\\par", body)
                if re.sub(r"\s+", " ", clean_latex_text(item, strip=True)).strip()
            ]
            result[key] = ("\n\n".join(paragraphs), keywords)
    return result


def add_chinese_abstract(doc: Document, meta: dict[str, str], body: str, keywords: str) -> None:
    add_centered_paragraph(doc, meta.get("title", ""), size=16, east_asia="黑体", bold=True, after=12)
    add_centered_paragraph(doc, "中  文  摘  要", size=15, east_asia="黑体", bold=True, after=18)
    add_bookmark(doc.paragraphs[-1], toc_bookmark("中文摘要"))
    for paragraph in body.split("\n\n"):
        add_plain_paragraph(doc, paragraph, size=14, east_asia="宋体", line_spacing=22)
    doc.add_paragraph("")
    add_label_value_paragraph(doc, "关键词：", keywords, size=14)


def add_english_abstract(doc: Document, meta: dict[str, str], body: str, keywords: str) -> None:
    add_centered_paragraph(doc, meta.get("title_en", "").upper(), size=16, east_asia="宋体", ascii_font="Times New Roman", bold=True, after=10)
    add_centered_paragraph(doc, "ABSTRACT", size=15, east_asia="宋体", ascii_font="Times New Roman", bold=True, after=14)
    add_bookmark(doc.paragraphs[-1], toc_bookmark("ABSTRACT"))
    for paragraph in body.split("\n\n"):
        add_plain_paragraph(doc, paragraph, size=14, east_asia="宋体", ascii_font="Times New Roman", line_spacing=22)
    add_label_value_paragraph(doc, "KEY WORDS: ", keywords, label_font="宋体", value_font="宋体", size=14)


class Footnotes:
    """Real OOXML notes; Word calculates per-page numbering when paginating."""

    def __init__(self, doc: Document, *, url_footnotes_left: bool = False):
        self.root = OxmlElement("w:footnotes")
        self.count = 0
        self.part = Part(PackURI("/word/footnotes.xml"),
                         "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
                         b"", doc.part.package)
        doc.part.relate_to(self.part, RT.FOOTNOTES)
        for note_id, kind in [(-1, "separator"), (0, "continuationSeparator")]:
            note = OxmlElement("w:footnote")
            note.set(qn("w:id"), str(note_id))
            note.set(qn("w:type"), kind)
            paragraph = OxmlElement("w:p")
            run = OxmlElement("w:r")
            run.append(OxmlElement("w:" + kind))
            paragraph.append(run)
            note.append(paragraph)
            self.root.append(note)
        self.doc = doc
        self.url_footnotes_left = url_footnotes_left
        self.sync()

    def sync(self) -> None:
        self.part._blob = etree.tostring(self.root, xml_declaration=True, encoding="UTF-8", standalone=True)

    # In a note that holds a run of works, the first work is set as a single
    # note is (mark, space, text) and each later work's first line is indented to
    # where that text starts in Word; wrapped lines return to the margin. In Word
    # the mark is the note number in 宋体 (SimSun, which Word ships): ① is one em
    # wide, and as a superscript SimSun sets it at half size (its OS/2
    # ySuperscriptXSize, 128 of 256 units), so 4.5 pt at 9 pt; the space after it
    # is Times New Roman's, 0.25 em, 2.25 pt. 6.75 pt in all.
    RUN_INDENT = Pt(6.75)

    def add(self, paragraph, text: str | list[str]) -> None:
        """One note mark and one note: a work's text, or a run of works, one per paragraph."""
        works = [text] if isinstance(text, str) else list(text)
        self.count += 1
        run = paragraph.add_run()
        set_run_font(run, size=12)
        run.font.superscript = True
        mark = OxmlElement("w:footnoteReference")
        mark.set(qn("w:id"), str(self.count))
        run._r.append(mark)
        note = OxmlElement("w:footnote")
        note.set(qn("w:id"), str(self.count))
        # Use python-docx's paragraph support, then move the XML to the note part.
        for index, work in enumerate(works):
            p = self.doc.add_paragraph()
            p.paragraph_format.first_line_indent = self.RUN_INDENT if index else Pt(0)
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.0
            if self.url_footnotes_left and re.search(r"(?:https?://|www\.)[^\W_][^\s<>]*", work, re.IGNORECASE):
                p.alignment = WD_ALIGN_PARAGRAPH.LEFT
            if index == 0:
                marker = p.add_run()
                set_run_font(marker, size=9)
                marker.font.superscript = True
                marker._r.append(OxmlElement("w:footnoteRef"))
            # Lao and Thai take their own fonts run by run, as in the body and
            # the bibliography; the rest of the note stays Times New Roman / 宋体.
            for segment in script_segments((" " if index == 0 else "") + work):
                set_run_font(p.add_run(segment), size=9)
            note.append(p._p)
        self.root.append(note)
        self.sync()

    def finish(self) -> None:
        for parent in [self.doc.settings.element] + [s._sectPr for s in self.doc.sections]:
            old = parent.find(qn("w:footnotePr"))
            if old is not None:
                parent.remove(old)
            properties = OxmlElement("w:footnotePr")
            for tag, value in [("pos", "pageBottom"), ("numFmt", "decimalEnclosedCircle"), ("numStart", "1"), ("numRestart", "eachPage")]:
                node = OxmlElement("w:" + tag)
                node.set(qn("w:val"), value)
                properties.append(node)
            if parent.tag == qn("w:sectPr"):
                position = sum(child.tag in (qn("w:headerReference"), qn("w:footerReference")) for child in parent)
                parent.insert(position, properties)
            else:
                parent.append(properties)


def word_url_footnotes_left_enabled(main: str) -> bool:
    """Read the explicit Word-only opt-in from the frozen entry preamble."""
    preamble = main.partition(r"\begin{document}")[0]
    return bool(re.search(r"(?m)^[ \t]*\\BTTWordUrlFootnotesLeft(?:\{\})?[ \t]*(?:%[^\n]*)?$", preamble))


def year_page_keys(bbl: Path) -> set[str]:
    """Works whose printed entry ends with the year, so a cited page reads "年份:页码".

    The rule of the LaTeX template's \\BTTYearPageLocators: every work except a
    journal article (or periodical) and a chapter or conference paper that has
    its own pages, which already ends with its page range.
    """
    if not bbl.exists():
        return set()
    keys = set()
    for entry in re.finditer(r"\\entry\{([^{}]+)\}\{([^{}]*)\}.*?\\endentry", bbl.read_text(encoding="utf-8"), re.S):
        kind = entry.group(2)
        has_pages = bool(re.search(r"\\field\{pages\}", entry.group()))
        if kind in ("article", "periodical") or (has_pages and kind in ("incollection", "inproceedings", "inbook")):
            continue
        keys.add(entry.group(1))
    return keys


URL_AT_END = re.compile(r"(?:https?|ftp)://\S+$")
LOCATOR_PART = re.compile(r"^\s*(?P<prefix>[^第，,]*?)\s*第\s*(?P<pages>[^页頁]+?)\s*[页頁]\s*(?:[，,]\s*(?P<rest>.*?))?\s*$")
LOCATOR_BARE = re.compile(r"^\s*(?:pp?\.\s*)?(?P<pages>\d[\d\s–—~、,-]*?)\s*(?:[，,]\s*(?P<rest>[^\d\s].*?))?\s*$")


def print_locator(raw: str, journal: bool) -> tuple[str, str]:
    """A footnote locator as the school prints it (\\BTTYearPageLocators): (delimiter, text).

    The manuscript keeps the locator as written ("第38–40页，图5", "PDF第5页"), so the
    cited page can still be opened; only the printed note changes. A locator is
    parts joined by "；". A part "第P页[，X]" prints "P, X" for a work whose entry
    ends with its year (page lists "41、47" as "41, 47"; a page range with a hyphen,
    "38-40", as in the school's sample "1979：115", "2000：1-5") and X alone for a
    journal, whose entry ends with its own range. A page of the file ("PDF第5页")
    prints as a page, "5" (the reviewer's correction of 2026-12-08); any other
    prefix before 第 prints as written for a year-ending work and, but for X, is
    dropped for a journal. A part with no page prints as written. Parts join with
    "; ". The delimiter is ":" with no space when the first part has a page and the
    work ends with its year ("2003:5"), otherwise ", ". The same rule as the
    thesis template's \\bttparselocator. A note whose entry ends with its web
    address puts a space after the colon (note_text), as the template does.
    """
    raw = raw.strip()
    if not raw:
        return "", ""
    pieces: list[str] = []
    first_has_page = None
    for part in re.split(r"\s*[；;]\s*", raw):
        if not part:
            continue
        match = LOCATOR_PART.match(part)
        prefix = (match.group("prefix") if match else "") or ""
        if not match:
            match = LOCATOR_BARE.match(part)
        if first_has_page is None:
            first_has_page = bool(match)
        if not match:
            pieces.append(part.strip())
            continue
        rest = (match.group("rest") or "").strip()
        if journal:
            if rest:
                pieces.append(rest)
            continue
        if prefix and prefix.strip().upper() != "PDF":
            head = part.strip() if not rest else re.split(r"\s*[，,]\s*", part.strip(), maxsplit=1)[0]
        else:
            head = re.sub(r"\s*、\s*", ", ", match.group("pages").strip())
            head = re.sub(r"(?<=\d)\s*[–—~-]\s*(?=\d)", "-", head)
        pieces.append(head + (", " + rest if rest else ""))
    text = "; ".join(pieces)
    if not text:
        return "", ""
    return (":" if first_has_page and not journal else ", "), text


def build_citation_formatter(doc=None, references_by_key=None, footnotes=False, *, url_footnotes_left=False,
                             year_page: set[str] | None = None) -> tuple[callable, list[str], dict[str, int]]:
    """year_page: with the template's \\BTTYearPageLocators, the keys whose entry ends with the year;
    each locator is then printed by print_locator, and the note ends with a full stop, as in the PDF."""
    order: list[str] = []
    numbers: dict[str, int] = {key: i + 1 for i, key in enumerate(references_by_key or {})}
    notes = Footnotes(doc, url_footnotes_left=url_footnotes_left) if footnotes else None
    token_re = re.compile(
        r"\\pagescite(?:\[([^\]]+)\])?\{([^}]+)\}"
        r"|\\cite(?:\[([^\]]+)\])?\{([^}]+)\}"
        r"|\\textbf\{([^{}]*)\}"
        # A hand-written note, \footnote{text}: braces nested two deep.
        r"|\\footnote\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}"
    )

    def cite_number(key: str) -> int:
        key = key.strip()
        if key not in numbers:
            numbers[key] = len(order) + 1
            order.append(key)
        return numbers[key]

    def add_text_run(paragraph, text: str, *, bold: bool) -> None:
        cleaned = clean_latex_text(text, strip=False)
        if not cleaned:
            return
        for segment in script_segments(cleaned):
            run = paragraph.add_run(segment)
            set_run_font(run, east_asia="宋体", size=12, bold=bold)

    def add_citation_run(paragraph, text: str) -> None:
        run = paragraph.add_run(text)
        set_run_font(run, east_asia="宋体", size=12)
        run.font.superscript = True

    def cited_keys(keys: str) -> list[str]:
        found = [k.strip() for k in keys.split(",") if k.strip()]
        for key in found:
            if references_by_key is not None and key not in references_by_key:
                raise ValueError("Citation missing from printed bibliography: " + key)
        return found

    def note_text(key: str, locator: str) -> str:
        normalized_locator = re.sub(r"(?<=\d)--(?=\d)", "–", clean_latex_text(locator)) if locator else ""
        suffix = "，" + normalized_locator if normalized_locator else ""
        text = re.sub(r"^\[\d+\]\s*", "", references_by_key[key])
        if year_page is not None:
            delimiter, printed = print_locator(normalized_locator, key not in year_page)
            if printed:
                text = re.sub(r"[.。]\s*$", "", text)
                # An entry that ends with its web address takes the page after ": ", so that
                # the page does not read as part of the address (the author's choice of
                # 2026-12-09); the template does the same.
                if delimiter == ":" and URL_AT_END.search(text):
                    delimiter = ": "
            # A journal cited for a page alone: the note is the entry as printed.
            suffix = delimiter + printed + "." if printed else ""
        elif normalized_locator:
            text = re.sub(r"[.。]\s*$", "", text)
        return text + suffix

    def footnote_run(paragraph, run: list[tuple[str, str]]) -> None:
        """A run of citations with nothing between them is one note, one work a line
        (reviewer comment 39; the template does the same); a single one is a note as before."""
        works = [(key, locator) for keys, locator in run for key in cited_keys(keys)]
        texts = [note_text(key, locator) for key, locator in works]
        if texts:
            notes.add(paragraph, texts[0] if len(texts) == 1 else texts)

    def citation(paragraph, keys: str, locator: str) -> None:
        """A numbered citation in the text, "[n]" or "[n，locator]" (no footnotes)."""
        for key in cited_keys(keys):
            normalized_locator = re.sub(r"(?<=\d)--(?=\d)", "–", clean_latex_text(locator)) if locator else ""
            suffix = "，" + normalized_locator if normalized_locator else ""
            add_citation_run(paragraph, f"[{cite_number(key)}{suffix}]")

    def plain_note(paragraph, content: str) -> None:
        """A hand-written footnote: one mark and one note, its text as written,
        numbered with the citation notes and built as a single one is."""
        nonlocal notes
        if re.search(r"\\(?:[a-zA-Z]*cite[a-zA-Z]*|footnote)\b", content):
            raise ValueError("A citation or note inside a footnote cannot be set in Word: " + content[:80])
        if notes is None:
            notes = Footnotes(doc, url_footnotes_left=url_footnotes_left)
            add_formatted_runs.footnotes = notes
        notes.add(paragraph, clean_latex_text(content))

    def add_formatted_runs(paragraph, text: str, *, bold: bool = False) -> None:
        pos = 0
        # Footnote citations wait here while the next token follows with nothing between.
        run: list[tuple[str, str]] = []

        def flush() -> None:
            if run:
                footnote_run(paragraph, run)
                run.clear()

        for match in token_re.finditer(text):
            if match.start() > pos:
                flush()
                add_text_run(paragraph, text[pos:match.start()], bold=bold)

            cite = None
            if match.group(2) is not None:
                cite = (match.group(2), match.group(1) or "")
            elif match.group(4) is not None:
                cite = (match.group(4), match.group(3) or "")
            # Citations are notes only in footnote-citation mode; a hand-written
            # note may have made the notes part in a numbered thesis too.
            if cite is not None and footnotes:
                run.append(cite)
            elif cite is not None:
                citation(paragraph, *cite)
            elif match.group(5) is not None:
                flush()
                add_formatted_runs(paragraph, match.group(5), bold=True)
            elif match.group(6) is not None:
                # Only citations merge: a note beside a citation stays a note of its own.
                flush()
                plain_note(paragraph, match.group(6))

            pos = match.end()

        flush()
        if pos < len(text):
            add_text_run(paragraph, text[pos:], bold=bold)

    add_formatted_runs.footnotes = notes
    return add_formatted_runs, order, numbers


def add_cover(doc: Document, meta: dict[str, str]) -> None:
    def centered(
        text: str,
        size: float,
        *,
        east_asia: str = "宋体",
        ascii_font: str = "Times New Roman",
        bold: bool = False,
        before: float = 0,
        after: float = 0,
    ) -> None:
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Cm(0)
        p.paragraph_format.line_spacing = 1
        p.paragraph_format.space_before = Pt(before)
        p.paragraph_format.space_after = Pt(after)
        run = p.add_run(text)
        set_run_font(run, east_asia=east_asia, ascii_font=ascii_font, size=size, bold=bold)

    logo_path_text = meta.get("logo_path")
    if logo_path_text:
        logo_path = ROOT / logo_path_text
        if logo_path.exists():
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.LEFT
            p.paragraph_format.first_line_indent = Cm(0)
            p.paragraph_format.left_indent = Cm(0.45)
            p.paragraph_format.line_spacing = 1
            p.paragraph_format.space_after = Pt(30)
            p.add_run().add_picture(str(logo_path), width=Cm(2.25))

    wordmark_path_text = meta.get("wordmark_path")
    if wordmark_path_text:
        wordmark_path = ROOT / wordmark_path_text
        if wordmark_path.exists():
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.first_line_indent = Cm(0)
            p.paragraph_format.line_spacing = 1
            p.paragraph_format.space_after = Pt(2)
            p.add_run().add_picture(str(wordmark_path), width=Cm(7.73))

    centered(meta.get("degree_type", "博士研究生学位论文"), 30, east_asia="华文新魏", bold=True, after=30)
    title_lines = [
        clean_latex_text(line)
        for line in (meta.get("title_cover") or meta.get("title", "")).split(r"\\")
        if line.strip()
    ]
    for index, title_line in enumerate(title_lines):
        centered(title_line, 18, east_asia="宋体", bold=True, after=0 if index < len(title_lines) - 1 else 16)
    centered(meta.get("title_en", ""), 18, east_asia="宋体", ascii_font="Times New Roman", bold=True, after=14)

    fields = [
        ("姓    名", meta.get("author", "")),
        ("学    号", meta.get("student_id", "")),
        ("培养单位", meta.get("college", "")),
        ("专业名称", meta.get("major", "")),
        ("研究方向", meta.get("direction", "")),
        ("导师姓名", meta.get("supervisor", "")),
    ]
    field_table = doc.add_table(rows=len(fields), cols=2)
    field_table.alignment = WD_TABLE_ALIGNMENT.CENTER
    field_table.autofit = False
    for row_idx, (label, value) in enumerate(fields):
        label_cell = field_table.cell(row_idx, 0)
        value_cell = field_table.cell(row_idx, 1)
        for cell in (label_cell, value_cell):
            clear_cell_borders(cell)
            set_cell_margins(cell, top=45, bottom=45, start=40, end=40)
        set_cell_width(label_cell, 3.4)
        set_cell_width(value_cell, 7.6)
        set_cell_bottom_border(value_cell)

        label_p = label_cell.paragraphs[0]
        label_p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        label_p.paragraph_format.first_line_indent = Cm(0)
        label_run = label_p.add_run(f"{label}：")
        set_run_font(label_run, east_asia="宋体", size=16)

        value_p = value_cell.paragraphs[0]
        value_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        value_p.paragraph_format.first_line_indent = Cm(0)
        value_run = value_p.add_run(value)
        set_run_font(value_run, east_asia="宋体", size=16)

    centered(meta.get("date_cn", ""), 16, after=0)


def parse_toc(toc_path: Path) -> list[tuple[str, str, str]]:
    if not toc_path.exists():
        return []
    entries = []
    pattern = re.compile(r"\\contentsline \{([^}]+)\}\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}\{([^}]+)\}")
    for line in read(toc_path).splitlines():
        match = pattern.search(line)
        if match:
            level, title, page = match.groups()
            # LaTeX writes every level into the .toc and prints down to tocdepth;
            # the template's contents stop at the third level.
            if level not in ("section", "subsection", "subsubsection"):
                continue
            title = re.sub(r"\\[a-zA-Z]+\{([^}]*)\}", r"\1", title)
            entries.append((level, Numbering.heading(clean_latex_text(title)), page))
    return entries


def toc_bookmark(title: str) -> str:
    normalized = re.sub(r"\s+", "", title)
    return "btt_" + hashlib.sha1(normalized.encode()).hexdigest()[:20]


_bookmark_ids = iter(range(100000, 10**9))
# The front-matter pages the contents list, when they are numbered I, II, ...
FRONT_BOOKMARKS = frozenset(toc_bookmark(title) for title in ("中文摘要", "ABSTRACT", "图目录"))


def add_bookmark(paragraph, name: str) -> None:
    """Bookmark a whole paragraph, for a contents or list-of-figures page reference."""
    number = str(next(_bookmark_ids))
    start = OxmlElement("w:bookmarkStart")
    start.set(qn("w:id"), number)
    start.set(qn("w:name"), name)
    end = OxmlElement("w:bookmarkEnd")
    end.set(qn("w:id"), number)
    p_pr = paragraph._p.pPr
    paragraph._p.insert(1 if p_pr is not None else 0, start)
    paragraph._p.append(end)


def add_toc_page(paragraph, title: str, page: str, *, bookmark: str | None = None) -> None:
    """The page of a contents or list-of-figures line: a page reference holding a stored number.

    No field in the file is marked dirty, and the document does not ask for
    its fields to be updated on opening. Seen in Word for Mac 16.115 (unlicensed,
    2026-12-06), in 12-page test documents as in the thesis: one dirty field
    anywhere makes Word update every field while it opens the file, without
    asking, and every field that depends on a page (PAGEREF, PAGE, NUMPAGES,
    the entries of a TOC field) comes out as 1; updateFields answered Yes does
    the same. A simple or a complex field, with or without \\h, makes no
    difference. So Word shows the number refresh_toc_cache stored, which is
    LibreOffice's pagination and can be some pages from where Word breaks.
    Updating the fields in an open document (select all, then F9) should give
    Word's own pages; that needs a licensed Word and was not seen.
    """
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), f" PAGEREF {bookmark or toc_bookmark(title)} \\h ")
    run = paragraph.add_run(page)
    set_run_font(run, east_asia="宋体", size=12)
    field.append(run._r)
    paragraph._p.append(field)


def bookmark_headings(doc: Document) -> None:
    for index, paragraph in enumerate(doc.paragraphs, start=1):
        if paragraph.style.name not in ("Heading 1", "Heading 2", "Heading 3"):
            continue
        start = OxmlElement("w:bookmarkStart")
        start.set(qn("w:id"), str(index))
        start.set(qn("w:name"), toc_bookmark(paragraph.text))
        end = OxmlElement("w:bookmarkEnd")
        end.set(qn("w:id"), str(index))
        paragraph._p.insert(1, start)
        paragraph._p.append(end)


def add_static_toc(doc: Document, entries: list[tuple[str, str, str]]) -> None:
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Cm(0)
    run = p.add_run("目    录")
    set_run_font(run, east_asia="黑体", size=16, bold=False)
    p.paragraph_format.space_after = Pt(18)

    for level, title, page in entries:
        p = doc.add_paragraph(style="No Spacing")
        p.paragraph_format.first_line_indent = Cm(0)
        p.paragraph_format.left_indent = Pt({"section": 0, "subsection": 12, "subsubsection": 24}.get(level, 0))
        p.paragraph_format.line_spacing = Pt(21)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(15.5), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS)
        run = p.add_run(title)
        set_run_font(run, east_asia="宋体", size=14 if level == "section" else 12, bold=(level == "section"))
        p.add_run("\t")
        add_toc_page(p, title, page)


FIGURE_CAPTION = re.compile(r"\\bttfigurecaption\{([^{}]+)\}")


def figure_captions(paths: list[Path]) -> list[str]:
    """The figure captions in the order the body sets them (the rule iter_blocks applies)."""
    captions = []
    for path in paths:
        for raw in read(path).splitlines():
            line = chapter_line(raw)
            if line is None:
                continue
            line = line.strip()
            if line.startswith("%"):
                continue
            match = FIGURE_CAPTION.match(line)
            if match:
                captions.append(Numbering.caption(clean_latex_text(match.group(1))))
    return captions


class FigureList:
    """图目录: each figure caption is bookmarked where it falls; the list refers to it by page."""

    def __init__(self, captions: list[str]):
        self.captions = captions
        self.count = 0

    @staticmethod
    def bookmark(index: int) -> str:
        return f"btt_fig_{index}"

    def mark(self, paragraph, caption: str) -> None:
        if self.count >= len(self.captions) or self.captions[self.count] != caption:
            raise ValueError("Figure caption out of step with the list of figures: " + caption)
        self.count += 1
        add_bookmark(paragraph, self.bookmark(self.count))

    def finish(self) -> None:
        if self.count != len(self.captions):
            raise ValueError(f"The list of figures names {len(self.captions)} figures; the body set {self.count}")


def add_list_of_figures(doc: Document, captions: list[str]) -> None:
    """图目录 after the abstracts: "图1－1 名称……页码", as the LaTeX template's \\BTTListOfFigures."""
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Cm(0)
    run = p.add_run("图  目  录")
    set_run_font(run, east_asia="黑体", size=16, bold=False)
    p.paragraph_format.space_after = Pt(18)
    add_bookmark(p, toc_bookmark("图目录"))
    for index, caption in enumerate(captions, start=1):
        p = doc.add_paragraph(style="No Spacing")
        p.paragraph_format.first_line_indent = Cm(0)
        p.paragraph_format.line_spacing = Pt(21)
        p.paragraph_format.tab_stops.add_tab_stop(Cm(15.5), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS)
        run = p.add_run(caption)
        set_run_font(run, east_asia="宋体", size=12)
        p.add_run("\t")
        add_toc_page(p, caption, "1", bookmark=FigureList.bookmark(index))


def iter_blocks(paths: list[Path]):
    for path in paths:
        paragraph_lines: list[str] = []

        def flush_paragraph():
            nonlocal paragraph_lines
            if paragraph_lines:
                text = " ".join(paragraph_lines)
                paragraph_lines = []
                return ("paragraph", text)
            return None

        lines = read(path).splitlines()
        idx = 0
        pending_table_caption: str | None = None

        while idx < len(lines):
            source = lines[idx]
            raw = chapter_line(source)
            idx += 1
            if raw is None:
                # Vertical space that leaves the paragraph whole (图1.4's \vspace{12bp}).
                continue
            line = raw.strip()

            if (not line and source.strip() or line.startswith("%")) and in_note(paragraph_lines):
                # A line of \par, of space that ends a paragraph (\vskip, \smallbreak) or of a comment
                # inside a note that spans lines (\footnote{… \par …}): TeX ends the note's own paragraph
                # there, or reads nothing, and the body's paragraph goes on. The note is kept whole,
                # without the line, and Word sets it as one paragraph; cut there, the body would print
                # \footnote{ and no note be made.
                continue

            if not line or line.startswith("%"):
                block = flush_paragraph()
                if block:
                    yield block
                continue

            heading = re.match(r"\\(section|subsection|subsubsection|paragraph)\{([^{}]+)\}", line)
            if heading:
                block = flush_paragraph()
                if block:
                    yield block
                # "paragraph" already names a block of body text here.
                yield ("heading4" if heading.group(1) == "paragraph" else heading.group(1), heading.group(2))
                continue

            if line == r"\clearpage":
                block = flush_paragraph()
                if block:
                    yield block
                yield ("pagebreak", "")
                continue

            note = re.fullmatch(r"\\bttnote\{(.*)\}", line)
            if note:
                block = flush_paragraph()
                if block:
                    yield block
                yield ("note", note.group(1))
                continue

            if line.startswith(r"\begin{tikzpicture}"):
                block = flush_paragraph()
                if block:
                    yield block
                picture = [raw]
                while r"\end{tikzpicture}" not in picture[-1] and idx < len(lines):
                    picture.append(lines[idx])
                    idx += 1
                if r"\end{tikzpicture}" not in picture[-1]:
                    raise ValueError("Unclosed TikZ picture in " + str(path))
                yield ("image", (str(render_tikz_image("\n".join(picture))), r"width=0.95\textwidth"))
                continue

            table_caption = re.match(r"\\btttablecaption\{(.+)\}", line)
            if table_caption:
                block = flush_paragraph()
                if block:
                    yield block
                pending_table_caption = table_caption.group(1)
                continue

            table_start = re.match(r"\\begin\{(tabular|longtable)\}\{(.+)\}", line)
            if table_start:
                block = flush_paragraph()
                if block:
                    yield block
                table_lines: list[str] = []
                while idx < len(lines):
                    table_line = lines[idx].strip()
                    idx += 1
                    # The table ends where its TeX does, vertical space or a comment beside it
                    # (\end{tabular}\vspace{6pt}), as chapter_line reads the line that begins it.
                    if tex_left(table_line) == "\\end{" + table_start.group(1) + "}":
                        break
                    table_lines.append(table_line)
                yield (
                    "table",
                    {
                        "caption": pending_table_caption or "",
                        "colspec": table_start.group(2),
                        "multipage": table_start.group(1) == "longtable",
                        "rows": parse_latex_table_rows(table_lines),
                    },
                )
                pending_table_caption = None
                continue

            caption = FIGURE_CAPTION.match(line)
            if caption:
                block = flush_paragraph()
                if block:
                    yield block
                yield ("caption", caption.group(1))
                continue

            image = re.search(r"\\includegraphics(?:\[([^\]]+)\])?\{([^}]+)\}", line)
            if image:
                block = flush_paragraph()
                if block:
                    yield block
                yield ("image", (image.group(2), image.group(1) or ""))
                continue

            if line in {r"\begin{center}", r"\end{center}", r"\songti\zihao{5}", r"\btttablefont",
                        r"\begin{minipage}{\textwidth}", r"\end{minipage}", r"\noindent"}:
                block = flush_paragraph()
                if block:
                    yield block
                continue

            paragraph_lines.append(line)

        block = flush_paragraph()
        if block:
            yield block


def parse_latex_table_rows(lines: list[str]) -> list[list[str]]:
    rows: list[list[str]] = []
    for line in lines:
        if line == r"\endhead":
            continue
        if not line or line in {r"\toprule", r"\midrule", r"\bottomrule"}:
            continue
        line = re.sub(r"\\(?:toprule|midrule|bottomrule)\b", "", line).strip()
        if not line:
            continue
        # Space between rows is no row: \addlinespace, a \vspace of its own,
        # \noalign{\vskip 2pt}, and the [4pt] of a row's \\[4pt].
        line = re.sub(r"\\noalign\s*\{\s*\}", "", without_vertical_space(line))
        line = re.sub(r"\\\\\*?\s*(?:\[[^\]]*\])?\s*$", "", line).strip()
        if not line:
            continue
        cells = [clean_latex_text(cell.replace(r"\&", "&")) for cell in re.split(r"(?<!\\)&", line)]
        rows.append(cells)
    return rows


def parse_col_widths_cm(colspec: str, column_count: int) -> list[float]:
    text_width_cm = 15.5
    spec = re.sub(r"@\{[^}]*\}", "", colspec)
    widths: list[float | None] = []
    idx = 0
    while idx < len(spec):
        if spec[idx] in "lcr":
            widths.append(None)
            idx += 1
            continue
        match = re.match(r"p\{([0-9.]+)(\\textwidth|cm)\}", spec[idx:])
        if match:
            value = float(match.group(1))
            widths.append(value * text_width_cm if match.group(2) == r"\textwidth" else value)
            idx += match.end()
            continue
        idx += 1

    if len(widths) < column_count:
        widths.extend([None] * (column_count - len(widths)))
    widths = widths[:column_count]

    table_width = 14.8
    fixed = sum(width for width in widths if width is not None)
    auto_count = sum(1 for width in widths if width is None)
    auto_width = max(1.8, (table_width - fixed) / auto_count) if auto_count else 0
    resolved = [width if width is not None else auto_width for width in widths]
    total = sum(resolved)
    if total > table_width:
        scale = table_width / total
        resolved = [width * scale for width in resolved]
    return resolved


def parse_col_alignments(colspec: str, column_count: int) -> list | None:
    """Read basic LaTeX column alignment, leaving complex specs unchanged."""
    spec = re.sub(r"@\{[^}]*\}", "", colspec)
    alignments = []
    idx = 0
    while idx < len(spec):
        if spec[idx].isspace() or spec[idx] == "|":
            idx += 1
            continue
        if spec[idx] in "lcr":
            alignments.append({"l": WD_ALIGN_PARAGRAPH.LEFT,
                               "c": WD_ALIGN_PARAGRAPH.CENTER,
                               "r": WD_ALIGN_PARAGRAPH.RIGHT}[spec[idx]])
            idx += 1
            continue
        match = re.match(r"p\{[0-9.]+(?:\\textwidth|cm)\}", spec[idx:])
        if not match:
            return None
        alignments.append(WD_ALIGN_PARAGRAPH.LEFT)
        idx += match.end()
    return alignments if len(alignments) == column_count else None


def set_cell_margins(cell, *, top: int = 80, bottom: int = 80, start: int = 120, end: int = 120) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for margin, value in (("top", top), ("bottom", bottom), ("start", start), ("end", end)):
        node = tc_mar.find(qn(f"w:{margin}"))
        if node is None:
            node = OxmlElement(f"w:{margin}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_cell_border(cell, edge: str, *, val: str = "nil", color: str = "auto", size: int = 0, space: int = 0) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_borders = tc_pr.first_child_found_in("w:tcBorders")
    if tc_borders is None:
        tc_borders = OxmlElement("w:tcBorders")
        tc_pr.append(tc_borders)
    border = tc_borders.find(qn(f"w:{edge}"))
    if border is None:
        border = OxmlElement(f"w:{edge}")
        tc_borders.append(border)
    border.set(qn("w:val"), val)
    border.set(qn("w:sz"), str(size))
    border.set(qn("w:space"), str(space))
    border.set(qn("w:color"), color)


def clear_cell_borders(cell) -> None:
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        set_cell_border(cell, edge)


def set_cell_bottom_border(cell) -> None:
    set_cell_border(cell, "bottom", val="single", color="000000", size=8, space=0)


def apply_three_line_table_borders(table) -> None:
    """Apply academic three-line table borders to a Word table."""
    row_count = len(table.rows)
    if row_count == 0:
        return
    for row in table.rows:
        for cell in row.cells:
            clear_cell_borders(cell)

    for cell in table.rows[0].cells:
        set_cell_border(cell, "top", val="single", color="000000", size=12, space=0)
        set_cell_border(cell, "bottom", val="single", color="000000", size=8, space=0)

    for cell in table.rows[-1].cells:
        set_cell_border(cell, "bottom", val="single", color="000000", size=12, space=0)


def set_cell_width(cell, width_cm: float) -> None:
    cell.width = Cm(width_cm)
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.find(qn("w:tcW"))
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:w"), str(Cm(width_cm).twips))
    tc_w.set(qn("w:type"), "dxa")


# One blank line (one 22 pt body line) between body text and a figure or a
# table, above and below (the school's rule). A source note that follows a
# figure or table stays close to it and takes the gap below itself.
FLOAT_GAP = 22


def add_table_caption(doc: Document, text: str) -> None:
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.first_line_indent = Cm(0)
    paragraph.paragraph_format.line_spacing = Pt(16)
    paragraph.paragraph_format.space_before = Pt(FLOAT_GAP)
    paragraph.paragraph_format.space_after = Pt(4)
    paragraph.paragraph_format.keep_with_next = True
    run = paragraph.add_run(Numbering.caption(clean_latex_text(text)))
    set_run_font(run, east_asia="宋体", size=10.5)


# The body's text height in points: A4 less the 2.5 cm top and bottom margins
# (setup_section); headers and footers sit inside the margins.
TEXT_HEIGHT_PT = (29.7 - 2.5 - 2.5) / 2.54 * 72
# A table whose estimated height (with its caption) passes this share of the
# text height may break between rows. The estimate below errs by roughly a
# tenth either way, and a table taller than this would, if kept whole, leave
# most of a page blank before it whenever it does not start near a page top.
BREAKABLE_SHARE = 0.8


def _text_width_em(text: str) -> float:
    """Width of a cell's text in ems: CJK and full-width forms one em, others a half."""
    width = 0.0
    for char in text:
        code = ord(char)
        if code >= 0x2E80 or 0xFF00 <= code <= 0xFFEF:
            width += 1.0
        elif not char.isspace() or char == " ":
            width += 0.5
    return width


def estimated_table_height_pt(rows: list, widths_cm: list, *, font_size: float, line_spacing: float, cell_margin_pt: float, side_margin_pt: float) -> float:
    """A rough height for a Word table: each cell's text wrapped to its column.

    A row is as tall as its tallest cell; a cell takes as many lines as its
    text needs at the column's width (5 % added for breaks at word ends), plus
    its top and bottom margins."""
    total = 0.0
    for row in rows:
        lines = 1
        for col_idx, raw in enumerate(row):
            width_cm = widths_cm[col_idx] if col_idx < len(widths_cm) else widths_cm[-1]
            available = max(1.0, width_cm / 2.54 * 72 - side_margin_pt)
            cell_lines = 0
            for part in re.split(r"\\\\|\\newline|\n", raw):
                em = _text_width_em(clean_latex_text(part))
                # \texttt is set in a monospace face, about 0.6 em a character.
                em += sum(0.1 * len(clean_latex_text(m)) for m in re.findall(r"\\texttt\{([^{}]*)\}", part))
                cell_lines += max(1, math.ceil(em * font_size * 1.05 / available))
            lines = max(lines, cell_lines)
        total += lines * line_spacing + cell_margin_pt
    return total


def add_latex_table(doc: Document, payload: dict, add_formatted_runs) -> None:
    rows = payload["rows"]
    if not rows:
        return
    if payload.get("caption"):
        add_table_caption(doc, payload["caption"])

    column_count = max(len(row) for row in rows)
    widths = parse_col_widths_cm(payload.get("colspec", ""), column_count)
    alignments = parse_col_alignments(payload.get("colspec", ""), column_count)
    compact = column_count >= 5
    font_size = 8.5 if compact else 10.5
    line_spacing = 11 if compact else 16
    multipage = bool(payload.get("multipage"))
    if multipage:
        margins = dict(top=40, bottom=40, start=60, end=60)
    elif compact:
        margins = dict(top=30, bottom=30, start=55, end=55)
    else:
        margins = dict(top=80, bottom=80, start=120, end=120)
    # A tabular is kept on one page, as LaTeX keeps it, unless it cannot fit
    # there: then it breaks between rows (never inside one), its header row
    # repeats, and the caption stays with the header and the first rows.
    breakable = False
    if not multipage:
        caption_pt = (FLOAT_GAP + 16 + 4) if payload.get("caption") else 0
        height = caption_pt + estimated_table_height_pt(
            rows, widths, font_size=font_size, line_spacing=line_spacing,
            cell_margin_pt=(margins["top"] + margins["bottom"]) / 20,
            side_margin_pt=(margins["start"] + margins["end"]) / 20)
        breakable = height > BREAKABLE_SHARE * TEXT_HEIGHT_PT
    table = doc.add_table(rows=len(rows), cols=column_count)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    for column, width in zip(table.columns, widths):
        column.width = Cm(width)

    for row_idx, row in enumerate(rows):
        tr_pr = table.rows[row_idx]._tr.get_or_add_trPr()
        tr_pr.append(OxmlElement("w:cantSplit"))
        if row_idx == 0:
            tr_pr.append(OxmlElement("w:tblHeader"))
        for col_idx in range(column_count):
            cell = table.cell(row_idx, col_idx)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP if payload.get("multipage") else WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cell, **margins)
            set_cell_width(cell, widths[col_idx])
            text = row[col_idx] if col_idx < len(row) else ""
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.first_line_indent = Cm(0)
            paragraph.paragraph_format.line_spacing = Pt(line_spacing)
            if payload.get("multipage"):
                paragraph.paragraph_format.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
            paragraph.paragraph_format.space_before = Pt(0)
            paragraph.paragraph_format.space_after = Pt(0)
            if payload.get("multipage"):
                section_row = bool(re.match(r"^[A-H]\.\s", rows[row_idx][0]))
                scale_legend = rows[row_idx][0].startswith("1非常不同意")
                paragraph.paragraph_format.keep_with_next = row_idx == 0 or section_row or scale_legend
            elif breakable:
                # The header and two rows stay with the caption; the last row
                # does not stand alone on a page after the repeated header.
                paragraph.paragraph_format.keep_with_next = row_idx <= 2 or row_idx == len(rows) - 2
            else:
                paragraph.paragraph_format.keep_with_next = row_idx < len(rows) - 1
            if alignments is not None:
                paragraph.alignment = alignments[col_idx]
            else:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER if row_idx == 0 or (col_idx == 0 and not payload.get("multipage")) else WD_ALIGN_PARAGRAPH.LEFT
            add_formatted_runs(paragraph, text)
            for run in paragraph.runs:
                set_run_font(run, east_asia="宋体", size=font_size, bold=True if row_idx == 0 else None)

    apply_three_line_table_borders(table)

    # The gap below a table: an empty paragraph exactly one body line high.
    spacer = doc.add_paragraph()
    spacer.paragraph_format.first_line_indent = Cm(0)
    spacer.paragraph_format.line_spacing = Pt(FLOAT_GAP)
    spacer.paragraph_format.space_after = Pt(0)


def latex_width_cm(options: str) -> float:
    text_width_cm = 15.5
    match = re.search(r"width\s*=\s*([0-9.]+)\\textwidth", options)
    if match:
        return min(14.8, max(3.2, float(match.group(1)) * text_width_cm))
    match = re.search(r"width\s*=\s*([0-9.]+)cm", options)
    if match:
        return min(14.8, max(3.2, float(match.group(1))))
    return 12.0


def fitted_image_width_cm(path: Path, options: str) -> float:
    width_cm = latex_width_cm(options)
    max_height_cm = 16.0
    with Image.open(path) as image:
        pixel_width, pixel_height = image.size
    if pixel_width <= 0 or pixel_height <= 0:
        return width_cm
    aspect = pixel_width / pixel_height
    if width_cm / aspect > max_height_cm:
        width_cm = max(3.0, max_height_cm * aspect)
    return width_cm


def docx_compatible_image_path(path: Path) -> Path:
    if path.suffix.lower() in {".png", ".jpg", ".jpeg"}:
        if path.suffix.lower() == ".png":
            return path
        cache = ROOT / "build" / "docx_image_cache"
        cache.mkdir(parents=True, exist_ok=True)
        out = cache / f"{path.stem}.png"
        with Image.open(path) as image:
            image.convert("RGB").save(out)
        return out
    return path


def render_tikz_image(source: str) -> Path:
    """Render source diagrams during the app build instead of leaking TeX into Word."""
    cache = ROOT / "build" / "docx_image_cache"
    cache.mkdir(parents=True, exist_ok=True)
    preamble = "\n".join(read(ROOT / f"{rel}.tex") for rel in School.style_inputs)
    name = "tikz-" + hashlib.sha256((preamble + source).encode()).hexdigest()[:20]
    tex = cache / (name + ".tex")
    tex.write_text(
        r"\documentclass[UTF8]{ctexart}" + "\n"
        + "".join("\\input{" + rel + "}\n" for rel in School.style_inputs)
        + r"\usepackage[active,tightpage]{preview}" + "\n"
        + r"\PreviewEnvironment{tikzpicture}" + "\n"
        + r"\begin{document}" + "\n" + source + "\n" + r"\end{document}",
        encoding="utf-8",
    )
    subprocess.run(
        ["xelatex", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error",
         "-output-directory=" + str(cache), str(tex)],
        cwd=ROOT, check=True, capture_output=True, timeout=120,
    )
    subprocess.run(
        ["pdftoppm", "-singlefile", "-r", "180", "-png",
         str(tex.with_suffix(".pdf")), str(cache / name)],
        check=True, capture_output=True, timeout=60,
    )
    return tex.with_suffix(".png")


def add_image(doc: Document, image_payload: tuple[str, str]) -> None:
    image_path, options = image_payload
    path = ROOT / image_path
    if not path.exists():
        return
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.first_line_indent = Cm(0)
    paragraph.paragraph_format.line_spacing = 1
    paragraph.paragraph_format.space_before = Pt(FLOAT_GAP)
    paragraph.paragraph_format.space_after = Pt(4)
    paragraph.paragraph_format.keep_with_next = True
    run = paragraph.add_run()
    run.add_picture(str(docx_compatible_image_path(path)), width=Cm(fitted_image_width_cm(path, options)))


def add_caption(doc: Document, text: str, figures: "FigureList | None" = None) -> None:
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.first_line_indent = Cm(0)
    paragraph.paragraph_format.line_spacing = Pt(16)
    paragraph.paragraph_format.space_after = Pt(FLOAT_GAP)
    caption = Numbering.caption(clean_latex_text(text))
    run = paragraph.add_run(caption)
    set_run_font(run, east_asia="宋体", size=10.5)
    if figures is not None:
        figures.mark(paragraph, caption)


def add_body(doc: Document, paths: list[Path], add_formatted_runs, figures: "FigureList | None" = None) -> None:
    previous_pagebreak = False
    previous_kind = None
    for kind, text in iter_blocks(paths):
        preceding_kind, previous_kind = previous_kind, kind
        if kind == "pagebreak":
            # Attach the break to the next content block. An empty break
            # paragraph can spill onto a fresh page and create a blank page.
            previous_pagebreak = True
            continue
        break_before = previous_pagebreak
        previous_pagebreak = False
        existing = set(doc._element.body)
        try:
            if kind == "section":
                p = doc.add_paragraph(style="Heading 1")
                p.add_run(Numbering.heading(clean_latex_text(text)))
                for run in p.runs:
                    set_run_font(run, east_asia="黑体", size=16, bold=False)
                continue
            if kind == "subsection":
                p = doc.add_paragraph(style="Heading 2")
                p.add_run(clean_latex_text(text))
                for run in p.runs:
                    set_run_font(run, east_asia="黑体", size=15, bold=False)
                continue
            if kind == "subsubsection":
                p = doc.add_paragraph(style="Heading 3")
                p.add_run(clean_latex_text(text))
                for run in p.runs:
                    set_run_font(run, east_asia="黑体", size=14, bold=False)
                continue
            if kind == "heading4":
                p = doc.add_paragraph(style="Heading 4")
                p.add_run(clean_latex_text(text))
                for run in p.runs:
                    set_run_font(run, east_asia="黑体", size=12, bold=False)
                    run.font.italic = False
                continue
            if kind == "image":
                add_image(doc, text)
                continue
            if kind == "caption":
                add_caption(doc, text, figures)
                continue
            if kind == "note":
                # Keep a source note attached to its table or figure caption;
                # the gap to the text moves below the note.
                after_float = preceding_kind in ("table", "caption")
                if preceding_kind == "table":
                    for cell in doc.tables[-1].rows[-1].cells:
                        for paragraph in cell.paragraphs:
                            paragraph.paragraph_format.keep_with_next = True
                    spacer = doc.paragraphs[-1]
                    spacer.paragraph_format.line_spacing = Pt(1)
                    spacer.paragraph_format.keep_with_next = True
                elif preceding_kind == "caption":
                    doc.paragraphs[-1].paragraph_format.keep_with_next = True
                    doc.paragraphs[-1].paragraph_format.space_after = Pt(4)
                p = doc.add_paragraph()
                p.paragraph_format.keep_together = True
                p.paragraph_format.first_line_indent = Pt(0)
                p.paragraph_format.line_spacing = Pt(16)
                if after_float:
                    p.paragraph_format.space_after = Pt(FLOAT_GAP)
                add_formatted_runs(p, text)
                for run in p.runs:
                    set_run_font(run, east_asia="宋体", size=10.5)
                continue
            if kind == "table":
                add_latex_table(doc, text, add_formatted_runs)
                continue

            p = doc.add_paragraph()
            add_formatted_runs(p, text)
        finally:
            if break_before:
                new_nodes = [node for node in doc._element.body if node not in existing]
                if new_nodes:
                    first = new_nodes[0]
                    paragraph = first if first.tag == qn("w:p") else first.find(".//" + qn("w:p"))
                    if paragraph is not None:
                        properties = paragraph.get_or_add_pPr()
                        mark = OxmlElement("w:pageBreakBefore")
                        properties.append(mark)


# Group headings a bibliography grouped by language prints (\\BTTPrintBibliographyByLanguage),
# with the language each stands for, and the type headings within a language.
LANGUAGE_HEADINGS = {"老挝文文献": "lo", "中文文献": "zh", "外文文献": "foreign"}
LEGACY_LANGUAGE_HEADINGS = {"英文文献", "泰文及其他外文文献"}
TYPE_HEADINGS = ("著作", "期刊", "学位论文", "报告", "会议论文", "标准", "专利", "电子资源", "其他")


def bibliography_heading(line: str) -> tuple[int, str] | None:
    """(level, text) when a line of the PDF's bibliography is a group heading: 1 language, 2 type."""
    if line in LANGUAGE_HEADINGS or line in LEGACY_LANGUAGE_HEADINGS:
        return (1, line)
    if line in TYPE_HEADINGS:
        return (2, line)
    return None


def extract_pdf_references(pdf_path: Path, headings: list[tuple[int, int, str]] | None = None) -> list[str]:
    """The printed references, in order. Group headings, if any, go to headings as (index of the next reference, level, text)."""
    if not pdf_path.exists():
        return []
    try:
        text = subprocess.check_output(["pdftotext", str(pdf_path), "-"], text=True)
    except Exception:
        return []
    # A word split across a page break comes out with the page number glued to it.
    text = repair_page_break_hyphenation(text)
    lines = text.splitlines()
    # Running headers are repeated at page boundaries, including inside a split
    # reference. Detect the first line of each page instead of hardcoding a title.
    header_counts: dict[str, int] = {}
    for page in text.split("\f"):
        first = next((line.strip() for line in page.splitlines() if line.strip()), "")
        if first and not re.match(r"^\[\d+\]", first):
            header_counts[first] = header_counts.get(first, 0) + 1
    running_headers = {line for line, count in header_counts.items() if count >= 3}
    # The title can also appear in the TOC or in running headers. The actual
    # bibliography starts with reference [1], optionally after a language label.
    ref_start = None
    for idx, raw in enumerate(lines):
        if raw.strip() != "参考文献":
            continue
        first_entry = next((line.strip() for line in lines[idx + 1:]
                            if line.strip() and not bibliography_heading(line.strip())), "")
        if re.match(r"^\[1\]", first_entry):
            ref_start = idx + 1
            break
    if ref_start is None:
        return []
    refs: list[str] = []
    current: list[str] = []
    for raw in lines[ref_start:]:
        line = raw.strip()
        # Appendices follow the bibliography in the thesis; they are not part
        # of the last reference. The opening report may end at the references.
        if re.match(r"^附录(?:\s*[A-Z0-9]+)?(?:\s|$)", line):
            break
        heading = bibliography_heading(line)
        if heading:
            if current:
                refs.append(" ".join(current))
                current = []
            if headings is not None:
                headings.append((len(refs), *heading))
            continue
        if (
            not line
            or line == "参考文献"
            or (School.header_even and line == School.header_even)
            or line in running_headers
            or re.fullmatch(r"\d+", line)
        ):
            continue
        line = line.replace("\f", "").strip()
        if not line:
            continue
        if re.match(r"^\[\d+\]", line):
            if current:
                refs.append(" ".join(current))
            current = [line]
        elif current:
            current.append(line)
    if current:
        refs.append(" ".join(current))
    return refs


def bbl_languages(bbl: Path) -> dict[str, str]:
    """The language group the LaTeX template gave each work (its library field btt-lang-*), by key."""
    if not bbl.exists():
        return {}
    languages = {}
    for entry in re.finditer(r"\\entry\{([^{}]+)\}\{[^{}]*\}.*?\\endentry", bbl.read_text(encoding="utf-8"), re.S):
        group = re.search(r"\\field\{library\}\{btt-lang-([a-z]+)\}", entry.group())
        if group:
            languages[entry.group(1)] = group.group(1)
    return languages


def check_bibliography_groups(headings: list[tuple[int, int, str]], keys: list[str], languages: dict[str, str]) -> None:
    """Each reference under a language heading must be of that language, as the BBL says."""
    if not headings:
        return
    if headings[0][0] != 0:
        raise ValueError("The printed bibliography starts before its first group heading")
    bounds = [(index, LANGUAGE_HEADINGS.get(text)) for index, level, text in headings if level == 1] + [(len(keys), None)]
    for (start, language), (end, _) in zip(bounds, bounds[1:]):
        for key in keys[start:end]:
            if language and languages and languages.get(key) != language:
                raise ValueError(f"Reference {key} is printed under the {language} group but the BBL gives {languages.get(key)}")


def add_references(doc: Document, refs: list[str], headings: list[tuple[int, int, str]] | None = None) -> None:
    p = doc.add_paragraph(style="Heading 1")
    p.add_run("参考文献")
    for run in p.runs:
        set_run_font(run, east_asia="黑体", size=16, bold=False)

    groups: dict[int, list[tuple[int, str]]] = {}
    for index, level, text in headings or []:
        groups.setdefault(index, []).append((level, text))
    for index, ref in enumerate(refs + [None]):
        for level, text in groups.get(index, []):
            # 老挝文文献 / 中文文献 / 外文文献, and 著作 / 期刊 / 学位论文 ... within each.
            p = doc.add_paragraph(style="No Spacing")
            p.paragraph_format.first_line_indent = Cm(0)
            p.paragraph_format.space_before = Pt(11 if level == 1 else 6)
            p.paragraph_format.space_after = Pt(4 if level == 1 else 2)
            p.paragraph_format.keep_with_next = True
            run = p.add_run(text)
            set_run_font(run, east_asia="黑体", size=12 if level == 1 else 10.5, bold=False)
        if ref is None:
            break
        # The bibliography is 小五 宋体 (9 pt).
        p = doc.add_paragraph(style="No Spacing")
        p.paragraph_format.first_line_indent = Cm(-0.74)
        p.paragraph_format.left_indent = Cm(0.74)
        p.paragraph_format.line_spacing = Pt(16)
        # Lao and Thai script take their own fonts run by run, so the Latin
        # text of the same reference stays in Times New Roman.
        for segment in script_segments(ref):
            set_run_font(p.add_run(segment), size=9)


def bibliography_path(main: str) -> Path:
    """The bibliography the entry names with \\addbibresource, beside the entry; bib/references.bib when it names none."""
    clean = re.sub(r"(?<!\\)%[^\n]*", "", main)
    named = re.search(r"\\addbibresource(?:\[[^\]]*\])?\{([^}]+)\}", clean)
    return ROOT / (named.group(1).strip() if named else "bib/references.bib")


def main() -> int:
    if len(sys.argv) != 4:
        print("usage: build_native_thesis_docx.py <main-tex> <pdf-path> <out-docx>", file=sys.stderr)
        return 2

    main_tex = Path(sys.argv[1])
    if not main_tex.is_absolute():
        main_tex = ROOT / main_tex
    pdf_path = Path(sys.argv[2])
    if not pdf_path.is_absolute():
        pdf_path = ROOT / pdf_path
    out_docx = Path(sys.argv[3])
    if not out_docx.is_absolute():
        out_docx = ROOT / out_docx

    main = read(main_tex)
    meta = extract_metadata(main)
    Numbering.arabic_chapters = preamble_declares(main, "BTTArabicChapterNumbers")
    Numbering.float_dash = preamble_declares(main, "BTTFloatNumberDash")
    front_in_contents = preamble_declares(main, "BTTFrontMatterInContents")
    body_source = re.sub(r"(?<!\\)%[^\n]*", "", main.partition(r"\begin{document}")[2])
    list_of_figures = bool(re.search(r"\\BTTListOfFigures\b", body_source))
    style = School.load(main, meta)
    header_even = School.header_even
    statements = declaration_statements(style)

    doc = Document()
    configure_styles(doc)
    ensure_doc_setting(doc, "w:mirrorMargins")
    ensure_doc_setting(doc, "w:evenAndOddHeaders")
    set_word_compatibility_mode(doc, "15")

    setup_section(doc.sections[0], header_even=header_even, body=False)
    add_cover(doc, meta)

    front_section = doc.add_section(WD_SECTION.NEW_PAGE)
    setup_section(front_section, header_even=header_even, body=True, page_number=False)
    if len(statements) == 2:
        add_copyright_page(doc, statements)
    else:
        # A page that prints the school's words cannot be made up here.
        print("declaration page: left out, the style declares no \\BTTCopyrightPage with its two statements", file=sys.stderr)

    abstracts = extract_abstracts(main)
    if front_in_contents:
        # From the Chinese abstract on, the front matter is numbered I, II, ...
        # and listed in the contents, as the LaTeX template does.
        abstract_section = doc.add_section(WD_SECTION.NEW_PAGE)
        setup_section(abstract_section, header_even=header_even, body=True, page_number=True)
        restart_page_number(abstract_section, 1, "upperRoman")
    if "cn" in abstracts:
        if not front_in_contents:
            doc.add_page_break()
        add_chinese_abstract(doc, meta, *abstracts["cn"])
    if "en" in abstracts:
        doc.add_page_break()
        add_english_abstract(doc, meta, *abstracts["en"])

    split = re.search(r"\\printbibliography\b|\\BTTPrintBibliographyByLanguage\b", main)
    before_references, after_references = (main[:split.start()], main[split.end():]) if split else (main, "")

    toc_section = doc.add_section(WD_SECTION.NEW_PAGE)
    setup_section(toc_section, header_even=header_even, body=True, page_number=front_in_contents)
    if front_in_contents:
        restart_page_number(toc_section, None, "upperRoman")
    figures = None
    if list_of_figures:
        captions = figure_captions(input_paths(before_references) + input_paths(after_references))
        figures = FigureList(captions)
        add_list_of_figures(doc, captions)
        doc.add_page_break()
    add_static_toc(doc, parse_toc(ROOT / "build" / f"{main_tex.stem}.toc"))

    body_section = doc.add_section(WD_SECTION.NEW_PAGE)
    setup_section(body_section, header_even=header_even, body=True, chapter_header=True)
    restart_page_number(body_section, 1)

    bbl = ROOT / "build" / f"{main_tex.stem}.bbl"
    reference_headings: list[tuple[int, int, str]] = []
    references = repair_reference_fields(extract_pdf_references(pdf_path, reference_headings), bbl, bibliography_path(main))
    printed_keys = printed_reference_keys(bbl)
    check_bibliography_groups(reference_headings, printed_keys, bbl_languages(bbl))
    references_by_key = dict(zip(printed_keys, references))
    clean_main = re.sub(r"(?<!\\)%[^\n]*", "", main)
    footnote_mode = bool(re.search(r"\\BTTUseFootnoteCitations\b", clean_main))
    add_formatted_runs, _, _ = build_citation_formatter(
        doc, references_by_key, footnote_mode,
        url_footnotes_left=word_url_footnotes_left_enabled(main),
        year_page=year_page_keys(bbl) if preamble_declares(main, "BTTYearPageLocators") else None,
    )
    add_body(doc, input_paths(before_references), add_formatted_runs, figures)

    back_section = doc.add_section(WD_SECTION.NEW_PAGE)
    setup_section(back_section, header_even=header_even, body=True)
    # A new section clones the previous section's page-number setting. The
    # back matter continues body pagination instead of restarting at page 1.
    page_number_type = back_section._sectPr.find(qn("w:pgNumType"))
    if page_number_type is not None:
        back_section._sectPr.remove(page_number_type)
    add_references(doc, references, reference_headings)
    add_body(doc, input_paths(after_references), add_formatted_runs, figures)
    if figures:
        figures.finish()
    bookmark_headings(doc)
    if add_formatted_runs.footnotes:
        add_formatted_runs.footnotes.finish()

    out_docx.parent.mkdir(parents=True, exist_ok=True)
    doc.save(out_docx)
    # LibreOffice gives a page reference into the roman-numbered front matter
    # as a plain number; Word shows it in the section's own format.
    refresh_toc_cache(out_docx, roman=FRONT_BOOKMARKS if front_in_contents else ())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
