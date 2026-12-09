"""Store the contents' and the list of figures' page numbers in the delivered DOCX.

LibreOffice paginates a temporary copy. Only the resulting PAGEREF values are
copied into the original OOXML. They stay fields, and are not marked dirty:
Word shows the stored numbers as they are, and a reader can update the fields
there to get the pages as Word breaks them.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

from lxml import etree

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
NS = {"w": W}
PAGEREF = re.compile(r"\bPAGEREF\s+(\S+)", re.I)


def find_soffice() -> str:
    """Prefer an explicitly configured executable, then PATH and local runtimes."""
    options = [os.environ.get("SCHOLAY_SOFFICE"), shutil.which("soffice"),
               "/Applications/LibreOffice.app/Contents/MacOS/soffice",
               str(Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice")]
    for value in options:
        if not value or not Path(value).is_file() or not os.access(value, os.X_OK):
            continue
        try:
            result = subprocess.run([value, "--version"], capture_output=True, timeout=20)
            if result.returncode == 0:
                return value
        except (OSError, subprocess.TimeoutExpired):
            pass
    raise RuntimeError("LibreOffice is required to calculate Word table-of-contents page references. Install it or set SCHOLAY_SOFFICE.")


def source_fields(xml: bytes):
    root = etree.fromstring(xml)
    bookmarks = set(root.xpath("//w:bookmarkStart/@w:name", namespaces=NS))
    fields = []
    for field in root.xpath("//w:fldSimple", namespaces=NS):
        match = PAGEREF.search(field.get(f"{{{W}}}instr", ""))
        if match:
            name = match.group(1)
            if name not in bookmarks:
                raise ValueError(f"Word table-of-contents bookmark is missing: {name}")
            nodes = field.xpath(".//w:t", namespaces=NS)
            if len(nodes) != 1:
                raise ValueError(f"Word page reference has unexpected result nodes: {name}")
            fields.append((name, nodes[0]))
    return root, fields


def refreshed_fields(xml: bytes):
    root = etree.fromstring(xml)
    fields = []
    for instruction in root.xpath("//w:instrText[contains(., 'PAGEREF')]", namespaces=NS):
        match = PAGEREF.search(instruction.text or "")
        if not match:
            continue
        run = instruction.getparent()
        siblings = list(run.getparent())
        result, separated, ended = [], False, False
        for item in siblings[siblings.index(run) + 1:]:
            kinds = item.xpath(".//w:fldChar/@w:fldCharType", namespaces=NS)
            if "end" in kinds:
                ended = True
                break
            if "separate" in kinds:
                separated = True
            elif separated:
                result.extend(item.xpath(".//w:t/text()", namespaces=NS))
        value = "".join(result).strip()
        # Front-matter pages may be numbered in roman numerals (I, II, ...).
        if not ended or not separated or not re.fullmatch(r"[0-9]+|[IVXLCDM]+|[ivxlcdm]+", value):
            raise ValueError(f"Could not calculate Word page reference {match.group(1)}: {value!r}")
        fields.append((match.group(1), value))
    return fields


def roman_numeral(value: int) -> str:
    result = ""
    for number, letters in ((1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"),
                            (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")):
        while value >= number:
            result += letters
            value -= number
    return result


def serialized(root) -> bytes:
    return etree.tostring(root, encoding="UTF-8", xml_declaration=True, standalone=True)


def write_copy(path: Path, target: Path, document_xml: bytes) -> None:
    """The DOCX at path with its document part replaced; every other part byte for byte."""
    with ZipFile(path) as original, ZipFile(target, "w") as output:
        for entry in original.infolist():
            output.writestr(entry, document_xml if entry.filename == "word/document.xml" else original.read(entry.filename))


def refresh_toc_cache(path: Path, roman: frozenset[str] | tuple = ()) -> None:
    """Store the page of every PAGEREF; bookmarks named in roman sit on pages numbered I, II, ..."""
    with ZipFile(path) as original:
        document_xml = original.read("word/document.xml")
    root, source = source_fields(document_xml)
    if not source:
        return
    soffice = find_soffice()
    with tempfile.TemporaryDirectory(prefix="scholay-word-fields-") as work:
        temp = Path(work)
        out = temp / "out"
        out.mkdir()
        # LibreOffice calculates a page reference only once it has laid the
        # document out, which a short file without a page-number footer never
        # makes it do. Its copy holds 0 in every reference, so a number it did
        # not calculate cannot pass for one it did.
        blank_root, blank = source_fields(document_xml)
        for _, node in blank:
            node.text = "0"
        staged_input = temp / "in" / path.name
        staged_input.parent.mkdir()
        write_copy(path, staged_input, serialized(blank_root))
        # Supply stable CJK aliases for the bundled headless LibreOffice on macOS.
        fontconfig = temp / "fonts.conf"
        fontconfig.write_text('''<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>
<dir>/System/Library/Fonts</dir><dir>/System/Library/Fonts/Supplemental</dir><dir>/Library/Fonts</dir>
<cachedir>''' + str(temp / "fontcache") + '''</cachedir>
<alias><family>宋体</family><prefer><family>Songti SC</family></prefer></alias>
<alias><family>SimSun</family><prefer><family>Songti SC</family></prefer></alias>
<alias><family>黑体</family><prefer><family>Heiti SC</family></prefer></alias>
<alias><family>SimHei</family><prefer><family>Heiti SC</family></prefer></alias>
<alias><family>楷体</family><prefer><family>Kaiti SC</family></prefer></alias>
<alias><family>华文新魏</family><prefer><family>STXinwei</family><family>Songti SC</family></prefer></alias>
</fontconfig>''', encoding="utf-8")
        env = os.environ.copy()
        env.setdefault("FONTCONFIG_FILE", str(fontconfig))
        args = [soffice, f"-env:UserInstallation={(temp / 'profile').as_uri()}", "--headless", "--convert-to", "docx", "--outdir", str(out), str(staged_input)]
        result = subprocess.run(args, capture_output=True, text=True, env=env, timeout=300)
        converted = out / path.name
        if result.returncode or not converted.exists():
            raise RuntimeError("LibreOffice could not update Word page references: " + (result.stderr or result.stdout)[-1500:])
        with ZipFile(converted) as other:
            calculated = refreshed_fields(other.read("word/document.xml"))
        if [name for name, _ in source] != [name for name, _ in calculated]:
            raise ValueError("Word page reference count, order or bookmark names changed during pagination")
        missed = [name for name, value in calculated if value == "0"]
        if missed:
            raise ValueError(f"LibreOffice did not calculate {len(missed)} of {len(calculated)} Word page references, the first {missed[0]}")
        for (name, node), (_, value) in zip(source, calculated):
            node.text = roman_numeral(int(value)) if name in roman and value.isdigit() else value
        # Preserve every other original component byte-for-byte, including notes,
        # header fields and relationships. Do not deliver LibreOffice's copy.
        fd, staged_name = tempfile.mkstemp(prefix=".scholay-fields-", suffix=".docx", dir=path.parent)
        os.close(fd)
        staged = Path(staged_name)
        try:
            write_copy(path, staged, serialized(root))
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)
