# SPDX-License-Identifier: AGPL-3.0-only
# Builds double-ragged.pdf and double-justified.pdf: four paragraphs of 12 pt Times
# at 27.6 pt leading (double spacing, as a manuscript or a thesis), first lines
# indented — one aligned left (ragged right edge), one justified.
# Run: python3 tests/fixtures/pdf2word/make-double-spaced.py  (needs reportlab)
import os
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph
from reportlab.lib.styles import ParagraphStyle
here = os.path.dirname(os.path.abspath(__file__))
# a different text per paragraph: ragged lines must end at different places, as
# in a real document (one text repeated ended every line within 6 pt of the
# others, which reads as a common end margin)
texts = [
    "The committee met on several occasions during the spring term to review the proposal in detail and to hear from "
    "the members of staff who would be affected by the change, and it asked for written comments as well.",
    "Its findings are set out below in the order in which the questions were raised, together with the evidence that "
    "was considered at each stage and the reasons the committee gave for its recommendations to the board.",
    "Several respondents argued that the timetable was too short; others welcomed a quicker decision because the "
    "uncertainty had already delayed hiring, building maintenance and a number of planned research projects.",
    "In conclusion the committee recommends a phased introduction over two academic years, with a review after the "
    "first year so that any unexpected effects on teaching or on students can be corrected in good time.",
]
for name, align in (('double-ragged', 0), ('double-justified', 4)):
    s = ParagraphStyle('b', fontName='Times-Roman', fontSize=12, leading=27.6, firstLineIndent=36, alignment=align)
    doc = SimpleDocTemplate(os.path.join(here, name + '.pdf'), pagesize=A4, title=name, author='PDFree tests', creator='reportlab', producer='reportlab', invariant=1)
    doc.build([Paragraph(t + f" End of paragraph {i}.", s) for i, t in enumerate(texts, 1)])
