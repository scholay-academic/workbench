"""Regression tests for page fields restored from bibliography sources."""

from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
from repair_bibliography import repair_reference_fields


class ReferencePageRepairTests(unittest.TestCase):
    def repair(self, pages: str, reference: str) -> str:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bib = root / "references.bib"
            bbl = root / "main.bbl"
            bib.write_text(f"@article{{example, title = {{Example}}, pages = {{{pages}}}}}", encoding="utf-8")
            bbl.with_suffix(".aux").write_text(r"\abx@aux@number{0}{example}{0}{0}{1}", encoding="utf-8")
            return repair_reference_fields([reference], bbl, bib)[0]

    def test_letter_prefix_with_hyphen(self):
        ref = "[1] Example[J]. Journal, 2016, 30: A-55-A-82."
        self.assertEqual(self.repair("A-55--A-82", ref), ref)

    def test_extracted_range_is_restored_from_source(self):
        cases = [
            ("123--145", "123–145", "123-145"),
            ("e123--e145", "e123-e145", "e123-e145"),
            ("A-55--A-82", "A-55 – A-82", "A-55-A-82"),
            ("S-12", "S-12", "S-12"),
        ]
        for source, extracted, expected in cases:
            with self.subTest(source=source):
                ref = f"[1] Example[J]. Journal, 2020, 5: {extracted}."
                self.assertEqual(self.repair(source, ref), f"[1] Example[J]. Journal, 2020, 5: {expected}.")

    def test_unrecognized_suffix_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "Cannot locate source page range"):
            self.repair("A-55--A-82", "[1] Example[J]. Journal, 2016: A-55-A-82. DOI: unknown")


class SourceScriptRepairTests(unittest.TestCase):
    def repair(self, author: str, title: str, reference: str, pages: str = "") -> str:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bib = root / "references.bib"
            bbl = root / "main.bbl"
            bib.write_text(
                f"@article{{example, author = {{{author}}}, title = {{{title}}}, pages = {{{pages}}}}}",
                encoding="utf-8",
            )
            bbl.with_suffix(".aux").write_text(r"\abx@aux@number{0}{example}{0}{0}{1}", encoding="utf-8")
            return repair_reference_fields([reference], bbl, bib)[0]

    def test_thai_author_and_title_are_both_preserved(self):
        author = r"{\bttthaitext{ศาสดา อินทวงษ์}}"
        title = r"{\bttthaitext{สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น}}"
        ref = "[1] ศาสดา อินทวงษ์. สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น[D]. University, 2012."
        self.assertEqual(self.repair(author, title, ref), ref)

    def test_three_lao_authors_restored_with_english_title(self):
        author = (r"{\bttlaotext{ມະນີດາວ ວໍລະສິງ}} and "
                  r"{\bttlaotext{ເດືອນສະຫວັນ ສານລາສີ}} and "
                  r"{\bttlaotext{ພອນທະວິສຸກ ວັນນະບຸດ}}")
        title = "The Belief on House Building of Yang Tribe"
        ref = "[1] ມະນດາວ ວລະສງ, ເດອນສະຫວນ ສານລາສ, ພອນທະວສກ ວນນະບດ. The Belief on House Building of Yang Tribe[R]. University, 2016."
        expected = "[1] ມະນີດາວ ວໍລະສິງ, ເດືອນສະຫວັນ ສານລາສີ, ພອນທະວິສຸກ ວັນນະບຸດ. The Belief on House Building of Yang Tribe[R]. University, 2016."
        self.assertEqual(self.repair(author, title, ref), expected)

    def test_latin_author_and_lao_title_with_chinese_parallel(self):
        title = r"\bttlaotext{ເຮືອນລາວ}（传统房子：南部与北部地区）"
        ref = "[1] Marsh S. ເຮອນລາວ（传统房子：南部与北部地区） [M]. Publisher, 2003."
        self.assertEqual(
            self.repair("Clement, Sophie", title, ref),
            "[1] Marsh S. ເຮືອນລາວ（传统房子：南部与北部地区）[M]. Publisher, 2003.",
        )

    def test_mixed_latin_and_lao_authors_keep_names_and_title(self):
        author = r"Smith, Jane and {\bttlaotext{ມະນີດາວ ວໍລະສິງ}}"
        title = "Traditional Housing and Repair"
        ref = "[1] Smith J, ມະນດາວ ວລະສງ. Traditional Housing and Repair[J]. Journal, 2020: 11-15."
        expected = "[1] Smith J, ມະນີດາວ ວໍລະສິງ. Traditional Housing and Repair[J]. Journal, 2020: 11-15."
        self.assertEqual(self.repair(author, title, ref, "11--15"), expected)

    def test_cannot_locate_title_or_author_fails_closed(self):
        author = r"{\bttthaitext{ศาสดา อินทวงษ์}}"
        title = r"\bttthaitext{สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น}"
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source title"):
            self.repair(author, title, "[1] ศาสดา อินทวงษ์. Different title[D]. 2012.")
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source author"):
            self.repair(author, title, "[1] Unknown. สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น[D]. 2012.")
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source title"):
            self.repair(author, title, "[1] ศาสดา อินทวงษ์. สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น; สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น[D]. 2012.")

    def test_repaired_reference_keeps_note_locator(self):
        author = r"{\bttthaitext{ศาสดา อินทวงษ์}}"
        title = r"\bttthaitext{สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น}"
        ref = "[1] ศาสดา อินทวงษ์. สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น[D]. University, 2012."
        repaired = self.repair(author, title, ref)
        saved_argv = sys.argv
        try:
            sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
            from native_thesis import build_citation_formatter, Document, qn
        finally:
            sys.argv = saved_argv
        document = Document()
        write, _, _ = build_citation_formatter(document, {"example": repaired}, True)
        write(document.add_paragraph(), r"Text\pagescite[第47--48页]{example}")
        note = write.footnotes.root[-1]
        self.assertEqual(
            "".join(node.text or "" for node in note.findall(".//" + qn("w:t"))),
            " ศาสดา อินทวงษ์. สภาวะน่าสบาย และการปรับตัวของคนพื้นถิ่น[D]. University, 2012，第47–48页",
        )


