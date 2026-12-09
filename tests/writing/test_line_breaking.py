"""Chinese line breaking in the native Word exporter: the thesis's East Asian text is marked Chinese.

Word keeps "，。、；：）》" from the start of a line and "（“《" from its end (避头尾) by Chinese
rules when the text is marked Chinese. Seen in Word for Mac on test documents set as the exporter
sets body text, each case a full line followed by the mark: marked en-US, as python-docx's template
marks it, lines began with "，。、；：）》" and ended with "（“《"; marked zh-CN, none did; w:kinsoku
on alone, still marked en-US, changed nothing.
"""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock
from zipfile import ZipFile

from lxml import etree

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
import native_thesis as nt
import check_native
sys.argv = saved_argv

from docx.oxml import OxmlElement
from docx.oxml.ns import qn


def default_language_of(styles):
    return styles.find(f"{qn('w:docDefaults')}/{qn('w:rPrDefault')}/{qn('w:rPr')}/{qn('w:lang')}")


def default_language(doc):
    return default_language_of(doc.styles.element)


def exporter_document():
    """A document as the exporter makes one: its styles and page, a body paragraph and a note."""
    doc = nt.Document()
    nt.configure_styles(doc)
    nt.setup_section(doc.sections[0], header_even="某某大学博士学位论文", body=True)
    add_runs, _, _ = nt.build_citation_formatter(doc, {}, False)
    add_runs(doc.add_paragraph(), "徽州古城是佛教城市，寺院、僧侣与居民生活相互交织\\footnote{注。}。")
    add_runs.footnotes.finish()
    return doc


class MarkedChineseTests(unittest.TestCase):
    def test_the_styles_mark_east_asian_text_chinese_and_latin_text_as_before(self):
        doc = nt.Document()
        self.assertEqual(default_language(doc).get(qn("w:eastAsia")), "en-US")  # python-docx's template
        nt.configure_styles(doc)
        lang = default_language(doc)
        self.assertEqual(lang.get(qn("w:eastAsia")), "zh-CN")
        self.assertEqual(lang.get(qn("w:val")), "en-US")

    def test_nothing_in_the_document_marks_it_otherwise(self):
        doc = exporter_document()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.docx"
            doc.save(path)
            with ZipFile(path) as archive:
                parts = [n for n in archive.namelist() if n.startswith("word/") and n.endswith(".xml")]
                self.assertIn("word/footnotes.xml", parts)
                marks = [(name, lang.get(qn("w:eastAsia"))) for name in parts
                         for lang in etree.fromstring(archive.read(name)).iter(qn("w:lang"))
                         if lang.get(qn("w:eastAsia")) is not None]
        # stylesWithEffects.xml: the copy of the styles that Word 2010 reads.
        self.assertEqual(marks, [("word/styles.xml", "zh-CN"), ("word/stylesWithEffects.xml", "zh-CN")])

    def test_run_defaults_are_made_where_missing_in_schema_order(self):
        doc = nt.Document()
        styles = doc.styles.element
        styles.remove(styles.find(qn("w:docDefaults")))
        nt.set_east_asian_language(doc, "zh-CN")
        nt.set_east_asian_language(doc, "zh-CN")
        self.assertEqual(styles[0].tag, qn("w:docDefaults"))
        self.assertEqual(len(styles.findall(qn("w:docDefaults"))), 1)
        self.assertEqual(default_language(doc).get(qn("w:eastAsia")), "zh-CN")

        # w:lang goes after the properties that precede it and before each of those that follow it.
        rpr = default_language(doc).getparent()
        for later in ("w:eastAsianLayout", "w:specVanish", "w:oMath", "w:rPrChange"):
            for child in list(rpr):
                rpr.remove(child)
            rpr.append(OxmlElement("w:sz"))
            rpr.append(OxmlElement(later))
            nt.set_east_asian_language(doc, "zh-CN")
            self.assertEqual([child.tag for child in rpr], [qn("w:sz"), qn("w:lang"), qn(later)], later)


