"""The school's thesis format in the native Word exporter."""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
import native_thesis as nt
sys.argv = saved_argv


class NumberingTests(unittest.TestCase):
    def test_chapter_numbers_become_arabic(self):
        self.assertEqual(nt.arabic_chapter_number("第一章 绪论"), "第1章 绪论")
        self.assertEqual(nt.arabic_chapter_number("第十章 结论"), "第10章 结论")
        self.assertEqual(nt.arabic_chapter_number("第十二章 附论"), "第12章 附论")
        self.assertEqual(nt.arabic_chapter_number("第二十一章 x"), "第21章 x")
        self.assertEqual(nt.arabic_chapter_number("附录1 问卷"), "附录1 问卷")
        self.assertEqual(nt.arabic_chapter_number("第1章 绪论"), "第1章 绪论")
        self.assertEqual(nt.arabic_chapter_number("本章第一章"), "本章第一章")

    def test_caption_labels_take_the_full_width_dash(self):
        self.assertEqual(nt.dashed_float_number("图3.2 住宅"), "图3－2 住宅")
        self.assertEqual(nt.dashed_float_number("表5-4 统计"), "表5－4 统计")
        self.assertEqual(nt.dashed_float_number("表附3-1 来源"), "表附3－1 来源")
        self.assertEqual(nt.dashed_float_number("图3－2 住宅"), "图3－2 住宅")
        # Only the caption's own label: a cited figure later in the text stays as written.
        self.assertEqual(nt.dashed_float_number("图2.4 据Oikawa图4-3改绘"), "图2－4 据Oikawa图4-3改绘")

    def test_switches_off_leave_the_manuscript_numbers(self):
        self.assertEqual(nt.Numbering.heading("第一章 绪论"), "第一章 绪论")
        self.assertEqual(nt.Numbering.caption("图1.1 图"), "图1.1 图")

    def test_preamble_declarations_are_read_from_the_preamble_only(self):
        main = "\\documentclass{ctexart}\n\\BTTArabicChapterNumbers\n% \\BTTFloatNumberDash\n\\begin{document}\n\\BTTFloatNumberDash\n"
        self.assertTrue(nt.preamble_declares(main, "BTTArabicChapterNumbers"))
        self.assertFalse(nt.preamble_declares(main, "BTTFloatNumberDash"))


