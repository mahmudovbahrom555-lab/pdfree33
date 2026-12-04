# SPDX-License-Identifier: AGPL-3.0-only
# Builds persian-digits.pdf (tests/pdfDigitFix.test.js, tests/e2e/pdf2ppt-layered.e2e.mjs):
# digits named 0-9 and drawn Persian, as Iranian fonts (B Nazanin, B Mitra…)
# draw them — "1398" in the text, "۱۳۹۸" on the page — and a control line in
# a font whose 0-9 are Latin. Both fonts are Vazirmatn (SIL OFL,
# github.com/google/fonts ofl/vazirmatn), the first with its cmap's 0-9 sent
# to its Persian digit glyphs. Needs fontTools and reportlab.
# Run: python3 make-persian-digits.py Vazirmatn[wght].ttf
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset
from reportlab.pdfgen import canvas
from reportlab.pdfbase.ttfonts import TTFont as RLFont
from reportlab.pdfbase import pdfmetrics

static = instancer.instantiateVariableFont(TTFont(sys.argv[1]), {'wght': 400})
TEXT = 'سال گزارش و کد ابجد0123456789 .-'

def font(out, family, persian):
    f = static
    cmap = f.getBestCmap()
    if persian:
        for t in f['cmap'].tables:
            if t.isUnicode():
                for d in range(10): t.cmap[0x30 + d] = cmap[0x6F0 + d]
    for rec in f['name'].names:
        if rec.nameID in (1, 4, 16): rec.string = family
        if rec.nameID == 6: rec.string = family.replace(' ', '')
    f.save(out)
    opts = subset.Options(); opts.layout_features = ['*']; opts.name_IDs = ['*']
    s = subset.Subsetter(opts); g = TTFont(out)
    s.populate(text=TEXT); s.subset(g); g.save(out)

font('/tmp/fa-digits.ttf', 'Fa Digits Test', True)
static = instancer.instantiateVariableFont(TTFont(sys.argv[1]), {'wght': 400})
font('/tmp/latin-digits.ttf', 'Latin Digits Test', False)
pdfmetrics.registerFont(RLFont('FaDigits', '/tmp/fa-digits.ttf'))
pdfmetrics.registerFont(RLFont('LatinDigits', '/tmp/latin-digits.ttf'))
c = canvas.Canvas('persian-digits.pdf', pagesize=(842, 595))
c.setFont('FaDigits', 28); c.drawRightString(780, 480, 'سال 1398 گزارش')
c.drawRightString(780, 400, 'کد 4560 و 27')
c.setFont('LatinDigits', 28); c.drawRightString(780, 300, 'ابجد 1398 و 4560')
c.save()
