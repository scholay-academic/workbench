"""Restore source fields that PDF text extraction cannot preserve reliably."""
from pathlib import Path
import re
import unicodedata


def source_fields(path: Path) -> dict[str, dict[str, str]]:
    text = path.read_text(encoding="utf-8")
    starts = list(re.finditer(r"@\w+\s*\{\s*([^,]+),", text))
    result = {}
    for i, match in enumerate(starts):
        body = text[match.end():starts[i + 1].start() if i + 1 < len(starts) else len(text)]
        fields = {}
        for name in ("author", "title", "pages", "url"):
            found = re.search(r"\b" + name + r"\s*=\s*\{", body)
            if not found:
                continue
            depth = 1
            end = found.end()
            while end < len(body) and depth:
                depth += (body[end] == "{") - (body[end] == "}")
                end += 1
            value = body[found.end():end - 1]
            value = re.sub(r"\\(?:bttlaotext|bttthaitext)\{([^{}]*)\}", r"\1", value)
            value = value.replace(r"\allowbreak", "").replace(r"\space", " ")
            value = value.replace("{", "").replace("}", "")
            if name == "url":
                for escaped in (r"\_", r"\%", r"\&", r"\#"):
                    value = value.replace(escaped, escaped[1:])
            fields[name] = re.sub(r"\s+", " ", value).strip()
        result[match.group(1).strip()] = fields
    return result


def _normalized_positions(text: str) -> tuple[str, list[int]]:
    """Match PDF-extracted text despite spacing and missing combining marks."""
    normalized = []
    positions = []
    for index, char in enumerate(text):
        for item in unicodedata.normalize("NFKD", char).casefold():
            if unicodedata.category(item)[0] in "LN":
                normalized.append(item)
                positions.append(index)
    return "".join(normalized), positions


def _source_span(text: str, source: str, key: str, field: str, *, prefix: bool = False) -> tuple[int, int]:
    normalized, positions = _normalized_positions(text)
    expected, _ = _normalized_positions(source)
    # A title's first distinctive characters locate it without relying on PDF
    # extraction preserving all diacritics or the author's punctuation.
    needle = expected[:18] if prefix else expected
    if len(needle) < 4 or normalized.count(needle) != 1:
        raise ValueError(f"Cannot reliably locate source {field}: {key}")
    index = normalized.index(needle)
    start, end = positions[index], positions[index + len(needle) - 1] + 1
    while end < len(text) and unicodedata.category(text[end]).startswith("M"):
        end += 1
    return start, end


def printed_reference_keys(bbl: Path) -> list[str]:
    # Category bibliographies are printed in a different order from the BBL.
    # AUX label assignments are authoritative for the displayed numbers.
    aux = bbl.with_suffix(".aux")
    pairs = re.findall(r"\\abx@aux@number\{[^{}]*\}\{([^{}]+)\}\{[^{}]*\}\{[^{}]*\}\{(\d+)\}", aux.read_text(encoding="utf-8"))
    numbers = {int(number): key for key, number in pairs}
    if not numbers or sorted(numbers) != list(range(1, len(numbers) + 1)):
        raise ValueError("Missing or noncontiguous bibliography labels in " + str(aux))
    return [numbers[n] for n in sorted(numbers)]


def _restore_printed_url(ref: str, url: str, key: str) -> str:
    """Undo PDF line-wrap whitespace only when the complete source URL matches."""
    if not url:
        return ref
    if re.search(r"\s", url):
        raise ValueError("Whitespace in source URL: " + key)
    matches = list(re.finditer(r"\s*".join(re.escape(char) for char in url), ref))
    if len(matches) > 1:
        raise ValueError("Ambiguous printed URL: " + key)
    if matches:
        match = matches[0]
        # Do not treat a source URL which is merely the prefix of a different
        # printed URL as a verified match. A terminal full stop is punctuation.
        if re.match(r"[A-Za-z0-9_/%?&#=+~\-]|\.[A-Za-z0-9]", ref[match.end():]):
            raise ValueError("Cannot reliably locate source URL: " + key)
        return ref[:match.start()] + url + ref[match.end():]

    # A URL may legitimately be omitted by a bibliography style. If the same
    # origin is visible, however, a failed match could hide a damaged URL.
    origin = re.match(r"https?://[^/]+", url, re.IGNORECASE)
    if origin and re.search(r"\s*".join(re.escape(char) for char in origin.group()), ref):
        raise ValueError("Cannot reliably locate source URL: " + key)
    return ref


