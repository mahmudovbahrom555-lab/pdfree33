# N-up: image detail, all-sheet preview and printing

Owner approved all three steps on 2026-12-06: preserve QR quality first,
all-sheet enlarged preview next, then quality checks and print guidance.

## Changes

- OFD keeps its original 300-dpi page raster. Image resources denser than
  that receive local, lossless detail patches, at least their source pixel
  density. The complete scene is re-rendered in each patch: clips, CTMs,
  annotations and overlaid seals/text keep their order. Sharper patches are
  placed last. A high-DPI QR does not require a high-DPI canvas for the whole
  invoice. Each canvas is limited to 32 million pixels; excessive detail is
  refused rather than silently degraded. This cannot repair unreadable source
  pixels or guarantee scanning after arbitrary physical reduction/printing.
- Missing or unreadable declared image/seal/page resources no longer yield
  a successful incomplete invoice. The existing localized OFD error remains
  visible and export is disabled. Empty image placeholders without a declared
  ResourceID remain empty; a reference to a missing resource is an error.
- N-up photos use the existing converter's `compress:false` path, retaining
  source resolution. PNG and unrotated JPEG use its direct-embedding fast
  path; rotation and format conversion still use the existing converter.
  Files can be larger because the source is no longer downsampled. The
  shared worker and Merge's conversion are unchanged.
- Every output sheet is available with previous/next controls. A native
  modal provides enlargement, further zoom, arrow-key navigation, Escape,
  focus trapping and restoration. Booklets show both sides of the selected
  paper sheet; pack cut lines come from that selected sheet's geometry.
- Thumbnail resolution follows its actual display size; only one batch
  renders at a time and at most 32 cached page thumbnails remain. Failed
  thumbnails get a retry action rather than a permanent numbered box or an
  infinite retry loop. Native photo bitmaps and old result URLs are released.
  Photo thumbnails also use PNG so the enlarged preview adds no JPEG
  artifacts. Crop jobs retain their own file snapshot and cannot apply a
  late result to a replacement stack; their PDF documents are released on
  cancellation and errors.
- The result can be opened locally to inspect/print. The success text says
  to print one PDF page per sheet at Actual size, avoiding a second N-up
  operation in the print dialog. New strings cover all 20 UI locales.
- English/Chinese instructions and FAQ explain the preview and distinguish
  selectable original PDF text from raster OFD/photo content.

No changes to the shared worker, vendor libraries, frozen corpus/quality
criteria, service worker source, deploy configuration or dependencies.

## Verification

The pure OFD suite covers detail density, rotation, skew, physical crop origin
and off-page images. Existing geometry checks are retained. The browser suite
now covers all-sheet modal navigation and zoom at 390×664 / 1440×900 in light
and dark modes, partial OFD refusal, true QR decoding at 2/4-up with numbering,
and lossless PNG receipt embedding. The synthetic QR payload is
`PDFREE-QR-DETAIL-26`; no user documents were added.

A Node native-canvas harness exercised the actual OFD converter and the actual
N-up worker using the bundled pdf-lib. This is conversion evidence, not a
substitute for browser UI tests. Its PNG outputs were read by the existing
bundled jsQR decoder: the controlled QR reads at both 2/4-up and 200/300 dpi.
On the previous implementation the dense image becomes only a page raster;
the new result includes an 805×805-pixel detail patch for the 792×792 source.
A missing declared image exported successfully before; it now throws
`OFD_INCOMPLETE` (the public cached adapter returns null to the existing UI).

Additional checks used 13 public OFD references from
https://github.com/ofdrw/ofdrw/tree/master/ofdrw-converter/src/test/resources/pdf-match
(downloaded objects checked by their Git blob hashes; no reference files
committed). Twelve readable files produce 21 pages with unchanged dimensions
and page counts. At a 72-dpi comparison, 19 page renders are byte-identical to
the old converter's renders; the two `containsJPEG` pages now retain native
image detail. The deliberately missing-image example `testImageNotFound.ofd`
is rejected rather than exported with missing content. These references are
one source family and do not establish universal OFD support.

## Release gates

Build passes (485 tool pages); lint has 0 errors and 65 pre-existing warnings.
All 96 original non-server test commands pass without changing their criteria;
the profile suites contain 26 geometry and 9 OFD checks. The full npm test
invocation was also attempted and stops at the unchanged self-host server test.

Follow-up on 2026-12-06: four crop lifecycle regressions pass. The two
replacement-stack cases fail against the previously prepared implementation;
that version also leaves an unhandled rejection on failed document cleanup.
The new test command is included in `npm test`. The pack E2E now reads the
dedicated summary element because navigation and enlargement controls follow
the summary. Native conversion/QR controls were rerun on this checkout:
the 805×805 detail patch remains, the missing image is refused, and the QR
decodes at both 2/4-up and 200/300 dpi. The native decoder harness lacked
Helvetica standard-font data, so its output is evidence for QR image decoding,
not for label typography. Browser startup and localhost binding were attempted
again and remain blocked by the sandbox. Windows Edge and physical printing
are still unverified.

Keep this as a draft until the normal browser gates pass. This environment
refuses localhost socket binding and Chromium startup (MachPort permission),
so the E2E scenarios were added but cannot be reported as passed here. The
unchanged self-host server test is blocked for the same reason. Do not call
the complete `npm test` green when that test cannot run.

Before release, run `python3 scripts/build.py`, `npm run lint`, `npm test`,
and `npm run test:e2e:nup` with `dist/` served at :8934. Confirm PNG receipt
pixels/QR decoding in a real browser, booklet spreads, pack sheet-specific
cut lines, fast navigation and modal close/tool-switch cleanup. Add a real
Windows Edge and physical-printer check, including one already-arranged PDF
page per paper sheet. After the owner-controlled deployment, repeat the
original Chinese preview case and the QR/negative controls on pdfree.io.

No deployment was performed in this task.
