#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""tests/fixtures/pdf2ppt/designed-unmapped.pdf — unmapped-persian.pdf (a Persian
line whose glyphs partly lack a ToUnicode entry, next to readable digits) laid
over a full-page picture, so PDF to Word takes its designed-page path. Used by
tests/e2e/pdf2word-designed.e2e.mjs (2026-12-22: PowerPoint's "keep it in the
picture" flag left the line out of Word). Run from the repo root:
    python3 tests/fixtures/pdf2ppt/make-designed-unmapped.py"""
import io
from pathlib import Path
import fitz, numpy as np
from PIL import Image

here = Path(__file__).resolve().parent
doc = fitz.open(here / 'unmapped-persian.pdf')
page = doc[0]
y, x = np.mgrid[0:600, 0:800]
ground = np.stack([220 + 20 * np.sin(x / 60), 230 + 15 * np.cos(y / 50), 240 + 10 * np.sin((x + y) / 90)], -1).clip(0, 255).astype('uint8')
jpeg = io.BytesIO()
Image.fromarray(ground).save(jpeg, 'JPEG', quality=85)
page.insert_image(page.rect, stream=jpeg.getvalue(), overlay=False)
doc.save(here / 'designed-unmapped.pdf')
print('wrote', here / 'designed-unmapped.pdf')
