// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2025 PDFree Contributors  https://github.com/mahmudovbahrom555-lab/pdfree33

// ============================================================
//  config.js — App constants & tool definitions
//  Чтобы добавить новый инструмент — добавь запись сюда
// ============================================================

/** Build version — used to detect stale SW cache in console */
export const APP_VERSION = '6.2';

/** Compress PDF: pre-scan is skipped above this to protect main-thread memory */
export const SCAN_LIMIT_MB = 25;

/**
 * Maximum image dimension (px on the longest side) when compressing
 * images in the JPG→PDF converter.
 *
 * This is a product decision balancing quality, file size, and RAM:
 *   HIGH   (3200px) — near-original quality, large PDFs, more RAM
 *   MEDIUM (2400px) — good quality for screen/print, reasonable size
 *   LOW    (1200px) — small files, noticeable quality loss on large prints
 *
 * The default is MEDIUM. Users with compress=false get the original size.
 * Change this when making quality/size tradeoff decisions, not randomly.
 */
export const IMAGE_DIM_PRESETS = {
  high:   3200,
  medium: 2400,   // ← default used in handleJpg2Pdf
  low:    1200,
};

/**
 * Допустимые MIME-типы для каждого формата файла.
 * Используется в files.js для валидации при drag-and-drop
 * (атрибут accept на инпуте не защищает от D&D сторонних файлов).
 */
export const ACCEPTED_MIME = {
  '.pdf,application/pdf': ['application/pdf'],
  // Merge: PDFs and pictures (each made one page — processor.js's _runMerge)
  '.pdf,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif': ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
  // Pages per Sheet: Merge's list and OFD e-invoices (ofdRender.js). An accept
  // list with no entry here lets every file through (utils.isFileAccepted).
  '.pdf,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif,.ofd': ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/ofd'],
  '.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif': ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'],
  '.jpg,.jpeg,.png,.webp,.heic,.heif,.tif,.tiff,image/jpeg,image/png,image/webp,image/heic,image/heif,image/tiff': ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/tiff'],
  '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  // Excel → PDF: a CSV from Windows often comes as application/vnd.ms-excel —
  // the extension decides then (an .xls is told to be saved as .xlsx, files.js)
  '.xlsx,.xlsm,.csv,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,text/csv,text/tab-separated-values': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel.sheet.macroEnabled.12', 'text/csv', 'text/tab-separated-values'],
};

/**
 * Читает текущий язык страницы из атрибута <html lang="fr">.
 * SSG проставляет его при сборке — JS просто читает готовое значение.
 * Если атрибута нет (локальная разработка без SSG) — возвращает 'en'.
 */
export function getLang() {
  return document.documentElement.lang || 'en';
}

/**
 * Возвращает локализованную копию объекта инструмента для текущего языка.
 * Если перевода нет — используется английский fallback.
 * @param {{ titles?, descs?, btns?, title, desc, btn }} tool
 */
export function getLocalizedTool(tool) {
  const lang  = getLang();
  const title = tool.titles?.[lang] ?? tool.titles?.en ?? tool.title;
  const desc  = tool.descs?.[lang]  ?? tool.descs?.en  ?? tool.desc;
  const btn   = tool.btns?.[lang]   ?? tool.btns?.en   ?? tool.btn;
  return { ...tool, title, desc, btn };
}

/**
 * Определения всех инструментов.
 * Чтобы добавить новый — просто добавь запись.
 * titles/descs/btns — словари переводов; title/desc/btn — EN-fallback (совместимость).
 * @type {Record<string, {icon, title, desc, btn, titles, descs, btns, multi, accept, implemented}>}
 */