class FormatCheckTests(unittest.TestCase):
    def check_says(self, doc, part=None, change=None):
        """What the check says of the document as saved; with part and change, of the saved file with
        that part changed."""
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thesis.docx"
            doc.save(path)
            if part is not None:
                saved, path = path, Path(tmp) / "changed.docx"
                with ZipFile(saved) as source, ZipFile(path, "w") as target:
                    for item in source.infolist():
                        data = source.read(item)
                        if item.filename == part:
                            root = etree.fromstring(data)
                            change(root)
                            data = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
                        target.writestr(item, data)
            with mock.patch.object(sys, "stderr"):
                try:
                    check_native.check_chinese_line_breaking(path)
                except SystemExit:
                    return "refused"
        return "passed"

    def test_the_exporter_s_document_passes(self):
        self.assertEqual(self.check_says(exporter_document()), "passed")

    def test_text_not_marked_chinese_is_refused(self):
        self.assertEqual(self.check_says(nt.Document()), "refused")  # en-US, as python-docx gives it

        doc = exporter_document()
        default_language(doc).set(qn("w:eastAsia"), "ja-JP")
        self.assertEqual(self.check_says(doc), "refused")

        doc = exporter_document()
        default_language(doc).attrib.pop(qn("w:eastAsia"))
        self.assertEqual(self.check_says(doc), "refused")

        doc = exporter_document()
        lang = OxmlElement("w:lang")
        lang.set(qn("w:eastAsia"), "en-US")
        doc.paragraphs[0].runs[0]._r.get_or_add_rPr().append(lang)
        self.assertEqual(self.check_says(doc), "refused")

        # Another language for Latin text alone is no matter.
        doc = exporter_document()
        lang = OxmlElement("w:lang")
        lang.set(qn("w:val"), "fr-FR")
        doc.paragraphs[0].runs[0]._r.get_or_add_rPr().append(lang)
        self.assertEqual(self.check_says(doc), "passed")

    def test_chinese_line_breaking_set_off_is_refused(self):
        for where in ("style", "paragraph"):
            for value in ("0", "false", "off"):
                doc = exporter_document()
                kinsoku = OxmlElement("w:kinsoku")
                kinsoku.set(qn("w:val"), value)
                owner = doc.styles["Normal"].element if where == "style" else doc.paragraphs[0]._p
                owner.get_or_add_pPr().insert(0, kinsoku)
                self.assertEqual(self.check_says(doc), "refused", (where, value))
        doc = exporter_document()
        doc.styles["Normal"].element.get_or_add_pPr().insert(0, OxmlElement("w:kinsoku"))
        self.assertEqual(self.check_says(doc), "passed")

    def test_every_part_is_read(self):
        def mark_run(language):
            def change(root):
                run = next(r for r in root.iter(qn("w:r")) if r.find(qn("w:t")) is not None)
                etree.SubElement(run.find(qn("w:rPr")), qn("w:lang")).set(qn("w:eastAsia"), language)
            return change

        def defaults_en_us(root):
            default_language_of(root).set(qn("w:eastAsia"), "en-US")

        def kinsoku_off(root):
            kinsoku = etree.Element(qn("w:kinsoku"))
            kinsoku.set(qn("w:val"), "0")
            next(root.iter(qn("w:pPr"))).insert(0, kinsoku)

        # Parts other than the body and the run defaults: a note, a header, the styles Word 2010 reads.
        for label, part, change in (("a note marked en-US", "word/footnotes.xml", mark_run("en-US")),
                                    ("a header marked ja-JP", "word/header1.xml", mark_run("ja-JP")),
                                    ("Word 2010's styles left en-US", "word/stylesWithEffects.xml", defaults_en_us),
                                    ("a note with w:kinsoku off", "word/footnotes.xml", kinsoku_off)):
            self.assertEqual(self.check_says(exporter_document(), part, change), "refused", label)
        self.assertEqual(self.check_says(exporter_document(), "word/footnotes.xml", mark_run("zh-CN")), "passed")

        # A style other than the run defaults.
        doc = exporter_document()
        lang = OxmlElement("w:lang")
        lang.set(qn("w:eastAsia"), "en-US")
        doc.styles["Normal"].element.get_or_add_rPr().append(lang)
        self.assertEqual(self.check_says(doc), "refused")

    def test_the_format_check_runs_it(self):
        others = ("check_style_colors", "check_body_citations_superscript", "check_cover_images", "check_docx_xml")
        with tempfile.TemporaryDirectory() as tmp:
            good, bad = Path(tmp) / "good.docx", Path(tmp) / "bad.docx"
            exporter_document().save(good)
            nt.Document().save(bad)
            with mock.patch.multiple(check_native, **{name: mock.DEFAULT for name in others}), \
                    mock.patch.object(sys, "stdout"), mock.patch.object(sys, "stderr"):
                with mock.patch.object(sys, "argv", ["check_native.py", str(good)]):
                    self.assertEqual(check_native.main(), 0)
                with mock.patch.object(sys, "argv", ["check_native.py", str(bad)]):
                    with self.assertRaises(SystemExit):
                        check_native.main()


if __name__ == "__main__":
    unittest.main()
