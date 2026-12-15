#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Builds zh/pdf-huatu/index.html — Draw on PDF in Simplified Chinese — from
the Japanese page (ja/pdf-byouga/), which has the same tool markup as the
English one (every element id matches). 107 tool opens a month from China
landed on the English Draw page: there was no Chinese one (Analytics,
30 days to 2026-12-08).

Run once after changing ja/pdf-byouga/index.html's markup:
    python3 scripts/make_draw_zh.py
The output is committed; the build copies it like the other locale pages.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'ja' / 'pdf-byouga' / 'index.html'
OUT = ROOT / 'zh' / 'pdf-huatu' / 'index.html'
URL = 'https://pdfree.io/zh/pdf-huatu/'

# Every Draw page, the Chinese one added (hreflang order of the other pages)
DRAW_PAGES = [
    ('en', 'draw-on-pdf', 'English'), ('de', 'de/pdf-zeichnen', 'Deutsch'),
    ('es', 'es/dibujar-en-pdf', 'Español'), ('fr', 'fr/dessiner-sur-pdf', 'Français'),
    ('pt', 'pt/desenhar-no-pdf', 'Português'), ('id', 'id/gambar-pdf', 'Bahasa Indonesia'),
    ('vi', 'vi/ve-pdf', 'Tiếng Việt'), ('ru', 'ru/risovat-pdf', 'Русский'),
    ('ja', 'ja/pdf-byouga', '日本語'), ('it', 'it/disegna-pdf', 'Italiano'),
    ('ko', 'ko/pdf-geurigi', '한국어'), ('nl', 'nl/pdf-tekenen', 'Nederlands'),
    ('pl', 'pl/rysuj-pdf', 'Polski'), ('tr', 'tr/pdf-ciz', 'Türkçe'),
    ('zh-CN', 'zh/pdf-huatu', '中文'),
]

# Japanese → Simplified Chinese, longest first when applied
T = {
    'PDFに描画オンライン — PDF注釈を無料で | PDFree': '在线 PDF 绘图 — 免费给 PDF 添加批注 | PDFree',
    'PDFに描画オンライン — PDF注釈を無料で': '在线 PDF 绘图 — 免费给 PDF 添加批注',
    'PDFに描画・注釈を追加': '在 PDF 上绘图、添加批注',
    '矢印、マーカー、ハイライト、テキスト、図形を追加 — アップロード不要、ソフト不要': '添加箭头、标记、高亮、文字和图形 — 无需上传，无需安装软件',
    'PDFをここにドロップ': '将 PDF 拖放到此处',
    'またはクリックして選択': '或点击选择文件',
    'ファイルを選択': '选择文件',
    'Enter — 改行 · Ctrl+Enter — 確定': 'Enter — 换行 · Ctrl+Enter — 确定',
    'キャンセル': '取消',
    'テキストを追加': '添加文字',
    'PDFを読み込み中…': '正在加载 PDF…',
    '✏️ 注釈付きPDFをダウンロード': '✏️ 下载已批注的 PDF',
    'PDFreeを使えば、ブラウザ内で直接PDFに注釈を付けられます — 矢印、テキスト、図形、フリーハンド描画で。アップロード不要、サーバー不要、登録不要です。':
        '使用 PDFree，可直接在浏览器中给 PDF 添加批注 — 箭头、文字、图形和手绘线条。无需上传，无需服务器，无需注册。',
    'よくある質問': '常见问题',
    'ファイルはサーバーにアップロードされますか？': '文件会上传到服务器吗？',
    'いいえ。PDFreeはすべてのファイルを完全にブラウザ内で処理します。文書がデバイスから出ることはありません。':
        '不会。PDFree 完全在浏览器中处理所有文件，文档不会离开您的设备。',
    'ファイルサイズやページ数に制限はありますか？': '文件大小或页数有限制吗？',
    'ページ数やファイルサイズの固定の上限はありません。処理はすべてお使いの端末上で行われるため、非常に大きなファイルは古いスマートフォンよりパソコンの方が速く処理できます。':
        '页数和文件大小没有固定上限。所有处理都在您的设备上进行，因此非常大的文件在电脑上会比在旧手机上处理得更快。',
    'すべての処理はブラウザ内で100%行われます': '所有处理 100% 在浏览器中完成',
    'アップロードされません': '不会上传',
    '文書はデバイスから出ることはありません': '文档不会离开您的设备',
    'すべての人に永久無料で提供': '对所有人永久免费',
    'オープンソース（ライセンス：': '开源（许可证：',
    'GitHubでソースを見る': '在 GitHub 上查看源代码',
    'PDFにオンラインで無料で描画 — 矢印、フリーハンドの線、テキスト、図形、マークを追加。アップロードなし、アカウント不要。ブラウザ内で処理。':
        '免费在线 PDF 绘图 — 添加箭头、手绘线条、文字、图形和标记。无需上传，无需账号，在浏览器中处理。手机、电脑均可使用，无需安装软件。手机、电脑均可使用，无需安装软件。',
    '矢印、テキスト、図形でPDFに注釈を付ける — ブラウザ内で直接、アップロードなし、サーバーなし。':
        '用箭头、文字和图形给 PDF 添加批注 — 直接在浏览器中完成，无需上传，无需服务器。',
    'ファイルは端末内で処理 — files processed locally': '文件在您的设备上处理 — files processed locally',
    'ここにPDFをドロップするか、ファイルを選択': '将 PDF 拖放到此处，或选择文件',
    '文字サイズを縮小': '缩小字号', '文字サイズを拡大': '放大字号',
    'テキストを入力…': '输入文字…', 'テキスト入力': '文字输入',
    'テキスト注釈オプション': '文字批注选项', '色を変更': '更改颜色',
    'テキストの色': '文字颜色', 'テキストサイズを縮小': '缩小文字', 'テキストサイズを拡大': '放大文字',
    'テキストを削除': '删除文字', 'ハイライトオプション': '高亮选项', 'ハイライトの色': '高亮颜色',
    'ハイライトを削除': '删除高亮', 'テキスト注釈': '文字批注', '注釈を削除': '删除批注',
    '描画ツール': '绘图工具', '消しゴム': '橡皮擦', '線の色': '线条颜色',
    '元に戻す (Ctrl+Z)': '撤销 (Ctrl+Z)', '元に戻す': '撤销',
    'やり直す (Ctrl+Y)': '重做 (Ctrl+Y)', 'やり直す': '重做',
    'このページをクリア': '清除本页', 'ページをクリア': '清除页面',
    'マーカー': '记号笔', '矢印': '箭头', '直線': '直线', '四角形': '矩形', '楕円': '椭圆',
    'ハイライト': '高亮', '色を選択': '选择颜色', '線の太さ': '线条粗细',
    'PDFページナビゲーション': 'PDF 页面导航', '前のページ': '上一页', '次のページ': '下一页',
    '上にスクロール': '向上滚动', '下にスクロール': '向下滚动',
    'PDFに描画': 'PDF 绘图',
    '小さく': '缩小', '大きく': '放大', '追加': '添加', '削除': '删除',
    'ペン': '画笔', 'テキスト': '文字', '選択': '选择', '画像': '图片',
}


