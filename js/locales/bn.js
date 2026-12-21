// SPDX-License-Identifier: AGPL-3.0-only
// Bengali (bn) UI strings — loaded before app.js on /bn/ pages.
// Sets window.PDFREE_LOCALE which i18n.js merges over EN defaults.
//
// SCOPED, not exhaustive — same pattern as js/locales/zh-CN.js: this is a
// deliberately small subset covering only the strings the Merge tool's
// interactive flow actually renders (file processing, success/download,
// errors, and merge's own bookmark/blank-page options). bn currently has
// exactly one dedicated tool page (/bn/ekotrikoron-pdf/, no homepage).
// Every key NOT listed here gracefully falls back to English via
// i18n.js's `{ ...EN, ...PDFREE_LOCALE }` merge — intentional, not a gap
// to "finish" without a real signal to justify it.
window.PDFREE_LOCALE = {
  merge_rotate_file_label: "ফাইল ঘোরান",
  merge_pages_show: "পৃষ্ঠা ঘোরান",
  merge_open_rotate: "PDF ঘোরানোর টুলে খুলুন",
  imagec_progress: "ছবি রূপান্তর হচ্ছে {current}/{total}…",
  imagec_result: "রূপান্তরিত ছবি: {count} · {format} · {size}",
  imagec_decode: "{name} খোলা যায়নি। অন্য কপি চেষ্টা করুন।",
  imagec_pixels: "{name} ৩২ মেগাপিক্সেলের সীমা ছাড়িয়েছে।",
  imagec_browser: "এই ব্রাউজারে ছবি রূপান্তর করা যায় না। নতুন সংস্করণ ব্যবহার করুন।",
  imagec_encoder: "এই ব্রাউজার {format} রপ্তানি করতে পারে না। অন্য ফরম্যাট বেছে নিন।",
  imagec_webp_unsupported: 'এই ব্রাউজারে সমর্থিত নয়',
  imagec_timeout: "রূপান্তরের সময় শেষ। ছোট ছবি চেষ্টা করুন।",
  imagec_cta: "ছবি রূপান্তর",
  imagec_target_label: "প্রতি ছবির সর্বোচ্চ ফাইলের আকার",
  imagec_target_off: "সীমা নেই",
  imagec_target_custom: "নিজের সীমা (KB)",
  imagec_target_png: "সীমা মানতে PNG-এর পিক্সেল মাপ কমানো হয়।",
  imagec_target_invalid: "১ থেকে {max} KB পর্যন্ত একটি পূর্ণসংখ্যা লিখুন।",
  imagec_target_miss: "{name} ফাইলটি {target}-এর মধ্যে আনা যায়নি। {width} × {height} পিক্সেলে সবচেয়ে ছোট ফল {size}। বেশি সীমা বা অন্য ফরম্যাট বেছে নিন।",
  imagec_dpi_keep: "মূল",
  imagec_dpi_custom: "নিজের DPI",
  imagec_dpi_webp: "JPG ও PNG-তে DPI সংরক্ষিত হয়।",
  imagec_dpi_invalid: "১ থেকে {max} DPI পর্যন্ত একটি পূর্ণসংখ্যা লিখুন।",
  imagec_dimensions: "ছবির মাপ",
  imagec_dimensions_keep: "মূল",
  imagec_width: "প্রস্থ ({unit})",
  imagec_height: "উচ্চতা ({unit})",
  imagec_dimensions_fit: "ছবি বড় না করে মাপের ভেতরে রাখা হয়। প্রয়োজনে চারপাশে ফাঁকা জায়গা থাকে।",
  imagec_dimensions_dpi: "সেমি বা মিমিতে মাপ নির্ধারণ করতে DPI নির্বাচন করুন।",
  imagec_dimensions_invalid: "শূন্যের চেয়ে বেশি প্রস্থ ও উচ্চতা লিখুন।",
  imagec_dimensions_limit: "নির্ধারিত মাপ ৩২ মেগাপিক্সেল ছাড়িয়ে গেছে।",
  imagec_target_exact_miss: "{width} × {height} পিক্সেলে {name} ফাইলটি {target}-এর মধ্যে আনা যায়নি। সবচেয়ে ছোট ফল {size}। ছোট মাপ, বেশি সীমা বা অন্য ফরম্যাট বেছে নিন।",
  merge_file_order: "ফাইলের ক্রম",
  merge_move_file_up: "{name} উপরে সরান",
  merge_move_file_down: "{name} নিচে সরান",
  merge_file_position: "{name} এখন {total}টির মধ্যে {position} নম্বরে।",
  p2e_mode_hint: "শনাক্ত করা টেবিলগুলো আলাদা Excel শিটে রাখা হয়। অন্য উদ্ধার করা লেখা «Text» শিটে থাকে।",
  p2e_ocr_hint: "পরীক্ষা করা পৃষ্ঠাগুলোতে বের করার মতো লেখা পাওয়া যায়নি। ",
  p2e_image_pages: "{pages} পৃষ্ঠার বড় ছবিতে এমন তথ্য থাকতে পারে যা Excel-এ আসেনি। পৃষ্ঠাগুলো পরীক্ষা করুন এবং প্রয়োজনে OCR ব্যবহার করুন।",
  p2e_skipped_pages: "বের করার মতো লেখা না থাকায় এই পৃষ্ঠাগুলো বাদ গেছে: {pages}।",
  p2e_ocr_scans: "স্ক্যান করা পৃষ্ঠায় OCR চালান",
  p2e_number_format: "দশমিক বিভাজক",
  p2e_number_auto: "স্বয়ংক্রিয়",
  p2e_preview_meta: "{n} সারি · PDF পৃষ্ঠা {pages}",
  wait_processing:     '⏳ প্রক্রিয়াকরণ শেষ হওয়া পর্যন্ত অপেক্ষা করুন',
  done_time:           '⚡ {time} সেকেন্ডে সম্পন্ন হয়েছে — স্থানীয় প্রক্রিয়াকরণ, কিছুই আপলোড করা হয়নি',
  done_no_time:        '⚡ স্থানীয় প্রক্রিয়াকরণ সম্পন্ন হয়েছে — ফাইল কখনও আপনার ডিভাইস ছেড়ে যায়নি',
  saved_device:        '✓ ডিভাইসে সংরক্ষিত হয়েছে',
  process_again:       '↺ আবার প্রক্রিয়া করুন',
  download_again:      '⬇ আবার ডাউনলোড করুন',
  auto_download_hint:  '⬇ {filename} ডাউনলোড শুরু হয়েছে',
  download_toast:      '📥 {filename} ডাউনলোড হচ্ছে…',
  single_file_only:    'এই টুলটি একবারে শুধুমাত্র একটি ফাইল প্রক্রিয়া করে। অনুগ্রহ করে প্রথমে বর্তমান ফাইলটি সরিয়ে ফেলুন।',
  invalid_pdf:         'অনুগ্রহ করে একটি PDF ফাইল নির্বাচন করুন — আপনার ফাইলস অ্যাপ খুলুন, ছবি বা ক্যামেরা নয়',
  drop_mobile_hint:    'আপনার ফাইলস অ্যাপ খুলুন এবং একটি PDF নির্বাচন করুন — ছবি বা ক্যামেরা নয়',
  not_valid_pdf:       '⚠️ "{name}" একটি বৈধ PDF ফাইল নয়',

  merge_bookmarks_title:    'বুকমার্ক তৈরি করুন',
  merge_bookmarks_subtitle: 'প্রতিটি ফাইলের জন্য একটি নামযুক্ত বুকমার্ক যোগ করুন যাতে আপনি একত্রিত PDF-এর মধ্যে দ্রুত নেভিগেট করতে পারেন।',
  merge_blank_pages_title:  'খালি পৃষ্ঠা যোগ করুন',
  merge_blank_pages_none:   'কোনোটিই না',
  merge_blank_pages_always: 'সবসময়',
  merge_blank_pages_odd:    'যখন পৃষ্ঠার সংখ্যা বিজোড়',

  p2p_mode_text_hint: "📝 পড়া যায় এমন লেখা ছবি, চার্ট ও টেবিলের রেখার ওপর সম্পাদনাযোগ্য বক্সে থাকে। অপাঠ্য লেখা মূল ছবিতে রাখা হয় এবং ফলাফলে তা জানানো হয়। স্ক্যান করা লেখা OCR দিয়ে পড়া হয়।",
  p2p_preserved_text: "{n}টি স্লাইডের কিছু লেখার অক্ষর পড়া যায়নি বলে মূল পাতার ছবিতে রাখা হয়েছে। ওই লেখা সম্পাদনা করা যাবে না।",
};