class LayoutTests(unittest.TestCase):
    def test_headings_are_not_bold(self):
        doc = nt.Document()
        nt.configure_styles(doc)
        for name in ("Heading 1", "Heading 2", "Heading 3", "Heading 4"):
            self.assertFalse(doc.styles[name].font.bold)

    def test_a_fourth_level_heading_is_small_four_hei_kept_with_its_text(self):
        # 四级标题为小四号黑体; the template sets \paragraph so, and gives it no contents line.
        with tempfile.TemporaryDirectory() as tmp:
            tex = Path(tmp) / "chapter.tex"
            tex.write_text("\\subsubsection{1.5.1 Title}\n\n\\paragraph{（1）关于中国南方干栏的研究}\\label{x}\n\nBody text.\n", encoding="utf-8")
            blocks = list(nt.iter_blocks([tex]))
            self.assertEqual(blocks, [("subsubsection", "1.5.1 Title"), ("heading4", "（1）关于中国南方干栏的研究"), ("paragraph", "Body text.")])
            doc = nt.Document()
            nt.configure_styles(doc)
            nt.add_body(doc, [tex], lambda paragraph, text: paragraph.add_run(text))
        heading = next(p for p in doc.paragraphs if p.text == "（1）关于中国南方干栏的研究")
        self.assertEqual(heading.style.name, "Heading 4")
        body = next(p for p in doc.paragraphs if p.text == "Body text.")
        self.assertNotEqual(body.style.name, "Heading 4")
        style = doc.styles["Heading 4"]
        self.assertEqual(style.font.size.pt, 12)
        self.assertFalse(style.font.italic)
        self.assertEqual(str(style.font.color.rgb), "000000")
        self.assertTrue(style.paragraph_format.keep_with_next)
        self.assertEqual(style.element.rPr.rFonts.get(nt.qn("w:eastAsia")), "黑体")
        nt.bookmark_headings(doc)  # headings in the contents only; the fourth level is not one
        self.assertFalse(heading._p.findall(nt.qn("w:bookmarkStart")))

    def test_the_contents_stop_at_the_third_level(self):
        # LaTeX writes \paragraph into the .toc as well; tocdepth 3 keeps it out of the printed contents.
        with tempfile.TemporaryDirectory() as tmp:
            toc = Path(tmp) / "main.toc"
            toc.write_text(
                "\\contentsline {section}{第一章\\hspace {1em}绪论}{1}{section.1}%\n"
                "\\contentsline {subsection}{1.5 国内外研究现状}{10}{subsection.1.5}%\n"
                "\\contentsline {subsubsection}{1.5.1 中国南方干栏与区域住居研究}{10}{subsubsection.1.5.1}%\n"
                "\\contentsline {paragraph}{（1）关于中国南方干栏的研究}{11}{paragraph.1.5.1.1}%\n",
                encoding="utf-8",
            )
            entries = nt.parse_toc(toc)
        self.assertEqual([level for level, _, _ in entries], ["section", "subsection", "subsubsection"])

    def test_one_line_above_and_below_figures_and_tables(self):
        doc = nt.Document()
        write, _, _ = nt.build_citation_formatter()
        nt.add_caption(doc, "图1.1\\quad 图")
        self.assertEqual(doc.paragraphs[-1].paragraph_format.space_after.pt, 22)
        nt.add_latex_table(doc, {"caption": "表1.1\\quad 表", "colspec": "ll", "rows": [["a", "b"], ["c", "d"]]}, write)
        caption = [p for p in doc.paragraphs if p.text.startswith("表")][0]
        self.assertEqual(caption.paragraph_format.space_before.pt, 22)
        spacer = doc.paragraphs[-1]
        self.assertEqual((spacer.text, spacer.paragraph_format.line_spacing.pt, spacer.paragraph_format.space_after.pt), ("", 22, 0))

    def test_bibliography_is_small_five_with_group_headings(self):
        doc = nt.Document()
        nt.configure_styles(doc)
        refs = ["[1] 老挝文著作.", "[2] 中文期刊.", "[3] Foreign article."]
        headings = [(0, 1, "老挝文文献"), (0, 2, "著作"), (1, 1, "中文文献"), (1, 2, "期刊"), (2, 1, "外文文献"), (2, 2, "期刊")]
        nt.add_references(doc, refs, headings)
        texts = [p.text for p in doc.paragraphs]
        self.assertEqual(texts, ["参考文献", "老挝文文献", "著作", refs[0], "中文文献", "期刊", refs[1], "外文文献", "期刊", refs[2]])
        for p in doc.paragraphs:
            if p.text in refs:
                self.assertEqual(p.runs[0].font.size.pt, 9)
                self.assertEqual(p.runs[0]._element.rPr.rFonts.get(nt.qn("w:eastAsia")), "宋体")

    def test_group_headings_are_checked_against_the_bbl(self):
        headings = [(0, 1, "老挝文文献"), (1, 1, "外文文献")]
        nt.check_bibliography_groups(headings, ["a", "b"], {"a": "lo", "b": "foreign"})
        with self.assertRaises(ValueError):
            nt.check_bibliography_groups(headings, ["a", "b"], {"a": "foreign", "b": "foreign"})

    def test_bbl_languages(self):
        bbl = "\\entry{a}{article}{}{}\n\\field{library}{btt-lang-lo}\n\\endentry\n\\entry{b}{book}{}{}\n\\field{title}{x}\n\\endentry\n"
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "main.bbl"
            path.write_text(bbl, encoding="utf-8")
            self.assertEqual(nt.bbl_languages(path), {"a": "lo"})

    def test_list_of_figures_refers_to_each_caption(self):
        doc = nt.Document()
        nt.configure_styles(doc)
        captions = ["图1－1 甲", "图1－2 乙"]
        nt.add_list_of_figures(doc, captions)
        figures = nt.FigureList(captions)
        nt.add_caption(doc, "图1－1 甲", figures)
        with self.assertRaises(ValueError):
            nt.add_caption(doc, "图1－3 丙", figures)
        nt.add_caption(doc, "图1－2 乙", figures)
        figures.finish()
        xml = doc.element.xml
        self.assertIn("PAGEREF btt_fig_1", xml)
        self.assertIn('w:name="btt_fig_2"', xml)


