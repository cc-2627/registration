#!/usr/bin/env python3
"""Count, in report PDFs, the characters people rarely type and chat models write.

    python3 scripts/report_chars.py REPORT.pdf ...

For each report: its tool (from the PDF's metadata), the count per page of
those characters outside equations, and each one with where it sits and an
example line. A character set in the text font was typed or pasted as Unicode;
one in a math font inside a line of prose is an inline symbol mid-sentence
(LaTeX's $\\times$); one in a math font on a line of its own is an equation or
a table, and doesn't count. Rank a class by the count per page: what a whole
class does is the norm, not a sign. Needs PyMuPDF (fitz).
"""
import re
import sys
import unicodedata

import fitz

# The characters that count, and how they read.
RARE = {"×": "times", "≈": "approx", "→": "arrow", "⇒": "double arrow", "−": "minus", "≤": "≤", "≥": "≥",
        "…": "ellipsis", "‐": "Unicode hyphen", "‑": "non-breaking hyphen", "∼": "tilde", "—": "em dash"}
# Fonts that set equations.
MATH = re.compile(r"cmsy|cmmi|cmex|msam|msbm|math|stix|lmmi|lmsy|symbol|cmr(5|7|10)|txsy|pxsy|esint|euler", re.I)


def tool(d):
    meta = (d.metadata.get("creator") or "") + " " + (d.metadata.get("producer") or "")
    for name, pat in [("LaTeX", "tex"), ("ReportLab", "reportlab"), ("HTML", "mozilla|chrom"), ("Google Docs", "google"),
                      ("PowerPoint", "powerpoint"), ("Word", "word")]:
        if re.search(pat, meta, re.I):
            return name
    return meta.strip() or "?"


def scan(path):
    """{char: [count in text font, count inline in prose, example]} and the page count."""
    d = fitz.open(path)
    found = {}
    for page in d:
        for b in page.get_text("rawdict")["blocks"]:
            for line in b.get("lines", []):
                spans = line["spans"]
                text = "".join(c["c"] for s in spans for c in s["chars"])
                prose = len(re.findall(r"[^\W\d_]{3,}", text)) >= 4
                for s in spans:
                    math = bool(MATH.search(s["font"]))
                    for c in s["chars"]:
                        ch = c["c"]
                        if ch in RARE and (prose or not math):
                            f = found.setdefault(ch, [0, 0, text.strip()[:100]])
                            f[1 if math else 0] += 1
    return tool(d), found, d.page_count


def main():
    for path in sys.argv[1:]:
        t, found, pages = scan(path)
        total = sum(a + b for a, b, _ in found.values())
        print(f"{path}: {t}, {pages} pages, {total / max(pages, 1):.2f} per page, {len(found)} kinds")
        for ch, (a, b, ex) in sorted(found.items(), key=lambda x: -x[1][0] - x[1][1]):
            print(f"  {ch} {RARE[ch]} (U+{ord(ch):04X}): {a} typed, {b} inline math  e.g. {ex}")


if __name__ == "__main__":
    main()
