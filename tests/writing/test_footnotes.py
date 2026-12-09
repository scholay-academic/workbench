"""Regression coverage for genuine notes and bibliography-key mapping."""
import sys
import unittest
import tempfile
from unittest.mock import patch
from pathlib import Path
from zipfile import ZipFile
from lxml import etree
from PIL import Image
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools/writing'))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
from native_thesis import (build_citation_formatter, add_body, Document, qn,
                           configure_styles, add_static_toc, add_english_abstract,
                           clean_latex_text, setup_section, ensure_doc_setting, add_image,
                           word_url_footnotes_left_enabled)
from refresh_word_fields import source_fields, refreshed_fields
sys.argv = saved_argv

class FootnoteTests(unittest.TestCase):
    def test_bilingual_longtable_preserves_text_and_allows_pagination(self):
        doc = Document()
        write, _, _ = build_citation_formatter()
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "appendix.tex"
            f.write_text("\\begin{longtable}{p{8cm}p{6cm}}\n"
                         "Lao & Chinese \\\\\n\\endhead\n"
                         "\\bttlaotext{ເຮືອນ} □1 \\bttsymbol{①} & R01 住宅 \\\\\n"
                         "\\bttlaotext{ໄມ້} & M01 木材 \\\\\n"
                         "\\end{longtable}\n")
            add_body(doc, [f], write)
        table = doc.tables[0]
        self.assertEqual(len(table.rows), 3)
        self.assertEqual(table.cell(1, 0).text, "ເຮືອນ □1 ①")
        self.assertEqual(table.cell(2, 1).text, "M01 木材")
        self.assertTrue(table.rows[0]._tr.find(".//" + qn("w:tblHeader")) is not None)
        self.assertFalse(table.cell(1, 0).paragraphs[0].paragraph_format.keep_with_next)
        run = table.cell(1, 0).paragraphs[0].runs[0]
        self.assertEqual(run._element.rPr.rFonts.get(qn("w:cs")), "Lao MN")
        self.assertEqual(run._element.rPr.find(qn("w:szCs")).get(qn("w:val")), "21")
        runs = table.cell(1, 0).paragraphs[0].runs
        self.assertEqual(next(r for r in runs if "□" in r.text).font.name, "Times New Roman")
        self.assertEqual(next(r for r in runs if "①" in r.text).font.name, "Arial Unicode MS")

    def test_clearpage_attaches_to_content_without_empty_break_paragraphs(self):
        doc = Document()
        write, _, _ = build_citation_formatter()
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "chapter.tex"
            f.write_text("Before.\n\n\\clearpage\n\\clearpage\n\\section{Next}\n\nAfter.\n")
            add_body(doc, [f], write)
        self.assertEqual([p.text for p in doc.paragraphs], ["Before.", "Next", "After."])
        self.assertTrue(doc.paragraphs[1].paragraph_format.page_break_before)
        self.assertFalse(doc._element.findall(".//" + qn("w:br")))
    def test_notes_preserve_each_source_and_locator(self):
        doc = Document()
        refs = {'second': '[1] Second source.', 'first': '[2] First source.'}
        write, _, _ = build_citation_formatter(doc, refs, True)
        p = doc.add_paragraph()
        write(p, r'Claim\cite[pp. 5--6]{first,second}; detail\pagescite[7]{first}; plain\cite{first}.')
        write.footnotes.finish()
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / 'test.docx'; doc.save(f)
            with ZipFile(f) as z:
                body = etree.fromstring(z.read('word/document.xml'))
                notes = etree.fromstring(z.read('word/footnotes.xml'))
                markers = body.findall('.//' + qn('w:footnoteReference'))
                # A multi-key citation is one note, one work a paragraph (reviewer comment 39).
                self.assertEqual([m.get(qn('w:id')) for m in markers], ['1','2','3'])
                text = [[''.join(q.itertext()) for q in n.findall(qn('w:p'))] for n in notes if int(n.get(qn('w:id'))) > 0]
                self.assertEqual(text, [[' First source，pp. 5–6', 'Second source，pp. 5–6'], [' First source，7'], [' First source.']])
                self.assertIn(b'eachPage', z.read('word/settings.xml'))
                self.assertIn(b'pageBottom', z.read('word/settings.xml'))
                self.assertIn(b'footnotes', z.read('word/_rels/document.xml.rels'))
                self.assertNotIn('First source', ''.join(body.itertext()))

    def test_url_footnote_alignment_is_explicit_opt_in_and_preserves_text(self):
        macro = r'\BTTWordUrlFootnotesLeft'
        self.assertFalse(word_url_footnotes_left_enabled(''))
        self.assertFalse(word_url_footnotes_left_enabled('% ' + macro + '\n'))
        self.assertFalse(word_url_footnotes_left_enabled(r'\newcommand{' + macro + '}{}\n'))
        self.assertFalse(word_url_footnotes_left_enabled(r'\begin{document}' + '\n' + macro))
        self.assertTrue(word_url_footnotes_left_enabled(macro + ' % project setting\n'))
        self.assertTrue(word_url_footnotes_left_enabled(macro + '{}\n'))

        refs = {
            'url': '[1] Source. https://example.org/path-a?q=1&n=2.',
            'www': '[2] Source. WWW.example.org/path.',
            'plain': '[3] Source with no URL.',
            'invalid': '[4] Source mentions http:// without a host.',
        }
        for enabled in (False, True):
            with self.subTest(enabled=enabled):
                doc = Document()
                configure_styles(doc)
                write, _, _ = build_citation_formatter(doc, refs, True, url_footnotes_left=enabled)
                body = doc.add_paragraph()
                write(body, r'Text\pagescite[第12--14页]{url}, \cite{www}, \cite{plain}, \cite{invalid}')
                write.footnotes.finish()
                self.assertIsNone(body.alignment)
                with tempfile.TemporaryDirectory() as directory:
                    out = Path(directory) / 'test.docx'
                    doc.save(out)
                    with ZipFile(out) as archive:
                        notes = list(etree.fromstring(archive.read('word/footnotes.xml')))[2:]
                self.assertEqual(
                    [''.join(note.itertext()) for note in notes],
                    [' Source. https://example.org/path-a?q=1&n=2，第12–14页',
                     ' Source. WWW.example.org/path.', ' Source with no URL.',
                     ' Source mentions http:// without a host.'],
                )
                alignments = [note.find('.//' + qn('w:jc')) for note in notes]
                self.assertEqual(
                    [node.get(qn('w:val')) if node is not None else None for node in alignments],
                    ['left', 'left', None, None] if enabled else [None, None, None, None],
                )

    def test_numeric_uses_printed_order_and_locators(self):
        doc = Document(); p = doc.add_paragraph()
        write, _, _ = build_citation_formatter(doc, {'b': '[1] B', 'a': '[2] A'}, False)
        write(p, r'A\cite[p. 3]{a} B\pagescite[9]{b}')
        self.assertEqual(p.text, 'A[2，p. 3] B[1，9]')
        with self.assertRaisesRegex(ValueError, 'missing'):
            write(p, r'\cite{absent}')

    def test_heading_and_toc_indents_and_abstract_sizes(self):
        doc = Document()
        configure_styles(doc)
        self.assertEqual(doc.styles['Heading 2'].paragraph_format.left_indent.pt, 0)
        self.assertEqual(doc.styles['Heading 3'].paragraph_format.left_indent.pt, 0)
        add_static_toc(doc, [('section', 'Chapter', '1'), ('subsection', '1.1 Title', '2'),
                             ('subsubsection', '1.1.1 Title', '3')])
        self.assertEqual([p.paragraph_format.left_indent.pt for p in doc.paragraphs[1:]], [0, 12, 24])
        self.assertEqual([p.runs[0].font.size.pt for p in doc.paragraphs[1:]], [14, 12, 12])
        start = len(doc.paragraphs)
        add_english_abstract(doc, {'title_en': 'A title'}, 'An abstract.', 'One, Two')
        self.assertEqual([p.runs[0].font.size.pt for p in doc.paragraphs[start:]], [16, 15, 14, 14])

    def test_mbox_is_rendered_as_text(self):
        self.assertEqual(clean_latex_text(r'70\mbox{及以上}').replace('\u2060', ''), '70及以上')
        self.assertEqual(clean_latex_text(r'\mbox{□6 70及以上}'), '\u2060'.join('□6\u00a070及以上'))
        self.assertEqual(clean_latex_text(r'第一章\hskip 1em\relax 绪论'), '第一章 绪论')
        self.assertEqual(clean_latex_text('空间--技艺---传承'), '空间–技艺—传承')
        self.assertEqual(clean_latex_text('https://example.test/a--b?q=x--y and www.test/a--b'),
                         'https://example.test/a--b?q=x--y and www.test/a--b')

    def test_toc_refresh_validates_bookmarks_and_results(self):
        namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        source = (f'<w:document xmlns:w="{namespace}"><w:body>'
                  '<w:bookmarkStart w:name="btt_a"/>'
                  '<w:fldSimple w:instr=" PAGEREF btt_a "><w:r><w:t>1</w:t></w:r></w:fldSimple>'
                  '</w:body></w:document>').encode()
        _, fields = source_fields(source)
        self.assertEqual([name for name, _ in fields], ['btt_a'])
        converted = (f'<w:document xmlns:w="{namespace}"><w:body><w:p>'
                     '<w:r><w:instrText> PAGEREF btt_a </w:instrText></w:r>'
                     '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
                     '<w:r><w:t>12</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
                     '</w:p></w:body></w:document>').encode()
        self.assertEqual(refreshed_fields(converted), [('btt_a', '12')])
        with self.assertRaisesRegex(ValueError, 'bookmark is missing'):
            source_fields(source.replace(b'btt_a"/>', b'btt_missing"/>'))
        with self.assertRaisesRegex(ValueError, 'Could not calculate'):
            refreshed_fields(converted.replace(b'<w:t>12</w:t>', b'<w:t>Error</w:t>'))

    def test_body_header_uses_chapter_only_on_odd_pages(self):
        doc = Document()
        ensure_doc_setting(doc, 'w:evenAndOddHeaders')
        section = doc.sections[0]
        setup_section(section, header_even='School thesis', body=True, chapter_header=True)
        self.assertIn('STYLEREF "Heading 1"', section.header._element.xml)
        self.assertNotIn('STYLEREF', section.even_page_header._element.xml)
        self.assertIn('School thesis', section.even_page_header._element.xml)
        for header in (section.header, section.even_page_header):
            self.assertIsNotNone(header.paragraphs[0]._p.find('.//' + qn('w:bottom')))
        self.assertIn('PAGE', section.footer._element.xml)

    def test_image_has_full_line_of_spacing_before(self):
        doc = Document()
        with tempfile.TemporaryDirectory() as d:
            Image.new('RGB', (50, 50), 'white').save(Path(d) / 'figure.png')
            with patch('native_thesis.ROOT', Path(d)):
                add_image(doc, ('figure.png', 'width=5cm'))
        self.assertEqual(doc.paragraphs[0].paragraph_format.space_before.pt, 22)
if __name__ == '__main__': unittest.main()
