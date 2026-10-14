"""
Parse one IP India Trade Marks Journal PDF (a single class-range file) into
records + mark images, ready for `tm-load.ts`.

    python parse_journal.py <journal.pdf> <out_dir>

Writes:
    <out_dir>/records.jsonl        one JSON object per advertised application
    <out_dir>/images/<appNo>.jpg   the advertised mark, as printed in the journal

Why Python: the journal prints the mark as an embedded picture, so pulling it out
needs a PDF library that can reach the page's images (PyMuPDF). The text fields
are plain and parse with a few patterns. The loader (TypeScript) then derives the
match keys, so the keys used to store and to search come from one place.

A word mark printed in plain type is real text in the PDF ; a
stylised or logo mark is an embedded picture, saved as an image.

Each record is normally one page; a long goods description can run onto the next
page, so a page without an "Application Number" is treated as a continuation.
"""
import json
import os
import re
import sys

import fitz  # PyMuPDF

# English side of each bilingual label ("<hindi> / <english>"), in page order.
# Order matters only for assigning values: a value belongs to the last label seen.
LABELS = [
    ("proprietor", re.compile(r"(?:^|/)\s*Proprietor/Applicant$")),
    ("address", re.compile(r"Proprietor/Applicant Address$")),
    ("applicant_type", re.compile(r"Type of Applicant$")),
    ("class_no", re.compile(r"(?:^|/)\s*Class$")),
    ("goods", re.compile(r"Description of Goods$")),
    ("used_since", re.compile(r"Used Since$")),
    ("jurisdiction", re.compile(r"Jurisdiction$")),
    ("condition_label", re.compile(r"Condition And$")),
    ("condition", re.compile(r"^Restriction$")),
    ("mark_heading", re.compile(r"Advertised Trade Mark$")),
]
APP_NO = re.compile(r"Application Number:\s*(\d+)")
JOURNAL_NO = re.compile(r"Journal Number:\s*(\d+)")
FILING = re.compile(r"Date of Filing:\s*(\d{2}-\d{2}-\d{4})")
PUBLISHED = re.compile(r"Journal Publication Date:\s*(\d{2}/\d{2}/\d{4})")
PAGE_FOOTER = re.compile(r"^\d{3,5}$")


def has_ascii_text(s: str) -> bool:
    return bool(re.search(r"[A-Za-z0-9]", s))


def parse_fields(text: str) -> dict:
    """Walk the page's lines, assigning each value line to the label above it."""
    fields = {k: [] for k, _ in LABELS}
    current = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        # The journal's own running header (or a class divider) ends the record.
        if line.startswith("Trade Marks Journal No"):
            current = None
            continue
        # Hindi-only label lines carry no English: they neither start a value
        # nor end the previous one's label, so just skip them. The one exception
        # is the mark itself, which can legitimately be a non-Latin word.
        if not has_ascii_text(line):
            if current == "mark_heading" and not PAGE_FOOTER.match(line):
                fields["mark_heading"].append(line)
            continue
        hit = next((k for k, rx in LABELS if rx.search(line)), None)
        if hit:
            current = hit
            continue
        if current and not PAGE_FOOTER.match(line) and not line.startswith(("Application Number", "Date of Filing", "Journal ")):
            fields[current].append(line)
    return fields


def is_seal(rect) -> bool:
    """The IP India seal: a 72x72 picture in the same spot at the top of every record page.

    Found by position, not by repetition: the PDF stores it under a fresh image id every
    few dozen pages, so counting repeats misses some and the seal gets saved as the mark.
    """
    return rect.y0 < 40 and 255 <= rect.x0 <= 270 and 70 <= rect.width <= 74 and 70 <= rect.height <= 74


def mark_image(doc, page, save_to) -> bool:
    """Save the largest picture on the page that is not the IP India seal."""
    best = None
    for info in page.get_images(full=True):
        for rect in page.get_image_rects(info[0]):
            if is_seal(rect):
                continue
            if rect.width < 30 or rect.height < 15:
                continue
            area = rect.width * rect.height
            if best is None or area > best[0]:
                best = (area, info[0])
    if not best:
        return False
    pix = fitz.Pixmap(doc, best[1])
    if pix.alpha:
        pix = fitz.Pixmap(pix, 0)
    if pix.colorspace is None or pix.colorspace.n != 3:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    # Cap the width: enough to see the mark, small on disk.
    if pix.width > 700:
        pix = fitz.Pixmap(pix, 700, int(pix.height * 700 / pix.width), None)
    pix.save(save_to, jpg_quality=80)
    return True


def main(pdf_path: str, out_dir: str) -> None:
    os.makedirs(os.path.join(out_dir, "images"), exist_ok=True)
    doc = fitz.open(pdf_path)
    source = os.path.basename(pdf_path)

    records = []
    cur = None
    for i, page in enumerate(doc):
        text = page.get_text()
        m = APP_NO.search(text)
        if m:
            if cur:
                records.append(cur)
            cur = {
                "applicationNo": m.group(1),
                "journalNo": (JOURNAL_NO.search(text) or [None, None])[1],
                "filingDate": (FILING.search(text) or [None, None])[1],
                "journalDate": (PUBLISHED.search(text) or [None, None])[1],
                "page": i + 1,
                "source": source,
                "_text": text,
                "_pages": [i],
            }
        elif cur:
            cur["_text"] += "\n" + text
            cur["_pages"].append(i)

    if cur:
        records.append(cur)

    out = []
    for r in records:
        f = parse_fields(r["_text"])
        img_name = f'{r["applicationNo"]}.jpg'
        img_path = os.path.join(out_dir, "images", img_name)
        f_mark = " ".join(f["mark_heading"]).strip()
        saved = False
        # A typed word mark needs no picture; only look for one when it is empty.
        for pi in ([] if f_mark else r["_pages"]):
            if mark_image(doc, doc[pi], img_path):
                saved = True
                break
        out.append(
            {
                "applicationNo": r["applicationNo"],
                "journalNo": r["journalNo"],
                "journalDate": r["journalDate"],
                "filingDate": r["filingDate"],
                "proprietor": " ".join(f["proprietor"]).strip() or None,
                "address": " ".join(f["address"]).strip() or None,
                "applicantType": " ".join(f["applicant_type"]).strip() or None,
                "classNo": next((int(x) for x in f["class_no"] if x.isdigit()), None),
                "goods": " ".join(f["goods"]).strip() or None,
                "usedSince": " ".join(f["used_since"]).strip() or None,
                "jurisdiction": " ".join(f["jurisdiction"]).strip() or None,
                "condition": " ".join(f["condition"]).strip() or None,
                # A plain word mark is printed as text under the heading; a styled
                # or device mark is a picture and leaves this empty.
                "markText": " ".join(f["mark_heading"]).strip() or None,
                "page": r["page"],
                "source": r["source"],
                "imageFile": img_name if saved else None,
            }
        )

    with open(os.path.join(out_dir, "records.jsonl"), "w", encoding="utf-8") as fh:
        for o in out:
            fh.write(json.dumps(o, ensure_ascii=False) + "\n")

    with_img = sum(1 for o in out if o["imageFile"])
    print(f"{len(out)} records, {with_img} with a mark image -> {out_dir}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
