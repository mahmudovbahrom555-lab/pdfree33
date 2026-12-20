// SPDX-License-Identifier: AGPL-3.0-only
// Hebrew (he) UI strings — loaded before app.js on /he/ pages.
// Sets window.PDFREE_LOCALE which i18n.js merges over EN defaults.
//
// SCOPED, not exhaustive — same pattern as js/locales/zh-CN.js: this is a
// deliberately small subset covering only the strings the Merge tool's
// interactive flow actually renders (file processing, success/download,
// errors, and merge's own bookmark/blank-page options). he currently has
// exactly one dedicated tool page (/he/mizug-pdf/, no homepage). Every key
// NOT listed here gracefully falls back to English via i18n.js's
// `{ ...EN, ...PDFREE_LOCALE }` merge — intentional, not a gap to "finish"
// without a real signal to justify it.
window.PDFREE_LOCALE = {
  merge_rotate_file_label: "סיבוב קובץ",
  merge_pages_show: "סיבוב עמודים",
  merge_open_rotate: "פתיחה בכלי סיבוב PDF",
  imagec_progress: "ממיר תמונה {current} מתוך {total}…",
  imagec_result: "תמונות שהומרו: {count} · {format} · {size}",
  imagec_decode: "לא ניתן לפתוח את {name}. נסו עותק אחר.",
  imagec_pixels: "{name} חורג ממגבלת 32 מגה־פיקסל.",
  imagec_browser: "הדפדפן הזה אינו תומך בהמרה כאן. נסו גרסה עדכנית.",
  imagec_encoder: "לא ניתן לייצא {format} בדפדפן הזה. בחרו פורמט אחר.",
  imagec_webp_unsupported: 'לא נתמך בדפדפן זה',
  imagec_timeout: "תם הזמן שהוקצב להמרה. נסו תמונה קטנה יותר.",
  imagec_cta: "המרת תמונות",
  imagec_target_label: "גודל קובץ מרבי לתמונה",
  imagec_target_off: "ללא הגבלה",
  imagec_target_custom: "מגבלה מותאמת (KB)",
  imagec_target_png: "כדי לעמוד במגבלה, מידות הפיקסלים של PNG מוקטנות.",
  imagec_target_invalid: "יש להזין מספר שלם בין 1 ל־{max} KB.",
  imagec_target_miss: "לא ניתן להקטין את {name} עד {target}. התוצאה הקטנה ביותר היא {size} במידות {width} × {height} פיקסלים. יש להגדיל את המגבלה או לבחור פורמט אחר.",
  imagec_dpi_keep: "מקורי",
  imagec_dpi_custom: "DPI מותאם",
  imagec_dpi_webp: "DPI נשמר בקובצי JPG ו־PNG.",
  imagec_dpi_invalid: "יש להזין מספר שלם בין 1 ל־{max} DPI.",
  imagec_dimensions: "מידות התמונה",
  imagec_dimensions_keep: "מקוריות",
  imagec_width: "רוחב ({unit})",
  imagec_height: "גובה ({unit})",
  imagec_dimensions_fit: "התמונה מותאמת ללא הגדלה, עם שוליים לפי הצורך.",
  imagec_dimensions_dpi: "יש לבחור DPI כדי להגדיר מידות בסנטימטרים או במילימטרים.",
  imagec_dimensions_invalid: "יש להזין רוחב וגובה גדולים מאפס.",
  imagec_dimensions_limit: "המידות המבוקשות חורגות מ־32 מגה־פיקסל.",
  imagec_target_exact_miss: "{name} לא הגיע ל־{target} ב־{width} × {height} פיקסלים. התוצאה הקטנה ביותר היא {size}. יש לנסות מידות קטנות יותר, מגבלה גבוהה יותר או פורמט אחר.",
  merge_file_order: "סדר הקבצים",
  merge_move_file_up: "העברת {name} למעלה",
  merge_move_file_down: "העברת {name} למטה",
  merge_file_position: "{name} נמצא כעת במיקום {position} מתוך {total}.",
  p2e_mode_hint: "טבלאות שזוהו מועברות לגיליונות Excel נפרדים. שאר הטקסט שחולץ מופיע בגיליון «Text».",
  p2e_ocr_hint: "לא נמצא טקסט שניתן לחלץ בעמודים שנבדקו. ",
  p2e_image_pages: "תמונות גדולות בעמודים {pages} עשויות להכיל נתונים שלא הועברו ל-Excel. בדקו עמודים אלה והשתמשו ב-OCR לפי הצורך.",
  p2e_skipped_pages: "דולגו עמודים ללא טקסט שניתן לחלץ: {pages}.",
  p2e_ocr_scans: "הפעלת OCR בעמודים סרוקים",
  p2e_number_format: "מפריד עשרוני",
  p2e_number_auto: "אוטומטי",
  p2e_preview_meta: "{n} שורות · עמודי PDF ‏{pages}",
  wait_processing:     '⏳ נא להמתין עד לסיום העיבוד',
  done_time:           '⚡ הושלם תוך {time} שניות — עיבוד מקומי, שום דבר לא הועלה',
  done_no_time:        '⚡ העיבוד המקומי הושלם — הקובץ לעולם לא יצא מהמכשיר שלכם',
  saved_device:        '✓ נשמר במכשיר',
  process_again:       '↺ עיבוד מחדש',
  download_again:      '⬇ הורדה מחדש',
  auto_download_hint:  '⬇ ההורדה של {filename} התחילה',
  download_toast:      '📥 מוריד את {filename}…',
  single_file_only:    'הכלי הזה מעבד קובץ אחד בכל פעם. נא להסיר את הקובץ הנוכחי תחילה.',
  invalid_pdf:         'נא לבחור קובץ PDF — פתחו את אפליקציית הקבצים, לא את התמונות או המצלמה',
  drop_mobile_hint:    'פתחו את אפליקציית הקבצים ובחרו PDF — לא תמונות או מצלמה',
  not_valid_pdf:       '⚠️ "{name}" אינו קובץ PDF תקין',

  merge_bookmarks_title:    'יצירת סימניות',
  merge_bookmarks_subtitle: 'הוסיפו סימנייה בשם לכל קובץ כדי שתוכלו לנווט במהירות בתוך קובץ ה-PDF הממוזג.',
  merge_blank_pages_title:  'הוספת עמודים ריקים',
  merge_blank_pages_none:   'ללא',
  merge_blank_pages_always: 'תמיד',
  merge_blank_pages_odd:    'כאשר יש מספר עמודים אי-זוגי',

  p2p_mode_text_hint: "📝 טקסט קריא הופך לתיבות ניתנות לעריכה מעל תמונות, תרשימים וקווי טבלאות. טקסט שלא ניתן לקרוא נשאר בתמונה המקורית, והתוצאה מציינת זאת. סריקות נקראות באמצעות OCR.",
  p2p_preserved_text: "חלק מהטקסט ב־{n} שקופיות נשמר בתמונת העמוד משום שלא ניתן היה לקרוא את התווים שלו. טקסט זה אינו ניתן לעריכה.",
};