def main():
    s = SRC.read_text(encoding='utf-8')

    s = s.replace('<html lang="ja">', '<html lang="zh-CN">', 1)
    s = s.replace('content="ja_JP"', 'content="zh_CN"')
    # head: canonical, og:url, the hreflang list with Chinese in it
    s = re.sub(r'<link rel="canonical" href="[^"]*">', f'<link rel="canonical" href="{URL}">', s, 1)
    s = s.replace('content="https://pdfree.io/ja/pdf-byouga/"', f'content="{URL}"')
    alts = '\n'.join(f'  <link rel="alternate" hreflang="{l}" href="https://pdfree.io/{p}/">' for l, p, _ in DRAW_PAGES)
    alts += '\n  <link rel="alternate" hreflang="x-default" href="https://pdfree.io/draw-on-pdf/">'
    s = re.sub(r'(  <link rel="alternate" hreflang="[^"]+" href="[^"]*">\n)+', alts + '\n', s, 1)

    # nav: the Chinese one (as on /zh/duibi-pdf/), Draw current, every Draw page in the menu
    current = ' aria-current="true"'
    menu = '\n'.join(
        f'        <a href="https://pdfree.io/{p}/" role="menuitem"{current if l == "zh-CN" else ""}>{n}</a>'
        for l, p, n in DRAW_PAGES)
    zh_nav = (ROOT / 'zh' / 'duibi-pdf' / 'index.html').read_text(encoding='utf-8')
    nav = re.search(r'  <nav>.*?\n  </nav>', zh_nav, flags=re.S).group(0)
    nav = nav.replace(' aria-current="page"', '')
    # the label the built Chinese pages use: '🌐 中文' wraps into three lines on a phone
    nav = nav.replace('🌐 中文</summary>', '🌐 ZH-CN</summary>')
    nav = nav.replace('<a href="/zh/tiqu-pdf/" class="nav-link" data-tool="extract">提取</a>',
                      '<a href="/zh/tiqu-pdf/" class="nav-link" data-tool="extract">提取</a>\n'
                      '      <a href="/zh/pdf-huatu/" class="nav-link" data-tool="draw-pdf" aria-current="page">绘图</a>')
    nav = re.sub(r'<div class="lang-switch__menu" role="menu">.*?</div>',
                 '<div class="lang-switch__menu" role="menu">\n' + menu + '\n      </div>', nav, 1, flags=re.S)
    s = re.sub(r'  <nav>.*?\n  </nav>', lambda _: nav, s, 1, flags=re.S)

    # links that pointed at the Japanese site
    s = s.replace('https://pdfree.io/ja/pdf-byouga/', URL)
    s = s.replace('https://pdfree.io/ja/', 'https://pdfree.io/zh/')
    s = s.replace('href="../../ja/"', 'href="/zh/"')
    s = s.replace('../../js/locales/ja.js', '../../js/locales/zh-CN.js')

    for ja in sorted(T, key=len, reverse=True):
        s = s.replace(ja, T[ja])

    left = sorted(set(m for m in re.findall(r'[぀-ヿ]+', s)))
    if left:
        raise SystemExit(f'Japanese left untranslated: {left[:20]}')
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(s, encoding='utf-8')
    print(f'wrote {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
