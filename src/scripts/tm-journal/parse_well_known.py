"""
Parse IP India's consolidated "List of Well-Known Trade Marks" PDF into JSON lines.

    python parse_well_known.py <list.pdf> <as-of YYYY-MM-DD> <out.jsonl>

The list is published at https://ipindia.gov.in/trade-marks-publications-list-of-well-known-trade-marks
(a dated PDF such as List_of_Well-Known_Trade_Marks_as_of_10.02.2025.pdf). It changes as the
Registrar and the courts determine more marks, so re-run this on each new issue and reload.

It is a human-formatted table in three layouts, so the parser reads each page's table cells and
merges the continuation rows under the serial number that starts them. Where the mark itself is
printed as a LOGO PICTURE (the later pages do this often), there is no text to read: the entry is
kept with the owner's name and `mark` left empty, and cannot be matched by name.
"""
import json
import re
import sys

import fitz  # PyMuPDF

# Words that start the "what the mark is used for" note some entries put under the mark name.
NOTE_START = re.compile(r"\s*(?:\bfor|\bin respect|\bin relation|\bwith reference|\bin)\b", re.IGNORECASE)


def clean(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").replace("\n", " ")).strip()


CROSS_REF = re.compile(r"\s*\(?See\s+also.*$|\s*\((?:blue\s+)?logo[^)]*\)|\s+logo\b", re.IGNORECASE)


def cut_note(mark: str) -> str:
    """'CARTIER for wide variety of goods' -> 'CARTIER'; 'NIRMA See also Sl.No.32' -> 'NIRMA'."""
    mark = CROSS_REF.sub("", mark)
    m = NOTE_START.search(mark)
    return mark[: m.start()].strip(" ,.-") if m else mark.strip(" ,.-")


def entries_from_table(rows, layout):
    """Yield dicts, one per serial number, with each column's text joined across its rows."""
    cur = None
    for r in rows:
        cells = [clean(c) for c in r]
        first = cells[0] if cells else ""
        # A row that starts with a serial number begins a new entry; others continue the last one.
        # (On a few pages the serial is split across the first columns.)
        serial = first if re.fullmatch(r"\d{1,3}", first) else None
        if serial:
            if cur:
                yield cur
            cur = {"serial": int(serial), "cols": [[] for _ in layout["fields"]]}
        if cur is None:
            continue
        for fi, idxs in enumerate(layout["fields"]):
            text = " ".join(cells[i] for i in idxs if i < len(cells) and cells[i])
            if text and not (fi == 0 and serial and text == serial):
                cur["cols"][fi].append(text)
    if cur:
        yield cur


# Column groups per table width: serial, mark, proprietor, authority.
LAYOUTS = {
    13: {"fields": [[0], [3, 4, 5], [6, 7, 8], [9, 10, 11]]},  # pages 1-19: wide table with spacer columns
    6: {"fields": [[0], [1], [2], [3]]},  # later pages: serial | mark | proprietor | authority | report | observation
}


def main(pdf: str, as_of: str, out: str) -> None:
    doc = fitz.open(pdf)
    seen = {}
    for page in doc:
        for table in page.find_tables().tables:
            rows = table.extract()
            width = len(rows[0]) if rows else 0
            layout = LAYOUTS.get(width)
            if not layout:
                continue
            for e in entries_from_table(rows, layout):
                serial = e["serial"]
                mark, proprietor, authority = (" ".join(c) for c in e["cols"][1:4])
                rec = seen.setdefault(serial, {"serial": serial, "mark": "", "proprietor": "", "authority": ""})
                # An entry can run over a page break, so later fragments are appended.
                for k, v in (("mark", mark), ("proprietor", proprietor), ("authority", authority)):
                    if v and v not in rec[k]:
                        rec[k] = clean(f"{rec[k]} {v}")

    with open(out, "w", encoding="utf-8") as fh:
        for serial in sorted(seen):
            rec = seen[serial]
            rec["mark"] = cut_note(rec["mark"])
            rec["asOf"] = as_of
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    with_mark = sum(1 for r in seen.values() if r["mark"])
    print(f"{len(seen)} entries, {with_mark} with a readable mark name, {len(seen) - with_mark} are logo pictures -> {out}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
