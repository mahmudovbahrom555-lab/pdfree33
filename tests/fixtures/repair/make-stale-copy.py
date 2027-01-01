#!/usr/bin/env python3
"""stale-copy.pdf: a 3-page file saved with one update (/Prev), whose update
also holds EMPTY copies of pages 1-2's content that its xref does not name.
Viewers (and pdf.js) read the real content; pdf-lib reads the last copy in the
file — an empty page (staleCopies.js). Run from the repo root:
  python3 tests/fixtures/repair/make-stale-copy.py   (needs pymupdf, pikepdf)
"""
import os, re, tempfile
import fitz, pikepdf

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'stale-copy.pdf')
with tempfile.TemporaryDirectory() as tmp:
    plain = os.path.join(tmp, 'plain.pdf')
    doc = fitz.open()
    for n in range(1, 4):
        doc.new_page(width=420, height=300).insert_text((40, 80), f'Stale copy page {n}', fontsize=20)
    doc.save(plain, garbage=3)
    with pikepdf.open(plain, allow_overwriting_input=True) as pdf:   # one object per page content, no object streams
        pdf.save(plain, object_stream_mode=pikepdf.ObjectStreamMode.disable, compress_streams=False)
    d = fitz.open(plain)
    d.set_metadata({'title': 'stale copy'})
    d.save(plain, incremental=True, encryption=fitz.PDF_ENCRYPT_KEEP)   # the update: /Prev
    with pikepdf.open(plain) as pdf:
        c = [pdf.pages[i].obj.Contents for i in (0, 1)]
        nums = [x.objgen for cc in c for x in (cc if isinstance(cc, pikepdf.Array) else [cc])]
    raw = open(plain, 'rb').read()
junk = b''.join(b'%d %d obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n' % n for n in nums)
at = raw.rindex(b'\nxref') + 1                      # inside the update, before its xref
out = raw[:at] + junk + raw[at:]
out = re.sub(rb'startxref\s+\d+\s+%%EOF\s*$', b'startxref\n%d\n%%%%EOF\n' % (at + len(junk)), out)
open(OUT, 'wb').write(out)
print(OUT, len(out), 'stale:', nums)
