# Round trip DOCX → PDF → DOCX — pre-registration (2026-12-02)

Owner idea 2026-12-02. A source DOCX is an exact truth for what PDF→Word should give back: paragraphs, headings,
lists, tables are known. Written before any corpus run beyond the 1-document pilot.

## Corpus
- **Source A (Zenodo):** open-licence `.docx`, one per record and per first creator, 10 KB–5 MB, year-sliced random
  result pages (`fetch_zenodo.py`). **dev** = seed 1, N = 100 (develop, find classes). **holdout** = seed 2, N = 100,
  disjoint records and creators — not opened, not looked at, until a fix is judged.
- **Source B (before any acceptance):** non-academic documents — forms, letters, templates, reports from public
  bodies, other languages. Zenodo is mostly academic; one source must not decide a fix.
- PDF made by LibreOffice (`soffice --headless --convert-to pdf`), never by our Word→PDF (owner: it is weak; its
  errors must not be charged to PDF→Word). Our Word→PDF is measured separately (part 2) against LibreOffice's PDF.
- No user documents ever. The corpus stays outside the repo (`~/.cache/pdfree-roundtrip`); only ids + URLs + licences
  in `manifest.jsonl`.

## Measures (`judge.py`, per document, truth vs output)
recall, order (LCS), paraP, paraR, headings kept, list items kept, table cells at place (best ±2 offset),
tables in → out. Text inside tables counts in recall/order only. Judge self-check: truth vs itself = 100 % on every
measure (done on the pilot).

## Finding a class
After the dev run: group documents by the measure that fails and by cause, confirmed by looking at the real PDF page
and our DOCX. A class needs ≥ 3 documents from ≥ 3 different creators. Rank by harm to a reader (unusable output first:
a table as one paragraph, lost text, wrong order), then by count.

## Accepting a fix
1. Test first: a unit or e2e case that fails on main.
2. dev: the class's measure improves on its documents; **cell by cell / block by block no document gets worse** on
   any measure (a drop of > 1 point on any measure in any document = investigate before shipping).
3. holdout: run once, at the end; none worse on any measure, same rule.
4. Existing gates identical or better: PDF→Word / PDF→Markdown structure ground truth, table ground truth, pdf2md
   corpus diff, all CI e2e.
5. Verified on pdfree.io after deploy.
The criteria above are not changed after a run to make a fix pass.

## Pilot (1 document, Zenodo 24757302, 2026-12-02)
4-page table, 175 rows, three horizontal rules, no cell borders. Production PDF→Word: text 100 %, order 100 %,
tables 1 → 0, cells 0 of 1238 — each page of the table is one paragraph ("1 Antirrhinum majus L. 182 257 41 68 548
2 Sisymbrium …").

## R1 amendment (2026-12-03, before the run it governs)
Dropping pdf.js blank items found the rules-only tables (dev cells 39 → 58 %) but also made tables of justified
prose word by word (10428263, 14171838), a contents list with leaders (15599292) and a code listing (221118) —
blank items had hidden those by accident. Measured on dev before choosing: blank-item width / font size on lines that
are truth prose 7,971 blanks: p50 0.64 em, 2.4 % > 1.5 em; on truth table rows 8,101: p50 3.1 em, 81 % > 1.5 em
(the rest are word spaces inside cells). **Rule fixed now, not tuned after:** words with a pdf.js space item between
them no wider than 1.5 em are one phrase; wider blanks are dropped. Judged by the same acceptance rules above.
