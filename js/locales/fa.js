// SPDX-License-Identifier: AGPL-3.0-only
// Persian/Farsi (fa) UI strings — loaded before app.js on /fa/ pages.
// Sets window.PDFREE_LOCALE which i18n.js merges over EN defaults.
//
// SCOPED, not exhaustive — same pattern as js/locales/zh-CN.js: this is a
// deliberately small subset covering only the strings the Merge tool's
// interactive flow actually renders (file processing, success/download,
// errors, and merge's own bookmark/blank-page options). fa currently has
// exactly one dedicated tool page (/fa/edgham-pdf/, no homepage). Every key
// NOT listed here gracefully falls back to English via i18n.js's
// `{ ...EN, ...PDFREE_LOCALE }` merge — intentional, not a gap to "finish"
// without a real signal to justify it.
window.PDFREE_LOCALE = {
  p2e_mode_hint: "جدول‌های شناسایی‌شده در برگه‌های جداگانهٔ اکسل قرار می‌گیرند. سایر متن استخراج‌شده در برگهٔ «Text» قرار می‌گیرد.",
  p2e_ocr_hint: "در صفحه‌های بررسی‌شده متن قابل استخراجی پیدا نشد. ",
  p2e_image_pages: "تصاویر بزرگ در صفحه‌های {pages} ممکن است داده‌هایی داشته باشند که در Excel نیامده‌اند. این صفحه‌ها را بررسی کنید و در صورت نیاز از OCR استفاده کنید.",
  p2e_skipped_pages: "صفحه‌های بدون متن قابل استخراج رد شدند: {pages}.",
  p2e_ocr_scans: "اجرای OCR روی صفحه‌های اسکن‌شده",
  p2e_number_format: "جداکنندهٔ اعشار",
  p2e_number_auto: "خودکار",
  p2e_preview_meta: "{n} ردیف · صفحه‌های PDF ‏{pages}",
  wait_processing:     '⏳ لطفاً تا پایان پردازش صبر کنید',
  done_time:           '⚡ در {time} ثانیه انجام شد — پردازش محلی، چیزی آپلود نشد',
  done_no_time:        '⚡ پردازش محلی انجام شد — فایل هرگز از دستگاه شما خارج نشد',
  saved_device:        '✓ روی دستگاه ذخیره شد',
  process_again:       '↺ پردازش دوباره',
  download_again:      '⬇ دانلود دوباره',
  auto_download_hint:  '⬇ دانلود {filename} آغاز شد',
  download_toast:      '📥 در حال دانلود {filename}…',
  single_file_only:    'این ابزار هر بار فقط یک فایل را پردازش می‌کند. لطفاً ابتدا فایل فعلی را حذف کنید.',
  invalid_pdf:         'لطفاً یک فایل PDF انتخاب کنید — برنامه فایل‌ها را باز کنید، نه عکس‌ها یا دوربین',
  drop_mobile_hint:    'برنامه فایل‌ها را باز کنید و یک PDF انتخاب کنید — نه عکس‌ها یا دوربین',
  not_valid_pdf:       '⚠️ «{name}» یک فایل PDF معتبر نیست',

  merge_bookmarks_title:    'ایجاد بوکمارک',
  merge_bookmarks_subtitle: 'برای هر فایل یک بوکمارک (نشانک) اضافه کنید تا بتوانید به‌سرعت در PDF ادغام‌شده جابه‌جا شوید.',
  merge_blank_pages_title:  'درج صفحات خالی',
  merge_blank_pages_none:   'هیچ‌کدام',
  merge_blank_pages_always: 'همیشه',
  merge_blank_pages_odd:    'وقتی تعداد صفحات فرد است',

  p2p_mode_text_hint: "📝 متن خوانا روی عکس‌ها، نمودارها و خطوط جدول به کادرهای قابل ویرایش تبدیل می‌شود. متن ناخوانا در تصویر اصلی می‌ماند و نتیجه این موضوع را اعلام می‌کند. متن اسکن‌شده با OCR خوانده می‌شود.",
  p2p_preserved_text: "بخشی از متن در {n} اسلاید به‌صورت تصویر اصلی حفظ شد، چون نویسه‌های آن قابل خواندن نبودند. این بخش از متن قابل ویرایش نیست.",
  nup_open_result: "باز کردن PDF برای بررسی و چاپ",
  nup_sheet: "برگ {n} از {total}",
  nup_sheet_previous: "برگ قبلی",
  nup_sheet_next: "برگ بعدی",
  nup_preview_open: "بزرگ‌نمایی پیش‌نمایش",
  nup_preview_failed: "پیش‌نمایش بعضی صفحه‌ها ممکن نشد. پیش از چاپ دوباره تلاش کنید.",
  nup_print_hint: "صفحه‌ها چیده شده‌اند: در هر برگ یک صفحه PDF را با اندازه واقعی (۱۰۰٪) چاپ کنید.",
  nup_preview_alt: "پیش‌نمایش برگ",
};