class SourceUrlRepairTests(unittest.TestCase):
    def repair(self, url: str, reference: str) -> str:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bib = root / "references.bib"
            bbl = root / "main.bbl"
            bib.write_text(f"@online{{example, title = {{Example}}, url = {{{url}}}}}", encoding="utf-8")
            bbl.with_suffix(".aux").write_text(r"\abx@aux@number{0}{example}{0}{0}{1}", encoding="utf-8")
            return repair_reference_fields([reference], bbl, bib)[0]

    def test_restores_multiple_wraps_and_preserves_surrounding_text(self):
        url = "https://example.edu/a_b/path.pdf?x=1&y=2"
        ref = "[1] Example[D/OL]. 2020. https : / / example . edu / a _b / path.pdf?x=1&y=2."
        self.assertEqual(self.repair(url, ref), f"[1] Example[D/OL]. 2020. {url}.")

    def test_tex_escaped_url_characters_are_restored(self):
        ref = "[1] Example[OL]. https://example.edu/file _id.pdf?x=1 &y=2."
        source = r"https://example.edu/file\_id.pdf?x=1\&y=2"
        self.assertEqual(self.repair(source, ref), "[1] Example[OL]. https://example.edu/file_id.pdf?x=1&y=2.")

    def test_url_not_printed_is_not_added(self):
        ref = "[1] Example[J]. Journal, 2020. https://doi.org/10.1234/example."
        self.assertEqual(self.repair("https://publisher.example/article", ref), ref)

    def test_ambiguous_or_different_url_from_same_origin_fails_closed(self):
        url = "https://example.edu/one"
        with self.assertRaisesRegex(ValueError, "Ambiguous printed URL"):
            self.repair(url, f"[1] Example[OL]. {url}; {url}.")
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source URL"):
            self.repair(url, "[1] Example[OL]. https : / / example.edu/two.")
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source URL"):
            self.repair(url, "[1] Example[OL]. https://example.edu/one-more.")
        with self.assertRaisesRegex(ValueError, "Cannot reliably locate source URL"):
            self.repair(url, "[1] Example[OL]. https://example.edu/one.pdf.")

    def test_bibliography_and_footnote_keep_exact_url_and_locator(self):
        url = "https://repository.example/eprint/123456/file.pdf"
        ref = "[1] Example[D/OL]. 2020. https://repository.example/eprint/12 3456/file.pdf."
        repaired = self.repair(url, ref)
        saved_argv = sys.argv
        try:
            sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
            from native_thesis import build_citation_formatter, add_references, Document
        finally:
            sys.argv = saved_argv
        doc = Document()
        write, _, _ = build_citation_formatter(doc, {"example": repaired}, True)
        write(doc.add_paragraph(), r"Text\pagescite[第47--48页]{example}")
        add_references(doc, [repaired])
        write.footnotes.finish()
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "test.docx"
            doc.save(out)
            with ZipFile(out) as archive:
                body = archive.read("word/document.xml").decode()
                notes = archive.read("word/footnotes.xml").decode()
        self.assertIn(url, body)
        self.assertIn(url + "，第47–48页", notes)
        self.assertNotIn("12 3456", body + notes)


if __name__ == "__main__":
    unittest.main()
