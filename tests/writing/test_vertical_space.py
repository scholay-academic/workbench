"""TeX's vertical space lays out the PDF; the Word thesis never prints it (图1.4's \\vspace{12bp})."""

import contextlib
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
from zipfile import ZipFile

from lxml import etree
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
import native_thesis as nt
sys.argv = saved_argv
import check_native

# Chapter 1's 图1.4 (section 1.7) as the build writes it, with an image in place of its TikZ picture.
FIGURE = "\n".join([
    "本文的研究思路与对应章节见图1－4。",
    "",
    r"\noindent",
    r"\begin{minipage}{\textwidth}",
    r"\begin{center}",
    "@SPACE@",
    r"\includegraphics[width=0.5\textwidth]{@IMAGE@}",
    r"\bttfigurecaption{图1.4\quad 研究思路}",
    r"\end{center}",
    r"\end{minipage}",
    "",
    "下一段。",
    "",
])

SPACES = [
    r"\vspace{12bp}",
    r"\vspace*{1em}",
    r"\vspace {-0.5\baselineskip}",
    r"\vspace{\stretch{1}}",
    r"\vspace\baselineskip",
    r"\vspace*\fill",
    r"\addvspace{6pt}",
    r"\addvspace\bigskipamount",
    r"\vskip 12bp",
    r"\vskip -6pt",
    r"\vskip 6pt plus 2pt minus 1pt\relax",
    r"\vskip\baselineskip",
    r"\vglue 6pt",
    r"\bigskip",
    r"\medskip",
    r"\smallskip",
    r"\bigbreak",
    r"\medbreak",
    r"\smallbreak",
    r"\vfil",
    r"\vfill",
    r"\vspace{12bp}\par",
    r"\par\vspace{12bp}",
    r"  \vspace{12bp}  % above the picture",
]

# Lines that end a paragraph in TeX, with the forms that hold \par.
PARAGRAPH_ENDS = [
    r"\par",
    r"\vskip 6pt",
    r"\vglue 6pt",
    r"\vfil",
    r"\vfill",
    r"\addvspace{6pt}",
    r"\bigbreak",
    r"\medbreak",
    r"\smallbreak",
    r"\vskip\baselineskip",
    r"\par\vspace{6pt}",
    r"\par\smallskip",
    r"  \par   % 分段",
]

# A note written in Markdown with a line of space or a comment in it, 正文^[第一段注释。⏎\vskip 6pt⏎第二段注释。]继续。
# or as [^1]: with the same lines indented, as the engine converts it for the build (writer.lua; a comment is
# written <!--% 待核对 -->). tests/core/latex-markdown.test.ts holds the conversion to these.
FROM_MARKDOWN = {
    r"\vskip 6pt": "正文\\footnote{第一段注释。\n\\vskip 6pt\n第二段注释。}继续。\n",
    r"\smallbreak": "正文\\footnote{第一段注释。\n\\smallbreak\n第二段注释。}继续。\n",
    "% 待核对": "正文\\footnote{第一段注释。\n% 待核对 \n第二段注释。}继续。\n",
}


def chapter(folder: Path, space: str, image: str = "figures/logic.png") -> Path:
    tex = folder / "chapter.tex"
    tex.write_text(FIGURE.replace("@SPACE@", space).replace("@IMAGE@", image), encoding="utf-8")
    return tex


def write_chapter(folder: Path, *lines: str) -> Path:
    tex = folder / "chapter.tex"
    tex.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return tex


def blocks(folder: Path, *lines: str) -> list:
    return list(nt.iter_blocks([write_chapter(folder, *lines)]))


def word_body(tex: Path, figures=None):
    doc = nt.Document()
    nt.configure_styles(doc)
    write, _, _ = nt.build_citation_formatter(doc)
    nt.add_body(doc, [tex], write, figures)
    return doc


def saved_text(tex: Path) -> tuple[list[str], list[list[str]], int]:
    """The body's paragraphs, each note's paragraphs and the number of note marks, as the saved Word file holds them."""
    doc = nt.Document()
    nt.configure_styles(doc)
    write, _, _ = nt.build_citation_formatter(doc)
    nt.add_body(doc, [tex], write, None)
    if write.footnotes is not None:
        write.footnotes.finish()
    path = tex.with_suffix(".docx")
    doc.save(path)
    notes = []
    with ZipFile(path) as archive:
        body = etree.fromstring(archive.read("word/document.xml"))
        if "word/footnotes.xml" in archive.namelist():
            notes = [["".join(p.itertext()) for p in note.findall(nt.qn("w:p"))]
                     for note in etree.fromstring(archive.read("word/footnotes.xml"))
                     if int(note.get(nt.qn("w:id"))) > 0]
    paragraphs = ["".join(p.itertext()) for p in body.iter(nt.qn("w:p"))]
    return paragraphs, notes, len(body.findall(".//" + nt.qn("w:footnoteReference")))