export const TOOLS = {
  merge: {
    icon:   '🔗',
    title:  'Merge PDF',
    desc:   'Combine unlimited PDF files — no restrictions',
    tags:   ['combine', 'join', 'unite', 'concat', 'merge files', 'multiple pdfs', 'join pdfs',
             'combine pdf', 'combine pdfs', 'join pdf files', 'merge pdfs',
             'zusammenfügen', 'zusammenführen', 'unir', 'juntar', 'fusionner',
             'interleave', 'alternate pages', 'alternate merge', 'collate', 'merge odd and even pages',
             'front and back scan', 'duplex scan', 'double sided scan'],
    btn:    '🔗 Merge PDF files',
    titles: { en: 'Merge PDF files', es: 'Unir PDF', pt: 'Juntar PDF', de: 'PDF Zusammenfügen', fr: 'Fusionner PDF', id: 'Gabungkan PDF', vi: 'Ghép PDF', ru: 'Объединить PDF', ja: 'PDFを結合', it: 'Unisci PDF', ko: 'PDF 합치기', nl: 'PDF samenvoegen', pl: 'Połącz PDF', tr: 'PDF Birleştir', 'zh-CN': '合并 PDF', ar: 'دمج PDF', fa: 'ادغام PDF', he: 'מיזוג PDF', ur: 'PDF ضم کریں', bn: 'PDF একত্রিত করুন' },
    descs:  { en: 'Combine unlimited PDF files — no restrictions', es: 'Combina archivos PDF ilimitados — sin restricciones', pt: 'Combine arquivos PDF ilimitados — sem restrições', de: 'Beliebig viele PDF-Dateien zusammenfügen — keine Einschränkungen', fr: 'Fusionner un nombre illimité de fichiers PDF — sans restrictions', id: 'Gabungkan file PDF tanpa batas — tanpa batasan', vi: 'Ghép không giới hạn file PDF — không hạn chế', ru: 'Объединяйте неограниченное количество PDF файлов — без ограничений', ja: '無制限のPDFファイルを結合 — 制限なし', it: 'Combina file PDF illimitati — senza restrizioni', ko: 'PDF 파일을 무제한으로 합치기 — 제한 없음', nl: 'Combineer onbeperkte PDF-bestanden — zonder beperkingen', pl: 'Łącz nieograniczone pliki PDF — bez ograniczeń', tr: 'Sınırsız PDF dosyasını birleştirin — limit yok', 'zh-CN': '合并任意数量的 PDF 文件 — 没有限制', ar: 'ادمج أي عدد من ملفات PDF — بدون قيود', fa: 'هر تعداد فایل PDF را ادغام کنید — بدون محدودیت', he: 'מזגו כל כמות של קבצי PDF — ללא הגבלות', ur: 'کسی بھی تعداد میں PDF فائلیں ضم کریں — کوئی پابندی نہیں', bn: 'যেকোনো সংখ্যক PDF ফাইল একত্রিত করুন — কোনো সীমাবদ্ধতা নেই' },
    btns:   { en: '🔗 Merge PDF files', es: '🔗 Unir PDF', pt: '🔗 Juntar PDF', de: '🔗 PDF zusammenführen', fr: '🔗 Fusionner les PDF', id: '🔗 Gabungkan PDF', vi: '🔗 Ghép PDF', ru: '🔗 Объединить PDF', ja: '🔗 PDFを結合', it: '🔗 Unisci PDF', ko: '🔗 PDF 합치기', nl: '🔗 PDF samenvoegen', pl: '🔗 Połącz PDF', tr: '🔗 PDF Birleştir', 'zh-CN': '🔗 合并 PDF', ar: '🔗 دمج PDF', fa: '🔗 ادغام PDF', he: '🔗 מיזוג PDF', ur: '🔗 PDF ضم کریں', bn: '🔗 PDF একত্রিত করুন' },
    multi:       true,
    accept:      '.pdf,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif',
    implemented: true,
  },
  split: {
    icon:   '✂️',
    title:  'Split PDF',
    desc:   'Extract pages or split into separate files',
    tags:   ['split', 'divide', 'separate', 'cut', 'remove pages', 'delete pages',
             'aufteilen', 'dividir', 'diviser'],
    btn:    '✂️ Split PDF',
    titles: { en: 'Split PDF', es: 'Dividir PDF', pt: 'Dividir PDF', de: 'PDF Aufteilen', fr: 'Diviser PDF', id: 'Pisahkan PDF', vi: 'Tách PDF', ru: 'Разделить PDF', ja: 'PDFを分割', it: 'Dividi PDF', ko: 'PDF 분할', nl: 'PDF splitsen', pl: 'Podziel PDF', tr: 'PDF Böl', 'zh-CN': '拆分 PDF', ar: 'تقسيم PDF' },
    descs:  { en: 'Extract pages or split into separate files', es: 'Extrae páginas o divide en archivos separados', pt: 'Extraia páginas ou divida em arquivos separados', de: 'Seiten extrahieren oder in einzelne Dateien aufteilen', fr: 'Extraire des pages ou diviser en fichiers séparés', id: 'Ekstrak halaman atau pisahkan menjadi file terpisah', vi: 'Trích xuất trang hoặc chia thành các file riêng lẻ', ru: 'Извлекайте страницы или разделяйте на отдельные файлы', ja: 'ページを抽出するか個別ファイルに分割する', it: 'Dividi PDF o estrai pagine specifiche — senza restrizioni', ko: 'PDF 분할 또는 특정 페이지 추출 — 제한 없음', nl: "PDF splitsen of specifieke pagina's extraheren — zonder beperkingen", pl: 'Podziel PDF lub wyodrębnij strony — bez ograniczeń', tr: "PDF'i böl veya sayfa çıkar — limit yok", 'zh-CN': '提取页面或拆分为独立文件', ar: 'استخرج صفحات أو قسّم إلى ملفات منفصلة' },
    btns:   { en: '✂️ Split PDF', es: '✂️ Dividir PDF', pt: '✂️ Dividir PDF', de: '✂️ PDF aufteilen', fr: '✂️ Diviser le PDF', id: '✂️ Pisahkan PDF', vi: '✂️ Tách PDF', ru: '✂️ Разделить PDF', ja: '✂️ PDFを分割', it: '✂️ Dividi PDF', ko: '✂️ PDF 분할', nl: '✂️ PDF splitsen', pl: '✂️ Podziel PDF', tr: '✂️ PDF Böl', 'zh-CN': '✂️ 拆分 PDF', ar: '✂️ تقسيم PDF' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  compress: {
    icon:   '🗜️',
    title:  'Compress PDF',
    desc:   'Reduce file size while preserving text and vector quality',
    tags:   ['compress', 'reduce', 'smaller', 'shrink', 'optimize', 'file size', 'too big',
             'reduce size', 'shrink pdf', 'make pdf smaller', 'make smaller', 'reduce pdf',
             'komprimieren', 'comprimir', 'compresser', '100kb', '200kb', '300kb', '500kb'],
    btn:    '🗜️ Compress PDF',
    titles: { en: 'Compress PDF', es: 'Comprimir PDF', pt: 'Comprimir PDF', de: 'PDF Komprimieren', fr: 'Compresser PDF', id: 'Kompres PDF', vi: 'Nén PDF', ru: 'Сжать PDF', ja: 'PDF圧縮', it: 'Comprimi PDF', ko: 'PDF 압축', nl: 'PDF comprimeren', pl: 'Kompresuj PDF', tr: 'PDF Sıkıştır', 'zh-CN': '压缩 PDF', ar: 'ضغط PDF' },
    descs:  { en: 'Reduce file size without losing quality', es: 'Reduce el tamaño sin perder calidad', pt: 'Reduza o tamanho sem perder qualidade', de: 'Dateigröße ohne Qualitätsverlust reduzieren', fr: 'Réduire la taille sans perte de qualité', id: 'Perkecil ukuran file tanpa kehilangan kualitas', vi: 'Giảm dung lượng mà không mất chất lượng', ru: 'Уменьшайте размер файла без потери качества', ja: '品質を落とさずにファイルサイズを削減する', it: 'Riduci le dimensioni del PDF — senza perdita di qualità', ko: '품질 손실 없이 PDF 용량 줄이기 — 업로드 없음', nl: 'PDF comprimeren in je browser — geen upload', pl: 'Kompresuj PDF bez utraty jakości — bez przesyłania', tr: "PDF'i kalite kaybetmeden sıkıştır — yükleme yok", 'zh-CN': '缩小文件体积，不损失画质', ar: 'قلّل حجم الملف بدون فقدان الجودة' },
    btns:   { en: '🗜️ Compress PDF', es: '🗜️ Comprimir PDF', pt: '🗜️ Comprimir PDF', de: '🗜️ PDF komprimieren', fr: '🗜️ Compresser le PDF', id: '🗜️ Kompres PDF', vi: '🗜️ Nén PDF', ru: '🗜️ Сжать PDF', ja: '🗜️ PDF圧縮', it: '🗜️ Comprimi PDF', ko: '🗜️ PDF 압축', nl: '🗜️ PDF comprimeren', pl: '🗜️ Kompresuj PDF', tr: '🗜️ PDF Sıkıştır', 'zh-CN': '🗜️ 压缩 PDF', ar: '🗜️ ضغط PDF' },
    multi:         true,
    batch:         true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:        '.pdf,application/pdf',
    implemented:   true,
    defaultPreset: 'medium',
  },
  imageConvert: {
    icon: '🔄',
    title: 'Image Converter',
    desc: 'Convert photos and scans to JPG, PNG or WebP',
    btn: 'Convert images',
    tags: ["image converter", "convert images", "jpg to png", "png to jpg", "heic to jpg", "webp to jpg", "tiff to jpg", "jpg tp png", "compress image", "compress images", "image to 100kb", "change dpi", "set dpi", "resize image", "image dpi", "image resolution"],
    titles: {"en": "Image Converter", "zh-CN": "图片格式转换", "ru": "Конвертер картинок", "es": "Convertidor de imágenes", "pt": "Conversor de imagens", "de": "Bildkonverter", "fr": "Convertisseur d’images", "it": "Convertitore di immagini", "nl": "Afbeeldingsconverter", "pl": "Konwerter obrazów", "id": "Konverter gambar", "vi": "Chuyển đổi hình ảnh", "ja": "画像変換", "ko": "이미지 변환", "tr": "Görsel dönüştürücü", "ar": "محوّل الصور"},
    descs: {"en": "Convert photos and scans to JPG, PNG or WebP", "zh-CN": "将照片和扫描件转换为 JPG、PNG 或 WebP", "ru": "Конвертируйте фото и сканы в JPG, PNG или WebP", "es": "Convierte fotos y escaneos a JPG, PNG o WebP", "pt": "Converta fotos e digitalizações para JPG, PNG ou WebP", "de": "Wandle Fotos und Scans in JPG, PNG oder WebP um", "fr": "Convertissez vos photos et scans en JPG, PNG ou WebP", "it": "Converti foto e scansioni in JPG, PNG o WebP", "nl": "Converteer foto’s en scans naar JPG, PNG of WebP", "pl": "Konwertuj zdjęcia i skany na JPG, PNG lub WebP", "id": "Ubah foto dan hasil pindai menjadi JPG, PNG atau WebP", "vi": "Đổi ảnh và bản quét sang JPG, PNG hoặc WebP", "ja": "写真やスキャンを JPG・PNG・WebP に変換", "ko": "사진과 스캔을 JPG, PNG 또는 WebP로 변환", "tr": "Fotoğraf ve taramaları JPG, PNG veya WebP biçimine dönüştürün", "ar": "حوّل الصور والمستندات الممسوحة إلى JPG أو PNG أو WebP"},
    btns: {"en": "Convert images", "zh-CN": "转换图片", "ru": "Конвертировать изображения", "es": "Convertir imágenes", "pt": "Converter imagens", "de": "Bilder konvertieren", "fr": "Convertir les images", "it": "Converti immagini", "nl": "Afbeeldingen converteren", "pl": "Konwertuj obrazy", "id": "Konversi gambar", "vi": "Chuyển đổi ảnh", "ja": "画像を変換", "ko": "이미지 변환", "tr": "Görselleri dönüştür", "ar": "تحويل الصور"},
    accept: '.jpg,.jpeg,.png,.webp,.heic,.heif,.tif,.tiff,image/jpeg,image/png,image/webp,image/heic,image/heif,image/tiff',
    multi: true,
    implemented: true,
  },
  jpg2pdf: {
    icon:   '🖼️',
    title:  'JPG to PDF',
    desc:   'Convert images to PDF — EXIF rotation corrected automatically',
    tags:   ['image to pdf', 'photo to pdf', 'png to pdf', 'picture to pdf',
             'jpg', 'jpeg', 'png', 'image', 'photo', 'convert image',
             'heic', 'heic to pdf', 'iphone photo to pdf',
             'tiff', 'tif', 'tiff to pdf', 'tif to pdf', 'multi-page tiff', 'fax to pdf'],
    btn:    '🖼️ Convert to PDF',
    titles: { en: 'JPG to PDF', es: 'JPG a PDF', pt: 'JPG para PDF', de: 'JPG zu PDF', fr: 'JPG en PDF', id: 'JPG ke PDF', vi: 'JPG sang PDF', ru: 'JPG в PDF', ja: 'JPGをPDFに', it: 'JPG in PDF', ko: 'JPG를 PDF로', nl: 'JPG naar PDF', pl: 'JPG do PDF', tr: "JPG'den PDF'ye", 'zh-CN': 'JPG 转 PDF', ar: 'JPG إلى PDF' },
    descs:  { en: 'Convert images to PDF instantly', es: 'Convierte imágenes a PDF al instante', pt: 'Converta imagens em PDF instantaneamente', de: 'Bilder sofort in PDF umwandeln', fr: 'Convertir des images en PDF instantanément', id: 'Konversi gambar ke PDF secara instan', vi: 'Chuyển đổi ảnh sang PDF tức thì', ru: 'Конвертируйте изображения в PDF мгновенно', ja: '画像を瞬時にPDFに変換する', it: 'Converti immagini in PDF — nessun upload', ko: '이미지를 PDF로 변환 — 업로드 없음', nl: 'Afbeeldingen naar PDF converteren — geen upload', pl: 'Konwertuj obrazy do PDF — bez przesyłania', tr: "Resimleri PDF'ye dönüştür — yükleme yok", 'zh-CN': '立即将图片转换为 PDF', ar: 'حوّل الصور إلى PDF فورًا' },
    btns:   { en: '🖼️ Convert to PDF', es: '🖼️ Convertir a PDF', pt: '🖼️ Converter para PDF', de: '🖼️ In PDF konvertieren', fr: '🖼️ Convertir en PDF', id: '🖼️ JPG ke PDF', vi: '🖼️ JPG sang PDF', ru: '🖼️ JPG в PDF', ja: '🖼️ JPGをPDFに', it: '🖼️ JPG in PDF', ko: '🖼️ JPG를 PDF로', nl: '🖼️ JPG naar PDF', pl: '🖼️ JPG do PDF', tr: "🖼️ JPG'den PDF'ye", 'zh-CN': '🖼️ 转换为 PDF', ar: '🖼️ تحويل إلى PDF' },
    multi:       true,
    accept:      '.jpg,.jpeg,.png,.webp,.heic,.heif,.tif,.tiff,image/jpeg,image/png,image/webp,image/heic,image/heif,image/tiff',
    implemented: true,
  },
  pdf2jpg: {
    icon:   '📸',
    title:  'PDF to JPG',
    desc:   'Extract pages as high-quality JPG or PNG images',
    tags:   ['pdf to image', 'export pages', 'convert to jpg', 'extract images',
             'screenshot', 'render pdf', 'jpg', 'png', 'images from pdf',
             'pdf to cbz', 'cbz', 'comic book archive', 'manga to cbz', 'pdf for comic reader', 'high resolution', 'high res', '300 dpi', '300dpi'],
    btn:    '📸 Export images',
    titles: { en: 'PDF to JPG', es: 'PDF a JPG', pt: 'PDF para JPG', de: 'PDF zu JPG', fr: 'PDF en JPG', id: 'PDF ke JPG', vi: 'PDF sang JPG', ru: 'PDF в JPG', ja: 'PDFをJPGに', it: 'PDF in JPG', ko: 'PDF를 JPG로', nl: 'PDF naar JPG', pl: 'PDF do JPG', tr: "PDF'den JPG'ye", 'zh-CN': 'PDF 转 JPG', ar: 'PDF إلى JPG' },
    descs:  { en: 'Extract pages as high-quality images', es: 'Extrae páginas como imágenes de alta calidad', pt: 'Extraia páginas como imagens de alta qualidade', de: 'Seiten als hochwertige Bilder exportieren', fr: 'Exporter les pages en images haute qualité', id: 'Ekstrak halaman sebagai gambar berkualitas tinggi', vi: 'Trích xuất trang dưới dạng ảnh chất lượng cao', ru: 'Извлекайте страницы как высококачественные изображения', ja: 'ページを高品質な画像として書き出す', it: 'Converti pagine PDF in immagini JPG — nessun upload', ko: 'PDF 페이지를 JPG 이미지로 변환 — 업로드 없음', nl: "PDF-pagina's converteren naar JPG afbeeldingen — geen upload", pl: 'Konwertuj strony PDF do obrazów JPG — bez przesyłania', tr: 'PDF sayfalarını JPG resimlerine dönüştür — yükleme yok', 'zh-CN': '将页面提取为高质量图片', ar: 'استخرج الصفحات كصور عالية الجودة' },
    btns:   { en: '📸 Export images', es: '📸 Exportar imágenes', pt: '📸 Exportar imagens', de: '📸 Bilder exportieren', fr: '📸 Exporter les images', id: '📸 PDF ke JPG', vi: '📸 PDF sang JPG', ru: '📸 PDF в JPG', ja: '📸 PDFをJPGに', it: '📸 PDF in JPG', ko: '📸 PDF를 JPG로', nl: '📸 PDF naar JPG', pl: '📸 PDF do JPG', tr: "📸 PDF'den JPG'ye", 'zh-CN': '📸 导出图片', ar: '📸 تصدير الصور' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  redact: {
    icon:   '🖌️',
    title:  'Redact PDF',
    desc:   'Hide watermarks, signatures or sensitive data with an opaque cover',
    tags:   ['redact', 'hide', 'cover', 'black out', 'censor', 'mask', 'blur',
             'remove watermark', 'sensitive data', 'hide signature', 'hide text', 'cover text',
             'black out text', 'delete text', 'whiteout', 'white out'],
    btn:    '🖌️ Redact PDF',
    titles: { en: 'Redact PDF', es: 'Censurar PDF', pt: 'Censurar PDF', de: 'PDF Schwärzen', fr: 'Caviarder PDF', id: 'Hapus Teks PDF', vi: 'Xóa Văn Bản PDF', ru: 'Скрыть текст', ja: 'PDFを黒塗り', it: 'Oscura PDF', ko: 'PDF 가리기', nl: 'PDF Zwartmaken', pl: 'Zaczernij PDF', tr: 'PDF Gizle', 'zh-CN': '涂黑 PDF', ar: 'تعتيم PDF' },
    descs:  { en: 'Hide watermarks, signatures or sensitive data locally', es: 'Ocultar marcas de agua, firmas o datos sensibles localmente', pt: "Ocultar marcas d'água, assinaturas ou dados sensíveis localmente", de: 'Wasserzeichen, Unterschriften oder sensible Daten lokal ausblenden', fr: 'Masquer filigranes, signatures ou données sensibles localement', id: 'Sembunyikan tanda air, tanda tangan atau data sensitif secara lokal', vi: 'Ẩn watermark, chữ ký hoặc dữ liệu nhạy cảm cục bộ', ru: 'Скрывайте водяные знаки, подписи или конфиденциальные данные локально', ja: '透かし、署名、機密データをローカルで隠す', it: 'Nascondi filigrane, firme o dati sensibili localmente', ko: '워터마크, 서명 또는 민감한 데이터를 로컬에서 가리기', nl: 'Verberg watermerken, handtekeningen of gevoelige gegevens lokaal', pl: 'Ukryj znaki wodne, podpisy lub wrażliwe dane lokalnie', tr: "PDF'den hassas bilgileri kalıcı olarak kaldırın", 'zh-CN': '本地隐藏水印、签名或敏感数据', ar: 'أخفِ العلامات المائية أو التوقيعات أو البيانات الحساسة محليًا' },
    btns:   { en: '🖌️ Redact PDF', es: '🖌️ Censurar PDF', pt: '🖌️ Censurar PDF', de: '🖌️ PDF schwärzen', fr: '🖌️ Caviarder PDF', id: '🖌️ Hapus Teks PDF', vi: '🖌️ Xóa Văn Bản PDF', ru: '🖌️ Скрыть текст', ja: '🖌️ PDFを黒塗り', it: '🖌️ Oscura PDF', ko: '🖌️ PDF 가리기', nl: '🖌️ PDF Zwartmaken', pl: '🖌️ Zaczernij PDF', tr: '🖌️ PDF Gizle', 'zh-CN': '🖌️ 涂黑 PDF', ar: '🖌️ تعتيم PDF' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  rotate: {
    icon:   '🔄',
    title:  'Rotate PDF',
    desc:   'Fix page orientation in any PDF',
    tags:   ['rotate', 'flip', 'orientation', 'turn', 'landscape', 'portrait',
             'fix rotation', 'upside down', 'drehen', 'rotar', 'faire pivoter'],
    btn:    '🔄 Rotate PDF',
    titles: { en: 'Rotate PDF', es: 'Rotar PDF', pt: 'Girar PDF', de: 'PDF Drehen', fr: 'Rotation PDF', id: 'Putar PDF', vi: 'Xoay PDF', ru: 'Повернуть PDF', ja: 'PDFを回転', it: 'Ruota PDF', ko: 'PDF 회전', nl: 'PDF Draaien', pl: 'Obróć PDF', tr: 'PDF Döndür', 'zh-CN': '旋转 PDF', ar: 'تدوير PDF' },
    descs:  { en: 'Fix page orientation in any PDF', es: 'Arregla la orientación de páginas en cualquier PDF', pt: 'Corrija a orientação das páginas em qualquer PDF', de: 'Seitenausrichtung in beliebigen PDFs korrigieren', fr: "Corriger l'orientation des pages dans n'importe quel PDF", id: 'Perbaiki orientasi halaman di PDF mana pun', vi: 'Sửa hướng trang trong bất kỳ PDF nào', ru: 'Исправляйте ориентацию страниц в любом PDF', ja: 'どのPDFでもページの向きを修正する', it: "Correggi l'orientamento delle pagine in qualsiasi PDF", ko: '모든 PDF의 페이지 방향을 수정하세요', nl: 'Corrigeer de pagina-oriëntatie in elke PDF', pl: 'Popraw orientację stron w dowolnym pliku PDF', tr: 'PDF sayfalarının yönünü düzeltin', 'zh-CN': '修正任意 PDF 的页面方向', ar: 'أصلح اتجاه الصفحات في أي ملف PDF' },
    btns:   { en: '🔄 Rotate PDF', es: '🔄 Rotar PDF', pt: '🔄 Girar PDF', de: '🔄 PDF drehen', fr: '🔄 Faire pivoter', id: '🔄 Putar PDF', vi: '🔄 Xoay PDF', ru: '🔄 Повернуть PDF', ja: '🔄 PDFを回転', it: '🔄 Ruota PDF', ko: '🔄 PDF 회전', nl: '🔄 PDF Draaien', pl: '🔄 Obróć PDF', tr: '🔄 PDF Döndür', 'zh-CN': '🔄 旋转 PDF', ar: '🔄 تدوير PDF' },
    // Single-file only: rotation is per-page and tied to one document —
    // it can't generalize across a batch of different files (see
    // toolRegistrations.js's rotate entry / processor.js history for why
    // this was tried as a batch tool and reverted).
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  organize: {
    icon:   '🗂️',
    title:  'Organize PDF',
    desc:   'Reorder, delete, and rotate pages in one place',
    tags:   ['organize', 'reorder', 'rearrange', 'sort pages', 'page order',
             'drag pages', 'page manager', 'remove blank pages', 'delete blank pages',
             'blank page detection', 'duplicate page', 'duplicate pages'],
    btn:    '🗂️ Organize PDF',
    titles: { en: 'Organize PDF', es: 'Organizar PDF', pt: 'Organizar PDF', de: 'PDF Organisieren', fr: 'Organiser PDF', id: 'Atur Halaman PDF', vi: 'Sắp Xếp PDF', ru: 'Упорядочить PDF', ja: 'PDFを整理', it: 'Organizza PDF', ko: 'PDF 정리', nl: 'PDF Organiseren', pl: 'Organizuj PDF', tr: 'PDF Düzenle', 'zh-CN': '整理 PDF', ar: 'ترتيب PDF' },
    descs:  { en: 'Reorder, delete, and rotate pages in one place', es: 'Reordena, elimina y rota páginas en un solo lugar', pt: 'Reordene, exclua e gire páginas em um só lugar', de: 'Seiten neu anordnen, löschen und drehen — alles an einem Ort', fr: 'Réorganisez, supprimez et pivotez des pages en un seul endroit', id: 'Atur ulang, hapus, dan putar halaman di satu tempat', vi: 'Sắp xếp lại, xóa và xoay trang ở một nơi', ru: 'Меняйте порядок, удаляйте и поворачивайте страницы в одном месте', ja: 'ページの並べ替え・削除・回転を一か所で', it: 'Riordina, elimina e ruota le pagine in un unico posto', ko: '페이지 순서 변경, 삭제, 회전을 한곳에서', nl: "Pagina's herschikken, verwijderen en draaien op één plek", pl: 'Zmieniaj kolejność, usuwaj i obracaj strony w jednym miejscu', tr: 'Sayfaları tek yerden yeniden sıralayın, silin ve döndürün', 'zh-CN': '在一处重新排序、删除和旋转页面', ar: 'أعد ترتيب الصفحات واحذفها ودوّرها في مكان واحد' },
    btns:   { en: '🗂️ Organize PDF', es: '🗂️ Organizar PDF', pt: '🗂️ Organizar PDF', de: '🗂️ PDF organisieren', fr: '🗂️ Organiser PDF', id: '🗂️ Atur PDF', vi: '🗂️ Sắp xếp PDF', ru: '🗂️ Упорядочить PDF', ja: '🗂️ PDFを整理', it: '🗂️ Organizza PDF', ko: '🗂️ PDF 정리', nl: '🗂️ PDF organiseren', pl: '🗂️ Organizuj PDF', tr: '🗂️ PDF düzenle', 'zh-CN': '🗂️ 整理 PDF', ar: '🗂️ ترتيب PDF' },
    // Single-file only, same reasoning as rotate: page order/deletions/
    // rotations are per-document and can't generalize across a batch of
    // files with different page counts. Never batch:true — see rotate's
    // history in this file and processor.js for why.
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  resize: {
    icon:   '🖨️',
    title:  'Resize PDF',
    desc:   'Fit any PDF to A4, Letter, Legal, A3 or A5 for printing',
    tags:   ['resize', 'fit to page', 'fit to paper', 'print size', 'paper size',
             'pdf prints cut off', 'scale pdf', 'shrink to fit', 'resize for printing'],
    btn:    '🖨️ Resize PDF',
    titles: { en: 'Resize PDF', es: 'Redimensionar PDF', pt: 'Redimensionar PDF', de: 'PDF Größe Ändern', fr: 'Redimensionner PDF', id: 'Ubah Ukuran PDF', vi: 'Đổi Kích Thước PDF', ru: 'Изменить размер PDF', ja: 'PDFのサイズ変更', it: 'Ridimensiona PDF', ko: 'PDF 크기 조정', nl: 'PDF Formaat Wijzigen', pl: 'Zmień Rozmiar PDF', tr: 'PDF Boyutunu Değiştir', 'zh-CN': '调整 PDF 大小', ar: 'تغيير حجم PDF' },
    descs:  { en: 'Fit any PDF to A4, Letter, Legal, A3 or A5 for printing', es: 'Ajusta cualquier PDF a A4, Carta, Legal, A3 o A5 para imprimir', pt: 'Ajuste qualquer PDF a A4, Carta, Ofício, A3 ou A5 para impressão', de: 'Jedes PDF für den Druck an A4, Letter, Legal, A3 oder A5 anpassen', fr: "Adaptez n'importe quel PDF au format A4, Letter, Legal, A3 ou A5 pour l'impression", id: 'Sesuaikan PDF apa pun ke ukuran A4, Letter, Legal, A3 atau A5 untuk dicetak', vi: 'Vừa khít mọi PDF vào khổ A4, Letter, Legal, A3 hoặc A5 để in', ru: 'Подгоните любой PDF под A4, Letter, Legal, A3 или A5 для печати', ja: 'どのPDFもA4・Letter・Legal・A3・A5に合わせて印刷用に調整', it: 'Adatta qualsiasi PDF a A4, Letter, Legal, A3 o A5 per la stampa', ko: '어떤 PDF든 A4, Letter, Legal, A3, A5 용지에 맞춰 인쇄 준비', nl: 'Pas elke PDF aan naar A4, Letter, Legal, A3 of A5 formaat om af te drukken', pl: 'Dopasuj dowolny PDF do formatu A4, Letter, Legal, A3 lub A5 do druku', tr: "Herhangi bir PDF'yi yazdırmak için A4, Letter, Legal, A3 veya A5 boyutuna uydurun", 'zh-CN': '将任意 PDF 适配为 A4、Letter、Legal、A3 或 A5 以便打印', ar: 'لائم أي PDF مع A4 أو Letter أو Legal أو A3 أو A5 للطباعة' },
    btns:   { en: '🖨️ Resize PDF', es: '🖨️ Redimensionar PDF', pt: '🖨️ Redimensionar PDF', de: '🖨️ PDF Größe ändern', fr: '🖨️ Redimensionner le PDF', id: '🖨️ Ubah Ukuran PDF', vi: '🖨️ Đổi Kích Thước PDF', ru: '🖨️ Изменить размер PDF', ja: '🖨️ PDFのサイズ変更', it: '🖨️ Ridimensiona PDF', ko: '🖨️ PDF 크기 조정', nl: '🖨️ PDF formaat wijzigen', pl: '🖨️ Zmień rozmiar PDF', tr: '🖨️ PDF Boyutunu Değiştir', 'zh-CN': '🖨️ 调整 PDF 大小', ar: '🖨️ تغيير حجم PDF' },
    // Single-file only: paper size/mode/margin/orientation would generalize
    // across a batch uniformly (unlike rotate/organize's per-document
    // state), but the batch pipeline is hardwired to the shared js/worker.js
    // — extending it to a dedicated worker is a separate change. See plan.
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  nup: {
    icon:   '🗂️',
    title:  'Pages per Sheet',
    desc:   'Put 2, 4, 6, 9 or 16 PDF pages on one sheet — invoices two to an A4, or receipts of any size, as many as fit',
    // Real on-site searches that found nothing (Analytics Engine Search Miss,
    // 2026-10-13): "Put multiple pages on one page", "combine every two
    // pages in one", "QUATRO"; Chinese: printing e-invoices 2–4 per A4.
    tags:   ['pages per sheet', 'multiple pages per sheet', 'multiple pages on one page', 'put multiple pages on one page',
             'n-up', 'nup', '2 pages per sheet', '4 pages per sheet', 'two pages on one page', 'combine pages on one sheet',
             'combine every two pages in one', '2 up', '4 up', 'print multiple pages', 'invoice print', 'save paper',
             'receipts on one page', 'print receipts on a4', 'tickets on one page', 'fit as many as possible',
             'booklet', 'make a booklet', 'make into a book', 'booklet printing', 'zine', 'fold and staple', '4up', '2up', '4-up', '2-up'],
    btn:    '🗂️ Arrange Pages',
    titles: { en: 'Pages per Sheet', es: 'Páginas por Hoja', pt: 'Páginas por Folha', de: 'Seiten pro Blatt', fr: 'Pages par Feuille', id: 'Halaman per Lembar', vi: 'Nhiều Trang trên Một Tờ', ru: 'Несколько страниц на листе', ja: '1枚に複数ページ', it: 'Pagine per Foglio', ko: '한 장에 여러 페이지', nl: "Pagina's per Vel", pl: 'Strony na Arkusz', tr: 'Sayfa Başına Birden Çok Sayfa', 'zh-CN': '发票合并打印（多页合一）', ar: 'عدة صفحات في ورقة واحدة' },
    descs:  { en: 'Put 2, 4, 6, 9 or 16 PDF pages on one sheet — or invoices two to an A4 page', es: 'Coloca 2, 4, 6, 9 o 16 páginas PDF en una hoja, o dos facturas por A4', pt: 'Coloque 2, 4, 6, 9 ou 16 páginas PDF em uma folha, ou duas faturas por A4', de: '2, 4, 6, 9 oder 16 PDF-Seiten auf ein Blatt — oder zwei Rechnungen pro A4', fr: 'Mettez 2, 4, 6, 9 ou 16 pages PDF sur une feuille, ou deux factures par A4', id: 'Letakkan 2, 4, 6, 9 atau 16 halaman PDF di satu lembar, atau dua faktur per A4', vi: 'Đặt 2, 4, 6, 9 hoặc 16 trang PDF lên một tờ, hoặc hai hóa đơn trên một tờ A4', ru: '2, 4, 6, 9 или 16 страниц PDF на одном листе — или два счёта на A4', ja: 'PDFの2・4・6・9・16ページを1枚に、または請求書を A4 に2枚ずつ', it: 'Metti 2, 4, 6, 9 o 16 pagine PDF su un foglio, o due fatture per A4', ko: 'PDF 2·4·6·9·16페이지를 한 장에, 또는 영수증을 A4에 두 장씩', nl: "Zet 2, 4, 6, 9 of 16 PDF-pagina's op één vel, of twee facturen per A4", pl: 'Umieść 2, 4, 6, 9 lub 16 stron PDF na jednym arkuszu albo dwie faktury na A4', tr: "2, 4, 6, 9 veya 16 PDF sayfasını tek sayfaya, ya da iki faturayı bir A4'e yerleştirin", 'zh-CN': '一张 A4 打印两张发票，支持 PDF、OFD 和发票照片；也可把 2、4、6、9、16 页 PDF 排到一张纸上', ar: 'ضع 2 أو 4 أو 6 أو 9 أو 16 صفحة PDF في ورقة واحدة، أو فاتورتين في صفحة A4' },
    btns:   { en: '🗂️ Arrange Pages', es: '🗂️ Organizar en hojas', pt: '🗂️ Organizar em folhas', de: '🗂️ Seiten anordnen', fr: '🗂️ Disposer les pages', id: '🗂️ Atur Halaman', vi: '🗂️ Sắp xếp trang', ru: '🗂️ Разложить страницы', ja: '🗂️ ページを配置', it: '🗂️ Disponi le pagine', ko: '🗂️ 페이지 배치', nl: "🗂️ Pagina's schikken", pl: '🗂️ Rozmieść strony', tr: '🗂️ Sayfaları Yerleştir', 'zh-CN': '🗂️ 排版页面', ar: '🗂️ رتّب الصفحات' },
    // several PDFs make one stack, in list order — invoices come one per file
    multi:       true,
    // OFD e-invoices too (ofdRender.js, 2026-12-05): every Chinese invoice tool takes them
    accept:      '.pdf,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif,.ofd',
    // shown in the file picker though not printed: an XML 数电票 is the
    // invoice's data, with no face to print — picked, it is told to use the
    // invoice's PDF or OFD, and counted (File Rejected, its extension)
    pickerAlso:  '.xml',
    implemented: true,
  },
  mangaSplit: {
    icon:   '📖',
    title:  'Split Manga Pages',
    desc:   'Split double-page manga spreads into two correctly ordered pages',
    tags:   ['manga', 'split manga', 'spread split', 'manga pages', 'split spread',
             'manga scan', 'right to left', 'rtl split', 'split double page', 'manhwa',
             'comic split', 'manga pdf'],
    btn:    '📖 Split Manga Pages',
    titles: { en: 'Split Manga Pages', es: 'Dividir páginas de manga', pt: 'Dividir páginas de mangá', de: 'Manga-Seiten teilen', fr: 'Diviser les pages de manga', id: 'Pisahkan Halaman Manga', vi: 'Tách Trang Manga', ru: 'Разделить страницы манги', ja: 'マンガページを分割', it: 'Dividi pagine manga', ko: '만화 페이지 분할', nl: "Mangapagina's splitsen", pl: 'Podziel strony mangi', tr: 'Manga Sayfalarını Böl', 'zh-CN': '拆分漫画页面', ar: 'تقسيم صفحات المانجا' },
    descs:  { en: 'Split double-page manga spreads into two correctly ordered pages', es: 'Divide páginas dobles de manga en dos páginas en el orden correcto', pt: 'Divida páginas duplas de mangá em duas páginas na ordem correta', de: 'Doppelseitige Manga-Spreads in zwei richtig sortierte Seiten teilen', fr: 'Divisez les doubles pages de manga en deux pages dans le bon ordre', id: 'Pisahkan halaman ganda manga menjadi dua halaman dengan urutan yang benar', vi: 'Tách trang đôi manga thành hai trang đúng thứ tự', ru: 'Разделите развороты манги на две страницы в правильном порядке', ja: 'マンガの見開きページを正しい順序の2ページに分割', it: "Dividi le doppie pagine manga in due pagine nell'ordine corretto", ko: '만화 스프레드를 올바른 순서의 두 페이지로 분할', nl: "Splits dubbele mangapagina's in twee pagina's in de juiste volgorde", pl: 'Podziel podwójne strony mangi na dwie strony we właściwej kolejności', tr: 'Çift manga sayfalarını doğru sırayla iki sayfaya bölün', 'zh-CN': '将双页漫画跨页拆分为两个顺序正确的页面', ar: 'قسّم الصفحات المزدوجة للمانجا إلى صفحتين بترتيب صحيح' },
    btns:   { en: '📖 Split Manga Pages', es: '📖 Dividir páginas de manga', pt: '📖 Dividir páginas de mangá', de: '📖 Manga-Seiten teilen', fr: '📖 Diviser les pages de manga', id: '📖 Pisahkan Halaman Manga', vi: '📖 Tách Trang Manga', ru: '📖 Разделить страницы манги', ja: '📖 マンガページを分割', it: '📖 Dividi pagine manga', ko: '📖 만화 페이지 분할', nl: "📖 Mangapagina's splitsen", pl: '📖 Podziel strony mangi', tr: '📖 Manga Sayfalarını Böl', 'zh-CN': '📖 拆分漫画页面', ar: '📖 تقسيم صفحات المانجا' },
    // Single-file only, same reasoning as rotate/organize: the skip-page
    // selection is per-document and can't generalize across a batch.
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  cleanScan: {
    icon:   '🧼',
    title:  'Clean Scan',
    desc:   'Whiten scanned-page backgrounds and sharpen text — 100% in your browser',
    tags:   ['clean scan', 'enhance', 'enhance scan', 'keep color', 'keep colour', 'scanclean', 'scan clean', 'whiten background', 'scan cleanup', 'remove gray background',
             'brighten scan', 'scanned pdf background white', 'clean scanned document', 'shadow removal scan',
             'deskew', 'straighten pdf', 'straighten scanned pages', 'fix tilted scan', 'crooked scan',
             'whiten scan', 'remove grey color', 'remove grey background', 'enhance scanned pdf', 'improve scan quality',
             'darken lines', 'darken text', 'remove stains', 'brighten', 'brighten scan', 'contrast', 'low contrast', 'white background', 'background white', 'remove shadow', 'shadow', 'clear text', 'make text clear', 'repair scan'],
    btn:    '🧼 Clean Scan',
    titles: { en: 'Clean Scan', es: 'Limpiar escaneo', pt: 'Limpar digitalização', de: 'Scan säubern', fr: 'Nettoyer le scan', id: 'Bersihkan Scan', vi: 'Làm sạch bản scan', ru: 'Очистить скан', ja: 'スキャンをクリーン化', it: 'Pulisci scansione', ko: '스캔 정리', nl: 'Scan opschonen', pl: 'Wyczyść skan', tr: 'Taramayı Temizle', 'zh-CN': '清理扫描', ar: 'تنظيف المسح الضوئي' },
    descs:  { en: 'Whiten scanned-page backgrounds and sharpen text — 100% in your browser', es: 'Blanquea el fondo de páginas escaneadas y agudiza el texto — 100 % en tu navegador', pt: 'Deixa o fundo de páginas digitalizadas branco e realça o texto — 100% no navegador', de: 'Hintergrund von gescannten Seiten aufhellen und Text schärfen — 100 % im Browser', fr: 'Blanchit le fond des pages scannées et affine le texte — 100 % dans votre navigateur', id: 'Putihkan latar belakang halaman hasil scan dan pertajam teks — 100% di browser', vi: 'Làm trắng nền trang scan và làm rõ chữ — 100% trong trình duyệt', ru: 'Отбелить фон отсканированных страниц и сделать текст чётче — на 100% в браузере', ja: 'スキャンページの背景を白くし、文字をくっきりさせます — ブラウザ内で完結', it: 'Sbianca lo sfondo delle pagine scansionate e rende il testo più nitido — 100% nel browser', ko: '스캔한 페이지 배경을 하얗게 만들고 텍스트를 선명하게 — 100% 브라우저에서 처리', nl: "Maak de achtergrond van gescande pagina's wit en scherp de tekst aan — 100% in je browser", pl: 'Rozjaśnij tło zeskanowanych stron i wyostrz tekst — w 100% w przeglądarce', tr: 'Taranan sayfaların arka planını beyazlatın ve metni netleştirin — %100 tarayıcıda', 'zh-CN': '清理扫描页面背景并让文字更清晰 —— 100% 在浏览器完成', ar: 'بيّض خلفيات الصفحات الممسوحة وزِد وضوح النص — 100% داخل متصفحك' },
    btns:   { en: '🧼 Clean Scan', es: '🧼 Limpiar escaneo', pt: '🧼 Limpar digitalização', de: '🧼 Scan säubern', fr: '🧼 Nettoyer le scan', id: '🧼 Bersihkan Scan', vi: '🧼 Làm sạch bản scan', ru: '🧼 Очистить скан', ja: '🧼 スキャンをクリーン化', it: '🧼 Pulisci scansione', ko: '🧼 스캔 정리', nl: '🧼 Scan opschonen', pl: '🧼 Wyczyść skan', tr: '🧼 Taramayı Temizle', 'zh-CN': '🧼 清理扫描', ar: '🧼 تنظيف المسح الضوئي' },
    multi:       false,
    accept:      '.pdf,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif',
    implemented: true,
  },
  ereader: {
    icon:   '📱',
    title:  'E-Reader Optimizer',
    desc:   'Crop margins and optimize contrast for Kindle, Kobo & reMarkable',
    tags:   ['ereader', 'e-reader', 'kindle', 'kobo', 'remarkable', 'boox',
             'crop margins', 'optimize for kindle', 'e-ink', 'shrink margins',
             'pdf for kindle', 'reflow pdf', 'grayscale pdf'],
    btn:    '📱 Optimize for E-Reader',
    // Output is a rasterized (image-based) PDF, same trade-off Clean Scan
    // already makes for scanned docs — true text reflow isn't achievable
    // for fixed-layout PDF without OCR+layout reconstruction.
    titles: { en: 'E-Reader Optimizer', es: 'Optimizador para E-Reader', pt: 'Otimizador para E-Reader', de: 'E-Reader-Optimierer', fr: 'Optimiseur pour liseuse', id: 'Pengoptimal E-Reader', vi: 'Tối ưu cho máy đọc sách', ru: 'Оптимизация для ридеров', ja: '電子書籍リーダー最適化', it: 'Ottimizzatore per e-reader', ko: '전자책 리더 최적화', nl: 'E-reader-optimalisatie', pl: 'Optymalizator do e-czytników', tr: 'E-Okuyucu Optimize Edici', 'zh-CN': '电子阅读器优化', ar: 'محسّن القارئ الإلكتروني' },
    descs:  { en: 'Crop margins and optimize contrast for Kindle, Kobo & reMarkable', es: 'Recorta márgenes y optimiza el contraste para Kindle, Kobo y reMarkable', pt: 'Corte as margens e otimize o contraste para Kindle, Kobo e reMarkable', de: 'Ränder zuschneiden und Kontrast optimieren für Kindle, Kobo & reMarkable', fr: 'Recadrez les marges et optimisez le contraste pour Kindle, Kobo et liseuses reMarkable', id: 'Pangkas margin dan optimalkan kontras untuk Kindle, Kobo & reMarkable', vi: 'Cắt lề và tối ưu độ tương phản cho Kindle, Kobo & reMarkable', ru: 'Обрежьте поля и оптимизируйте контраст для Kindle, Kobo и reMarkable', ja: 'Kindle・Kobo・reMarkable向けに余白をトリミングしコントラストを最適化', it: 'Ritaglia i margini e ottimizza il contrasto per Kindle, Kobo e reMarkable', ko: 'Kindle, Kobo, reMarkable용으로 여백을 자르고 대비를 최적화하세요', nl: 'Marges bijsnijden en contrast optimaliseren voor Kindle, Kobo & reMarkable', pl: 'Przytnij marginesy i zoptymalizuj kontrast dla Kindle, Kobo i reMarkable', tr: 'Kindle, Kobo ve reMarkable için kenar boşluklarını kırpın ve kontrastı optimize edin', 'zh-CN': '为 Kindle、Kobo 和 reMarkable 裁剪页边距并优化对比度', ar: 'قص الهوامش وحسِّن التباين لأجهزة Kindle وKobo وreMarkable' },
    btns:   { en: '📱 Optimize for E-Reader', es: '📱 Optimizar para E-Reader', pt: '📱 Otimizar para E-Reader', de: '📱 Für E-Reader optimieren', fr: '📱 Optimiser pour liseuse', id: '📱 Optimalkan untuk E-Reader', vi: '📱 Tối ưu cho máy đọc sách', ru: '📱 Оптимизировать для ридера', ja: '📱 電子書籍リーダー用に最適化', it: '📱 Ottimizza per e-reader', ko: '📱 전자책 리더용으로 최적화', nl: '📱 Optimaliseren voor e-reader', pl: '📱 Zoptymalizuj do e-czytnika', tr: '📱 E-Okuyucu için Optimize Et', 'zh-CN': '📱 为电子阅读器优化', ar: '📱 تحسين للقارئ الإلكتروني' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  extract: {
    icon:   '📑',
    title:  'Extract Pages',
    desc:   'Pull selected pages into a new PDF — with smart presets',
    tags:   ['extract', 'take pages', 'select pages', 'get pages', 'pick pages',
             'subset', 'copy pages', 'save pages',
             'remove blank pages', 'delete blank pages', 'delete empty pages', 'remove empty pages'],
    btn:    '📑 Extract Pages',
    titles: { en: 'Extract Pages', es: 'Extraer Páginas', pt: 'Extrair Páginas', de: 'Seiten Extrahieren', fr: 'Extraire Pages', id: 'Ekstrak Halaman', vi: 'Trích Xuất Trang', ru: 'Извлечь страницы', ja: 'ページを抽出', it: 'Estrai Pagine', ko: '페이지 추출', nl: "Pagina's Extraheren", pl: 'Wyodrębnij Strony', tr: 'Sayfa Çıkar', 'zh-CN': '提取页面', ar: 'استخراج الصفحات' },
    descs:  { en: 'Pull selected pages into a new PDF', es: 'Extrae páginas seleccionadas a un nuevo PDF', pt: 'Extraia páginas selecionadas para um novo PDF', de: 'Ausgewählte Seiten in ein neues PDF extrahieren', fr: 'Extraire des pages sélectionnées dans un nouveau PDF', id: 'Ambil halaman terpilih ke PDF baru', vi: 'Lấy các trang được chọn vào PDF mới', ru: 'Извлекайте выбранные страницы в новый PDF', ja: '選択したページを新しいPDFにまとめる', it: 'Estrai le pagine selezionate in un nuovo PDF', ko: '선택한 페이지를 새 PDF로 가져오기', nl: "Haal geselecteerde pagina's in een nieuwe PDF", pl: 'Wyodrębnij wybrane strony do nowego pliku PDF', tr: "PDF'den belirli sayfaları çıkarın", 'zh-CN': '将所选页面提取到新的 PDF', ar: 'استخرج الصفحات المحددة إلى ملف PDF جديد' },
    btns:   { en: '📑 Extract Pages', es: '📑 Extraer páginas', pt: '📑 Extrair páginas', de: '📑 Seiten extrahieren', fr: '📑 Extraire les pages', id: '📑 Ekstrak Halaman', vi: '📑 Trích Xuất Trang', ru: '📑 Извлечь страницы', ja: '📑 ページを抽出', it: '📑 Estrai Pagine', ko: '📑 페이지 추출', nl: "📑 Pagina's Extraheren", pl: '📑 Wyodrębnij Strony', tr: '📑 Sayfa Çıkar', 'zh-CN': '📑 提取页面', ar: '📑 استخراج الصفحات' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  watermark: {
    title:  'Watermark PDF',
    desc:   'Add text watermark to every page — diagonal, tiled or positioned',
    tags:   ['watermark', 'stamp', 'text overlay', 'brand', 'diagonal', 'add text',
             'add watermark', 'watermark pdf', 'put watermark',
             'wasserzeichen', 'marca de agua', 'filigrane'],
    btn:    '💧 Apply Watermark',
    titles: { en: 'Watermark PDF', es: 'Marca de agua', pt: "Marca d'água", de: 'Wasserzeichen PDF', fr: 'Filigrane PDF', id: 'Tanda Air PDF', vi: 'Thêm Hình Mờ', ru: 'Водяной знак PDF', ja: '透かし追加', it: 'Filigrana PDF', ko: 'PDF 워터마크', nl: 'Watermerk PDF', pl: 'Znak wodny PDF', tr: 'PDF Filigran', 'zh-CN': 'PDF 水印', ar: 'علامة مائية PDF' },
    descs:  { en: 'Stamp text on every page — diagonal or tiled', es: 'Estampa texto en cada página — diagonal o en mosaico', pt: 'Estampe texto em cada página — diagonal ou em mosaico', de: 'Text auf jeder Seite stempeln — diagonal oder gekachelt', fr: 'Tamponner du texte sur chaque page — diagonal ou en mosaïque', id: 'Cetak teks di setiap halaman — diagonal atau berulang', vi: 'Đóng dấu văn bản trên mỗi trang — chéo hoặc lưới', ru: 'Ставьте текстовый штамп на каждой странице — диагонально или плиткой', ja: 'すべてのページにテキストを押す — 斜めまたはタイル状', it: 'Aggiungi timbri di testo al PDF — senza upload', ko: 'PDF에 텍스트 도장 추가 — 업로드 없음', nl: 'Tekststempels toevoegen aan PDF — geen upload', pl: 'Dodaj tekstowe stemple do PDF — bez przesyłania', tr: "PDF'e metin damgası ekle — yükleme yok", 'zh-CN': '在每一页盖上文字戳记 —— 对角或平铺', ar: 'اختم كل صفحة بنص — قطري أو متجانب' },
    btns:   { en: '💧 Apply Watermark', es: '💧 Aplicar marca de agua', pt: "💧 Aplicar marca d'água", de: '💧 Wasserzeichen einfügen', fr: '💧 Appliquer le filigrane', id: '💧 Tanda Air PDF', vi: '💧 Thêm Hình Mờ', ru: '💧 Водяной знак PDF', ja: '💧 透かし追加', it: '💧 Filigrana PDF', ko: '💧 PDF 워터마크', nl: '💧 Watermerk PDF', pl: '💧 Znak wodny PDF', tr: '💧 PDF Filigran', 'zh-CN': '💧 PDF 水印', ar: '💧 علامة مائية PDF' },
    multi:       true,
    batch:       true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  pagenum: {
    icon:   '🔢',
    title:  'Add Page Numbers',
    desc:   'Number pages — Arabic, Roman or alphabetic, any position',
    tags:   ['page numbers', 'numbering', 'pagination', 'footer', 'number pages',
             'add numbers', 'page count', 'roman numerals'],
    btn:    '🔢 Add Numbers',
    titles: { en: 'Page Numbers', es: 'Números de página', pt: 'Números de página', de: 'Seitenzahlen', fr: 'Numérotation PDF', id: 'Nomor Halaman', vi: 'Số Trang PDF', ru: 'Номера страниц', ja: 'ページ番号', it: 'Numeri di Pagina', ko: '페이지 번호', nl: 'Paginanummers', pl: 'Numery Stron', tr: 'Sayfa Numarası Ekle', 'zh-CN': '页码', ar: 'ترقيم الصفحات' },
    descs:  { en: 'Add numbered footers — Arabic, Roman or ABC', es: 'Añade números de página en el pie — Arábigos, Romanos o ABC', pt: 'Adicione números de página no rodapé — Arábicos, Romanos ou ABC', de: 'Nummerierte Fußzeilen hinzufügen — Arabisch, Römisch oder ABC', fr: 'Ajouter des pieds de page numérotés — arabe, romain ou alphabétique', id: 'Tambah footer bernomor — Arab, Romawi atau ABC', vi: 'Thêm chân trang có số — Ả Rập, La Mã hoặc ABC', ru: 'Добавьте нумерованные колонтитулы — арабские, римские цифры или буквы', ja: '番号付きフッターを追加 — アラビア数字、ローマ数字、またはABC', it: 'Aggiungi piè di pagina numerati — arabo, romano o ABC', ko: '번호가 매겨진 바닥글 추가 — 아라비아, 로마 숫자 또는 ABC', nl: 'Genummerde voettekst toevoegen — Arabisch, Romeins of ABC', pl: 'Dodaj numerowane stopki — arabskie, rzymskie lub ABC', tr: "PDF'ye özelleştirilebilir sayfa numaraları ekleyin", 'zh-CN': '添加编号页脚 —— 阿拉伯数字、罗马数字或字母', ar: 'أضف تذييلات مرقّمة — عربية أو رومانية أو أبجدية' },
    btns:   { en: '🔢 Add Numbers', es: '🔢 Añadir números', pt: '🔢 Adicionar números', de: '🔢 Nummern hinzufügen', fr: '🔢 Ajouter la numérotation', id: '🔢 Tambah Nomor Halaman', vi: '🔢 Thêm Số Trang', ru: '🔢 Номера страниц', ja: '🔢 ページ番号', it: '🔢 Numeri di Pagina', ko: '🔢 페이지 번호', nl: '🔢 Paginanummers', pl: '🔢 Numery Stron', tr: '🔢 Sayfa Numarası Ekle', 'zh-CN': '🔢 添加页码', ar: '🔢 إضافة أرقام الصفحات' },
    multi:       true,
    batch:       true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  meta: {
    icon:   '🏷️',
    title:  'Edit Metadata',
    desc:   'View and edit PDF title, author, subject and other fields',
    tags:   ['metadata', 'title', 'author', 'subject', 'properties', 'info',
             'document info', 'edit info', 'keywords'],
    btn:    '🏷️ Save Metadata',
    titles: { en: 'Edit Metadata', es: 'Editar Metadatos', pt: 'Editar Metadados', de: 'Metadaten Bearbeiten', fr: 'Métadonnées PDF', id: 'Edit Metadata', vi: 'Chỉnh Sửa Metadata', ru: 'Редактировать метаданные', ja: 'メタデータを編集', it: 'Modifica Metadati', ko: '메타데이터 편집', nl: 'Metadata Bewerken', pl: 'Edytuj Metadane', tr: 'PDF Meta Verisini Düzenle', 'zh-CN': '编辑元数据', ar: 'تعديل البيانات الوصفية' },
    descs:  { en: 'View and edit title, author, keywords', es: 'Ver y editar título, autor, palabras clave', pt: 'Ver e editar título, autor, palavras-chave', de: 'Titel, Autor, Schlüsselwörter anzeigen und bearbeiten', fr: 'Afficher et modifier titre, auteur, mots-clés', id: 'Lihat dan edit judul, penulis, kata kunci', vi: 'Xem và chỉnh sửa tiêu đề, tác giả, từ khóa', ru: 'Просматривайте и редактируйте заголовок, автора, ключевые слова', ja: 'タイトル、作成者、キーワードを表示・編集', it: 'Visualizza e modifica titolo, autore, parole chiave', ko: '제목, 작성자, 키워드 보기 및 편집', nl: 'Titel, auteur, trefwoorden bekijken en bewerken', pl: 'Wyświetlaj i edytuj tytuł, autora, słowa kluczowe', tr: "PDF'nin Yazar, Başlık ve anahtar kelimelerini düzenleyin", 'zh-CN': '查看并编辑标题、作者、关键词', ar: 'اعرض وعدّل العنوان والمؤلف والكلمات المفتاحية' },
    btns:   { en: '🏷️ Save Metadata', es: '🏷️ Guardar metadatos', pt: '🏷️ Salvar metadados', de: '🏷️ Metadaten speichern', fr: '🏷️ Enregistrer les métadonnées', id: '🏷️ Edit Metadata', vi: '🏷️ Chỉnh Sửa Metadata', ru: '🏷️ Редактировать метаданные', ja: '🏷️ メタデータを編集', it: '🏷️ Modifica Metadati', ko: '🏷️ 메타데이터 편집', nl: '🏷️ Metadata Bewerken', pl: '🏷️ Edytuj Metadane', tr: '🏷️ PDF Meta Verisini Düzenle', 'zh-CN': '🏷️ 保存元数据', ar: '🏷️ حفظ البيانات الوصفية' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  protect: {
    icon:   '🔒',
    title:  'Protect PDF',
    desc:   'Add open password & restrict permissions — fully client-side',
    tags:   ['protect', 'password', 'lock', 'encrypt', 'secure', 'restrict',
             'passwort', 'contraseña', 'mot de passe', 'add password'],
    btn:    '🔒 Protect PDF',
    titles: { en: 'Protect PDF', es: 'Proteger PDF', pt: 'Proteger PDF', de: 'PDF Schützen', fr: 'Protéger PDF', id: 'Lindungi PDF', vi: 'Bảo Vệ PDF', ru: 'Защитить PDF', ja: 'PDFを保護', it: 'Proteggi PDF', ko: 'PDF 보호', nl: 'PDF beveiligen', pl: 'Zabezpiecz PDF', tr: 'PDF Koru', 'zh-CN': '保护 PDF', ar: 'حماية PDF' },
    descs:  { en: 'Password & permissions — files stay on your device', es: 'Contraseña y permisos — los archivos se quedan en tu dispositivo', pt: 'Senha e permissões — os arquivos ficam no seu dispositivo', de: 'Passwort und Berechtigungen — Dateien bleiben auf deinem Gerät', fr: 'Mot de passe et permissions — les fichiers restent sur votre appareil', id: 'Kata sandi & izin — file tetap di perangkat Anda', vi: 'Mật khẩu & quyền — tệp ở lại trên thiết bị của bạn', ru: 'Пароль и права — файлы остаются на вашем устройстве', ja: 'パスワード & アクセス権 — ファイルは端末内で処理', it: 'Proteggi PDF con password — nessun upload', ko: 'PDF에 비밀번호 설정 — 업로드 없음', nl: 'PDF beveiligen met wachtwoord — geen upload', pl: 'Zabezpiecz PDF hasłem — bez przesyłania', tr: "PDF'i parolayla koru — yükleme yok", 'zh-CN': 'RC4-128 密码与权限 —— 文件留在您的设备上', ar: 'كلمة مرور وصلاحيات RC4-128 — خصوصية 100%' },
    btns:   { en: '🔒 Protect PDF', es: '🔒 Proteger PDF', pt: '🔒 Proteger PDF', de: '🔒 PDF schützen', fr: '🔒 Protéger le PDF', id: '🔒 Lindungi PDF', vi: '🔒 Bảo Vệ PDF', ru: '🔒 Защитить PDF', ja: '🔒 PDFを保護', it: '🔒 Proteggi PDF', ko: '🔒 PDF 보호', nl: '🔒 PDF beveiligen', pl: '🔒 Zabezpiecz PDF', tr: '🔒 PDF Koru', 'zh-CN': '🔒 保护 PDF', ar: '🔒 حماية PDF' },
    multi:       true,
    batch:       true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  fill: {
    icon:        '✏️',
    title:       'Fill PDF Form',
    desc:        'Fill any PDF form — text fields, checkboxes, dropdowns. No upload.',
    tags:        ['fill', 'form', 'checkbox', 'dropdown', 'text field', 'fill form',
                  'fill out', 'complete form', 'input', 'sign form', 'fill pdf forms',
                  'fill in pdf form', 'fill out pdf form', 'fill a pdf form',
                  'fill in a pdf form', 'fill out a pdf form',
                  'sign', 'signature', 'sign pdf', 'esign', 'date and signature', 'sign and date', 'add date', 'e-signature'],
    btn:         '✏️ Fill & Download PDF',
    titles: { es: 'Rellenar PDF', pt: 'Preencher PDF', de: 'PDF Formular Ausfüllen', fr: 'Remplir PDF', id: 'Isi Formulir PDF', vi: 'Điền Form PDF', ru: 'Заполнить PDF', ja: 'PDFに記入', it: 'Compila PDF', ko: 'PDF 양식 작성', nl: 'PDF Invullen', pl: 'Wypełnij PDF', tr: 'PDF Doldur', 'zh-CN': '填写 PDF 表单', ar: 'تعبئة نموذج PDF' },
    descs:  { es: 'Rellena campos y firma PDFs localmente', pt: 'Preencha campos e assine PDFs localmente', de: 'Formulare ausfüllen und PDFs lokal unterschreiben', fr: 'Remplissez des champs de formulaire et signez des PDF localement', id: 'Isi kolom formulir dan tanda tangani PDF secara lokal', vi: 'Điền trường biểu mẫu và ký PDF cục bộ', ru: 'Заполняйте поля и подписывайте PDF локально', ja: 'フォームに入力してPDFにローカルで署名', it: 'Compila campi modulo e firma PDF localmente', ko: '양식을 채우고 PDF에 로컬에서 서명', nl: "Vul formuliervelden in en onderteken PDF's lokaal", pl: 'Wypełniaj pola formularza i podpisuj PDF lokalnie', tr: "Form alanlarını doldurun ve PDF'leri yerel olarak imzalayın", 'zh-CN': '本地填写表单字段并签署 PDF', ar: 'عبّئ حقول النماذج ووقّع ملفات PDF محليًا' },
    btns:   { es: '✏️ Rellenar PDF', pt: '✏️ Preencher PDF', de: '✏️ PDF Formular Ausfüllen', fr: '✏️ Remplir PDF', id: '✏️ Isi Formulir PDF', vi: '✏️ Điền Form PDF', ru: '✏️ Заполнить PDF', ja: '✏️ PDFに記入', it: '✏️ Compila PDF', ko: '✏️ PDF 양식 작성', nl: '✏️ PDF Invullen', pl: '✏️ Wypełnij PDF', tr: '✏️ PDF Doldur', 'zh-CN': '✏️ 填写 PDF 表单', ar: '✏️ تعبئة نموذج PDF' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
    inline:      false, // requires dedicated page HTML (fillOptions div)
  },
  quickEdit: {
    icon:        '🩹',
    title:       'Quick Edit PDF',
    desc:        'Fix a typo or small text change inside a PDF — runs in your browser, no upload',
    tags:        ['quick edit', 'edit pdf text', 'fix typo in pdf', 'edit text in pdf',
                  'correct pdf', 'change pdf text', 'edit', 'modifier', 'edit file', 'edit the file', 'editing', 'editing text', 'modify', 'modification', 'change text'],
    btn:         '🩹 Save Edited PDF',
    titles: { de: 'PDF Schnell Bearbeiten', es: 'Editar Texto PDF', pt: 'Editar PDF Rápido', id: 'Edit Teks PDF', ru: 'Быстрое редактирование PDF', it: 'Modifica Rapida PDF', fr: 'Modifier le Texte d\'un PDF', ja: 'PDFをすぐ編集', 'zh-CN': '快速编辑 PDF', vi: 'Chỉnh Sửa Nhanh PDF', ko: 'PDF 빠른 편집', nl: 'PDF Tekst Bewerken', tr: 'PDF\'de Hızlı Düzenleme', pl: 'Szybka Edycja PDF', ar: 'تعديل سريع PDF' },
    descs:  { de: 'Tippfehler lokal korrigieren', es: 'Corrige una errata o un pequeño cambio de texto localmente', pt: 'Corrija um erro de digitação localmente', id: 'Perbaiki typo atau perubahan teks kecil secara lokal', ru: 'Исправьте опечатку или мелкую правку локально', it: 'Correggi un refuso o una piccola modifica di testo localmente', fr: 'Corriger une faute de frappe localement', ja: '誤字や細かい文字修正をローカルで', 'zh-CN': '本地修正错字或小范围文字改动', vi: 'Sửa lỗi gõ hoặc thay đổi văn bản nhỏ cục bộ', ko: '오타나 짧은 텍스트를 로컬에서 수정', nl: 'Herstel een typefout of kleine tekstwijziging lokaal', tr: 'Yazım hatasını veya küçük bir metni yerel olarak düzeltin', pl: 'Popraw literówkę lub drobną zmianę tekstu lokalnie', ar: 'أصلح خطأ إملائيًا أو تغييرًا نصيًا صغيرًا محليًا' },
    btns:   { de: '🩹 Bearbeitetes PDF Speichern', es: '🩹 Guardar PDF Editado', pt: '🩹 Salvar PDF Editado', id: '🩹 Simpan PDF yang Sudah Diedit', ru: '🩹 Сохранить отредактированный PDF', it: '🩹 Salva PDF Modificato', fr: '🩹 Enregistrer le PDF Modifié', ja: '🩹 編集済みPDFを保存', 'zh-CN': '🩹 保存编辑后的 PDF', vi: '🩹 Lưu PDF Đã Chỉnh Sửa', ko: '🩹 수정한 PDF 저장', nl: '🩹 Bewerkte PDF Opslaan', tr: '🩹 Düzenlenmiş PDF\'yi Kaydet', pl: '🩹 Zapisz Edytowany PDF', ar: '🩹 حفظ PDF المعدَّل' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
    inline:      false, // complex modal-based tool, same pattern as fill/formFields — dedicated page only
  },
  formFields: {
    icon:        '📝',
    title:       'Add Form Fields',
    desc:        'Turn a flat or scanned PDF into a fillable form — click to place real text fields, no upload.',
    tags:        ['add form fields', 'make pdf fillable', 'create form fields', 'add fillable fields',
                  'flat pdf to form', 'acroform', 'form field editor', 'add text field',
                  'create fillable pdf', 'pdf form creator', 'add input field', 'add field', 'add fields', 'fillable', 'fillable form', 'add fillable fields', 'editable box'],
    btn:         '📝 Add Fields & Download',
    titles: { es: 'Añadir Campos de Formulario', pt: 'Adicionar Campos de Formulário', de: 'Formularfelder Hinzufügen', fr: 'Ajouter des Champs de Formulaire', id: 'Tambahkan Kolom Formulir', vi: 'Thêm Trường Biểu Mẫu', ru: 'Добавить Поля Формы', ja: 'フォームフィールドを追加', it: 'Aggiungi Campi Modulo', ko: '양식 필드 추가', nl: 'Formuliervelden Toevoegen', pl: 'Dodaj Pola Formularza', tr: 'Form Alanı Ekle', 'zh-CN': '添加表单字段', ar: 'إضافة حقول نموذج' },
    descs:  { es: 'Convierte un PDF plano o escaneado en un formulario rellenable — coloca campos de texto con un clic, sin subir nada.', pt: 'Transforme um PDF simples ou digitalizado num formulário preenchível — clique para posicionar campos de texto, sem enviar nada.', de: 'Wandle ein einfaches PDF in ein ausfüllbares Formular um — platziere Textfelder per Klick, kein Upload.', fr: 'Transformez un PDF plat ou scanné en formulaire remplissable — placez des champs de texte en un clic, sans upload.', id: 'Ubah PDF datar atau hasil pindai menjadi formulir yang bisa diisi — klik untuk menempatkan kolom teks, tanpa unggah.', vi: 'Biến PDF phẳng hoặc quét thành biểu mẫu có thể điền — nhấp để đặt trường văn bản, không cần tải lên.', ru: 'Превратите плоский или сканированный PDF в заполняемую форму — кликните, чтобы разместить текстовые поля, без загрузки на сервер.', ja: 'フラットなPDFやスキャンしたPDFを入力可能なフォームに変換 — クリックしてテキストフィールドを配置、アップロード不要。', it: 'Trasforma un PDF piatto o scansionato in un modulo compilabile — clicca per posizionare campi di testo, senza caricamenti.', ko: '평면 또는 스캔한 PDF를 작성 가능한 양식으로 변환 — 클릭으로 텍스트 필드를 배치, 업로드 없이.', nl: "Maak van een plat of gescand PDF een invulbaar formulier — klik om tekstvelden te plaatsen, zonder uploaden.", pl: 'Zamień płaski lub zeskanowany PDF w formularz do wypełnienia — kliknij, aby umieścić pola tekstowe, bez przesyłania.', tr: "Düz veya taranmış bir PDF'yi doldurulabilir forma dönüştürün — metin alanlarını tıklayarak yerleştirin, yükleme yapmadan.", 'zh-CN': '将扁平或扫描的 PDF 转换为可填写表单 — 点击放置文本字段，无需上传。', ar: 'حوّل ملف PDF مسطحًا أو ممسوحًا ضوئيًا إلى نموذج قابل للتعبئة — انقر لوضع حقول نصية، دون رفع أي ملف.' },
    btns:   { es: '📝 Añadir Campos y Descargar', pt: '📝 Adicionar Campos e Baixar', de: '📝 Felder Hinzufügen & Herunterladen', fr: '📝 Ajouter les Champs et Télécharger', id: '📝 Tambah Kolom & Unduh', vi: '📝 Thêm Trường & Tải Xuống', ru: '📝 Добавить Поля и Скачать', ja: '📝 フィールドを追加してダウンロード', it: '📝 Aggiungi Campi e Scarica', ko: '📝 필드 추가 후 다운로드', nl: '📝 Velden Toevoegen & Downloaden', pl: '📝 Dodaj Pola i Pobierz', tr: '📝 Alan Ekle ve İndir', 'zh-CN': '📝 添加字段并下载', ar: '📝 إضافة الحقول والتنزيل' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
    inline:      false, // dedicated-page-only, same pattern as 'fill' — canvas-based click-to-place editor, not designed to render inline in the homepage toolArea
  },
  'compress-email': {
    icon:        '📧',
    title:       'Compress PDF for Email',
    desc:        'Maximum compression — 96 DPI — optimized to fit Gmail and Outlook limits',
    tags:        ['email', 'gmail', 'outlook', 'send pdf', 'attach', 'small file',
                  'compress for email', 'email pdf', 'too large for email'],
    btn:         '📧 Compress for Email',
    // This tool's pages are hand-maintained static HTML (not generated from
    // tools-config.json — see scripts/build.py's SPECIALTY_PAGES), so these
    // translations are copied verbatim from the actual SSR'd #toolTitle/
    // #toolDesc/#mergeBtn text in de/es/pt/fr's compress-for-email pages,
    // not derived from cardNames/cardDescs like the tools-config-backed ones.
    titles: { de: 'PDF für E-Mail komprimieren', es: 'Comprimir PDF para email', pt: 'Comprimir PDF para email', fr: 'Compresser PDF pour email', id: 'Kompres PDF untuk Email', vi: 'Nén PDF để Gửi Email', ru: 'Сжать PDF для Email', ja: 'メール用にPDFを圧縮', it: 'Comprimi PDF per Email', ko: '이메일용 PDF 압축', nl: 'PDF comprimeren voor e-mail', pl: 'Kompresuj PDF do e-maila', tr: 'E-posta için PDF Sıkıştır' },
    descs:  { de: 'Maximale Komprimierung — 96 DPI — optimiert für Gmail und Outlook', es: 'Compresión máxima — 96 DPI — optimizado para Gmail y Outlook', pt: 'Compressão máxima — 96 DPI — otimizada para Gmail e Outlook', fr: 'Compression maximale — 96 DPI — optimisé pour Gmail et Outlook', id: 'Kompresi maksimal — 96 DPI — dioptimalkan untuk batas Gmail dan Outlook', vi: 'Nén tối đa — 96 DPI — tối ưu cho giới hạn Gmail và Outlook', ru: 'Максимальное сжатие — 96 DPI — оптимизировано под лимиты Gmail и Outlook', ja: '最大圧縮 — 96 DPI — GmailとOutlookの上限に最適化', it: 'Compressione massima — 96 DPI — ottimizzato per i limiti di Gmail e Outlook', ko: '최대 압축 — 96 DPI — Gmail 및 Outlook 제한에 최적화', nl: 'Maximale compressie — 96 DPI — geoptimaliseerd voor Gmail- en Outlook-limieten', pl: 'Maksymalna kompresja — 96 DPI — zoptymalizowane pod limity Gmaila i Outlooka', tr: 'Maksimum sıkıştırma — 96 DPI — Gmail ve Outlook sınırlarına göre optimize edildi' },
    btns:   { de: '📧 Für E-Mail komprimieren', es: '📧 Comprimir para email', pt: '🗜️ Comprimir para email', fr: '📧 Compresser pour email', id: '📧 Kompres untuk Email', vi: '📧 Nén để Gửi Email', ru: '📧 Сжать для email', ja: '📧 メール用に圧縮', it: '📧 Comprimi per email', ko: '📧 이메일용으로 압축', nl: '📧 Comprimeren voor e-mail', pl: '📧 Kompresuj do e-maila', tr: '📧 E-posta için sıkıştır' },
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  'draw-pdf': {
    icon:        '✏️',
    title:       'Draw on PDF',
    desc:        'Annotate PDFs with arrows, text and shapes — private, no upload',
    tags:        ['draw', 'annotate', 'annotation', 'mark up', 'markup', 'arrow', 'shape',
                  'text box', 'freehand', 'highlight', 'doodle', 'write on pdf',
                  'type on pdf', 'no fillable fields', 'add text to flat pdf',
                  'add image', 'add image to pdf', 'insert image', 'paste an image', 'paste image',
                  'add picture', 'add photo to pdf', 'add logo', 'image on pdf', 'add signature image'],
    titles: { en: 'Draw on PDF', es: 'Dibujar en PDF', pt: 'Desenhar no PDF', de: 'Auf PDF zeichnen', fr: 'Dessiner sur PDF', id: 'Gambar di PDF', vi: 'Vẽ lên PDF', ru: 'Рисовать на PDF', ja: 'PDFに描画', it: 'Disegna su PDF', ko: 'PDF에 그리기', nl: 'Tekenen op PDF', pl: 'Rysuj na PDF', tr: "PDF'e Çiz" },
    descs:  { en: 'Annotate PDFs with arrows, text and shapes — private, no upload', es: 'Anota PDFs con flechas, texto y formas — privado, sin subida', pt: 'Anote PDFs com setas, texto e formas — privado, sem upload', de: 'PDFs mit Pfeilen, Text und Formen annotieren — privat, kein Upload', fr: 'Annotez des PDFs avec flèches, texte et formes — privé, sans upload', id: 'Beri anotasi PDF dengan panah, teks, dan bentuk — privat, tanpa unggah', vi: 'Chú thích PDF bằng mũi tên, văn bản và hình dạng — riêng tư, không tải lên', ru: 'Аннотируйте PDF стрелками, текстом и фигурами — приватно, без загрузки', ja: '矢印、テキスト、図形でPDFに注釈を付ける — プライベート、アップロード不要', it: 'Annota i PDF con frecce, testo e forme — privato, senza upload', ko: '화살표, 텍스트, 도형으로 PDF에 주석 달기 — 비공개, 업로드 없음', nl: "PDF's annoteren met pijlen, tekst en vormen — privé, geen upload", pl: 'Dodawaj adnotacje do PDF strzałkami, tekstem i kształtami — prywatnie, bez przesyłania', tr: "Ok, metin ve şekillerle PDF'e not ekleyin — gizli, yükleme yok" },
    btns:   { en: '✏️ Save PDF', es: '✏️ Guardar PDF', pt: '✏️ Salvar PDF', de: '✏️ PDF speichern', fr: '✏️ Enregistrer le PDF', id: '✏️ Simpan PDF', vi: '✏️ Lưu PDF', ru: '✏️ Сохранить PDF', ja: '✏️ PDFを保存', it: '✏️ Salva PDF', ko: '✏️ PDF 저장', nl: '✏️ PDF opslaan', pl: '✏️ Zapisz PDF', tr: "✏️ PDF'i Kaydet" },
    btn:         '✏️ Save PDF',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
    inline:      false, // requires dedicated page HTML (pdfCanvas, drawCanvas, canvasArea)
  },
  ocr: {
    icon:        '🔍',
    title:       'OCR PDF',
    desc:        'Extract text from scanned PDFs — runs in your browser, no upload',
    tags:        ['ocr', 'extract text', 'scanned', 'scan to text', 'text recognition',
                  'searchable', 'make searchable', 'image to text', 'recognize text'],
    titles: { en: 'OCR PDF', es: 'OCR PDF', pt: 'OCR de PDF', de: 'PDF-Texterkennung', fr: 'PDF OCR', id: 'OCR PDF', vi: 'Nhận Dạng Văn Bản', ru: 'Распознать Текст', ja: 'PDF文字認識', it: 'Riconosci Testo PDF', ko: 'PDF 문자 인식', nl: 'PDF Tekstherkenning', pl: 'Rozpoznaj Tekst PDF', tr: 'PDF Metin Tanıma', 'zh-CN': 'OCR 识别 PDF', ar: 'التعرف الضوئي على PDF' },
    descs:  { en: 'Extract text from scanned PDFs — runs in your browser, no upload', es: 'Extrae texto de PDFs escaneados — funciona en tu navegador, sin subida', pt: 'Extraia texto de PDFs digitalizados — funciona no seu navegador, sem upload', de: 'Text aus gescannten PDFs extrahieren — läuft im Browser, kein Upload', fr: 'Extraire le texte des PDFs numérisés — dans votre navigateur, sans upload', id: 'Ekstrak teks dari PDF hasil scan — di browser Anda, tanpa unggah', vi: 'Trích xuất văn bản từ PDF scan — chạy trong trình duyệt, không tải lên', ru: 'Извлекайте текст из отсканированных PDF — прямо в браузере, без загрузки', ja: 'スキャンPDFからテキストを抽出 — ブラウザ内で処理、アップロード不要', it: 'Estrai il testo dai PDF scansionati — nel browser, senza caricamento', ko: '스캔한 PDF에서 텍스트 추출 — 브라우저에서 실행, 업로드 없음', nl: "Haal tekst uit gescande PDF's — in je browser, zonder upload", pl: 'Wyodrębnij tekst z zeskanowanych PDF-ów — w przeglądarce, bez przesyłania', tr: "Taranan PDF'lerden metin çıkarın — tarayıcınızda, yükleme yok", 'zh-CN': '从扫描版 PDF 中提取文字 —— 在浏览器中运行，无需上传', ar: 'استخرج النص من ملفات PDF الممسوحة ضوئيًا — يعمل في متصفحك، بدون رفع' },
    btns:   { en: '🔍 Make PDF Searchable', es: '🔍 Hacer PDF buscable', pt: '🔍 Tornar PDF pesquisável', de: '🔍 PDF durchsuchbar machen', fr: '🔍 Rendre le PDF cherchable', id: '🔍 Buat PDF Bisa Dicari', vi: '🔍 Làm PDF Có Thể Tìm Kiếm', ru: '🔍 Распознать текст в PDF', ja: '🔍 PDFを検索可能にする', it: '🔍 Rendi il PDF Ricercabile', ko: '🔍 PDF를 검색 가능하게 만들기', nl: '🔍 PDF Doorzoekbaar Maken', pl: '🔍 Rozpoznaj Tekst w PDF', tr: "🔍 PDF'i Aranabilir Yap", 'zh-CN': '🔍 让 PDF 可搜索', ar: '🔍 اجعل PDF قابلًا للبحث' },
    btn:         '🔍 Make PDF Searchable',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  'pdf2word': {
    icon:        '📝',
    title:       'PDF to Word',
    desc:        'Convert PDF to editable .docx — runs in your browser, no upload',
    tags:        ['word', 'docx', 'convert to word', 'pdf to docx', 'editable',
                  'pdf to doc', 'open in word', 'export to word'],
    titles: { en: 'PDF to Word', es: 'PDF a Word', pt: 'PDF para Word', de: 'PDF zu Word', fr: 'PDF en Word', id: 'PDF ke Word', vi: 'PDF sang Word', ru: 'PDF в Word', ja: 'PDFをWordに', tr: "PDF'den Word'e", it: 'PDF in Word', ko: 'PDF를 Word로', nl: 'PDF naar Word', pl: 'PDF do Word', 'zh-CN': 'PDF 转 Word', ar: 'PDF إلى Word' },
    descs:  { en: 'Convert PDF to editable .docx — runs in your browser, no upload', es: 'Convierte PDF a .docx editable — funciona en tu navegador, sin subida', pt: 'Converta PDF para .docx editável — funciona no seu navegador, sem upload', de: 'PDF in bearbeitbares .docx konvertieren — läuft im Browser, kein Upload', fr: 'Convertir PDF en .docx éditable — dans votre navigateur, sans upload', id: 'Konversi PDF ke .docx yang dapat diedit — tanpa upload, file tetap di perangkat Anda', vi: 'Chuyển đổi PDF sang .docx có thể chỉnh sửa — không tải lên, tệp ở lại trên thiết bị của bạn', ru: 'Конвертируйте PDF в редактируемый .docx — без загрузки, файлы остаются на вашем устройстве', ja: 'PDFを編集可能な.docxに変換 — アップロード不要、ファイルは端末内で処理', tr: "PDF'yi düzenlenebilir Word belgesine dönüştürün", it: 'Converti PDF in documento .docx modificabile. Senza caricamento, senza account.', ko: 'PDF를 편집 가능한 .docx 문서로 변환. 업로드 없음, 계정 불필요.', nl: 'Converteer PDF naar bewerkbaar .docx-document. Zonder upload, zonder account.', pl: 'Konwertuj PDF do edytowalnego dokumentu .docx. Bez przesyłania, bez konta.', 'zh-CN': '将 PDF 转换为可编辑的 .docx —— 无需上传，文件留在您的设备上', ar: 'حوّل PDF إلى ‎.docx‏ قابل للتحرير — بدون رفع، خصوصية 100%' },
    btns:   { en: '📝 Convert to Word', es: '📝 Convertir a Word', pt: '📝 Converter para Word', de: '📝 In Word konvertieren', fr: '📝 Convertir en Word', id: '📝 PDF ke Word', vi: '📝 PDF sang Word', ru: '📝 PDF в Word', ja: '📝 PDFをWordに', tr: "📝 PDF'den Word'e", it: '📝 PDF in Word', ko: '📝 PDF를 Word로', nl: '📝 PDF naar Word', pl: '📝 PDF do Word', 'zh-CN': '📝 转换为 Word', ar: '📝 تحويل إلى Word' },
    btn:         '📝 Convert to Word',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  'pdf2excel': {
    icon:        '📊',
    title:       'PDF to Excel',
    desc:        'Extract tables from PDF into an .xlsx spreadsheet — runs in your browser, no upload',
    tags:        ['excel', 'xlsx', 'convert to excel', 'pdf to xlsx', 'extract table',
                  'pdf to spreadsheet', 'export to excel', 'table extraction'],
    titles: { en: 'PDF to Excel', es: 'PDF a Excel', pt: 'PDF para Excel', de: 'PDF zu Excel', fr: 'PDF en Excel', id: 'PDF ke Excel', vi: 'PDF sang Excel', ru: 'PDF в Excel', ja: 'PDFからExcel', it: 'PDF in Excel', ko: 'PDF를 Excel로', nl: 'PDF naar Excel', pl: 'PDF do Excel', tr: "PDF'den Excel'e", 'zh-CN': 'PDF 转 Excel', ar: 'PDF إلى Excel' },
    descs:  { en: 'Extract tables from PDF into an .xlsx spreadsheet — runs in your browser, no upload', es: 'Extrae tablas de PDF a una hoja de cálculo .xlsx — funciona en tu navegador, sin subida', pt: 'Extraia tabelas do PDF para uma planilha .xlsx — funciona no seu navegador, sem upload', de: 'Tabellen aus PDF in eine .xlsx-Datei extrahieren — läuft im Browser, kein Upload', fr: "Extraire les tableaux d'un PDF vers une feuille .xlsx — dans votre navigateur, sans envoi", id: 'Konversi tabel PDF ke file .xlsx nyata. Tanpa unggah, tanpa akun.', vi: 'Chuyển bảng PDF thành file .xlsx thực sự. Không tải lên, không cần tài khoản.', ru: 'Конвертируйте таблицы PDF в настоящий .xlsx файл. Без загрузки, без аккаунта.', ja: 'PDFの表を本物の.xlsxファイルに変換。アップロードなし、アカウント不要。', it: 'Converti le tabelle PDF in un vero file .xlsx. Senza caricamento, senza account.', ko: 'PDF 표를 실제 .xlsx 파일로 변환. 업로드 없음, 계정 불필요.', nl: 'Converteer PDF-tabellen naar een echt .xlsx-bestand. Zonder upload, zonder account.', pl: 'Konwertuj tabele PDF do prawdziwego pliku .xlsx. Bez przesyłania, bez konta.', tr: "PDF tablolarını Excel'e dönüştürün", 'zh-CN': '将 PDF 中的表格提取为 .xlsx 电子表格 —— 在浏览器中运行，无需上传', ar: 'استخرج الجداول من PDF إلى جدول بيانات ‎.xlsx‏ — يعمل في متصفحك، بدون رفع' },
    btns:   { en: '📊 Convert to Excel', es: '📊 Convertir a Excel', pt: '📊 Converter para Excel', de: '📊 In Excel konvertieren', fr: '📊 Convertir en Excel', id: '📊 PDF ke Excel', vi: '📊 PDF sang Excel', ru: '📊 PDF в Excel', ja: '📊 PDFからExcel', it: '📊 PDF in Excel', ko: '📊 PDF를 Excel로', nl: '📊 PDF naar Excel', pl: '📊 PDF do Excel', tr: "📊 PDF'den Excel'e", 'zh-CN': '📊 转换为 Excel', ar: '📊 تحويل إلى Excel' },
    btn:         '📊 Convert to Excel',
    multi:       true,
    batch:       true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  excel2pdf: {
    icon: '📈',
    title: 'Excel to PDF',
    desc: "Turn an Excel or CSV table into a PDF — every column on the page, nothing uploaded",
    btn: '📈 Convert to PDF',
    tags: ['excel to pdf', 'xlsx to pdf', 'csv to pdf', 'convert excel to pdf', 'spreadsheet to pdf', 'print excel to pdf', 'excel pdf', 'sheet to pdf', 'wps to pdf', 'table to pdf'],
    titles: {"en": "Excel to PDF", "zh-CN": "Excel 转 PDF", "ru": "Excel в PDF", "es": "Excel a PDF", "pt": "Excel para PDF", "de": "Excel zu PDF", "fr": "Excel en PDF", "it": "Excel in PDF", "nl": "Excel naar PDF", "pl": "Excel do PDF", "id": "Excel ke PDF", "vi": "Excel sang PDF", "ja": "ExcelからPDF", "ko": "Excel을 PDF로", "tr": "Excel'den PDF'e", "ar": "Excel إلى PDF"},
    descs: {"en": "Turn an Excel or CSV table into a PDF — every column on the page, nothing uploaded", "zh-CN": "将 Excel 或 CSV 表格转为 PDF — 所有列都在页面内，不上传", "ru": "Таблица Excel или CSV в PDF — все столбцы на странице, без загрузки", "es": "Convierte una tabla de Excel o CSV en PDF — todas las columnas en la página, sin subir nada", "pt": "Converta uma planilha Excel ou CSV em PDF — todas as colunas na página, sem upload", "de": "Excel- oder CSV-Tabelle als PDF — alle Spalten auf der Seite, ohne Upload", "fr": "Transformez un tableau Excel ou CSV en PDF — toutes les colonnes sur la page, sans envoi", "it": "Trasforma una tabella Excel o CSV in PDF — tutte le colonne nella pagina, senza caricamenti", "nl": "Zet een Excel- of CSV-tabel om naar pdf — alle kolommen op de pagina, zonder upload", "pl": "Zamień tabelę Excel lub CSV na PDF — wszystkie kolumny na stronie, bez przesyłania", "id": "Ubah tabel Excel atau CSV menjadi PDF — semua kolom muat di halaman, tanpa unggah", "vi": "Chuyển bảng Excel hoặc CSV sang PDF — mọi cột nằm trong trang, không tải lên", "ja": "Excel・CSV の表を PDF に — すべての列をページ内に、アップロードなし", "ko": "Excel 또는 CSV 표를 PDF로 — 모든 열을 페이지 안에, 업로드 없음", "tr": "Excel veya CSV tablosunu PDF'e çevirin — tüm sütunlar sayfada, yükleme yok", "ar": "حوّل جدول Excel أو CSV إلى PDF — كل الأعمدة داخل الصفحة، دون رفع"},
    btns: {"en": "📈 Convert to PDF", "zh-CN": "📈 转换为 PDF", "ru": "📈 Конвертировать в PDF", "es": "📈 Convertir a PDF", "pt": "📈 Converter para PDF", "de": "📈 In PDF umwandeln", "fr": "📈 Convertir en PDF", "it": "📈 Converti in PDF", "nl": "📈 Omzetten naar PDF", "pl": "📈 Konwertuj do PDF", "id": "📈 Konversi ke PDF", "vi": "📈 Chuyển sang PDF", "ja": "📈 PDFに変換", "ko": "📈 PDF로 변환", "tr": "📈 PDF'e dönüştür", "ar": "📈 تحويل إلى PDF"},
    accept: '.xlsx,.xlsm,.csv,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,text/csv,text/tab-separated-values',
    multi: true,
    implemented: true,
  },
  'pdf2ppt': {
    icon:        '📽️',
    title:       'PDF to PowerPoint',
    desc:        'Turn a PDF into PowerPoint slides with editable text — runs in your browser, no upload',
    tags:        ['powerpoint', 'pptx', 'convert to powerpoint', 'pdf to pptx',
                  'pdf to slides', 'export to powerpoint', 'pdf to presentation'],
    titles: { en: 'PDF to PowerPoint', es: 'PDF a PowerPoint', pt: 'PDF para PowerPoint', de: 'PDF zu PowerPoint', fr: 'PDF en PowerPoint', tr: "PDF'den PowerPoint'e", id: 'PDF ke PowerPoint', vi: 'PDF sang PowerPoint', ru: 'PDF в PowerPoint', ja: 'PDFからPowerPoint', it: 'PDF in PowerPoint', ko: 'PDF를 PowerPoint로', nl: 'PDF naar PowerPoint', pl: 'PDF do PowerPoint', 'zh-CN': 'PDF 转 PowerPoint', ar: 'PDF إلى PowerPoint' },
    descs:  { en: 'Turn a PDF into PowerPoint slides with editable text — runs in your browser, no upload', es: 'Convierte páginas PDF en una presentación localmente', pt: 'Converta páginas PDF em uma apresentação localmente', de: 'PDF-Seiten lokal in eine Präsentation umwandeln', fr: 'Convertir les pages PDF en diaporama localement', tr: "PDF'yi PowerPoint sunumuna dönüştürün", id: 'Konversi halaman PDF ke slide .pptx. Tanpa unggah, tanpa akun.', vi: 'Chuyển trang PDF thành slide .pptx. Không tải lên, không cần tài khoản.', ru: 'Конвертируйте страницы PDF в слайды .pptx. Без загрузки, без аккаунта.', ja: 'PDFページを.pptxスライドに変換。アップロードなし、アカウント不要。', it: 'Converti pagine PDF in slide .pptx. Senza caricamento, senza account.', ko: 'PDF 페이지를 .pptx 슬라이드로 변환. 업로드 없음, 계정 불필요.', nl: "Converteer PDF-pagina's naar .pptx-slides. Zonder upload, zonder account.", pl: 'Konwertuj strony PDF do slajdów .pptx. Bez przesyłania, bez konta.', 'zh-CN': '在本地将 PDF 转为文字可编辑的 PPT 幻灯片', ar: 'حوّل صفحات PDF إلى عرض شرائح محليًا' },
    btns:   { en: '📽️ Convert to PowerPoint', es: '📽️ PDF a PowerPoint', pt: '📽️ PDF para PowerPoint', de: '📽️ PDF zu PowerPoint', fr: '📽️ PDF en PowerPoint', tr: "📽️ PDF'den PowerPoint'e", id: '📽️ PDF ke PowerPoint', vi: '📽️ PDF sang PowerPoint', ru: '📽️ PDF в PowerPoint', ja: '📽️ PDFからPowerPoint', it: '📽️ PDF in PowerPoint', ko: '📽️ PDF를 PowerPoint로', nl: '📽️ PDF naar PowerPoint', pl: '📽️ PDF do PowerPoint', 'zh-CN': '📽️ 转换为 PowerPoint', ar: '📽️ تحويل إلى PowerPoint' },
    btn:         '📽️ Convert to PowerPoint',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  'pdf2md': {
    icon:        '📝',
    title:       'PDF to Markdown',
    desc:        'Convert PDF text, headings and lists into Markdown — runs in your browser, no upload',
    tags:        ['markdown', 'convert to markdown', 'pdf to md',
                  'pdf to markdown', 'export to markdown', 'pdf to text', 'md'],
    titles: { en: 'PDF to Markdown', es: 'PDF a Markdown', pt: 'PDF para Markdown', de: 'PDF zu Markdown', fr: 'PDF en Markdown', tr: "PDF'den Markdown'a", id: 'PDF ke Markdown', vi: 'PDF sang Markdown', ru: 'PDF в Markdown', ja: 'PDFからMarkdown', it: 'PDF in Markdown', ko: 'PDF를 Markdown으로', nl: 'PDF naar Markdown', pl: 'PDF do Markdown', 'zh-CN': 'PDF 转 Markdown', ar: 'PDF إلى Markdown' },
    descs:  { en: 'Convert PDF text, headings and lists into Markdown — runs in your browser, no upload', es: 'Convierte texto PDF en archivos .md limpios localmente', pt: 'Converta texto PDF em arquivos .md limpos localmente', de: 'PDF-Text lokal in saubere .md-Dateien umwandeln', fr: 'Convertir le texte PDF en fichiers .md propres localement', tr: "PDF'yi Markdown formatına dönüştürün", id: 'Konversi PDF ke teks Markdown yang ringan. Tanpa unggah, tanpa akun.', vi: 'Chuyển PDF sang văn bản Markdown nhẹ. Không tải lên, không cần tài khoản.', ru: 'Конвертируйте PDF в лёгкий текст Markdown. Без загрузки, без аккаунта.', ja: 'PDFを軽量Markdownテキストに変換。アップロードなし、アカウント不要。', it: 'Converti PDF in testo Markdown leggero. Senza caricamento, senza account.', ko: 'PDF를 가벼운 Markdown 텍스트로 변환. 업로드 없음, 계정 불필요.', nl: 'Converteer PDF naar lichte Markdown-tekst. Zonder upload, zonder account.', pl: 'Konwertuj PDF do lekkiego tekstu Markdown. Bez przesyłania, bez konta.', 'zh-CN': '将 PDF 中的文字、标题和列表转换为 Markdown —— 在浏览器中运行，无需上传', ar: 'حوّل نص PDF وعناوينه وقوائمه إلى Markdown — يعمل في متصفحك، بدون رفع' },
    btns:   { en: '📝 Convert to Markdown', es: '📝 PDF a Markdown', pt: '📝 PDF para Markdown', de: '📝 PDF zu Markdown', fr: '📝 PDF en Markdown', tr: "📝 PDF'den Markdown'a", id: '📝 PDF ke Markdown', vi: '📝 PDF sang Markdown', ru: '📝 PDF в Markdown', ja: '📝 PDFからMarkdown', it: '📝 PDF in Markdown', ko: '📝 PDF를 Markdown으로', nl: '📝 PDF naar Markdown', pl: '📝 PDF do Markdown', 'zh-CN': '📝 转换为 Markdown', ar: '📝 تحويل إلى Markdown' },
    btn:         '📝 Convert to Markdown',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  // EN-only, no titles/descs/btns dicts — getLocalizedTool() (above) falls
  // back to title/desc/btn for any locale, same pattern already documented
  // on scanDocument below. Has a real homepage tool-card (see index.html +
  // all 13 other homepages) unlike scanDocument's "search/tags only" v1 —
  // just not translated into the other 13 locales yet.
  docx2pdf: {
    icon:        '📄',
    title:       'Word to PDF',
    desc:        'Convert a .docx file to PDF — runs in your browser, no upload',
    tags:        ['word to pdf', 'docx to pdf', 'convert word to pdf', 'doc to pdf',
                  'docx converter', 'word converter'],
    btn:         '📄 Convert to PDF',
    multi:       false,
    accept:      '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    implemented: true,
  },
  unlock: {
    icon:        '🔓',
    title:       'Unlock PDF',
    desc:        'Remove PDF password protection — runs in your browser, no upload',
    tags:        ['unlock pdf', 'remove password', 'remove pdf password',
                  'open protected pdf', 'decrypt pdf', 'pdf password remover',
                  'unprotect', 'unprotect pdf', 'remove protection'],
    titles: { en: 'Unlock PDF', es: 'Desbloquear PDF', pt: 'Desbloquear PDF', de: 'PDF entsperren', fr: 'Déverrouiller PDF', id: 'Buka Kunci PDF', vi: 'Mở Khóa PDF', ru: 'Разблокировать PDF', ja: 'PDFのロック解除', it: 'Sblocca PDF', ko: 'PDF 잠금 해제', nl: 'PDF Ontgrendelen', pl: 'Odblokuj PDF', tr: 'PDF Kilidi Aç', 'zh-CN': '解锁 PDF', ar: 'فتح قفل PDF' },
    descs:  { en: 'Remove PDF password protection — runs in your browser, no upload', es: 'Elimina la protección por contraseña localmente', pt: 'Remova a proteção por senha localmente', de: 'Passwortschutz lokal entfernen', fr: 'Supprimer la protection par mot de passe localement', id: 'Hapus proteksi kata sandi secara lokal', vi: 'Xóa bảo vệ mật khẩu cục bộ', ru: 'Снимите защиту паролем локально', ja: 'パスワード保護をローカルで削除', it: 'Rimuovi la protezione password localmente', ko: '로컬에서 비밀번호 보호 제거', nl: 'Verwijder wachtwoordbeveiliging lokaal', pl: 'Usuń zabezpieczenie hasłem lokalnie', tr: "PDF'den parola ve kısıtlamaları kaldırın", 'zh-CN': '本地移除密码保护', ar: 'أزل حماية كلمة المرور محليًا' },
    btns:   { en: '🔓 Remove Password Protection', es: '🔓 Desbloquear PDF', pt: '🔓 Desbloquear PDF', de: '🔓 PDF entsperren', fr: '🔓 Déverrouiller PDF', id: '🔓 Buka Kunci PDF', vi: '🔓 Mở Khóa PDF', ru: '🔓 Разблокировать PDF', ja: '🔓 PDFのロック解除', it: '🔓 Sblocca PDF', ko: '🔓 PDF 잠금 해제', nl: '🔓 PDF Ontgrendelen', pl: '🔓 Odblokuj PDF', tr: '🔓 PDF Kilidi Aç', 'zh-CN': '🔓 解锁 PDF', ar: '🔓 فتح قفل PDF' },
    btn:         '🔓 Remove Password Protection',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  flatten: {
    icon:        '🔒',
    title:       'Flatten PDF',
    desc:        'Bake form fields into the page — make PDF non-editable',
    tags:        ['flatten', 'lock form', 'non-editable', 'bake fields', 'lock pdf',
                  'freeze form', 'lock fields', 'make non editable', 'remove form fields'],
    titles: { en: 'Flatten PDF', es: 'Aplanar PDF', pt: 'Achatar PDF', de: 'PDF glätten', fr: 'Aplatir PDF', id: 'Ratakan PDF', vi: 'Làm Phẳng PDF', ru: 'Зафиксировать PDF', ja: 'PDFをフラット化', it: 'Appiattisci PDF', ko: 'PDF 평면화', nl: 'PDF Afvlakken', pl: 'Spłaszcz PDF', tr: 'PDF Düzleştir', 'zh-CN': '展平 PDF', ar: 'تسطيح PDF' },
    descs:  { en: 'Bake form fields into the page — make PDF non-editable', es: 'Incrusta campos de formulario — hace el PDF no editable', pt: 'Incorpora campos de formulário — torna o PDF não editável', de: 'Formularfelder einbetten — PDF nicht bearbeitbar machen', fr: 'Intégrer les champs de formulaire — rendre le PDF non modifiable', id: 'Tanam kolom formulir ke halaman — cegah pengeditan', vi: 'Nhúng trường biểu mẫu vào trang — ngăn chỉnh sửa', ru: 'Встройте поля формы в страницу — предотвратите редактирование', ja: 'フォームフィールドをページに焼き付け — 編集を防止', it: 'Incorpora i campi del modulo nella pagina — impedisci la modifica', ko: '양식 필드를 페이지에 영구 반영 — 편집 방지', nl: 'Bak formuliervelden in de pagina — voorkom bewerking', pl: 'Wpisz pola formularza na stałe w stronę — zapobiegaj edycji', tr: 'PDF form alanlarını kalıcı olarak kilitleyin', 'zh-CN': '将表单字段固化到页面中 —— 使 PDF 不可编辑', ar: 'ثبّت حقول النموذج في الصفحة — اجعل PDF غير قابل للتحرير' },
    btns:   { en: '🔒 Lock PDF Form', es: '🔒 Bloquear formulario', pt: '🔒 Bloquear formulário', de: '🔒 Formular sperren', fr: '🔒 Verrouiller le formulaire', id: '🔒 Ratakan PDF', vi: '🔒 Làm Phẳng PDF', ru: '🔒 Зафиксировать PDF', ja: '🔒 PDFをフラット化', it: '🔒 Appiattisci PDF', ko: '🔒 PDF 평면화', nl: '🔒 PDF Afvlakken', pl: '🔒 Spłaszcz PDF', tr: '🔒 PDF Düzleştir', 'zh-CN': '🔒 展平 PDF', ar: '🔒 تسطيح PDF' },
    btn:         '🔒 Lock PDF Form',
    multi:       true,
    batch:       true, // 2+ files → sequential queue + ZIP (processor.js's BATCH_TOOLS)
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  compare: {
    icon:        '⚖️',
    title:       'Compare PDF',
    desc:        'Compare two PDFs and highlight differences — files stay on your device, no upload',
    tags:        ['compare', 'diff', 'difference', 'changes', 'compare pdfs', 'compare two pdfs',
                  'find changes', 'document comparison', 'pdf diff', 'highlight differences'],
    titles: { en: 'Compare PDF', es: 'Comparar PDF', pt: 'Comparar PDF', de: 'PDF vergleichen', fr: 'Comparer des PDF', id: 'Bandingkan PDF', vi: 'So Sánh PDF', ru: 'Сравнить PDF', ja: 'PDFを比較', it: 'Confronta PDF', ko: 'PDF 비교', nl: "PDF's vergelijken", pl: 'Porównaj PDF', tr: 'PDF Karşılaştır', 'zh-CN': '对比 PDF', ar: 'مقارنة PDF' },
    descs:  { en: 'Compare two PDFs and highlight differences — files stay on your device, no upload', es: 'Compara dos PDFs y resalta las diferencias — los archivos se quedan en tu dispositivo, sin subida', pt: 'Compare dois PDFs e destaque as diferenças — os arquivos ficam no seu dispositivo, sem upload', de: 'Vergleiche zwei PDFs und markiere Unterschiede — Dateien bleiben auf deinem Gerät, kein Upload', fr: 'Comparez deux PDF et mettez en évidence les différences — les fichiers restent sur votre appareil, sans upload', id: 'Bandingkan dua PDF dan soroti perbedaannya — file tetap di perangkat Anda, tanpa unggah', vi: 'So sánh hai PDF và làm nổi bật sự khác biệt — tệp ở lại trên thiết bị của bạn, không tải lên', ru: 'Сравните два PDF и выделите различия — файлы остаются на вашем устройстве, без загрузки', ja: '2つのPDFを比較して差分をハイライト — ファイルは端末内で処理、アップロード不要', it: 'Confronta due PDF ed evidenzia le differenze — i file restano sul tuo dispositivo, senza upload', ko: '두 PDF를 비교하고 차이점을 강조 표시 — 파일은 기기에서 처리, 업로드 없음', nl: "Vergelijk twee PDF's en markeer verschillen — bestanden blijven op je apparaat, geen upload", pl: 'Porównaj dwa pliki PDF i wyróżnij różnice — pliki zostają na Twoim urządzeniu, bez przesyłania', tr: "İki PDF'i karşılaştırın ve farkları vurgulayın — dosyalar cihazınızda kalır, yükleme yok", 'zh-CN': '对比两个 PDF 并标出差异 — 文件留在你的设备上，无需上传', ar: 'قارن بين ملفي PDF وأبرز الاختلافات — تبقى الملفات على جهازك دون رفع' },
    btns:   { en: '⚖️ Compare PDFs', es: '⚖️ Comparar PDFs', pt: '⚖️ Comparar PDFs', de: '⚖️ PDFs vergleichen', fr: '⚖️ Comparer les PDF', id: '⚖️ Bandingkan PDF', vi: '⚖️ So Sánh PDF', ru: '⚖️ Сравнить PDF', ja: '⚖️ PDFを比較', it: '⚖️ Confronta PDF', ko: '⚖️ PDF 비교', nl: "⚖️ PDF's vergelijken", pl: '⚖️ Porównaj PDF', tr: "⚖️ PDF'leri Karşılaştır", 'zh-CN': '⚖️ 对比 PDF', ar: '⚖️ قارن ملفات PDF' },
    btn:         '⚖️ Compare PDFs',
    multi:       true,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  read: {
    icon:        '📖',
    title:       'Read PDF',
    desc:        'Reflow any PDF into a clean, mobile-friendly reading view — right in your browser',
    tags:        ['read', 'reflow', 'reader mode', 'mobile reading', 'read on phone',
                  'read pdf on mobile', 'reading view', 'liquid mode', 'reflow pdf',
             'dark mode pdf', 'invert colors', 'invert pdf colors', 'night mode', 'read pdf at night'],
    titles: { en: 'Read PDF' },
    descs:  { en: 'Reflow any PDF into a clean, mobile-friendly reading view — right in your browser' },
    btns:   { en: '📖 Read' },
    btn:         '📖 Read',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  // EN-only, no dedicated locale pages or homepage tool-card in v1 (2026-08-22,
  // AskUserQuestion-confirmed scope) — reachable via search/tags and direct URL
  // only, same "EN-only, no locale slugs" pattern scripts/build.py already
  // documents for draw/compare. getLocalizedTool() (below) falls back to these
  // en-only titles/descs/btns for any other active UI language, so this is
  // fully functional site-wide, just not translated yet.
  scanDocument: {
    icon:        '📷',
    title:       'Document Scanner',
    desc:        'Scan documents with your camera or photos — auto-crop, straighten, and save as PDF',
    tags:        ['scan', 'scanner', 'document scanner', 'camera scan', 'scan to pdf',
                  'scanner app', 'phone scanner', 'mobile scanner', 'scan photo to pdf',
                  'auto crop scan', 'straighten photo', 'scan document'],
    titles: { en: 'Document Scanner', es: 'Escáner de Documentos', pt: 'Scanner de Documentos', de: 'Dokumentenscanner', fr: 'Scanner de Documents', id: 'Pemindai Dokumen', vi: 'Máy Quét Tài Liệu', ru: 'Сканер документов', ja: 'ドキュメントスキャナー', it: 'Scanner Documenti', ko: '문서 스캐너', nl: 'Documentscanner', pl: 'Skaner Dokumentów', tr: 'Belge Tarayıcı', 'zh-CN': '文档扫描仪', ar: 'ماسح المستندات' },
    descs:  { en: 'Scan documents with your camera or photos — auto-crop, straighten, and save as PDF', es: 'Escanea con la cámara o fotos — recorte automático, enderezado, guardado en PDF', pt: 'Digitalize com a câmera ou fotos — recorte automático, endireitar, salvar em PDF', de: 'Mit Kamera oder Fotos scannen — automatisch zuschneiden, ausrichten, als PDF speichern', fr: 'Numérisez avec l\'appareil photo ou des photos — recadrage auto, redressement, PDF', id: 'Pindai dengan kamera atau foto — potong otomatis, luruskan, simpan sebagai PDF', vi: 'Quét bằng camera hoặc ảnh — tự cắt, làm thẳng, lưu thành PDF', ru: 'Сканируйте камерой или фото — автообрезка, выравнивание, сохранение в PDF', ja: 'カメラや写真でスキャン — 自動切り抜き、傾き補正、PDF 保存', it: 'Scansiona con la fotocamera o foto — ritaglio automatico, raddrizza, salva in PDF', ko: '카메라나 사진으로 스캔 — 자동 자르기, 펴기, PDF로 저장', nl: 'Scan met je camera of foto\'s — automatisch bijsnijden, rechtzetten, opslaan als PDF', pl: 'Skanuj aparatem lub zdjęciami — auto-kadrowanie, prostowanie, zapis do PDF', tr: 'Kamera veya fotoğraflarla tarayın — otomatik kırpma, düzeltme, PDF olarak kaydetme', 'zh-CN': '用相机或照片扫描——自动裁剪、拉直、保存为 PDF', ar: 'امسح بالكاميرا أو الصور — قصّ تلقائي وتقويم وحفظ بصيغة PDF' },
    btns:   { en: '📷 Save as PDF', es: '📷 Guardar como PDF', pt: '📷 Salvar como PDF', de: '📷 Als PDF speichern', fr: '📷 Enregistrer en PDF', id: '📷 Simpan sebagai PDF', vi: '📷 Lưu thành PDF', ru: '📷 Сохранить в PDF', ja: '📷 PDF として保存', it: '📷 Salva come PDF', ko: '📷 PDF로 저장', nl: '📷 Opslaan als PDF', pl: '📷 Zapisz jako PDF', tr: '📷 PDF olarak kaydet', 'zh-CN': '📷 保存为 PDF', ar: '📷 حفظ بصيغة PDF' },
    btn:         '📷 Save as PDF',
    multi:       true,
    accept:      '.jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif',
    implemented: true,
  },
  glossary: {
    icon:        '📖',
    title:       'Document Glossary',
    desc:        'Add clickable term definitions to a PDF — highlight terms, attach a popup note, no editing of the original text',
    tags:        ['glossary', 'definitions', 'annotate terms', 'term definitions',
                  'highlight and define', 'popup annotation', 'clickable definitions',
                  'study guide pdf', 'add definitions to pdf'],
    titles: { en: 'Document Glossary' },
    descs:  { en: 'Add clickable term definitions to a PDF — highlight terms, attach a popup note, no editing of the original text' },
    btns:   { en: '📖 Add Definitions' },
    btn:         '📖 Add Definitions',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
  pdf2pdfa: {
    icon:        '📐',
    title:       'Check PDF/A Compliance',
    desc:        'Check if a PDF meets PDF/A-2b archival requirements — runs in your browser, no upload',
    tags:        ['pdfa', 'pdf/a', 'pdf-a', 'archive', 'archival', 'iso 19005', 'compliance',
                  'long-term archiving', 'check pdf/a', 'pdf to pdfa', 'pdf to pdf/a'],
    titles: { en: 'Check PDF/A Compliance', de: 'PDF/A-Konformität prüfen', es: 'Comprobar Conformidad PDF/A', fr: 'Vérifier la Conformité PDF/A', id: 'Periksa Kepatuhan PDF/A', vi: 'Kiểm Tra Tuân Thủ PDF/A', ru: 'Проверить Соответствие PDF/A', ja: 'PDF/A準拠をチェック', it: 'Verifica Conformità PDF/A', ko: 'PDF/A 준수 확인', nl: 'PDF/A-conformiteit Controleren', pl: 'Sprawdź Zgodność z PDF/A', tr: 'PDF/A Uyumluluğunu Kontrol Et', pt: 'Verificar Conformidade PDF/A', 'zh-CN': '检查 PDF/A 合规性', ar: 'التحقق من توافق PDF/A' },
    descs:  { en: 'Check if a PDF meets PDF/A-2b archival requirements — runs in your browser, no upload', de: 'Prüfen, ob ein PDF die PDF/A-2b-Archivierungsanforderungen erfüllt — läuft im Browser, kein Upload', es: 'Comprueba si un PDF cumple los requisitos de archivo PDF/A-2b — funciona en tu navegador, sin subida', fr: "Vérifiez si un PDF répond aux exigences d'archivage PDF/A-2b — dans votre navigateur, sans envoi", id: 'Periksa apakah PDF memenuhi persyaratan arsip PDF/A-2b — berjalan di browser Anda, tanpa unggah', vi: 'Kiểm tra xem PDF có đáp ứng yêu cầu lưu trữ PDF/A-2b không — chạy trong trình duyệt, không tải lên', ru: 'Проверьте, соответствует ли PDF архивным требованиям PDF/A-2b — работает в браузере, без загрузки', ja: 'PDFがPDF/A-2bアーカイブ要件を満たしているか確認 — ブラウザ内で動作、アップロード不要', it: 'Verifica se un PDF soddisfa i requisiti di archiviazione PDF/A-2b — funziona nel browser, senza caricamento', ko: 'PDF가 PDF/A-2b 보관 요건을 충족하는지 확인 — 브라우저에서 실행, 업로드 없음', nl: 'Controleer of een PDF voldoet aan de PDF/A-2b-archiveringsvereisten — werkt in je browser, geen upload', pl: 'Sprawdź, czy PDF spełnia wymagania archiwizacji PDF/A-2b — działa w przeglądarce, bez przesyłania', tr: "PDF'in PDF/A-2b arşivleme gereksinimlerini karşılayıp karşılamadığını kontrol edin — tarayıcınızda çalışır, yükleme yok", pt: 'Verifique se um PDF atende aos requisitos de arquivamento PDF/A-2b — funciona no navegador, sem upload', 'zh-CN': '检查 PDF 是否满足 PDF/A-2b 归档要求 —— 在浏览器中运行，无需上传', ar: 'تحقّق مما إذا كان ملف PDF يستوفي متطلبات أرشفة PDF/A-2b — يعمل في متصفحك، بدون رفع' },
    btns:   { en: '📐 Check Compliance', de: '📐 Konformität prüfen', es: '📐 Comprobar Conformidad', fr: '📐 Vérifier la Conformité', id: '📐 Periksa Kepatuhan', vi: '📐 Kiểm Tra Tuân Thủ', ru: '📐 Проверить Соответствие', ja: '📐 準拠をチェック', it: '📐 Verifica Conformità', ko: '📐 준수 확인', nl: '📐 Conformiteit Controleren', pl: '📐 Sprawdź Zgodność', tr: '📐 Uyumluluğu Kontrol Et', pt: '📐 Verificar Conformidade', 'zh-CN': '📐 检查合规性', ar: '📐 التحقق من التوافق' },
    btn:         '📐 Check Compliance',
    multi:       false,
    accept:      '.pdf,application/pdf',
    implemented: true,
  },
};
