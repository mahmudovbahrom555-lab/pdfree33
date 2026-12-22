#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""tests/fixtures/translate/ru-worksheet.pdf — a short Russian worksheet for
tests/e2e/pdf-translation.e2e.mjs: Cyrillic text (source language from the
alphabet when the browser's detector can't start), a "4х4" with a Cyrillic х,
a numbered item whose sentence wraps onto the next line. Synthetic text, our
own; LiberationSans from js/vendor. Run: python3 tests/fixtures/translate/make-ru.py"""
from pathlib import Path
import fitz

here = Path(__file__).resolve().parent
font = str(here.parents[2] / 'js' / 'vendor' / 'liberation-fonts' / 'LiberationSans-Regular.ttf')
doc = fitz.open()
page = doc.new_page(width=420, height=520)
lines = [
    (40, 60, 'Осенняя олимпиада'),
    (40, 100, '1. Расставьте на поле 4х4 ферзя, слона, коня и ладью так, чтобы'),
    (54, 116, 'они не били друг друга.'),
    (40, 150, '2. Разделите кленовый лист двумя прямыми разрезами на восемь частей.'),
]
for x, y, text in lines:
    page.insert_text((x, y), text, fontsize=10, fontname='lib', fontfile=font)
doc.subset_fonts()
doc.save(here / 'ru-worksheet.pdf', garbage=4, deflate=True)
print('wrote', here / 'ru-worksheet.pdf')