class TableBreakTests(unittest.TestCase):
    def table(self, rows):
        doc = nt.Document()
        write, _, _ = nt.build_citation_formatter()
        nt.add_latex_table(doc, {"caption": "表附3.1\\quad 表", "colspec": "p{0.3\\textwidth}p{0.6\\textwidth}", "rows": rows}, write)
        table = doc.tables[0]
        keep = [bool(row.cells[0].paragraphs[0].paragraph_format.keep_with_next) for row in table.rows]
        tr = [row._tr.trPr for row in table.rows]
        return doc, keep, tr

    def test_height_estimate_wraps_cells_to_their_columns(self):
        one = nt.estimated_table_height_pt([["甲", "乙"]], [3.0, 3.0], font_size=10.5, line_spacing=16, cell_margin_pt=8, side_margin_pt=12)
        self.assertEqual(one, 24)
        # 35 CJK characters at 10.5 pt (5 % added) in a 3 cm column (73 pt of text): six lines.
        six = nt.estimated_table_height_pt([["甲" * 35, "乙"]], [3.0, 3.0], font_size=10.5, line_spacing=16, cell_margin_pt=8, side_margin_pt=12)
        self.assertEqual(six, 6 * 16 + 8)
        two = nt.estimated_table_height_pt([["甲\\\\乙", ""]], [3.0, 3.0], font_size=10.5, line_spacing=16, cell_margin_pt=8, side_margin_pt=12)
        self.assertEqual(two, 2 * 16 + 8)

    def test_a_table_that_fits_is_kept_whole(self):
        doc, keep, tr = self.table([["类别", "名称"]] + [["一", "住宅"]] * 5)
        self.assertEqual(keep, [True] * 5 + [False])
        self.assertTrue(all(t.find(nt.qn("w:cantSplit")) is not None for t in tr))

    def test_a_table_longer_than_a_page_breaks_between_rows(self):
        rows = [["类别", "名称"]] + [["一、住宅外观与上下分层", "Thongchaleune（S2-03）：开敞的柱下空间与竹编顶棚"]] * 30
        doc, keep, tr = self.table(rows)
        # Caption, header and two rows together; the last two rows together.
        self.assertEqual(keep, [True, True, True] + [False] * 26 + [True, False])
        caption = [p for p in doc.paragraphs if p.text.startswith("表附")][0]
        self.assertTrue(caption.paragraph_format.keep_with_next)
        self.assertIsNotNone(tr[0].find(nt.qn("w:tblHeader")))
        self.assertTrue(all(t.find(nt.qn("w:cantSplit")) is not None for t in tr))


