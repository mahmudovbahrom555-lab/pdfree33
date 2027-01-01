// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  compressUI.js — Compress PDF UI
//
//  🎯 Три вещи сверх ТЗ:
//  1. Pre-scan: анализируем файл сразу при добавлении — пользователь
//     видит ЧТО будет удалено ещё до нажатия кнопки.
//  2. Compression Report: после успеха — анимированный gauge +
//     пошаговый breakdown ("удалён XMP · 3 thumbnail · stream +12%").
//  3. "Already optimized" state: честное сообщение вместо "0% saved".
// ============================================================

import { id, fmtSize, formatTargetBytes } from './utils.js';
import { maxFileMb } from './fileLimits.js';
import { showToast } from './ui.js';
import { t, tp } from './i18n.js';
import { sliderRow, checkbox, presetRememberCard } from './uiComponents.js';
import { wmRemoveHtml, bindWmRemove, resetWmRemove } from './watermarkRemoveUI.js';
import { loadPreset, clearPreset } from './presets.js';

// Locale-correct slug for the "splitting" cross-link in the email-size verdict
// below. This module is shared across every locale's page, and the Split PDF
// tool is served at a translated pathname in every non-English locale — a
// bare '/split-pdf/' href resolves to the English page regardless of which
// locale the user is on. Mirrors the per-locale slugs in data/tools-config.json
// (same table/pattern as the fix in js/ocrUI.js).
const SPLIT_SLUGS = { en: 'split-pdf', de: 'pdf-aufteilen', es: 'dividir-pdf', fr: 'diviser-pdf', pt: 'dividir-pdf', id: 'pisah-pdf', vi: 'tach-pdf', ru: 'razdelit-pdf', ja: 'pdf-bunkatsu', tr: 'pdf-bol', it: 'dividi-pdf', ko: 'pdf-bunhal', nl: 'pdf-splitsen', pl: 'podziel-pdf' };
const KNOWN_LOCALES = new Set(['de', 'es', 'fr', 'pt', 'id', 'vi', 'ru', 'ja', 'it', 'ko', 'nl', 'pl', 'tr']);

function _splitHref() {
  const seg = location.pathname.split('/')[1];
  const lc  = KNOWN_LOCALES.has(seg) ? seg : 'en';
  const slug = SPLIT_SLUGS[lc] || SPLIT_SLUGS.en;
  return lc === 'en' ? `/${slug}/` : `/${lc}/${slug}/`;
}

// ── State ──────────────────────────────────────────────────────
let _preset       = 'medium';  // 'low' | 'medium' | 'high' | 'screen'
let _preserveText = true;
let _targetDpi    = 150;       // null = no downsampling | 96 | 150
let _quality      = 82;        // JPEG quality %, 60–95 (sent as 0–1 to worker)
let _targetBytes = null;      // Integer byte limit from the size field
let _targetOn    = false;     // the person changed the size: compress to it, not by the mode
let _targetUnit  = 'MB';      // the field's unit, from the file's own size: 'MB' | 'KB'
let _lastScan     = null;      // scan report (background or worker), null until scan arrives
let _presetAutoSelected = false; // true once the preset is settled (scan pick, saved or user choice) — scan won't override
let _presetFromScan = false;     // true only while the CURRENT preset came from the scan's recommendation
let _eventsBound  = false;     // listeners live on the persistent #compressOptions div — bind once
let _rememberLoaded = false;   // "Remember my settings" applied once per tool session — see initCompressOptions

// Defaults applied when user switches presets
const _dpiDefaults     = { low: null, medium: 150, high: 96, screen: 96 };
const _qualityDefaults = { medium: 82, high: 72, screen: 72 };   // screen: Maximum's own, + CMYK → RGB


// ── Document classification + recommendation logic ─────────────

// Classify PDF into one of three types based on image byte ratio.
// imageRatio (image bytes / total bytes) is more reliable than imageCount
// because a single 4K cover image in a 100-page text doc should not make
// it "Mixed" — the imageRatio would be low and correctly classify as Text.
function _docType(scan) {
  const ratio = scan?.imageRatio ?? 0;
  // High image-byte ratio alone isn't "scanned" — a report full of chart/
  // diagram PNGs is image-dominant by bytes but has a real text layer and
  // won't compress the way an actual scan does (its images are often
  // already smaller than a JPEG re-encode). Found via real-document testing:
  // an arXiv paper with text on 12/13 pages was mislabeled "Scanned
  // document" and promised "High savings" it couldn't deliver.
  if (ratio >= 0.5 && !scan?.hasFonts) return { icon: '📷', label: 'Scanned document', type: 'scan' };
  if (ratio >= 0.1) return { icon: '📚', label: 'Mixed document',   type: 'mixed' };
  return              { icon: '📄', label: 'Text document',     type: 'text' };
}

// Derive the recommended preset from doc type. Never Light: Light only strips
// what the scan finds, and a clean text PDF — the only case it used to be
// picked for — is exactly the one validate() refuses Light on
// (val_light_no_savings), so the starred default was a dead end: a 4-page
// text PDF got the refusal on its first click, while Standard still saves
// a little (83 → 79 KB, owner's report 2026-10-21).
function _recommendedPreset(scan) {
  if (!scan) return 'medium';
  return _docType(scan).type === 'scan' ? 'high' : 'medium';
}

// Savings expectation string derived from doc type.
function _savingsTier(scan) {
  if (!scan) return '';
  const doc = _docType(scan);
  if (doc.type === 'scan')     return `🔥 ${t('compress_tier_high')}`;
  if (doc.type === 'mixed')    return `⚡ ${t('compress_tier_moderate')}`;
  if (scan.opportunities > 0) return `✅ ${t('compress_tier_minor')}`;
  return '';
}

// Rough compression time estimate (seconds) based on file size + preset.
// Only shown for files > 3 MB where the wait is noticeable.
function _timeEstimate(scan, preset) {
  const mb = (scan?.fileSize ?? 0) / (1024 * 1024);
  if (mb < 3) return null;
  const imageDom = scan?.imageDominant ?? false;
  const mult = imageDom
    ? { low: 0.1, medium: 2.2, high: 3.5 }[preset] ?? 2.2
    : { low: 0.08, medium: 0.25, high: 0.4 }[preset] ?? 0.25;
  const sec = Math.round(mb * mult);
  if (sec < 2) return null;
  return sec < 60 ? `${sec}s` : `${Math.round(sec / 60)}min`;
}

