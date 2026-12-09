"""What the school words itself is read from the project's own LaTeX, never written in the exporter."""

from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
import native_thesis as nt
sys.argv = saved_argv

STYLE = r"""
\newcommand{\BTTHeaderEvenValue}{某某大学学位论文}
\newcommand{\BTTCopyrightPage}{%
  \clearpage
  \begin{center}
    {\heiti\zihao{3}学位论文原创性声明\par}
  \end{center}
  {\songti\zihao{-4}
  本人声明所呈交的学位论文是本人的研究成果。\par}
  \vspace{2.2em}
  {\songti\zihao{-4}本人签名：\hspace{4.4cm} 日期：\hspace{1.0cm} 年\par}
  {\songti\zihao{-4}
  本学位论文作者完全了解某某大学有关保留、使用学位论文的规定。\par}
  {\songti\zihao{-4}日期：\hspace{1.0cm} 年\par}
  \clearpage
}

\newcommand{\BTTOther}{%
  {\songti\zihao{-4}
  不属于声明页的一段。\par}
}
"""


class SchoolWordsTests(unittest.TestCase):
    def test_the_statements_are_the_style_s_own_and_only_the_declaration_page_s(self):
        self.assertEqual(nt.declaration_statements(STYLE), [
            "本人声明所呈交的学位论文是本人的研究成果。",
            "本学位论文作者完全了解某某大学有关保留、使用学位论文的规定。",
        ])

    def test_a_style_without_the_page_gives_no_statement(self):
        self.assertEqual(nt.declaration_statements(r"\newcommand{\BTTCover}{}"), [])

    def test_the_header_is_the_entry_s_then_the_style_s_and_the_style_is_the_one_the_entry_inputs(self):
        saved = nt.ROOT
        with tempfile.TemporaryDirectory() as folder:
            nt.ROOT = Path(folder)
            try:
                (nt.ROOT / "styles").mkdir()
                (nt.ROOT / "styles" / "thesis_style.tex").write_text(STYLE, encoding="utf-8")
                main = "\\input{styles/thesis_style}\n\\input{styles/missing}\n\\input{sections/one}\n"
                style = nt.School.load(main, {})
                self.assertEqual(nt.School.style_inputs, ["styles/thesis_style"])
                self.assertEqual(style, STYLE)
                self.assertEqual(nt.School.header_even, "某某大学学位论文")
                nt.School.load(main, {"header_even": "某某大学博士学位论文"})
                self.assertEqual(nt.School.header_even, "某某大学博士学位论文")
                nt.School.load("\\input{sections/one}\n", {})
                self.assertEqual((nt.School.style_inputs, nt.School.header_even), ([], ""))
            finally:
                nt.ROOT = saved
                nt.School.style_inputs, nt.School.header_even = [], ""


if __name__ == "__main__":
    unittest.main()