class FootnoteRunTests(unittest.TestCase):
    REFS = {"a": "[1] 石拓. 中国南方干栏及其变迁研究[D]. 广州: 华南理工大学, 2016.",
            "b": "[2] 戴裔煊. 干兰[M]. 广州: 岭南大学, 1948.",
            "c": "[3] Oikawa K. Title[J]. Journal, 2010, 36: 153-164."}

    def write(self, text):
        doc = nt.Document()
        write, _, _ = nt.build_citation_formatter(doc, self.REFS, True, year_page={"a", "b"})
        p = doc.add_paragraph()
        write(p, text)
        marks = p._p.findall(".//" + nt.qn("w:footnoteReference"))
        notes = list(write.footnotes.root[2:])
        return marks, notes

    @staticmethod
    def lines(note):
        return [para.xpath("string(.)") for para in note.findall(nt.qn("w:p"))]

    def test_adjacent_commands_are_one_note_one_work_a_paragraph(self):
        marks, notes = self.write("比较线索\\pagescite[第1--2页]{a}\\pagescite[1]{b}\\pagescite[第162页，图4-3]{c}。")
        self.assertEqual((len(marks), len(notes)), (1, 1))
        self.assertEqual(self.lines(notes[0]), [
            " 石拓. 中国南方干栏及其变迁研究[D]. 广州: 华南理工大学, 2016:1-2.",
            "戴裔煊. 干兰[M]. 广州: 岭南大学, 1948:1.",
            "Oikawa K. Title[J]. Journal, 2010, 36: 153-164, 图4-3.",
        ])
        first, *later = notes[0].findall(nt.qn("w:p"))
        # The first work as a single note is set; each later one indented to its text.
        self.assertIsNotNone(first.find(".//" + nt.qn("w:footnoteRef")))
        self.assertIsNone(first.find(".//" + nt.qn("w:tab")))
        self.assertEqual(first.find(".//" + nt.qn("w:ind")).get(nt.qn("w:firstLine")), "0")
        for para in later:
            self.assertEqual(para.find(".//" + nt.qn("w:ind")).get(nt.qn("w:firstLine")), "135")
            self.assertIsNone(para.find(".//" + nt.qn("w:footnoteRef")))
        for para in notes[0].findall(nt.qn("w:p")):
            for run in para.findall(nt.qn("w:r")):
                self.assertEqual(run.find(".//" + nt.qn("w:sz")).get(nt.qn("w:val")), "18")

    def test_the_first_work_is_set_exactly_as_its_single_note(self):
        from lxml import etree
        _, merged = self.write("甲\\pagescite[第1--2页]{a}\\pagescite[1]{b}。")
        _, single = self.write("甲\\pagescite[第1--2页]{a}。")
        self.assertEqual(etree.tostring(merged[0].find(nt.qn("w:p"))), etree.tostring(single[0].find(nt.qn("w:p"))))

    def test_lao_and_thai_take_their_fonts_run_by_run(self):
        doc = nt.Document()
        refs = {"lo": "[1] Halloway V. ຮູບແບບເຮືອນ（傣泐住宅）[J]. Journal, 2018, 3: 240-254.",
                "th": "[2] Punpairoj P. ไทดำ（黑傣）[J]. Journal, 2011, 8(1): 21-34."}
        write, _, _ = nt.build_citation_formatter(doc, refs, True)
        p = doc.add_paragraph()
        write(p, "甲\\cite{lo}乙\\cite{th}。")
        def runs(note):
            out = []
            for r in note.iter(nt.qn("w:r")):
                text = "".join(t.text for t in r.iter(nt.qn("w:t")))
                if text:
                    out.append((text, r.find(".//" + nt.qn("w:rFonts")).get(nt.qn("w:ascii"))))
            return out
        lo, th = write.footnotes.root[2:]
        self.assertEqual(runs(lo), [(" Halloway V. ", "Times New Roman"), ("ຮູບແບບເຮືອນ", "Lao MN"),
                                    ("（傣泐住宅）[J]. Journal, 2018, 3: 240-254.", "Times New Roman")])
        self.assertEqual(runs(th), [(" Punpairoj P. ", "Times New Roman"), ("ไทดำ", "Thonburi"),
                                    ("（黑傣）[J]. Journal, 2011, 8(1): 21-34.", "Times New Roman")])
        for r in lo.iter(nt.qn("w:r")):
            self.assertEqual(r.find(".//" + nt.qn("w:sz")).get(nt.qn("w:val")), "18")
            self.assertEqual(r.find(".//" + nt.qn("w:rFonts")).get(nt.qn("w:eastAsia")), "宋体")

    def test_a_multi_key_cite_is_one_note(self):
        marks, notes = self.write("见\\cite{a,b}。")
        self.assertEqual((len(marks), len(notes)), (1, 1))
        self.assertEqual(self.lines(notes[0]), [
            " 石拓. 中国南方干栏及其变迁研究[D]. 广州: 华南理工大学, 2016.",
            "戴裔煊. 干兰[M]. 广州: 岭南大学, 1948.",
        ])

    def test_a_single_citation_and_separated_ones_are_notes_as_before(self):
        marks, notes = self.write("甲\\cite[5]{a}，乙\\cite{c} \\cite{b}。")
        self.assertEqual((len(marks), len(notes)), (3, 3))
        self.assertEqual([self.lines(n) for n in notes], [
            [" 石拓. 中国南方干栏及其变迁研究[D]. 广州: 华南理工大学, 2016:5."],
            [" Oikawa K. Title[J]. Journal, 2010, 36: 153-164."],
            [" 戴裔煊. 干兰[M]. 广州: 岭南大学, 1948."],
        ])
        self.assertIsNone(notes[0].find(".//" + nt.qn("w:tabs")))