// The size field, at the top (owner, 2026-11-24): in the file's own unit,
// starting at the file's size less 20 %, stepped down a little at a time.
// It shows but does nothing until the person changes it — the mode cards
// below stay the quick default; a changed size makes the run search for the
// gentlest setting whose file fits (processor.js _runCompressToTarget).
// a step of about a tenth of the number's own digit: 10 KB above 100 KB,
// 0.1 MB under 10 MB — small enough to land on a limit like 1.5 MB
function _targetStep(value) {
  if (_targetUnit === 'KB') return value > 100 ? 10 : 1;
  return value > 10 ? 1 : 0.1;
}

// −20 % of the size as the page shows it (fmtSize, 1 KB = 1024 bytes), so
// "737 KB" offers 589; the field's KB/MB are the limit's (1 KB = 1000 bytes),
// which keeps the target at least 20 % under the file
function _targetDefault(fileSize) {
  _targetUnit = fileSize < 1_048_576 ? 'KB' : 'MB';
  const value = fileSize * 0.8 / (_targetUnit === 'KB' ? 1_024 : 1_048_576);
  const shown = _targetUnit === 'KB' || value >= 10 ? Math.floor(value) : Math.floor(value * 10) / 10;
  return Math.max(shown, _targetUnit === 'KB' ? 1 : 0.1);
}

function _targetSizeRow(file) {
  const value = _targetOn && _targetBytes
    ? _targetBytes / (_targetUnit === 'KB' ? 1_000 : 1_000_000)
    : _targetDefault(file.size);
  if (!_targetOn) _readTypedTarget(value);
  return `
    <div class="compress-target${_targetOn ? ' compress-target--on' : ''}" id="compressTarget">
      <label class="compress-dpi__label" for="compressTargetValue">${t('compress_target_label')}</label>
      <div class="compress-target__custom">
        <button type="button" class="compress-target__step" id="compressTargetDown" data-step="-1" aria-label="${t('compress_target_smaller')}">−</button>
        <input type="number" id="compressTargetValue" inputmode="decimal" min="0" step="any" value="${value}">
        <span class="compress-target__unit">${_targetUnit}</span>
        <button type="button" class="compress-target__step" id="compressTargetUp" data-step="1" aria-label="${t('compress_target_larger')}">+</button>
      </div>
      <p class="compress-target__hint" id="compressTargetHint">${t(_targetOn ? 'compress_target_hint' : 'compress_target_off')}</p>
    </div>`;
}

let _holdTimer = null;
let _heldSteps = 0;      // steps taken by the current hold of − / +
let _holdEndedAt = 0;    // when a hold that stepped ended: its closing click then does nothing

function _stopHold() {
  clearTimeout(_holdTimer);
  _holdTimer = null;
  if (_heldSteps) _holdEndedAt = Date.now();
  _heldSteps = 0;
}

function _stepTarget(direction, times) {
  const field = id('compressTargetValue');
  if (!field) return;
  const value = Number(field.value);
  const smallest = _targetUnit === 'KB' ? 1 : 0.1;
  field.value = String(Math.max(smallest, Math.round((value + direction * times * _targetStep(value)) * 10) / 10));
  _setTargetOn(true);
  _readTypedTarget();
  _updateTimeEstimate();
  _syncDpiNote();
}

function _setTargetOn(on) {
  _targetOn = on;
  id('compressTarget')?.classList.toggle('compress-target--on', on);
  const hint = id('compressTargetHint');
  if (hint) hint.textContent = t(on ? 'compress_target_hint' : 'compress_target_off');
}

