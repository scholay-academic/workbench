"""The regions of a PDF's pages, as a layout model sees them.

    python layout.py <pdf> <out.jsonl> --model <folder> [--pages 1-20] [--dpi 150] [--device auto]

Writes one line per page: its size in pixels at the given resolution and its
regions, each with what it is (text, heading, footnote, caption, figure,
table, header, footer, page number, ...), its box as fractions of the page,
the model's score and its place in the model's reading order. Progress goes to
standard error as "progress <done> <total>".

The model is PP-DocLayoutV2, through MinerU's wrapper, which adds the layout
rules MinerU applies after the model (headers and footers by position, boxes
inside boxes). It runs on this computer only: nothing is downloaded, and
MinerU's telemetry is off before MinerU is imported.
"""
import argparse
import json
import os
import sys

os.environ["MINERU_TELEMETRY_DISABLED"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ.setdefault("TQDM_DISABLE", "1")

# What each of the model's labels is, in the edition's terms (packages/core/edition.ts, RegionKind).
KINDS = {
    "abstract": "text",
    "algorithm": "text",
    "aside_text": "aside",
    "chart": "figure",
    "content": "text",
    "display_formula": "formula",
    "doc_title": "title",
    "figure_title": "caption",
    "footer": "footer",
    "footer_image": "footer",
    "footnote": "footnote",
    "formula_number": "formula",
    "header": "header",
    "header_image": "header",
    "image": "figure",
    "inline_formula": "formula",
    "number": "number",
    "paragraph_title": "heading",
    "reference": "reference",
    "reference_content": "reference",
    # A seal is a stamp on a page, not a picture of the work.
    "seal": "footer",
    "table": "table",
    "text": "text",
    "vertical_text": "text",
    "vision_footnote": "caption",
}


def page_list(spec, count):
    if not spec or spec == "all":
        return list(range(1, count + 1))
    out = []
    for part in spec.split(","):
        a, _, b = part.partition("-")
        lo, hi = int(a), int(b or a)
        out.extend(n for n in range(lo, hi + 1) if 1 <= n <= count)
    return sorted(set(out))


def device_of(given):
    if given and given != "auto":
        return given
    import torch

    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf")
    ap.add_argument("out")
    ap.add_argument("--model", required=True)
    ap.add_argument("--pages", default="all")
    ap.add_argument("--dpi", type=int, default=150)
    ap.add_argument("--device", default="auto")
    ap.add_argument("--batch", type=int, default=4)
    args = ap.parse_args()

    import pypdfium2 as pdfium
    from mineru.model.layout.pp_doclayoutv2 import PPDocLayoutV2LayoutModel

    model = PPDocLayoutV2LayoutModel(weight=args.model, device=device_of(args.device))
    pdf = pdfium.PdfDocument(args.pdf)
    pages = page_list(args.pages, len(pdf))
    temp = args.out + ".part"
    with open(temp, "w", encoding="utf-8") as out:
        for start in range(0, len(pages), args.batch):
            batch = pages[start : start + args.batch]
            images = [pdf[n - 1].render(scale=args.dpi / 72).to_pil().convert("RGB") for n in batch]
            results = model.batch_predict(images, batch_size=len(images))
            for n, image, boxes in zip(batch, images, results):
                w, h = image.size
                regions = []
                for b in boxes:
                    x0, y0, x1, y1 = [float(v) for v in b["bbox"]]
                    x0, y0 = max(0.0, x0), max(0.0, y0)
                    x1, y1 = min(float(w), x1), min(float(h), y1)
                    if x1 <= x0 or y1 <= y0:
                        continue
                    regions.append(
                        {
                            "kind": KINDS.get(str(b.get("label")), "text"),
                            "label": str(b.get("label")),
                            "box": {"x": x0 / w, "y": y0 / h, "w": (x1 - x0) / w, "h": (y1 - y0) / h},
                            "score": round(float(b.get("score", 0)), 3),
                            "order": int(b.get("index", 0)),
                        }
                    )
                out.write(json.dumps({"page": n, "width": w, "height": h, "regions": regions}, ensure_ascii=False) + "\n")
            print(f"progress {min(start + len(batch), len(pages))} {len(pages)}", file=sys.stderr, flush=True)
    os.replace(temp, args.out)


if __name__ == "__main__":
    main()
