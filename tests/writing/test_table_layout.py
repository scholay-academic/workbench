"""Regression coverage for Word table geometry and multilingual line spacing."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools" / "writing"))
saved_argv = sys.argv
sys.argv = [sys.argv[0], "/tmp/unused/main.tex"]
from native_thesis import Document, add_latex_table, build_citation_formatter, qn
sys.argv = saved_argv


class TableLayoutTests(unittest.TestCase):
    def make_table(self, colspec, rows, multipage=False):
        doc = Document()
        write, _, _ = build_citation_formatter()
        add_latex_table(doc, {"colspec": colspec, "rows": rows, "multipage": multipage}, write)
        return doc.tables[0]

    def test_fixed_width_grid_matches_every_cell_and_p_columns_align_left(self):
        table = self.make_table(r"p{0.23\textwidth}p{0.48\textwidth}p{0.17\textwidth}",
                                [["Header A", "Header B", "Header C"], ["A", "B", "5"]])
        grid = [int(col.get(qn("w:w"))) for col in table._tbl.tblGrid]
        self.assertEqual(len(set(grid)), 3)
        for row in table.rows:
            for cell, expected in zip(row.cells, grid):
                self.assertEqual(int(cell._tc.tcPr.tcW.get(qn("w:w"))), expected)
                self.assertEqual(cell.paragraphs[0].alignment, 0)

    def test_simple_column_alignments_apply_to_header_and_body(self):
        table = self.make_table("lcr", [["Left", "Center", "Right"], ["A", "B", "C"]])
        self.assertEqual([[cell.paragraphs[0].alignment for cell in row.cells] for row in table.rows],
                         [[0, 1, 2], [0, 1, 2]])

    def test_longtable_uses_minimum_line_height_and_padding(self):
        table = self.make_table("p{8cm}p{6cm}", [["Lao", "Chinese"], ["ເຮືອນ", "住宅"]], True)
        for row in table.rows:
            for cell in row.cells:
                spacing = cell.paragraphs[0]._p.pPr.find(qn("w:spacing"))
                self.assertEqual(spacing.get(qn("w:lineRule")), "atLeast")
                self.assertEqual(spacing.get(qn("w:line")), "320")
                margins = cell._tc.tcPr.find(qn("w:tcMar"))
                self.assertEqual(margins.find(qn("w:top")).get(qn("w:w")), "40")
                self.assertEqual(margins.find(qn("w:bottom")).get(qn("w:w")), "40")
        self.assertIsNotNone(table.rows[0]._tr.trPr.find(qn("w:tblHeader")))


if __name__ == "__main__":
    unittest.main()
