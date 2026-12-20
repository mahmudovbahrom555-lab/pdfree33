// SPDX-License-Identifier: AGPL-3.0-only
// Urdu (ur) UI strings — loaded before app.js on /ur/ pages.
// Sets window.PDFREE_LOCALE which i18n.js merges over EN defaults.
//
// SCOPED, not exhaustive — same pattern as js/locales/zh-CN.js: this is a
// deliberately small subset covering only the strings the Merge tool's
// interactive flow actually renders (file processing, success/download,
// errors, and merge's own bookmark/blank-page options). ur currently has
// exactly one dedicated tool page (/ur/zam-pdf/, no homepage). Every key
// NOT listed here gracefully falls back to English via i18n.js's
// `{ ...EN, ...PDFREE_LOCALE }` merge — intentional, not a gap to "finish"
// without a real signal to justify it.
window.PDFREE_LOCALE = {
  merge_rotate_file_label: "فائل گھمائیں",
  merge_pages_show: "صفحات گھمائیں",
  merge_open_rotate: "PDF گھمانے کے ٹول میں کھولیں",
  imagec_progress: "تصویر {current} از {total} تبدیل ہو رہی ہے…",
  imagec_result: "تبدیل شدہ تصاویر: {count} · {format} · {size}",
  imagec_decode: "{name} کھولی نہیں جا سکی۔ دوسری کاپی آزمائیں۔",
  imagec_pixels: "{name} بتیس میگا پکسل کی حد سے بڑی ہے۔",
  imagec_browser: "یہ براؤزر تصاویر تبدیل نہیں کر سکتا۔ تازہ ورژن آزمائیں۔",
  imagec_encoder: "براؤزر {format} میں محفوظ نہیں کر سکتا۔ کوئی اور فارمیٹ چنیں۔",
  imagec_webp_unsupported: 'اس براؤزر میں تعاون یافتہ نہیں',
  imagec_timeout: "تبدیلی کا وقت ختم ہو گیا۔ چھوٹی تصویر آزمائیں۔",
  imagec_cta: "تصاویر تبدیل کریں",
  imagec_target_label: "فی تصویر زیادہ سے زیادہ فائل سائز",
  imagec_target_off: "کوئی حد نہیں",
  imagec_target_custom: "حسب ضرورت حد (KB)",
  imagec_target_png: "PNG کو حد کے اندر لانے کے لیے پکسل کی پیمائش کم کی جاتی ہے۔",
  imagec_target_invalid: "1 سے {max} KB تک پورا عدد درج کریں۔",
  imagec_target_miss: "{name} کو {target} کے اندر نہیں لایا جا سکا۔ سب سے چھوٹا نتیجہ {width} × {height} پکسل پر {size} ہے۔ بڑی حد یا دوسرا فارمیٹ منتخب کریں۔",
  imagec_dpi_keep: "اصل",
  imagec_dpi_custom: "حسب ضرورت DPI",
  imagec_dpi_webp: "DPI کو JPG اور PNG میں محفوظ کیا جاتا ہے۔",
  imagec_dpi_invalid: "1 سے {max} DPI تک پورا عدد درج کریں۔",
  imagec_dimensions: "تصویر کی پیمائش",
  imagec_dimensions_keep: "اصل",
  imagec_width: "چوڑائی ({unit})",
  imagec_height: "اونچائی ({unit})",
  imagec_dimensions_fit: "تصویر کو بڑا کیے بغیر دی گئی جگہ میں رکھا جاتا ہے۔ ضرورت پر حاشیہ لگایا جاتا ہے۔",
  imagec_dimensions_dpi: "سینٹی میٹر یا ملی میٹر میں پیمائش مقرر کرنے کے لیے DPI منتخب کریں۔",
  imagec_dimensions_invalid: "صفر سے زیادہ چوڑائی اور اونچائی درج کریں۔",
  imagec_dimensions_limit: "درخواست کی گئی پیمائش 32 میگاپکسل سے زیادہ ہے۔",
  imagec_target_exact_miss: "{name} کو {width} × {height} پکسل میں {target} کے اندر نہیں لایا جا سکا۔ سب سے چھوٹا نتیجہ {size} ہے۔ چھوٹی پیمائش، بڑی حد یا دوسرا فارمیٹ آزمائیں۔",
  merge_file_order: "فائلوں کی ترتیب",
  merge_move_file_up: "{name} کو اوپر منتقل کریں",
  merge_move_file_down: "{name} کو نیچے منتقل کریں",
  merge_file_position: "{name} اب {total} میں سے {position} ویں جگہ پر ہے۔",
  p2e_mode_hint: "شناخت شدہ جدولیں الگ Excel شیٹس میں جاتی ہیں۔ باقی اخذ شدہ متن «Text» شیٹ میں جاتا ہے۔",
  p2e_ocr_hint: "جانچے گئے صفحات پر اخذ کرنے کے قابل متن نہیں ملا۔ ",
  p2e_image_pages: "صفحات {pages} کی بڑی تصاویر میں ایسا ڈیٹا ہو سکتا ہے جو Excel میں شامل نہیں ہوا۔ ان صفحات کو دیکھیں اور ضرورت ہو تو OCR استعمال کریں۔",
  p2e_skipped_pages: "اخذ کرنے کے قابل متن کے بغیر صفحات چھوڑ دیے گئے: {pages}۔",
  p2e_ocr_scans: "اسکین شدہ صفحات پر OCR چلائیں",
  p2e_number_format: "اعشاری جداکار",
  p2e_number_auto: "خودکار",
  p2e_preview_meta: "{n} قطاریں · PDF صفحات {pages}",
  wait_processing:     '⏳ براہ کرم پروسیسنگ مکمل ہونے تک انتظار کریں',
  done_time:           '⚡ {time} سیکنڈ میں مکمل ہوا — مقامی کارروائی، کچھ بھی اپلوڈ نہیں ہوا',
  done_no_time:        '⚡ مقامی کارروائی مکمل ہوئی — فائل کبھی بھی آپ کے آلے سے باہر نہیں گئی',
  saved_device:        '✓ آلے پر محفوظ ہو گیا',
  process_again:       '↺ دوبارہ کارروائی کریں',
  download_again:      '⬇ دوبارہ ڈاؤن لوڈ کریں',
  auto_download_hint:  '⬇ {filename} کی ڈاؤن لوڈ شروع ہو گئی',
  download_toast:      '📥 {filename} ڈاؤن لوڈ ہو رہی ہے…',
  single_file_only:    'یہ ٹول ایک وقت میں صرف ایک فائل پر کارروائی کرتا ہے۔ براہ کرم پہلے موجودہ فائل کو ہٹا دیں۔',
  invalid_pdf:         'براہ کرم ایک PDF فائل منتخب کریں — اپنی فائلز ایپ کھولیں، تصاویر یا کیمرہ نہیں',
  drop_mobile_hint:    'اپنی فائلز ایپ کھولیں اور ایک PDF منتخب کریں — تصاویر یا کیمرہ نہیں',
  not_valid_pdf:       '⚠️ "{name}" ایک درست PDF فائل نہیں ہے',

  merge_bookmarks_title:    'بک مارکس بنائیں',
  merge_bookmarks_subtitle: 'ہر فائل کے لیے ایک نامزد بک مارک شامل کریں تاکہ آپ ضم شدہ PDF کے اندر تیزی سے نیویگیٹ کر سکیں۔',
  merge_blank_pages_title:  'خالی صفحات شامل کریں',
  merge_blank_pages_none:   'کوئی نہیں',
  merge_blank_pages_always: 'ہمیشہ',
  merge_blank_pages_odd:    'جب صفحات کی تعداد طاق ہو',

  p2p_mode_text_hint: "📝 قابلِ مطالعہ متن تصاویر، چارٹس اور جدول کی لکیروں کے اوپر قابلِ ترمیم خانوں میں بدلتا ہے۔ ناقابلِ مطالعہ متن اصل تصویر میں رہتا ہے اور نتیجے میں اس کی اطلاع دی جاتی ہے۔ اسکین شدہ متن OCR سے پڑھا جاتا ہے۔",
  p2p_preserved_text: "{n} سلائیڈز پر کچھ متن اصل صفحے کی تصویر میں محفوظ رکھا گیا کیونکہ اس کے حروف پڑھے نہیں جا سکے۔ اس متن میں ترمیم نہیں کی جا سکتی۔",
};
