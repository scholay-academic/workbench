"""A word of a reference hyphenated across a page break is put back together.

Added in the rewrite (2026-11-25): pdftotext glues the page number to the
first half of the word, and the exporter used to keep it in Word's reference
list and footnotes.
"""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
from repair_bibliography import repair_page_break_hyphenation


def pages(*bodies: str) -> str:
    return "\f".join(bodies)


class PageBreakHyphenationTests(unittest.TestCase):
    def test_the_glued_page_number_is_removed_and_the_word_joined(self):
        text = pages(
            "[33] Earlier entry.\n\n148\n",
            "[34] Kartal H B. An Integrative Framework for Environment, Culture, Material Practice, and Gover149\n",
            "某某大学博士学位论文\n\nnance[J]. Heritage, 2026, 9(9), 343.\n[35] Next entry.\n\n150\n",
        )
        fixed = repair_page_break_hyphenation(text)
        self.assertIn("Material Practice, and Governance[J]. Heritage, 2026, 9(9), 343.", fixed)
        self.assertNotIn("Gover149", fixed)
        self.assertNotIn("\nnance[J]", fixed)
        # The page keeps a line for its own number, and the next entry is untouched.
        self.assertEqual(fixed.split("\f")[1].strip().splitlines()[-1], "149")
        self.assertIn("[35] Next entry.", fixed)

    def test_a_number_that_is_not_the_page_number_is_left_alone(self):
        text = pages("One.\n\n148\n", "A volume numbered Vol2026\n", "next page starts here.\n\n150\n")
        self.assertEqual(repair_page_break_hyphenation(text), text)

    def test_a_page_that_ends_with_its_number_on_its_own_line_is_left_alone(self):
        text = pages("One.\n\n148\n", "The entry ends in Heritage343\n\n149\n", "nance is a word.\n\n150\n")
        self.assertEqual(repair_page_break_hyphenation(text), text)

    def test_no_lower_case_continuation_means_no_change(self):
        text = pages("One.\n\n148\n", "It ends with Gover149\n", "某某大学博士学位论文\n\n[35] A new entry.\n\n150\n")
        self.assertEqual(repair_page_break_hyphenation(text), text)


if __name__ == "__main__":
    unittest.main()