function _readTypedTarget(typed) {
  const value = Number(typed ?? id('compressTargetValue')?.value);
  // Shift the decimal point before rounding down to whole bytes.
  const [mantissa, exponent = '0'] = String(value).split('e');
  const bytes = Math.floor(Number(`${mantissa}e${Number(exponent) + (_targetUnit === 'KB' ? 3 : 6)}`));
  _targetBytes = Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

// Update #compressTimeEst span based on current scan + preset.
function _updateTimeEstimate() {
  const el  = id('compressTimeEst');
  if (!el) return;
  const est = _timeEstimate(_lastScan, _preset);
  el.textContent = est ? ` · ${t('compress_time_est', { t: est })}` : '';
}

// Sets the preset and reflects it in the preset cards (scan-driven changes;
// a user's own click already updates the radio natively).
function _selectPreset(preset) {
  _preset = preset;
  document.querySelectorAll('.compress-preset').forEach(el => {
    el.classList.toggle('j2p-chip--active', el.dataset.preset === preset);
    const input = el.querySelector('input[type="radio"]');
    if (input) input.checked = input.value === preset;
  });
  _syncPresetDefaults(preset);
}

// Apply preset defaults to quality/DPI sliders without re-rendering the whole panel.
function _syncPresetDefaults(preset) {
  _quality   = _qualityDefaults[preset] ?? 82;
  _targetDpi = _dpiDefaults[preset] ?? null;

  const qualityRow = id('qualityRow');
  const dpiRow     = document.querySelector('.compress-dpi');

  if (preset === 'low') {
    if (qualityRow) qualityRow.style.display = 'none';
    if (dpiRow)     dpiRow.style.display     = 'none';
  } else {
    if (qualityRow) {
      qualityRow.style.display = '';
      const slider = id('qualitySlider');
      if (slider) slider.value = _quality;
      const valEl = id('qualityVal');
      if (valEl) valEl.textContent = `${_quality}%`;
    }
    if (dpiRow) {
      dpiRow.style.display = '';
      dpiRow.querySelectorAll('.compress-dpi__chip').forEach(chip => {
        const v = chip.dataset.dpi === 'null' ? null : Number(chip.dataset.dpi);
        chip.classList.toggle('active', v === _targetDpi);
      });
      const matchingInput = dpiRow.querySelector(`input[value="${_targetDpi ?? 'null'}"]`);
      if (matchingInput) matchingInput.checked = true;
    }
  }
  _updateTimeEstimate();
}

export function getCompressParams() {
  return {
    preset:       _preset,
    preserveText: _preserveText,
    targetDpi:    _targetDpi,
    quality:      _quality / 100,
    targetBytes: _targetOn ? _targetBytes : null,
    // a changed size with no usable number — compress mustn't run as if no
    // size had been asked for (toolRegistrations' validate stops it)
    targetMissing: _targetOn && !_targetBytes,
  };
}

/** Returns the pre-scan result for the current file, or null if scan was skipped. */
export function getCompressScan() { return _lastScan; }

// ── Public API ─────────────────────────────────────────────────

/**
 * Инициализирует панель сжатия для загруженного файла.
 * Отображает UI немедленно; scan запускается в worker при нажатии кнопки
 * (Phase 0 handleCompress) — без ограничения по размеру файла.
 * @param {File} file
 */
export function initCompressOptions(file) {
  const container = id('compressOptions');
  if (!container) return;

  container.style.display = 'block';

  if (file.size > maxFileMb('compress') * 1024 * 1024) {
    container.innerHTML = `
      <div class="compress-info">
        <span class="compress-info__name" title="${_esc(file.name)}">${_esc(_truncName(file.name))}</span>
        <span class="compress-info__dot" aria-hidden="true">·</span>
        <span class="compress-info__meta">${fmtSize(file.size)}</span>
      </div>
      <div class="compress-scan compress-scan--warn" role="alert">
        ${t('cmp_file_too_large', { max: maxFileMb('compress') })}
      </div>`;
    return;
  }

  _lastScan = null;

  // Restore saved settings once per tool session — NOT on every file add,
  // so switching preset mid-session for a later file isn't silently
  // overwritten each time a new file lands (see hideCompressOptions,
  // which clears _rememberLoaded for the next fresh session).
  if (!_rememberLoaded) {
    _rememberLoaded = true;
    const saved = loadPreset('compress');
    if (saved) {
      _preset       = saved.preset       ?? _preset;
      _preserveText = saved.preserveText ?? _preserveText;
      _targetDpi    = saved.targetDpi    ?? _targetDpi;
      _quality      = saved.quality != null ? Math.round(saved.quality * 100) : _quality;
      _presetAutoSelected = true; // saved choice counts as explicit — don't let scan auto-override it
      _presetFromScan     = false;
    }
  }

  _render(file, null);
  _applyLinkParams();
}

// An address can set the compression — for AI agents and links (2027-01-01):
// ?level=light|standard|maximum|screen (or low|medium|high), ?target=500KB or
// 2MB (a size to fit, as typed into the size field). Read once, then dropped
// from the address, as N-up's link does: a reload starts from the defaults.
const _LINK_LEVELS = { light: 'low', low: 'low', standard: 'medium', medium: 'medium', maximum: 'high', high: 'high', screen: 'screen' };
function _applyLinkParams() {
  const q = new URLSearchParams(location.search);
  if (!q.has('level') && !q.has('target')) return;
  const level = _LINK_LEVELS[String(q.get('level')).toLowerCase()];
  if (level) { _selectPreset(level); _presetAutoSelected = true; _presetFromScan = false; }
  const size = String(q.get('target') || '').trim().match(/^(\d+(?:\.\d+)?)\s*(kb|mb)$/i);
  const field = id('compressTargetValue');
  if (size && field) {
    const bytes = Number(size[1]) * (size[2].toLowerCase() === 'kb' ? 1e3 : 1e6);
    field.value = String(Math.round(bytes / (_targetUnit === 'KB' ? 1e3 : 1e6) * 10) / 10);
    _setTargetOn(true);
    _readTypedTarget();
    _updateTimeEstimate();
    _syncDpiNote();
  }
  history.replaceState(history.state, '', location.pathname + location.hash);
}

/**
 * Обновляет scan-banner в compressOptions данными из worker scan-report.
 * Вызывается из app.js по событию pdfree:scan-report во время сжатия.
 * Заменяет placeholder "Analysis runs automatically…" реальными находками.
 * @param {{ pageCount, hasXMP, hasPieceInfo, thumbnails, isEncrypted, imageCount, imageDominant, opportunities }} report
 */
export function renderWorkerScanReport(report, fileCount = 1) {
  _lastScan = report;
  const container = id('compressOptions');
  if (!container || container.style.display === 'none') return;

  // Update scan banner (pass current targetDpi so DPI arrow shows immediately)
  const existing = id('compressScanBanner');
  const bannerHtml = _buildScanBanner(report, _targetDpi);
  if (existing) {
    existing.outerHTML = bannerHtml;
  } else {
    const info = container.querySelector('.compress-info');
    if (info) info.insertAdjacentHTML('afterend', bannerHtml);
    else container.insertAdjacentHTML('afterbegin', bannerHtml);
  }

  // Auto-select recommended preset if user hasn't manually changed it.
  // The scan only ever covers selectedFiles[0] (see app.js), so in a batch
  // its pick would silently apply to every other file — real report: a
  // 21-file batch saved 1% (1376.8 → 1366.9 MB) because a plain-text first
  // file flipped the whole batch to Light, which never touches images. A
  // batch stays on Standard unless the user picks otherwise; a scan pick
  // made while only one file was selected is reverted once more are added.
  // Same reason the ⭐ Recommended badge below is hidden for a batch.
  const rec = fileCount > 1 ? null : _recommendedPreset(report);
  if (fileCount > 1) {
    if (_presetFromScan) {
      _selectPreset('medium');
      _presetFromScan     = false;
      _presetAutoSelected = false;
    }
  } else {
    if (!_presetAutoSelected && _preset === 'medium' && rec !== 'medium') {
      _selectPreset(rec);
      _presetAutoSelected = true;
      _presetFromScan     = true;
    }
  }

  // Show time estimate in the tier span
  _updateTimeEstimate();
  _syncDpiNote();


  // Add/update ⭐ Recommended badge on the correct preset card
  document.querySelectorAll('.compress-preset').forEach(el => {
    const value = el.dataset.preset;
    const label = el.querySelector('.compress-preset__label');
    if (!label) return;
    const existingBadge = label.querySelector('.compress-preset__rec');
    if (value === rec) {
      if (!existingBadge) {
        label.insertAdjacentHTML('beforeend', ` <span class="compress-preset__rec" aria-label="${t('cmp_recommended')}">⭐</span>`);
      }
    } else {
      existingBadge?.remove();
    }
  });

  // Update page count in file info bar (was unavailable at render time)
  const pcEl = id('compressPageCount');
  if (pcEl && report.pageCount > 0 && !pcEl.textContent) {
    pcEl.textContent = ` · ${report.pageCount} page${report.pageCount !== 1 ? 's' : ''}`;
  }

  // Show encrypted badge if discovered by scan
  if (report.isEncrypted) {
    const infoDiv = container.querySelector('.compress-info');
    if (infoDiv && !infoDiv.querySelector('.compress-info__badge--warn')) {
      infoDiv.insertAdjacentHTML('beforeend',
        '<span class="compress-info__badge compress-info__badge--warn">🔒 encrypted</span>');
    }
    showToast(t('cmp_encrypted_toast'), 5000);
  }
}

/** Скрывает и очищает панель */
export function hideCompressOptions() {
  const container = id('compressOptions');
  if (!container) return;
  container.style.display = 'none';
  container.innerHTML = '';
  _preset             = 'medium';
  _preserveText       = true;
  _targetDpi          = 150;
  _quality            = 82;
  _targetBytes       = null;
  _targetOn          = false;
  _lastScan           = null;
  _presetAutoSelected = false;
  _presetFromScan     = false;
  _rememberLoaded     = false;
  resetWmRemove();
}

/**
 * Рендерит compression report прямо в success card.
 * Вызывается из app.js после получения pdfree:success для tool='compress'.
 *
 * Показывает:
 * - Анимированный gauge: исходный → сжатый с % экономии
 * - Пошаговый breakdown того что было найдено и удалено
 * - Если экономия < 2% — честное сообщение "already optimized"
 *   с советом про будущий Ghostscript движок
 *
 * @param {{ originalSize, compressedSize, savedBytes, report }} data
 */
export function renderCompressionReport(data) {
  id('compressReport')?.remove();
  id('targetVerdict')?.remove();

  const { originalSize, compressedSize, savedBytes, report, targetBytes, target } = data;
  const pct = originalSize > 0 ? Math.round((savedBytes / originalSize) * 100) : 0;

  // Absolute threshold — % misleads on large files (1.9% of 100 MB = 1.9 MB = real savings)
  const isOptimized = savedBytes < 50 * 1024;

  // Classify WHY compression was limited — basis for actionable hints
  // useObjectStreams=false → Light preset → image recompression was never attempted
  const lightPreset = !report.useObjectStreams;
  // the pre-pass's images (processor.js _compressPrepImages) with the worker's own
  const imagesMade  = (report.imagesRecompressed || 0) + (report.prepImages || 0);
  const imagesSaved = (report.imagesSavedBytes ?? 0) + (report.prepImagesSaved ?? 0);
  const noImages    = !lightPreset && imagesMade === 0 && report.imagesSkipped === 0;
  const allSkipped  = !lightPreset && imagesMade === 0 && report.imagesSkipped > 0;

  // Actionable hint — tells the user WHY and WHAT TO DO, not internal tech details.
  // Shown in isOptimized note (replaces generic message) and in breakdown footer.
  let whyNote = null;
  if (lightPreset) {
    whyNote = t('cmp_why_light_preset');
  } else if (noImages) {
    whyNote = t('cmp_why_no_images');
  } else if (allSkipped) {
    whyNote = t('cmp_why_all_skipped');
  }

  // Breakdown items — each has an optional href to the glossary explanation page
  const G = '/pdf-compression-glossary/';
  const items = [];
  if (report.hasXMP)        items.push({ icon: '📋', label: t('cmp_item_xmp'),          href: `${G}#xmp` });
  if (report.thumbnails > 0) items.push({ icon: '🖼️', label: tp(report.thumbnails, 'cmp_item_thumb_one', 'cmp_item_thumb_many', { n: report.thumbnails }), href: `${G}#thumbnails` });
  if (report.hasPieceInfo)  items.push({ icon: '🔧', label: t('cmp_item_pieceinfo'),     href: `${G}#pieceinfo` });
  if (report.metadataFields > 0) items.push({ icon: '🏷️', label: t('cmp_item_metafields', { n: report.metadataFields }), href: `${G}#metadata-fields` });
  if (report.imagesDeduplicated > 0) {
    const dedupSaved = report.dedupSavedBytes ?? 0;
    const label = tp(report.imagesDeduplicated, 'cmp_item_dedup_one', 'cmp_item_dedup_many', { n: report.imagesDeduplicated });
    items.push({ icon: '🔁', label: `${label}${dedupSaved > 0 ? ' (−' + fmtSize(dedupSaved) + ')' : ''}`, href: `${G}#duplicate-images` });
  }
  if (imagesMade > 0) {
    const label = tp(imagesMade, 'cmp_item_recompressed_one', 'cmp_item_recompressed_many', { n: imagesMade });
    items.push({ icon: '📸', label: `${label}${imagesSaved > 0 ? ' (−' + fmtSize(imagesSaved) + ')' : ''}`, href: `${G}#image-recompression` });
  }
  if (report.flateStreamsRepacked > 0) {
    const flateSaved = report.flateSavedBytes ?? 0;
    const label = tp(report.flateStreamsRepacked, 'cmp_item_flate_one', 'cmp_item_flate_many', { n: report.flateStreamsRepacked });
    items.push({ icon: '🗄️', label: `${label}${flateSaved > 0 ? ' (−' + fmtSize(flateSaved) + ')' : ''}`, href: `${G}#stream-repacking` });
  }
  if (report.useObjectStreams) items.push({ icon: '📦', label: t('cmp_item_objstreams'), href: `${G}#object-streams` });

  const div = document.createElement('div');
  div.id        = 'compressReport';
  div.className = `compress-report${isOptimized ? ' compress-report--optimized' : ''}`;

  div.innerHTML = `
    <div class="compress-report__hero" aria-label="${t('cmp_hero_aria', { orig: fmtSize(originalSize), comp: fmtSize(compressedSize) })}">
      <span class="compress-report__hero-sizes">${fmtSize(originalSize)} → ${fmtSize(compressedSize)}</span>
      <span class="compress-report__hero-badge${pct <= 0 ? ' compress-report__hero-badge--neutral' : ''}">
        ${pct > 0 ? `−${pct}%` : t('cmp_no_change')}
      </span>
    </div>
    <div class="compress-report__gauge" role="img" aria-hidden="true">
      <div class="compress-report__gauge-track">
        <div
          class="compress-report__gauge-fill"
          style="width:0%"
          data-target="${Math.min(Math.max(pct, 0), 100)}"
        ></div>
      </div>
    </div>

    ${target?.qrProtected && target.lossless ? '' : isOptimized
      ? `<div class="compress-report__note">
           ${whyNote ?? t('cmp_already_optimized')}
         </div>`
      : `<div class="compress-report__breakdown" aria-label="${t('cmp_breakdown_aria')}">
           ${items.map((it, i) => `
             <div class="compress-report__item" style="animation-delay:${i * 60}ms">
               <span class="compress-report__item-icon" aria-hidden="true">${it.icon}</span>
               <span class="compress-report__item-label">${it.label}${it.href ? ` <a href="${it.href}" class="compress-report__explain" title="${t('cmp_explain_title')}" aria-label="${t('cmp_explain_aria')}" style="font-size:11px;color:var(--green-text);text-decoration:none;opacity:0.7;vertical-align:middle">?</a>` : ''}</span>
               <span class="compress-report__item-check" aria-hidden="true">✓</span>
             </div>
           `).join('')}
           ${whyNote ? `<div class="compress-report__note" style="margin-top:8px">${whyNote}</div>` : ''}
           ${report.warnings?.length > 0 ? `<div class="compress-report__note" style="margin-top:8px;opacity:0.7">⚠️ ${report.warnings.join(' · ')}</div>` : ''}
         </div>`
    }
  `;

  id('successDesc')?.insertAdjacentElement('afterend', div);

  // Target Size verdict — show after the compression report
  // Target Size: what fitting cost, said plainly — the setting chosen, a
  // warning when it's a heavy one, and the smallest size when nothing fit
  if (targetBytes && target) {
    const targetLabel = formatTargetBytes(targetBytes);
    const cost = target.pageRefined || target.qrProtected || target.layeredScan || target.fontOutlines ? '' : target.lossless ? t('compress_target_lossless')
      : t('compress_target_cost', { dpi: target.dpi, quality: Math.round(target.quality * 100) });
    const verdictEl   = document.createElement('div');
    verdictEl.id        = 'targetVerdict';
    verdictEl.className = `compress-scan ${target.met && !target.heavy ? 'compress-scan--found' : 'compress-scan--warn'}`;
    verdictEl.setAttribute('role', 'status');
    verdictEl.style.marginTop = '12px';
    const status = target.met
      ? t('compress_target_met', { size: formatTargetBytes(compressedSize), target: targetLabel })
      : t(target.qrProtected ? 'compress_target_qr_protected' : target.floorStop ? 'compress_target_floor' : 'compress_target_unreached',
        { size: formatTargetBytes(compressedSize), target: targetLabel });
    verdictEl.textContent = [status, cost].filter(Boolean).join(' · ')
      + (target.met && target.heavy ? ` ${t('compress_target_heavy')}` : '')
      + (target.blackAndWhite ? ` ${t('compress_target_bw')}` : '');
    div.insertAdjacentElement('afterend', verdictEl);
  }

  requestAnimationFrame(() => requestAnimationFrame(() => {
    const fill = div.querySelector('.compress-report__gauge-fill');
    if (fill) fill.style.width = fill.dataset.target + '%';
  }));
}

/**
 * Lightweight sibling of renderCompressionReport() for batch compress —
 * just the prominent "{before} → {after}" hero line + percentage badge,
 * summed across the whole batch. No gauge, no itemized breakdown: those
 * are per-file details (XMP/thumbnails/image counts) that don't sum into
 * anything meaningful across dozens of unrelated files.
 * @param {{ originalSize: number, compressedSize: number }} data
 */
export function renderBatchCompressionSummary({ originalSize, compressedSize, targetResults = [] }) {
  id('compressReport')?.remove();
  const pct = originalSize > 0 ? Math.round((originalSize - compressedSize) / originalSize * 100) : 0;

  const div = document.createElement('div');
  div.id        = 'compressReport';
  div.className = 'compress-report';
  div.innerHTML = `
    <div class="compress-report__hero" aria-label="${t('cmp_hero_aria', { orig: fmtSize(originalSize), comp: fmtSize(compressedSize) })}">
      <span class="compress-report__hero-sizes">${fmtSize(originalSize)} → ${fmtSize(compressedSize)}</span>
      <span class="compress-report__hero-badge${pct <= 0 ? ' compress-report__hero-badge--neutral' : ''}">
        ${pct > 0 ? `−${pct}%` : t('cmp_no_change')}
      </span>
    </div>
  `;
  if (targetResults.length) {
    const verdict = document.createElement('ul');
    verdict.id = 'targetVerdict';
    verdict.setAttribute('role', 'status');
    for (const { name, compressedSize, targetBytes, met, qrProtected, floorStop, blackAndWhite } of targetResults) {
      const item = document.createElement('li');
      const message = t(met ? 'compress_target_met' : qrProtected ? 'compress_target_qr_protected' : floorStop ? 'compress_target_floor' : 'compress_target_unreached', {
        size: formatTargetBytes(compressedSize), target: formatTargetBytes(targetBytes),
      });
      item.textContent = `${name} — ${message}${blackAndWhite ? ` ${t('compress_target_bw')}` : ''}`;
      verdict.append(item);
    }
    div.append(verdict);
  }
  id('successDesc')?.insertAdjacentElement('afterend', div);
}

// ── Render ─────────────────────────────────────────────────────

function _render(file, scan) {
  const container = id('compressOptions');
  if (!container) return;

  container.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name" title="${_esc(file.name)}">${_esc(_truncName(file.name))}</span>
      <span class="compress-info__dot" aria-hidden="true">·</span>
      <span class="compress-info__meta">${fmtSize(file.size)}<span id="compressPageCount">${scan ? ` · ${scan.pageCount} page${scan.pageCount !== 1 ? 's' : ''}` : ''}</span></span>
      ${scan?.isEncrypted ? '<span class="compress-info__badge compress-info__badge--warn">🔒 encrypted</span>' : ''}
    </div>

    ${_targetSizeRow(file)}

    ${scan ? _buildScanBanner(scan, _targetDpi) : `<div class="compress-scan compress-scan--info" id="compressScanBanner" role="status">🔍 ${t('compress_placeholder')}</div>`}

    <div class="compress-presets">
      ${_presetCard('low',    '🪶', t('cmp_preset_light_name'),    t('cmp_preset_light_desc'))}
      ${_presetCard('medium', '⚡', t('cmp_preset_standard_name'), t('cmp_preset_standard_desc'), _lastScan && _recommendedPreset(_lastScan) === 'medium')}
      ${_presetCard('high',   '🔥', t('cmp_preset_maximum_name'),  t('cmp_preset_maximum_desc'),  _lastScan && _recommendedPreset(_lastScan) === 'high')}
      ${_presetCard('screen', '📧', t('cmp_preset_screen_name'),   t('cmp_preset_screen_desc'))}
    </div>

    ${_qualityRow()}

    ${_qualityNote()}

    <div class="compress-scan compress-scan--warn" id="compressDpiNote" role="status" hidden></div>

    ${_dpiRow()}

    ${checkbox({
      id:       'preserveTextCheck',
      checked:  _preserveText,
      title:    t('cmp_preserve_title'),
      subtitle: t('cmp_preserve_sub'),
      ariaLabel: t('cmp_preserve_aria'),
    })}

    ${wmRemoveHtml()}

    ${presetRememberCard({
      id:       'compressRememberCheck',
      checked:  loadPreset('compress') !== null,
      title:    '💾 ' + t('preset_remember_title'),
      subtitle: t('preset_remember_sub'),
      ariaLabel: t('preset_remember_title'),
    })}
  `;

  _bindEvents();
  _syncDpiNote();

  if (scan?.isEncrypted) {
    showToast(t('cmp_encrypted_toast'), 5000);
  }
}

function _buildScanBanner(scan, targetDpi = null) {
  const thumbCount = scan.thumbnails ?? scan.thumbCount ?? 0;
  const doc        = _docType(scan);
  const tier       = _savingsTier(scan);
  const tierHtml   = tier ? `<br><span class="compress-scan__tier">${tier}<span id="compressTimeEst"></span></span>` : '';

  // DPI info + optional downsample arrow for scan docs
  let dpiSuffix = '';
  if (doc.type === 'scan' && scan.medianDpi >= 72) {
    dpiSuffix = ` · ~${scan.medianDpi} DPI`;
    if (targetDpi && targetDpi < scan.medianDpi) {
      dpiSuffix += `<br><span class="compress-scan__dpi-arrow">→ ${t('compress_dpi_downsample', { dpi: targetDpi })}</span>`;
    }
  }

  const imgSuffix = scan.imageCount > 0
    ? ` · ${tp(scan.imageCount, 'compress_img', 'compress_imgs')}${dpiSuffix}`
    : '';

  // Metadata findings
  const found = [];
  if (scan.hasXMP)       found.push(t('cmp_found_xmp_stream'));
  if (thumbCount > 0)    found.push(tp(thumbCount, 'compress_thumb', 'compress_thumbs'));
  if (scan.hasPieceInfo) found.push(t('cmp_found_pieceinfo'));
  const findingsHtml = found.length > 0
    ? ` · <strong>${found.join(', ')}</strong> ${t('compress_findings_found')}`
    : '';

  if (scan.opportunities === 0 && scan.imageCount === 0) {
    return `<div class="compress-scan compress-scan--clean" id="compressScanBanner" role="status">
      ${doc.icon} ${t(`compress_doc_${doc.type}`)} · ${t('compress_doc_clean')}
    </div>`;
  }

  return `<div class="compress-scan compress-scan--found" id="compressScanBanner" role="status">
    ${doc.icon} ${t(`compress_doc_${doc.type}`)}${imgSuffix}${findingsHtml}${tierHtml}
  </div>`;
}

function _qualityRow() {
  if (_preset === 'low' || _preset === 'screen') return '';
  return sliderRow({
    id:          'qualitySlider',
    containerId: 'qualityRow',
    label:       t('cmp_quality_label'),
    valId:       'qualityVal',
    valText:     `${_quality}%`,
    min:         60,
    max:         95,
    step:        1,
    value:       _quality,
    ariaLabel:   t('cmp_quality_aria'),
    style:       'margin-bottom:18px',
  });
}

// Recompression is lossy — QR codes and fine photo detail can become hard to
// read at higher compression. Only relevant once images actually get
// recompressed (Light preset does no image recompression at all).
function _qualityNote() {
  if (_preset === 'low' || _preset === 'screen') return '';
  return `<div class="compress-scan compress-scan--info" id="compressQualityNote" role="status">${t('cmp_quality_note')}</div>`;
}

// A scan downsampled below 150 dpi: small print and Chinese / Japanese
// characters can become hard to read — measured 2026-11-05 on synthetic scans
// with an exact ground truth (Tesseract on the output): at 96 dpi the worst
// small-print pages lost 23–44 % of their characters, Chinese pages up to
// 61 %; 150 dpi kept body text. Maximum's default and the target-size chips
// use 96 dpi; the owner kept the algorithm for now and asked for an honest
// note instead (wip-bench TARGET-SIZE-MEASURE-PREREG.md).
function _dpiNoteVisible() {
  return _preset !== 'low' && _targetDpi != null && _targetDpi < 150
    && !!_lastScan && _docType(_lastScan).type === 'scan';
}

function _syncDpiNote() {
  const note = id('compressDpiNote');
  if (!note) return;
  note.hidden = !_dpiNoteVisible();
  if (!note.hidden) note.textContent = t('cmp_scan_dpi_note', { dpi: _targetDpi });
}

function _presetCard(value, icon, label, desc, isRecommended = false) {
  const recBadge = isRecommended
    ? ` <span class="compress-preset__rec" aria-label="${t('cmp_recommended')}">⭐</span>`
    : '';
  return `
    <label class="compress-preset ${_preset === value ? 'j2p-chip--active' : ''}" data-preset="${value}">
      <input type="radio" name="compressPreset" value="${value}" ${_preset === value ? 'checked' : ''}>
      <span class="compress-preset__icon" aria-hidden="true">${icon}</span>
      <span class="compress-preset__label">${label}${recBadge}</span>
      <span class="compress-preset__desc">${desc}</span>
    </label>
  `;
}

function _dpiRow() {
  if (_preset === 'low' || _preset === 'screen') return '';
  const opts = [
    { value: 96,   label: t('cmp_dpi_email'),    hint: t('cmp_dpi_email_hint') },
    { value: 150,  label: t('cmp_dpi_web'),      hint: t('cmp_dpi_web_hint') },
    { value: null, label: t('cmp_dpi_original'), hint: t('cmp_dpi_original_hint') },
  ];
  return `
    <div class="compress-dpi" role="group" aria-label="${t('cmp_dpi_resolution_label')}">
      <span class="compress-dpi__label">${t('cmp_dpi_resolution_label')}</span>
      <div class="compress-dpi__chips">
        ${opts.map(o => `
          <label class="compress-dpi__chip ${_targetDpi === o.value ? 'active' : ''}" data-dpi="${o.value ?? 'null'}">
            <input type="radio" name="compressDpi" value="${o.value ?? 'null'}" ${_targetDpi === o.value ? 'checked' : ''}>
            <span>${o.label}</span>
            <span class="compress-dpi__hint">${o.hint}</span>
          </label>`).join('')}
      </div>
    </div>`;
}

// ── Events ─────────────────────────────────────────────────────

function _bindEvents() {
  bindWmRemove();
  if (_eventsBound) return;
  _eventsBound = true;

  id('compressOptions').addEventListener('change', e => {
    if (e.target.name === 'compressPreset') {
      _preset             = e.target.value;
      _presetAutoSelected = true; // user explicitly chose — don't override on next scan
      _presetFromScan     = false;
      document.querySelectorAll('.compress-preset').forEach(el => {
        el.classList.toggle('j2p-chip--active', el.dataset.preset === _preset);
      });
      // preserveText only has effect on High preset — dim the label otherwise
      const preserveLabel = document.querySelector('.compress-preserve');
      if (preserveLabel) {
        preserveLabel.classList.toggle('compress-preserve--inactive', _preset !== 'high' && _preset !== 'screen');
      }
      // Apply preset quality default and sync slider
      const qualityRow  = id('qualityRow');
      const qualityNote = id('compressQualityNote');
      if (_preset === 'low' || _preset === 'screen') {   // screen: the validated settings only
        if (qualityRow)  qualityRow.style.display  = 'none';
        if (qualityNote) qualityNote.style.display = 'none';
      } else {
        _quality = _qualityDefaults[_preset] ?? 82;
        if (qualityRow) {
          qualityRow.style.display = '';
          const slider = id('qualitySlider');
          if (slider) slider.value = _quality;
          const val = id('qualityVal');
          if (val) val.textContent = `${_quality}%`;
        }
        if (qualityNote) qualityNote.style.display = '';
      }

      // Apply preset DPI default and update DPI row visibility
      _targetDpi = _dpiDefaults[_preset] ?? null;
      const dpiRow = document.querySelector('.compress-dpi');
      if (_preset === 'low' || _preset === 'screen') {
        if (dpiRow) dpiRow.style.display = 'none';
      } else {
        if (dpiRow) {
          dpiRow.style.display = '';
          dpiRow.querySelectorAll('.compress-dpi__chip').forEach(chip => {
            const val = chip.dataset.dpi === 'null' ? null : Number(chip.dataset.dpi);
            chip.classList.toggle('active', val === _targetDpi);
          });
          const matchingInput = dpiRow.querySelector(`input[value="${_targetDpi ?? 'null'}"]`);
          if (matchingInput) matchingInput.checked = true;
        }
      }
    }
    if (e.target.name === 'compressDpi') {
      const raw = e.target.value;
      _targetDpi = raw === 'null' ? null : Number(raw);
      document.querySelectorAll('.compress-dpi__chip').forEach(chip => {
        const val = chip.dataset.dpi === 'null' ? null : Number(chip.dataset.dpi);
        chip.classList.toggle('active', val === _targetDpi);
      });
    }
    if (e.target.id === 'preserveTextCheck') {
      _preserveText = e.target.checked;
    }
    // Unchecking forgets immediately — saving itself happens centrally in
    // app.js (_maybeSavePreset) right before processing starts, once the
    // final settings are known.
    if (e.target.id === 'compressRememberCheck' && !e.target.checked) {
      clearPreset('compress');
    }
    _syncDpiNote();   // preset, resolution or target size may have changed
  });

  // Slider needs 'input' (fires while dragging), not 'change' (fires on release only)
  id('compressOptions').addEventListener('click', e => {
    // a mode card — even the one already chosen — means "by the mode"
    if (e.target.closest('.compress-preset')) _setTargetOn(false);
    const step = e.target.closest('.compress-target__step');
    if (!step) return;
    if (Date.now() - _holdEndedAt < 500) return;   // a hold already stepped; its closing click doesn't
    _stepTarget(Number(step.dataset.step), 1);
  });

  // Held down, − / + keep stepping, five times larger after ~1.5 s: going
  // from 5.2 MB to 2 MB took 32 presses, and 24 people pressed fast and
  // often in the first half day (Rage Clicks, 2026-11-24)
  id('compressOptions').addEventListener('pointerdown', e => {
    const step = e.target.closest('.compress-target__step');
    if (!step || e.button !== 0) return;
    _stopHold();
    _heldSteps = 0;
    _holdTimer = setTimeout(function repeat() {
      _heldSteps++;
      _stepTarget(Number(step.dataset.step), _heldSteps > 15 ? 5 : 1);
      _holdTimer = setTimeout(repeat, 90);
    }, 400);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    id('compressOptions').addEventListener(type, e => { if (e.target.closest?.('.compress-target__step')) _stopHold(); });
  }

  id('compressOptions').addEventListener('input', e => {
    if (e.target.id === 'compressTargetValue') { _setTargetOn(true); _readTypedTarget(); _updateTimeEstimate(); }
    if (e.target.id === 'qualitySlider') {
      _quality = Number(e.target.value);
      const val = id('qualityVal');
      if (val) val.textContent = `${_quality}%`;
    }
  });
}

// ── Email mode ─────────────────────────────────────────────────
// Dedicated init/hide/verdict for the /compress-pdf-for-email/ page.
// Uses the same #compressOptions container and renderWorkerScanReport.
// getParams is fixed (no user controls) — always Maximum+96DPI+60%.

/**
 * Инициализирует email-режим сжатия: фиксированные настройки, нет слайдеров.
 * Scan запускается в worker (как Phase 0 handleCompress) — без ограничения по размеру.
 * @param {File} file
 */
export function initCompressEmailOptions(file) {
  const container = id('compressOptions');
  if (!container) return;
  container.style.display = 'block';

  // Email mode's getParams (toolRegistrations.js) hardcodes targetDpi: 96 —
  // but _targetDpi defaults to 150 and is normally only changed by the DPI
  // chip/preset radio controls in the full compress panel, which email mode
  // never renders. Left at 150, renderWorkerScanReport()'s shared scan
  // banner (called for both 'compress' and 'compress-email' from app.js)
  // showed "→ will downsample to 150 DPI" directly above a "96 DPI" line
  // from the email-locked notice below — a real on-page contradiction for
  // any scanned PDF with medianDpi > 150. Sync it here so the banner always
  // reports the DPI email mode actually uses.
  _targetDpi = 96;

  if (file.size > maxFileMb('compress') * 1024 * 1024) {
    container.innerHTML = `
      <div class="compress-info">
        <span class="compress-info__name" title="${_esc(file.name)}">${_esc(_truncName(file.name))}</span>
        <span class="compress-info__dot" aria-hidden="true">·</span>
        <span class="compress-info__meta">${fmtSize(file.size)}</span>
      </div>
      <div class="compress-scan compress-scan--warn" role="alert">
        ${t('cmp_file_too_large', { max: maxFileMb('compress') })}
      </div>`;
    return;
  }

  _lastScan = null;

  container.innerHTML = `
    <div class="compress-info">
      <span class="compress-info__name" title="${_esc(file.name)}">${_esc(_truncName(file.name))}</span>
      <span class="compress-info__dot" aria-hidden="true">·</span>
      <span class="compress-info__meta">${fmtSize(file.size)}</span>
    </div>

    <div class="compress-scan compress-scan--info" id="compressScanBanner" role="status">
      🔍 ${t('compress_placeholder')}
    </div>

    <div class="compress-scan compress-scan--info" role="status" style="margin-top:8px">
      ${t('cmp_email_locked')}
    </div>
  `;
}

/** Скрывает email-панель — сбрасывает весь shared state как hideCompressOptions */
export function hideCompressEmailOptions() {
  const container = id('compressOptions');
  if (!container) return;
  container.style.display = 'none';
  container.innerHTML     = '';
  _preset             = 'medium';
  _preserveText       = true;
  _targetDpi          = 150;
  _quality            = 82;
  _targetBytes       = null;
  _targetOn          = false;
  _lastScan           = null;
  _presetAutoSelected = false;
  _presetFromScan     = false;
}

/**
 * Показывает email-вердикт под compression report.
 * Вставляется после renderCompressionReport() в onSuccess.
 * @param {number} compressedSize — bytes
 */
export function renderEmailVerdict(compressedSize) {
  id('emailVerdict')?.remove();

  // Gmail's 25MB and Outlook's 20MB caps apply to the email-encoded size, not
  // the raw file — mail clients base64-encode attachments before sending,
  // which inflates size by 4/3 (confirmed by Google's own support docs at
  // support.google.com/mail/answer/6584). Comparing raw bytes directly
  // against 20/25MB let files as large as ~24.9MB show a green "fits Gmail"
  // verdict that would actually encode to ~33MB and get silently converted
  // to a Drive link instead of attaching directly. Dividing the provider
  // limits by 4/3 gives the raw-file size that's actually safe.
  const mb           = compressedSize / (1024 * 1024);
  const outlookSafeMb = 20 * 3 / 4; // 15
  const gmailSafeMb   = 25 * 3 / 4; // 18.75
  let cls, msg;

  if (mb < outlookSafeMb) {
    cls = 'compress-scan--found';
    msg = t('cmp_email_ok', { size: fmtSize(compressedSize) });
  } else if (mb < gmailSafeMb) {
    cls = 'compress-scan--warn';
    msg = t('cmp_email_warn_outlook', { size: fmtSize(compressedSize) });
  } else {
    cls = 'compress-scan--warn';
    msg = t('cmp_email_warn_gmail', { size: fmtSize(compressedSize), href: _splitHref() });
  }

  const div = document.createElement('div');
  div.id        = 'emailVerdict';
  div.className = `compress-scan ${cls}`;
  div.setAttribute('role', 'status');
  div.style.marginTop = '12px';
  div.innerHTML = msg;

  id('compressReport')?.insertAdjacentElement('afterend', div)
    || id('successDesc')?.insertAdjacentElement('afterend', div);
}

// ── Helpers ────────────────────────────────────────────────────

function _truncName(name) {
  return name.length > 35 ? name.slice(0, 32) + '…' : name;
}

function _esc(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}