class PlainNoteTests(unittest.TestCase):
    REFS = {"a": "[1] 陈某. 徽州古城传统民居研究[D]. 某地: 某某大学, 2019."}

    def write(self, text, footnotes=True):
        doc = nt.Document()
        write, _, _ = nt.build_citation_formatter(doc, self.REFS, footnotes, year_page={"a"})
        p = doc.add_paragraph()
        write(p, text)
        return p, write

    def test_a_footnote_is_a_real_note_numbered_with_the_citations(self):
        p, write = self.write("如图1－2\\footnote{田野调查照片，2026年。}取自村落\\cite[5]{a}。")
        self.assertEqual(p.text, "如图1－2取自村落。")
        notes = write.footnotes.root[2:]
        self.assertEqual([n.xpath("string(.)") for n in notes],
                         [" 田野调查照片，2026年。", " 陈某. 徽州古城传统民居研究[D]. 某地: 某某大学, 2019:5."])
        self.assertEqual([m.get(nt.qn("w:id")) for m in p._p.iter(nt.qn("w:footnoteReference"))], ["1", "2"])

    def test_a_note_beside_a_citation_stays_a_note_of_its_own(self):
        _, write = self.write("图2－4\\cite{a}\\footnote{作者据现场照片绘制，2026年。}与\\footnote{田野调查照片，2026年。}\\cite{a}。")
        self.assertEqual(len(write.footnotes.root[2:]), 4)

    def test_built_as_a_single_citation_note_is(self):
        from lxml import etree
        _, plain = self.write("甲\\footnote{Old Village（ພານຫຼວງ）田野调查照片，2026年。}")
        note = plain.footnotes.root[2]
        runs = [("".join(t.text for t in r.iter(nt.qn("w:t"))), r.find(".//" + nt.qn("w:rFonts")).get(nt.qn("w:ascii")))
                for r in note.iter(nt.qn("w:r"))]
        self.assertEqual(runs, [("", "Times New Roman"), (" Old Village（", "Times New Roman"), ("ພານຫຼວງ", "Lao MN"),
                                ("）田野调查照片，2026年。", "Times New Roman")])
        self.assertIsNotNone(note.find(".//" + nt.qn("w:footnoteRef")))

    def test_a_citation_inside_a_footnote_is_refused(self):
        with self.assertRaises(ValueError):
            self.write("甲\\footnote{见\\cite{a}。}")

    def test_numbered_citations_still_give_real_notes(self):
        p, write = self.write("图\\footnote{田野调查照片，2026年。}见\\cite{a}。", footnotes=False)
        self.assertEqual(p.text, "图见[1]。")
        self.assertEqual(len(write.footnotes.root[2:]), 1)


