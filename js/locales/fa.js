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
  merge_rotate_file_label: "چرخاندن فایل",
  merge_pages_show: "چرخاندن صفحه‌ها",
  merge_open_rotate: "باز کردن در ابزار چرخاندن PDF",
  imagec_progress: "در حال تبدیل تصویر {current} از {total}…",
  imagec_result: "تصاویر تبدیل‌شده: {count} · {format} · {size}",
  imagec_decode: "باز کردن {name} ممکن نشد. نسخهٔ دیگری را امتحان کنید.",
  imagec_pixels: "{name} از حد ۳۲ مگاپیکسل بیشتر است.",
  imagec_browser: "این مرورگر از تبدیل تصویر پشتیبانی نمی‌کند. نسخه‌ای جدیدتر را امتحان کنید.",
  imagec_encoder: "مرورگر نمی‌تواند {format} صادر کند. قالب دیگری را انتخاب کنید.",
  imagec_webp_unsupported: 'در این مرورگر پشتیبانی نمی\u200cشود',
  imagec_timeout: "مهلت تبدیل تمام شد. تصویر کوچک‌تری را امتحان کنید.",
  imagec_cta: "تبدیل تصاویر",
  imagec_target_label: "حداکثر حجم هر تصویر",
  imagec_target_off: "بدون محدودیت",
  imagec_target_custom: "حد دلخواه (KB)",
  imagec_target_png: "برای رسیدن به حد حجم، ابعاد پیکسلی PNG کاهش می‌یابد.",
  imagec_target_invalid: "عدد صحیحی از ۱ تا {max} KB وارد کنید.",
  imagec_target_miss: "حجم {name} به {target} نرسید. کمترین نتیجه {size} با ابعاد {width} × {height} پیکسل است. حد بالاتری بگذارید یا قالب دیگری را انتخاب کنید.",
  imagec_dpi_keep: "منبع",
  imagec_dpi_custom: "DPI دلخواه",
  imagec_dpi_webp: "DPI در JPG و PNG ذخیره می‌شود.",
  imagec_dpi_invalid: "عدد صحیحی از ۱ تا {max} DPI وارد کنید.",
  imagec_dimensions: "ابعاد تصویر",
  imagec_dimensions_keep: "منبع",
  imagec_width: "عرض ({unit})",
  imagec_height: "ارتفاع ({unit})",
  imagec_dimensions_fit: "تصویر بدون بزرگ‌نمایی جا می‌گیرد و در صورت نیاز حاشیه می‌گیرد.",
  imagec_dimensions_dpi: "برای تعیین اندازه بر حسب سانتی‌متر یا میلی‌متر، DPI را انتخاب کنید.",
  imagec_dimensions_invalid: "عرض و ارتفاعی بزرگ‌تر از صفر وارد کنید.",
  imagec_dimensions_limit: "ابعاد خواسته‌شده از ۳۲ مگاپیکسل بیش‌تر است.",
  imagec_target_exact_miss: "حجم {name} در {width} × {height} پیکسل به {target} نرسید. کمترین نتیجه {size} بود. ابعاد کوچک‌تر، حد بالاتر یا قالب دیگری را امتحان کنید.",
  merge_file_order: "ترتیب فایل‌ها",
  merge_move_file_up: "انتقال {name} به بالا",
  merge_move_file_down: "انتقال {name} به پایین",
  merge_file_position: "{name} اکنون در جایگاه {position} از {total} است.",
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
};