def repair_reference_fields(refs: list[str], bbl: Path, bib: Path) -> list[str]:
    keys = printed_reference_keys(bbl)
    if len(keys) != len(refs):
        raise ValueError("Reference count differs from BBL; refuse positional field repair")
    fields_by_key = source_fields(bib)
    repaired = []
    for key, ref in zip(keys, refs):
        fields = fields_by_key[key]
        title = fields.get("title", "")
        author = fields.get("author", "")
        source_authors = [name.strip() for name in re.split(r"\s+and\s+", author)
                          if re.search(r"[\u0e00-\u0eff]", name)]
        if re.search(r"[\u0e00-\u0eff]", title) or source_authors:
            # The Chinese parallel title confirms this is the same entry before
            # replacing Lao/Thai text whose combining marks may be lost in PDFs.
            parallel = re.search(r"（(.+)）", title)
            if parallel and re.sub(r"\s+", "", parallel.group(1)) not in re.sub(r"\s+", "", ref):
                raise ValueError("Reference order/title mismatch: " + key)
            end = re.search(r"\[[A-Z](?:/[^]]+)?\]", ref)
            if not title or not end:
                raise ValueError("Cannot locate source title: " + key)
            title_start, _ = _source_span(ref[:end.start()], title, key, "title", prefix=True)
            author_part = ref[:title_start]
            # Restore source-script names independently of the title: PDF text
            # extraction can drop Lao/Thai marks even when the title is Latin.
            for source_author in source_authors:
                start, stop = _source_span(author_part, source_author, key, "author")
                author_part = author_part[:start] + source_author + author_part[stop:]
            if re.search(r"[\u0e00-\u0eff]", title):
                ref = author_part + title + ref[end.start():]
            else:
                ref = author_part + ref[title_start:]
        if fields.get("pages"):
            pages = fields["pages"].replace("--", "-")
            # Only replace the final page-range field, never a year/volume.
            page_label = r"(?:[A-Za-z]+\s*-?\s*)?\d+"
            page_range = rf"{page_label}(?:\s*[-–]\s*{page_label})?"
            ref, count = re.subn(rf"(:\s*){page_range}\.\s*$", lambda m: m.group(1) + pages + ".", ref)
            if count != 1:
                raise ValueError("Cannot locate source page range: " + key)
        ref = _restore_printed_url(ref, fields.get("url", ""), key)
        repaired.append(ref)
    return repaired


def repair_page_break_hyphenation(text: str) -> str:
    """Put back together a word that the PDF hyphenates across a page break.

    pdftotext drops the hyphen and joins the first half to the next thing it
    reads, which is the page number at the foot of the page: "Gover149", then
    the running header, then "nance[J]. ..." on the next page. The repair acts
    only where the digits glued to the word are exactly that page's own number
    (known from the pages around it) and the next page continues in lower case.
    Added in the rewrite (2026-11-25); the earlier exporter left the number in.
    """
    pages = text.split("\f")
    numbers: list[int | None] = []
    for page in pages:
        last = next((line.strip() for line in reversed(page.splitlines()) if line.strip()), "")
        numbers.append(int(last) if re.fullmatch(r"\d{1,4}", last) else None)
    for i in range(len(pages) - 1):
        if numbers[i] is not None:
            continue
        before = numbers[i - 1] if i > 0 else None
        after = numbers[i + 1]
        expected = before + 1 if before is not None else (after - 1 if after is not None else None)
        if expected is None or (before is not None and after is not None and after - before != 2):
            continue
        lines = pages[i].splitlines()
        tail = next((n for n in range(len(lines) - 1, -1, -1) if lines[n].strip()), None)
        if tail is None:
            continue
        glued = re.fullmatch(rf"(.*[A-Za-z]{{2,}}){expected}", lines[tail].rstrip())
        if not glued:
            continue
        following = pages[i + 1].splitlines()
        content = [n for n, line in enumerate(following) if line.strip()][:4]
        head = next((n for n in content if re.match(r"[a-z]{2,}", following[n].strip())), None)
        if head is None:
            continue
        lines[tail] = glued.group(1) + following[head].strip()
        # The page keeps a line for its number, so every later reading of the pages still finds one.
        lines.append(str(expected))
        del following[head]
        pages[i] = "\n".join(lines) + "\n"
        pages[i + 1] = "\n".join(following) + ("\n" if following else "")
        numbers[i] = expected
    return "\f".join(pages)