class LocatorTests(unittest.TestCase):
    BBL = ("\\entry{book}{book}{}{}\n\\field{year}{1991}\n\\endentry\n"
           "\\entry{art}{article}{}{}\n\\field{pages}{153\\bibrangedash 164}\n\\endentry\n"
           "\\entry{thesis}{thesis}{}{}\n\\endentry\n"
           "\\entry{chap}{incollection}{}{}\n\\field{pages}{76\\bibrangedash 78}\n\\endentry\n")

    def notes(self, year_page):
        doc = nt.Document()
        refs = {"book": "[1] Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991.",
                "art": "[2] Oikawa K. Title[J]. Journal, 2010, 36: 153-164.",
                "thesis": "[3] 陈某. 徽州古城传统民居研究[D]. 某地: 某某大学, 2019."}
        write, _, _ = nt.build_citation_formatter(doc, refs, True, year_page=year_page)
        p = doc.add_paragraph()
        write(p, "甲\\cite[38--40]{book}乙\\cite[图4-3]{art}丙\\cite{art}丁\\cite[5]{thesis}")
        return [note.xpath("string(.)") for note in write.footnotes.root[2:]]

    def test_year_page_keys_from_the_bbl(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "main.bbl"
            path.write_text(self.BBL, encoding="utf-8")
            self.assertEqual(nt.year_page_keys(path), {"book", "thesis"})

    def test_year_and_page_joined_by_a_colon_and_journals_keep_their_range(self):
        self.assertEqual(self.notes({"book", "thesis"}), [
            " Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991:38-40.",
            " Oikawa K. Title[J]. Journal, 2010, 36: 153-164, 图4-3.",
            " Oikawa K. Title[J]. Journal, 2010, 36: 153-164.",
            " 陈某. 徽州古城传统民居研究[D]. 某地: 某某大学, 2019:5.",
        ])

    def test_print_rule_gives_the_template_s_result_on_every_case(self):
        # The locators of the thesis's citations, each for a year-ending work and
        # a journal, with what the thesis template's \bttparselocator prints (742 cases;
        # checked against the template under xelatex on 2026-12-08).
        cases = (Path(__file__).parent / "fixtures" / "locator_cases.tsv").read_text(encoding="utf-8").splitlines()[1:]
        self.assertEqual(len(cases), 742)
        for line in cases:
            raw, journal, delimiter, text = line.split("\t")
            with self.subTest(raw=raw, journal=journal):
                self.assertEqual(nt.print_locator(raw, journal == "1"), (delimiter.strip("'"), text))

    def test_manuscript_locators_print_by_the_rule(self):
        doc = nt.Document()
        refs = {"book": "[1] Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991.",
                "art": "[2] Oikawa K. Title[J]. Journal, 2010, 36: 153-164."}
        write, _, _ = nt.build_citation_formatter(doc, refs, True, year_page={"book"})
        p = doc.add_paragraph()
        write(p, "甲\\cite[第38--40页，图5]{book}乙\\cite[PDF第5页]{book}丙\\cite[第162--163页，图4-3]{art}丁\\cite[第153、161页]{art}")
        self.assertEqual([note.xpath("string(.)") for note in write.footnotes.root[2:]], [
            " Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991:38-40, 图5.",
            " Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991:5.",
            " Oikawa K. Title[J]. Journal, 2010, 36: 153-164, 图4-3.",
            " Oikawa K. Title[J]. Journal, 2010, 36: 153-164.",
        ])

    def test_an_entry_ending_with_its_address_takes_a_space_after_the_colon(self):
        doc = nt.Document()
        refs = {"web": "[1] Okoro E. Traditional housing in the northern hills[D/OL]. 2009. https://stud.example.se/12333/1/okoro.pdf.",
                "page": "[2] Rashid M. Malay Building Culture[D/OL]. 2018. https://etheses.example.ac.uk/id/eprint/22827/.",
                "book": "[3] Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991."}
        write, _, _ = nt.build_citation_formatter(doc, refs, True, year_page={"web", "page", "book"})
        p = doc.add_paragraph()
        write(p, "甲\\cite[PDF第29--30页，图7–8]{web}乙\\cite[第285--287页]{page}丙\\cite[第38页]{book}丁\\cite{web}")
        self.assertEqual([note.xpath("string(.)") for note in write.footnotes.root[2:]], [
            " Okoro E. Traditional housing in the northern hills[D/OL]. 2009. https://stud.example.se/12333/1/okoro.pdf: 29-30, 图7–8.",
            " Rashid M. Malay Building Culture[D/OL]. 2018. https://etheses.example.ac.uk/id/eprint/22827/: 285-287.",
            " Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991:38.",
            " Okoro E. Traditional housing in the northern hills[D/OL]. 2009. https://stud.example.se/12333/1/okoro.pdf.",
        ])

    def test_without_the_switch_the_locator_follows_as_before(self):
        self.assertEqual(self.notes(None)[0], " Lefebvre H. The Production of Space[M]. Oxford: Blackwell, 1991，38–40")


if __name__ == "__main__":
    unittest.main()


class PageReferenceTests(unittest.TestCase):
    """The contents' and the list of figures' page numbers: stored, and left alone by Word on opening."""

    def document(self, page_numbers=True):
        doc = nt.Document()
        nt.configure_styles(doc)
        if page_numbers:
            nt.setup_section(doc.sections[0], header_even="学位论文", body=True)
        titles = [("section", "第1章 绪论"), ("subsection", "1.1 背景"), ("subsubsection", "1.1.1 问题"), ("section", "第2章 方法")]
        nt.add_list_of_figures(doc, ["图1－1 甲"])
        nt.add_static_toc(doc, [(level, title, "0") for level, title in titles])
        figures = nt.FigureList(["图1－1 甲"])
        for level, title in titles:
            heading = doc.add_paragraph(title, style={"section": "Heading 1", "subsection": "Heading 2", "subsubsection": "Heading 3"}[level])
            heading.paragraph_format.page_break_before = True
            doc.add_paragraph("正文。")
        nt.add_caption(doc, "图1－1 甲", figures)
        figures.finish()
        nt.bookmark_headings(doc)
        return doc

    @staticmethod
    def references(doc):
        return [(field.get(nt.qn("w:instr")).split()[1], "".join(t.text for t in field.iter(nt.qn("w:t"))))
                for field in doc.element.iter(nt.qn("w:fldSimple"))]

    def test_no_field_is_marked_dirty_and_word_is_not_asked_to_update(self):
        # Word for Mac 16.115 recalculates a dirty PAGEREF on opening, without asking, and stores 1;
        # with updateFields it asks, and Yes gives 1 in every one.
        doc = self.document()
        fields = list(doc.element.iter(nt.qn("w:fldSimple")))
        self.assertEqual(len(fields), 5)
        for field in fields:
            self.assertIsNone(field.get(nt.qn("w:dirty")))
            self.assertRegex(field.get(nt.qn("w:instr")), r"^ PAGEREF btt_\w+ \\h $")
        self.assertIsNone(doc.settings.element.find(nt.qn("w:updateFields")))
        self.assertNotIn("w:dirty", doc.element.xml)

    def test_every_reference_has_its_bookmark_and_the_contents_keep_three_levels(self):
        doc = self.document()
        names = {start.get(nt.qn("w:name")) for start in doc.element.iter(nt.qn("w:bookmarkStart"))}
        references = self.references(doc)
        self.assertEqual([name for name, _ in references],
                         ["btt_fig_1"] + [nt.toc_bookmark(t) for t in ("第1章 绪论", "1.1 背景", "1.1.1 问题", "第2章 方法")])
        self.assertTrue({name for name, _ in references} <= names)

    def test_libreoffice_stores_the_page_of_each_heading(self):
        import refresh_word_fields as refresh
        try:
            refresh.find_soffice()
        except RuntimeError:
            self.skipTest("LibreOffice is not installed")
        import check_native
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.docx"
            self.document().save(path)
            refresh.refresh_toc_cache(path)
            stored = nt.Document(path)
            # The list of figures and the contents share page 1; each heading starts a page; the figure is on the last.
            self.assertEqual([page for _, page in self.references(stored)], ["5", "2", "3", "4", "5"])
            self.assertNotIn("w:dirty", stored.element.xml)
            self.assertIsNone(stored.settings.element.find(nt.qn("w:updateFields")))
            self.assertEqual(check_native.check_page_references(path), 5)
            # Without a page-number footer LibreOffice exports this short file without laying
            # it out: the numbers it did not calculate are refused, not stored.
            bare = Path(tmp) / "bare.docx"
            self.document(page_numbers=False).save(bare)
            with self.assertRaisesRegex(ValueError, "did not calculate 5 of 5"):
                refresh.refresh_toc_cache(bare)
            self.assertEqual([page for _, page in self.references(nt.Document(bare))], ["1", "0", "0", "0", "0"])

    def refused(self, change):
        import contextlib
        import io
        import check_native
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.docx"
            doc = self.document()
            for field, page in zip(doc.element.iter(nt.qn("w:fldSimple")), ("5", "2", "3", "4", "5")):
                next(field.iter(nt.qn("w:t"))).text = page
            change(doc)
            doc.save(path)
            message = io.StringIO()
            try:
                with contextlib.redirect_stderr(message):
                    check_native.check_page_references(path)
            except SystemExit:
                return message.getvalue()
        return None

    def test_the_check_refuses_what_makes_word_recalculate(self):
        first = lambda doc: next(doc.element.iter(nt.qn("w:fldSimple")))
        self.assertIsNone(self.refused(lambda doc: None))
        self.assertIn("marked dirty", self.refused(lambda doc: first(doc).set(nt.qn("w:dirty"), "true")))
        self.assertIn("update fields", self.refused(lambda doc: nt.ensure_doc_setting(doc, "w:updateFields")))
        self.assertIn("missing bookmark", self.refused(lambda doc: first(doc).set(nt.qn("w:instr"), " PAGEREF btt_gone \\h ")))
        self.assertIn("holds no page number", self.refused(lambda doc: setattr(next(first(doc).iter(nt.qn("w:t"))), "text", "")))

    def test_the_check_refuses_numbers_that_were_never_stored(self):
        def unrefreshed(doc):
            nt.add_list_of_figures(doc, [f"图9－{n} 图" for n in range(1, 11)])
            figures = nt.FigureList([f"图9－{n} 图" for n in range(1, 11)])
            for n in range(1, 11):
                nt.add_bookmark(doc.add_paragraph(f"图9－{n} 图"), f"btt_fig_{n + 1}")
            for field in doc.element.iter(nt.qn("w:fldSimple")):
                next(field.iter(nt.qn("w:t"))).text = "1"
        self.assertIn("were not stored", self.refused(unrefreshed))