def check_says(path: Path) -> str:
    """What the format check says of the file's text: "" if it passes."""
    with contextlib.redirect_stderr(io.StringIO()) as said:
        try:
            check_native.check_no_tex_spacing(path)
        except SystemExit:
            return said.getvalue() or "refused"
    return ""


class VerticalSpaceTests(unittest.TestCase):
    def test_a_line_of_vertical_space_is_no_paragraph(self):
        expected = [
            ("paragraph", "本文的研究思路与对应章节见图1－4。"),
            ("image", ("figures/logic.png", r"width=0.5\textwidth")),
            ("caption", r"图1.4\quad 研究思路"),
            ("paragraph", "下一段。"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            for space in SPACES:
                with self.subTest(space=space):
                    self.assertEqual(list(nt.iter_blocks([chapter(Path(tmp), space)])), expected)

    def test_it_ends_a_paragraph_only_where_tex_does(self):
        one = [("paragraph", "第一行 第二行")]
        two = [("paragraph", "第一行"), ("paragraph", "第二行")]
        cases = {
            r"\vspace{6pt}": one,
            r"\bigskip": one,
            r"\vspace\baselineskip": one,
            # The \vskip is in the comment; TeX never reads it.
            r"\vspace{6pt} % not \vskip": one,
            r"\vskip 6pt": two,
            r"\vglue 6pt": two,
            r"\medbreak": two,
            r"\vfill": two,
            r"\addvspace{6pt}": two,
            r"\vspace{6pt}\par": two,
            r"\par": two,
        }
        with tempfile.TemporaryDirectory() as tmp:
            for line, expected in cases.items():
                with self.subTest(line=line):
                    self.assertEqual(blocks(Path(tmp), "第一行", line, "第二行"), expected)
            self.assertEqual(blocks(Path(tmp), r"甲\vspace{6pt}乙，a \medskip b。"), [("paragraph", "甲乙，a b。")])

    def test_inside_a_note_it_does_not_end_the_bodys_paragraph(self):
        # \footnote's text is a paragraph of its own: a \par or a \vskip there ends that paragraph in TeX,
        # never the body's, and a comment line is nothing. The reader keeps the note whole, without the line,
        # so Word sets as one paragraph a note that TeX sets as two.
        whole = [("paragraph", r"正文\footnote{第一段注释。 第二段注释。}继续。")]
        with tempfile.TemporaryDirectory() as tmp:
            for line in PARAGRAPH_ENDS + [r"\vspace{6pt}", "% 待核对 ", "  % 待核对"]:
                with self.subTest(line=line):
                    self.assertEqual(blocks(Path(tmp), r"正文\footnote{第一段注释。", line, r"第二段注释。}继续。"), whole)
            cases = [
                # Two in one note.
                ((r"正文\footnote{甲。", r"\par", "乙。", r"\vskip 6pt", r"丙。}继续。"), [r"正文\footnote{甲。 乙。 丙。}继续。"]),
                # A group in the note, a note in a group.
                ((r"正文\footnote{见\emph{甲", r"\vskip 6pt", r"乙}。}继续。"), [r"正文\footnote{见\emph{甲 乙}。}继续。"]),
                ((r"{\kaishu 引文\footnote{注一。", r"\par", r"注二。}继续。}"), [r"{\kaishu 引文\footnote{注一。 注二。}继续。}"]),
                # A note opened on a later line of the paragraph, or after \%.
                (("第一行。", r"正文\footnote{第一段注释。", r"\par", r"第二段注释。}继续。"),
                 [r"第一行。 正文\footnote{第一段注释。 第二段注释。}继续。"]),
                ((r"占比 50\%，见\footnote{第一段注释。", r"\par", r"第二段注释。}继续。"),
                 [r"占比 50\%，见\footnote{第一段注释。 第二段注释。}继续。"]),
                # A note after a link whose target has % (a link written in Markdown keeps its %E8…) or after
                # \verb|%|: TeX reads them verbatim in running text, and the note opened after them is open.
                ((r"见\url{https://a.org/%E8}，又\footnote{注一。", r"\vskip 6pt", r"注二。}继续。"),
                 [r"见\url{https://a.org/%E8}，又\footnote{注一。 注二。}继续。"]),
                ((r"见\href{https://b.org/%E8}{乙}，又\footnote{注一。", r"\par", r"注二。}继续。"),
                 [r"见\href{https://b.org/%E8}{乙}，又\footnote{注一。 注二。}继续。"]),
                ((r"写作\verb|%|，见\footnote{注一。", r"\par", r"注二。}继续。"),
                 [r"写作\verb|%|，见\footnote{注一。 注二。}继续。"]),
                # \footnote {, an escaped brace and a brace in a comment, as TeX reads them. This is the reader
                # only: Word's note formatter does not read \footnote { yet and ends a note at such a brace, as
                # it does in a note written on one line.
                ((r"正文\footnote {第一段注释。", r"\par", r"第二段注释。}继续。"),
                 [r"正文\footnote {第一段注释。 第二段注释。}继续。"]),
                ((r"正文\footnote{集合\{1, 2\}，又一个\}。", r"\par", r"第二段注释。}继续。"),
                 [r"正文\footnote{集合\{1, 2\}，又一个\}。 第二段注释。}继续。"]),
                ((r"正文\footnote{第一段注释。 % 注意 }", r"\par", r"第二段注释。}继续。"),
                 [r"正文\footnote{第一段注释。 % 注意 } 第二段注释。}继续。"]),
                # Outside a note the line ends the paragraph as before, as in TeX: after a note that spans
                # lines and is closed, or one closed after a line break (\\); in another group; after a link;
                # after a \footnote{ that TeX reads verbatim or in a comment.
                ((r"正文\footnote{甲", r"乙。}继续。", r"\par", "下一段。"), [r"正文\footnote{甲 乙。}继续。", "下一段。"]),
                ((r"正文\footnote{见{\kaishu 引文\\}注。}继续。", r"\par", "下一段。"),
                 [r"正文\footnote{见{\kaishu 引文\\}注。}继续。", "下一段。"]),
                ((r"{\kaishu 引文第一段。", r"\vskip 6pt", r"引文第二段。}"), [r"{\kaishu 引文第一段。", r"引文第二段。}"]),
                ((r"见\url{https://zh.wikipedia.org/wiki/%E8%80%81%E6%8C%9D}。", r"\vskip 6pt", "下一段。"),
                 [r"见\url{https://zh.wikipedia.org/wiki/%E8%80%81%E6%8C%9D}。", "下一段。"]),
                ((r"写作\verb|\footnote{|，又\verb |\footnote{|。", r"\par", "下一段。"),
                 [r"写作\verb|\footnote{|，又\verb |\footnote{|。", "下一段。"]),
                (("第一行 % \\footnote{", r"\par", "下一段。"), ["第一行 % \\footnote{", "下一段。"]),
                # A blank line still ends the paragraph inside a note, as before, also one of spaces: a note
                # left open by mistake must not run the rest of a chapter into one paragraph.
                ((r"正文\footnote{未闭合。", "", "下一段。"), [r"正文\footnote{未闭合。", "下一段。"]),
                ((r"正文\footnote{未闭合。", " \t ", "下一段。"), [r"正文\footnote{未闭合。", "下一段。"]),
            ]
            for lines, paragraphs in cases:
                with self.subTest(lines=lines):
                    self.assertEqual(blocks(Path(tmp), *lines), [("paragraph", text) for text in paragraphs])

    def test_word_keeps_a_note_that_spans_lines_whole(self):
        with tempfile.TemporaryDirectory() as tmp:
            one_line = saved_text(write_chapter(Path(tmp), r"正文\footnote{第一段注释。 第二段注释。}继续。"))
            self.assertEqual(one_line, (["正文继续。"], [[" 第一段注释。 第二段注释。"]], 1))
            # \par as written in LaTeX, and the lines a note written in Markdown comes as: one note, set as
            # one paragraph, where TeX sets two.
            chapters = {r"\par": "正文\\footnote{第一段注释。\n\\par\n第二段注释。}继续。\n", **FROM_MARKDOWN}
            for line, text in chapters.items():
                with self.subTest(line=line):
                    tex = Path(tmp) / "chapter.tex"
                    tex.write_text(text, encoding="utf-8")
                    body, notes, marks = saved_text(tex)
                    self.assertEqual((body, notes, marks), one_line)
            # A group the exporter sets, in such a note: nothing of its TeX is left either.
            tex = write_chapter(Path(tmp), r"正文\footnote{见\emph{甲", r"\vskip 6pt", r"乙}。}继续。")
            self.assertEqual(saved_text(tex), (["正文继续。"], [[" 见甲 乙。"]], 1))

    def test_text_set_from_tex_drops_it(self):
        self.assertEqual(nt.clean_latex_text(r"甲\vspace{6pt}乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"a \medskip b"), "a b")
        self.assertEqual(nt.clean_latex_text(r"a \vspace{6pt} b"), "a b")
        self.assertEqual(nt.clean_latex_text(r"a\vspace{6pt} b"), "a b")
        # TeX reads a space after a command's name or unit as part of the command.
        self.assertEqual(nt.clean_latex_text(r"a\smallskip b"), "ab")
        self.assertEqual(nt.clean_latex_text(r"甲\vspace\baselineskip 乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"\vspace*{2pt}表注"), "表注")
        # TeX reads a unit and plus, minus, true in either case of ASCII letters, and a decimal comma.
        self.assertEqual(nt.clean_latex_text(r"甲\vskip 12PT 乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"甲\vskip 0,5cm 乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"甲\vskip 6 TRUE PT PLUS 1FIL Minus 2Pt\relax 乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"甲\vskip ,5\baselineskip 乙"), "甲乙")
        self.assertEqual(nt.clean_latex_text(r"甲\vskip 6pt mınus 2pt 乙"), "甲mınus 2pt 乙")
        # A command's name is read as written: \Vskip and \BigSkip are not TeX's space.
        self.assertEqual(nt.without_vertical_space(r"甲\Vskip 6pt 乙\BigSkip 丙"), r"甲\Vskip 6pt 乙\BigSkip 丙")

    def test_space_between_table_rows_is_no_row(self):
        rows = nt.parse_latex_table_rows([
            r"甲\vspace{2pt} & 乙 \\",
            r"\addlinespace",
            r"\vspace{2pt}",
            r"\noalign{\vskip 2pt}",
            r"\noalign { \vskip 2pt }",
            r"\midrule\addlinespace[4pt]",
            r"丙 & 丁 \\[4pt]",
            r"戊 & 己 \\ [4pt]",
            r"庚 & 辛 \\*",
        ])
        self.assertEqual(rows, [["甲", "乙"], ["丙", "丁"], ["戊", "己"], ["庚", "辛"]])
        with tempfile.TemporaryDirectory() as tmp:
            table = blocks(Path(tmp), r"\begin{tabular}{ll}", r"\toprule", r"甲 & 乙 \\", r"\noalign{\smallskip}",
                           r"丙 & 丁 \\[2pt]", r"\bottomrule", r"\end{tabular}")
        self.assertEqual(table, [("table", {"caption": "", "colspec": "ll", "multipage": False,
                                            "rows": [["甲", "乙"], ["丙", "丁"]]})])

    def test_a_table_begins_and_ends_where_its_tex_does(self):
        caption = r"\btttablecaption{表2.1\quad 样本构成}"
        begin, end = r"\begin{tabular}{p{3cm}p{5cm}}", r"\end{tabular}"
        cases = [
            # Space commented out beside the caption and the start: TeX reads neither.
            (caption + r" % \vspace{-6pt}", begin + r" % \vspace{2pt}", end),
            (caption, r"\vspace{-6pt}" + begin, end + r"\vspace{6pt}"),
            (caption, begin, r"\vspace{2pt}" + end),
            (caption, begin, end + r"\par"),
            (caption, begin, end + " % 表完"),
        ]
        table = ("table", {"caption": r"表2.1\quad 样本构成", "colspec": "p{3cm}p{5cm}", "multipage": False,
                           "rows": [["甲", "乙"]]})
        after = [("section", "第二节"), ("paragraph", "下一段。")]
        with tempfile.TemporaryDirectory() as tmp:
            for lines in cases:
                with self.subTest(lines=lines):
                    self.assertEqual(blocks(Path(tmp), *lines[:2], r"甲 & 乙 \\", lines[2], r"\section{第二节}", "下一段。"),
                                     [table] + after)
            long = blocks(Path(tmp), r"\begin{longtable}{ll}", r"甲 & 乙 \\", r"\end{longtable}\vspace{6pt}",
                          r"\section{第二节}", "下一段。")
        self.assertEqual(long, [("table", {"caption": "", "colspec": "ll", "multipage": True, "rows": [["甲", "乙"]]})]
                         + after)

    def test_the_list_of_figures_reads_a_caption_as_the_body_does(self):
        # Space on a caption's own line, before it or in it, as a figure block may tighten one.
        caption_lines = [
            r"\bttfigurecaption{图1.1\quad 甲图}",
            r"\vspace{-6pt}\bttfigurecaption{图1.2\quad 乙图}",
            r"\bttfigurecaption{图1.3\vspace{2pt}\quad 丙图}",
            r"\medskip \bttfigurecaption{图1.4\quad 丁图}",
            r"\bttfigurecaption{图1.5\quad 戊图}\vspace{-6pt}",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "figure.png"
            Image.new("RGB", (400, 200), "white").save(image)
            lines = ["正文。", ""]
            for line in caption_lines:
                # Each picture with 图1.4's line of space above it.
                lines += [r"\begin{center}", r"\vspace{12bp}", r"\includegraphics[width=0.5\textwidth]{" + str(image) + "}",
                          line, r"\end{center}", ""]
            tex = write_chapter(Path(tmp), *lines)
            captions = nt.figure_captions([tex])
            figures = nt.FigureList(captions)
            doc = word_body(tex, figures)
            figures.finish()
        expected = [nt.Numbering.caption(nt.clean_latex_text(f"图1.{n}\\quad {name}"))
                    for n, name in enumerate(["甲图", "乙图", "丙图", "丁图", "戊图"], start=1)]
        self.assertEqual(captions, expected)
        self.assertEqual([p.text for p in doc.paragraphs if p.text.startswith("图")], expected)

    def test_word_sets_the_figure_with_its_own_gap_and_no_line_above(self):
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "logic.png"
            Image.new("RGB", (400, 200), "white").save(image)
            tex = chapter(Path(tmp), r"\vspace{12bp}", str(image))
            # As the export runs it, with the 图目录 that reads the same lines.
            figures = nt.FigureList(nt.figure_captions([tex]))
            doc = word_body(tex, figures)
            figures.finish()
        caption = nt.Numbering.caption(nt.clean_latex_text(r"图1.4\quad 研究思路"))
        self.assertEqual(figures.captions, [caption])
        self.assertEqual([p.text for p in doc.paragraphs], ["本文的研究思路与对应章节见图1－4。", "", caption, "下一段。"])
        picture = doc.paragraphs[1]
        self.assertTrue(picture._p.findall(".//" + nt.qn("w:drawing")))
        # The one-line gap above a figure is Word's own; the 12bp does not add to it.
        self.assertEqual(picture.paragraph_format.space_before.pt, nt.FLOAT_GAP)

    def test_the_check_refuses_a_spacing_command_in_the_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.docx"
            doc = nt.Document()
            doc.add_paragraph("本文的研究思路与对应章节见图1－4。")
            doc.save(path)
            self.assertEqual(check_says(path), "")
            # Every form the exporter drops, were one left in the text.
            for space in SPACES + [r"\addlinespace[4pt]"]:
                with self.subTest(space=space):
                    doc = nt.Document()
                    doc.add_paragraph("正文" + space + "。")
                    doc.save(path)
                    self.assertIn("prints the TeX command", check_says(path))
            # A command split across runs, in a header, in a note.
            doc = nt.Document()
            paragraph = doc.add_paragraph()
            paragraph.add_run(r"\vsp")
            paragraph.add_run("ace{12bp}")
            doc.save(path)
            self.assertIn(r"\vspace", check_says(path))
            doc = nt.Document()
            doc.sections[0].header.paragraphs[0].text = r"\bigskip 页眉"
            doc.save(path)
            self.assertIn("word/header", check_says(path))
            doc = nt.Document()
            nt.Footnotes(doc).add(doc.add_paragraph("正文。"), r"见\medskip 第二章。")
            doc.save(path)
            self.assertIn("word/footnotes.xml", check_says(path))

    def test_the_format_check_runs_it(self):
        # The build's check (check_native.py <docx>), its other checks aside.
        others = [name for name in vars(check_native) if name.startswith("check_") and name != "check_no_tex_spacing"]
        with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
            for name in others:
                stack.enter_context(mock.patch.object(check_native, name))
            path = Path(tmp) / "thesis.docx"
            stack.enter_context(mock.patch.object(sys, "argv", ["check_native.py", str(path)]))
            doc = nt.Document()
            doc.add_paragraph("本文的研究思路与对应章节见图1－4。")
            doc.save(path)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(check_native.main(), 0)
            doc.add_paragraph(r"\vspace{12bp}")
            doc.save(path)
            with contextlib.redirect_stderr(io.StringIO()) as said, self.assertRaises(SystemExit):
                check_native.main()
        self.assertIn(r"\vspace", said.getvalue())


if __name__ == "__main__":
    unittest.main()
