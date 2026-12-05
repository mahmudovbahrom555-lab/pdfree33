# PDF to PowerPoint: unmapped glyphs

Status: implemented and checked locally; browser gates and production check pending.
Base: `6d299dd53f145740435155703c760244b7040d98`.

## Problem and resulting behaviour

Some embedded Persian fonts draw readable glyphs but map them to U+FFFD in
ToUnicode and contain no Unicode cmap to recover the letters from. Editable
text export removed the original glyphs and drew replacement boxes instead.

PDF to PowerPoint now retains those runs in the page picture. Touching runs
are retained together so capturing a neighbour cannot clip the original ink.
These runs cannot be erased by the existing OCR inpainting step, grouped
into a paragraph across retained text, or exported as misleading text boxes.
Other text remains editable. The result reports the affected slide count.

This preserves appearance; it does not claim to reconstruct missing Unicode
letters. No OCR guess or font-name-specific substitution is introduced.

## Scope

The rendering changes stay in `js/pdf2pptLayered.js`. The PowerPoint runner
only counts affected pages and adds a translated result message. The shared
PDF readers, digit recognition, main worker, vendored libraries and frozen
quality data are unchanged. The notice and mode hint cover all 20 UI locales;
English tool content describes the editability limit.

## Local checks

- A synthetic PDF reproduces an embedded font's unknown ToUnicode mapping.
  It is generated from the already bundled OFL font; no user PDF is committed.
- New regression tests fail against the base implementation. The layered
  module suite passes 34/34, including neighbouring cells, overlapping ink,
  inpainting and valid Persian/Arabic/Hebrew/CJK/Latin/astral text.
- Build passes; lint has zero errors (65 existing warnings). All 96 unchanged
  test commands that do not need the blocked self-hosted server pass. The
  full `npm test` command remains blocked at that server test, not green.
- Three real documents were processed by the actual `_runPdf2Ppt` function
  extracted unchanged from `processor.js` in a Node canvas harness: 8 + 9 +
  80 pages yielded 97 slides. The generated slide XML contains no U+FFFD.
- The two unaffected documents' slide text is identical to their live-site
  baseline. English/Chinese slide and Persian/Latin digit control exports
  also retain their expected text and digits.
- The original problem occurs on pages 39, 40, 55 and 78 of the long sample.
  Retained source-text regions are pixel-compared before/after capture.
  All four checks report zero changed RGB pixels, with no tolerance.
  All four generated slides were opened and visually checked in Microsoft
  PowerPoint; the original boxes are no longer visible.

The Node harness uses pdf.js 4.10.38 and PptxGenJS 3.12.0, matching the tool,
with a native canvas FontFace adapter and no OCR. It exercises the conversion
function and generated PPTX, but is not a substitute for browser UI tests.

## Required before release

Run the unmodified full suite (`npm test`) and the existing extended browser
gate (`npm run test:e2e:pdf2ppt-layered`, dist served on port 8934). The latter
adds the synthetic damaged-map case at 390/1440 px in light/dark themes.
The current execution environment refuses local server binds and Chromium
startup; those failures must not be reported as passing tests. Also check the
result on pdfree.io after the owner-controlled release before marking it fixed.

No production deployment or measuring-stick change belongs to this patch.
